# Zoe Studio Lite — AI Detection Latency Diagnostic

**Goal:** profile speech → detection → UI paint, identify the bottleneck, and propose architectural fixes. No production code was changed; temporary instrumentation was removed after measurement.

> Historical report. The DeepSeek fallback described here was removed in Phase 12; detection is now fully local (deterministic parser + phonetic normalization + SQLite FTS5).

## Measurement method

- Engine: packaged/source engine with the bundled SenseVoice model and the real `bible.db` (KJV, 31,102 verses).
- Speech: 16 kHz mono TTS recordings of the two test phrases, fed as **80 ms chunks paced in real time** (a feeder thread sleeps to the 80 ms cadence, exactly like the microphone callback). A warm-up phrase was run before the two measured runs.
- T1 is the speech onset in the WAV (first sample above 0.02). T2/T6 are engine timestamps. T7 was measured in the running Tauri app with a fake WebSocket engine and `performance.now()` around the detection message and the next animation frame.
- Two measured runs were taken. CPU/ASR load varies, so the direct run is reported as a range; the best run is used for the architectural projection.
- DeepSeek T5 was measured separately with the real key and `deepseek-flash`.

## Measured timeline — direct reference

Phrase: “Turn with me to John chapter 3 verse 16.”
Speech onset = 0 ms; last speech = **2631.9 ms**.

| Stage | Best run | Second run |
| --- | ---: | ---: |
| T1 audio/speech onset | 0 ms | 0 ms |
| T2 first partial (“with me.”) | 563 ms | 604 ms |
| T2 partial with “John” | 1,241 ms | 1,249 ms |
| T2 partial with “John chapter 3” | 1,952 ms | 1,958 ms |
| T2 partial with full reference | 2,919 ms | 3,062 ms |
| T2 final segment | 4,324 ms | 5,222 ms |
| T6 DETECTION emitted | **4,326 ms** | **5,224 ms** |
| **T6 − last word** | **1,694 ms** | **2,592 ms** |
| Max processing backlog | 1,051 ms | 1,949 ms |
| T7 WebSocket → highlight paint | 1–13 ms | 1–13 ms |
| T7 WebSocket → detection card paint | **152–167 ms** | **152–167 ms** |

SenseVoice decode times (second run; the first run had the same shape with a
smaller backlog):

| Audio decoded | Time |
| --- | ---: |
| 0.47 s partial | 121 ms |
| 1.11 s partial | 126 ms |
| 1.75 s partial | 194 ms |
| 2.39 s partial | 657 ms |
| 3.03 s partial | **1,456 ms** |
| 2.69 s final | 652 ms |

The full reference is already present in the **partial at 2,919–3,062 ms**, but the deterministic parser only runs on the final at 4,324–5,222 ms. The 500 ms VAD silence plus the final ASR decode account for the rest.

## Measured timeline — paraphrase

Phrase: “The Lord is my shepherd, I shall not want.”
Speech onset = 0 ms; last speech = **2,477.6 ms**.

| Stage | Measured |
| --- | ---: |
| T2 partial “The Lordd.” | 445 ms |
| T2 partial “The Lord is my shepherd.” | **1,103 ms** |
| T3 buffer stable / FTS5 query starts | 1,607 ms |
| T4 FTS5 search duration | **1.1–6.2 ms** |
| T6 DETECTION emitted | **1,608 ms** |
| T6 − last word | **−869 ms** (fires while still speaking) |
| T6 − full-quote partial | **505 ms** |
| Duplicate detection (same verse) | 3,949 ms |
| Max processing backlog | 327–636 ms |
| T7 highlight paint | 1–13 ms |
| T7 detection card paint | 152–167 ms |

SenseVoice partial decodes (second run; the T2 timestamps above are from the
first run): 100 ms (0.41 s), 190 ms (1.05 s), 196 ms (1.69 s), 420 ms (2.33 s),
444 ms (2.97 s); final 413 ms.

The paraphrase path is much better: FTS5 is 1–6 ms and the detection fires **mid-sentence**, 505 ms after the partial that contains the quote. The 500 ms stability check is the only meaningful delay. The second detection at 3,949 ms is a **duplicate**: the same reference was re-emitted with a longer `matched_text` because dedup keys on `reference + matched_text` instead of `reference`.

## DeepSeek T5

| Measurement | Time |
| --- | ---: |
| `deepseek-flash` HTTP request (2 calls) | **3.88 s, 4.15 s** |
| Full `extract_reference_with_deepseek` (including fallback) | **3.89 s** |

DeepSeek is already on a daemon thread and does not block the audio thread or deterministic parser. But when DeepSeek is the **only** path to a detection, the user waits ~3.9 s after the transcript is available, plus VAD/ASR time.

## Bottleneck verdict

1. **Primary: synchronous SenseVoice decoding of the growing VAD segment, combined with final-only direct parsing.**
   - Partial decode cost scales badly with segment length: 121 ms at 0.47 s → **1,456 ms at 3.03 s**.
   - Because partial decoding runs on the same thread that feeds VAD, the engine falls **1–1.9 s behind real time** during a sentence. That backlog is visible in the direct run.
   - Direct references are parsed **only after the final segment**, which waits for 500 ms of silence and then spends another ~652 ms decoding the final. The result is 1.7–2.6 s after the last word.
2. **Secondary: 500 ms paraphrase stability.**
   - The local FTS5 search itself is only 1–6 ms. The 505 ms gap between the full-quote partial and the detection is almost entirely the stability wait.
3. **Secondary: ~150–167 ms React detection-card latency.**
   - The transcript highlight paints in 1–13 ms.
   - The Recent Detections card and queue wait for the Tauri SQLite lookup (`findVerseForTranslation`) to resolve before `setDetections` runs. That lookup is ~150–167 ms in this build.
4. **Not a bottleneck: FTS5.**
   - The index is in-memory and per-translation (~31k verses, ~0.3 s once at startup). Queries are 0.02–6.15 ms. There is no full table scan.
5. **DeepSeek is asynchronous but slow.**
   - It does not block the deterministic path. It is only a user-visible problem when the local path fails and DeepSeek is the sole detector.

## Proposed architectural fixes

### 1. Parse partial transcripts for direct references immediately (highest impact)
Run the existing `extract_reference_with_metadata()` on every partial (or on a cheap regex prefilter first). If it yields a book/chapter/verse, emit a provisional `DETECTION` immediately with `kind:"direct"`, `provisional:true`, and a confidence based on the partial. The final pass can confirm/upgrade the same reference without re-queuing.

**Expected effect:** the full reference is in the partial at 2,919–3,062 ms, so the detection would land **~0.3–0.43 s after the last word** instead of 1.7–2.6 s. Combined with the 1–13 ms highlight paint, this meets the <500 ms target even before the final VAD endpoint.

### 2. Move partial ASR off the audio/VAD thread and cap the partial window
- Feed VAD on the audio thread; hand the latest in-progress segment to a single worker thread that always decodes the newest snapshot and drops stale work.
- Cap partial decoding to the last ~2.5 s of the segment, because SenseVoice decode time grows superlinearly (the 3.03 s segment took 1,456 ms).
- Once decoding is asynchronous, reduce `ZOE_PARTIAL_INTERVAL` from 0.6 s to **0.35–0.4 s** so the first useful partial arrives sooner.

**Expected effect:** remove the 1–1.9 s processing backlog, keep partial decodes in the ~100–300 ms range, and stop the VAD feed from stalling behind long segments.

### 3. Tighten VAD endpointing and paraphrase stability
- `ZOE_VAD_MIN_SILENCE`: **0.5 s → 0.25 s**. This trims 250 ms from the final segment path and still provides enough endpointing with the current VAD threshold.
- `ZOE_PARAPHRASE_STABILITY`: **0.5 s → 0.2 s**. Because FTS5 is 1–6 ms, this reduces the partial-to-detection gap from ~505 ms to ~205 ms.
- Deduplicate paraphrases by **reference** (not `reference + matched_text`) for 10 s. This removes the duplicate late detection at 3,949 ms and the associated queue/UI churn.

**Expected effect:** paraphrase detections land ~0.2 s after the quote partial; direct finals land 250 ms sooner; no repeated queue entries for the same verse.

### 4. Optimistic detection card + cached/engine-provided verse text
- Render the Recent Detections card and queue entry as soon as the `DETECTION` arrives, using the reference string and a skeleton/loading verse text. Fill the text when SQLite resolves.
- Cache recently resolved verses in React (reference → verse) and/or include the verse text in the `DETECTION` payload. The engine already has the verse row for paraphrase matches; direct detections can query the same database once.
- Keep the transcript highlight on the immediate path (it is already 1–13 ms).

**Expected effect:** card paint drops from **152–167 ms** to **<20 ms** after the WebSocket message.

### 5. DeepSeek fallback UX (supporting fix)
Keep DeepSeek fully asynchronous (it already is). For a messy reference that the deterministic partial parser cannot resolve, show an immediate low-confidence candidate/pending state from the partial, then update when DeepSeek returns. Do not let the 3.9 s API call be the only feedback. If faster structured extraction is needed, use the non-reasoning `deepseek-chat` model for the fallback and keep `deepseek-flash` for richer reasoning; the measured flash call is ~3.9 s.

## Projected result

| Path | Current | With fixes |
| --- | ---: | ---: |
| Direct reference, last word → detection | 1.7–2.6 s | **~0.3–0.45 s** (partial parser) |
| Direct reference, last word → card paint | 1.85–2.75 s | **~0.35–0.5 s** (optimistic card) |
| Paraphrase, full quote partial → detection | ~505 ms | **~205 ms** (stability 0.2 s) |
| Paraphrase, detection → card paint | ~150–167 ms | **<20 ms** (optimistic/cached) |
| FTS5 query | 1–6 ms | unchanged |
| DeepSeek-only fallback | ~3.9 s | ~3.9 s API, but with an immediate pending UI |

The decisive change is **partial direct parsing plus asynchronous/capped partial ASR**. FTS5 and the WebSocket are not the problem; VAD endpointing and synchronous final/partial SenseVoice decoding are.

## Caveats

- Measurements used prerecorded TTS at real-time cadence, not a live microphone. Live capture adds only the PortAudio callback/queue jitter (~one 80 ms chunk).
- The direct run’s backlog varied (1.05 s vs 1.95 s) with CPU load; the reported range reflects that.
- SenseVoice is an offline model that re-decodes the whole segment. A streaming ASR or a shorter partial window is required to make partial latency consistently low.
