# Zoe Engine

Zoe Engine is the **local speech perception layer** for Zoe Studio. It captures
microphone audio, segments speech with **Silero VAD**, transcribes it with
**SenseVoiceSmall via sherpa-onnx**, parses scripture references with
**deterministic rules only**, and sends the results to Zoe Studio over HTTP.

The Python engine is compiled with **PyInstaller** into a standalone
`zoe-engine-bin` sidecar. End users do **not** need Python, a terminal, or a
cloud service.

```
microphone ──80 ms chunks──▶ Silero VAD ──speech segments──▶ SenseVoiceSmall
                                  │                              │
                                  └── partial VAD segment ───────┤
                                                                 ▼
                                              deterministic scripture parser
                                                                 │
                       HTTP /transcript-update  +  /detection-event  +  /queue-verse
                                                                 │
                                                                 ▼
                                              Java presentation backend + React UI
```

## Current scope

- English scripture references (the parser is English-first).
- SenseVoiceSmall ONNX (`model.int8.onnx`) with the FSMN/Silero VAD ONNX model.
- VAD commits are authoritative: only finalized segments are parsed, queued and
  used for detection telemetry.
- In-progress VAD segments are decoded periodically for the gray live transcript
  preview (`TRANSCRIPT_LIVE`).
- Chapter-only references (`Psalm 23`) are shown as **Paraphrase Match** but are
  not auto-queued.
- Comma lists (`John 3:16,17`) are rejected because multi-reference selection is
  not implemented.
- The engine starts idle. The Java/React UI sends `START_LISTENING` /
  `STOP_LISTENING` over stdin.
- The engine binary never needs Python at runtime; Python is only needed to
  build the binary.

## Requirements (development/build)

- Python **3.12**
- The `zoe-engine/.venv` virtualenv
- A microphone and macOS microphone permission for live testing
- Node/Rust stack from `zoe-ui` for the Tauri app

## Install

```bash
cd zoe-engine

python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
```

The runtime uses:

- `sherpa-onnx`
- `numpy`
- `sounddevice`
- `requests`
- `websockets` (reserved for future direct streaming)
- `soundfile` (WAV test harness only)
- `pyinstaller` (build only)
- `pytest` (tests only)

## Models

The engine expects:

```
zoe-engine/models/
├── sensevoice/
│   ├── model.int8.onnx   # ~228 MB
│   ├── tokens.txt
│   └── LICENSE
├── streaming-zipformer/
│   ├── encoder-epoch-99-avg-1-chunk-16-left-128.int8.onnx  # ~67 MB
│   ├── decoder-epoch-99-avg-1-chunk-16-left-128.int8.onnx
│   ├── joiner-epoch-99-avg-1-chunk-16-left-128.int8.onnx
│   ├── tokens.txt
│   ├── hotwords.txt       # Bible book names + spoken variants
│   └── bpe.vocab          # SentencePiece vocabulary derived from bpe.model
└── vad/
    └── silero_vad.onnx   # ~629 KB
```

Download the streaming Zipformer with:

```bash
curl -L -o streaming.tar.bz2 \
  https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-streaming-zipformer-en-2023-06-26.tar.bz2
tar -xjf streaming.tar.bz2
mkdir -p models/streaming-zipformer
cp sherpa-onnx-streaming-zipformer-en-2023-06-26/*.int8.onnx \
   sherpa-onnx-streaming-zipformer-en-2023-06-26/tokens.txt \
   models/streaming-zipformer/
```

The Bible hotword list lives at `zoe-engine/hotwords.txt` and is copied next to
`tokens.txt`. It must use the same **uppercase** word casing as the streaming
model's BPE tokens, and numbered books are written as spoken ordinals
(`FIRST CORINTHIANS`, not `1 CORINTHIANS`). Generate the matching text
vocabulary from the archive's `bpe.model`:

```bash
.venv/bin/python - <<'PY'
import sentencepiece as spm
sp = spm.SentencePieceProcessor(model_file="bpe.model")
with open("bpe.vocab", "w", encoding="utf-8") as f:
    for i in range(sp.get_piece_size()):
        f.write(f"{sp.id_to_piece(i)} {sp.get_score(i)}\n")
PY
cp hotwords.txt bpe.vocab models/streaming-zipformer/
```

If the directory is missing, the engine logs a warning and falls back to the
Phase 9 SenseVoice partial path. Set `USE_STREAMING_PARTIALS=false` to disable
the streaming model deliberately, or `ZOE_STREAMING_HOTWORDS=false` to keep the
streaming model but skip hotword biasing.

Download them with:

```bash
cd zoe-ui
npm run prepare:sensevoice
```

The preparation script downloads the official sherpa-onnx SenseVoice archive and
Silero VAD model when they are missing, extracts only the int8 model/tokens, and
copies the result into the Tauri resource tree.

Official assets:

- `sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17.tar.bz2`
  from `github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models`
- `silero_vad.onnx` from the same release

## Run

### Headless (what Zoe Studio uses)

```bash
python main.py --headless
```

The process prints `ZOE_EVENT: READY` and then waits for stdin commands:

```text
START_LISTENING
STOP_LISTENING
PING
```

### Microphone

```bash
python main.py --duration 20
```

### WAV verification

```bash
python main.py --wav /path/to/16k-mono.wav
```

The WAV must be 16 kHz mono PCM16. The `--wav` path exercises the exact VAD,
SenseVoice, parser, detection and queue pipeline used by the microphone.

### ASR diagnostics

```bash
ZOE_DEBUG_ASR=1 python main.py --duration 20
# or
python main.py --debug-asr --duration 20
```

Each feed prints the chunk size, VAD state, partial text, and finalized
`update.text` / `update.words` / `update.guess`. The engine also always prints:

```text
[AUDIO] Max amplitude: 0.081234
[ASR] Raw text: 'John chapter 3 verse 16.'
```

`Max amplitude` is computed once per second. `0.0` means the microphone is
blocked or silent; a positive value proves audio is reaching the engine. If the
amplitude is positive but no English text appears, check the macOS input volume
and make sure the microphone is not muted in System Settings.

For this English-first scripture app the SenseVoice language is pinned to
`en` (`ZOE_ASR_LANGUAGE`); auto-detection can otherwise emit CJK fragments on
short noisy segments. If no updates appear, check the microphone device,
16 kHz mono float32 input, and macOS permission before changing the model.

## Configuration (`config.py`)

| Setting | Default | Meaning |
| --- | --- | --- |
| `ZOE_BASE_URL` | `http://127.0.0.1:17890` | Zoe Studio base URL |
| `ZOE_QUEUE_ENDPOINT` | `<base>/queue-verse` | Queue a resolved reference |
| `ZOE_TRIGGER_ENDPOINT` | `<base>/trigger-display` | Push the queued reference live |
| `ZOE_DETECTION_ENDPOINT` | `<base>/detection-event` | Report every detection candidate |
| `ZOE_TRANSCRIPT_ENDPOINT` | `<base>/transcript-update` | Stream live ASR preview text |
| `ZOE_SENSEVOICE_MODEL_DIR` | bundled models | Override the model directory |
| `ZOE_ASR_LANGUAGE` | `en` | SenseVoice language (`en`, `zh`, `yue`, `ja`, `ko`, `auto`) |
| `ZOE_ASR_THREADS` | `4` | sherpa-onnx compute threads |
| `USE_STREAMING_PARTIALS` | `true` | Enable the streaming Zipformer direct-reference path |
| `ZOE_STREAMING_MODEL_DIR` | `models/streaming-zipformer` | Streaming transducer directory |
| `ZOE_STREAMING_THREADS` | `2` | Streaming transducer compute threads |
| `ZOE_STREAMING_HOTWORDS` | `true` | Enable Bible hotword biasing on the streaming model |
| `ZOE_HOTWORDS_SCORE` | `1.8` | Hotword boost; lower to `1.2` if references are inserted unprompted |
| `ZOE_HOTWORDS_FILE` | `hotwords.txt` in the streaming model dir | Override the hotword file |
| `ZOE_STREAMING_BPE_VOCAB` | `bpe.vocab` in the streaming model dir | Override the BPE vocabulary |
| `ZOE_PARTIAL_INTERVAL` | `0.35` | Seconds between partial VAD decodes |
| `ZOE_PARTIAL_WINDOW` | `2.5` | Maximum seconds of audio per partial decode |
| `ZOE_RMS_THRESHOLD` | `0.010` | Minimum segment RMS sent to SenseVoice (noise gate) |
| `ZOE_VAD_THRESHOLD` | `0.5` | Silero VAD speech threshold (`0.3` for a quiet speaker) |
| `ZOE_VAD_MIN_SILENCE` | `0.25` | Seconds of silence before endpointing |
| `ZOE_VAD_MIN_SPEECH` | `0.25` | Minimum speech segment |
| `ZOE_AUDIO_LOW_THRESHOLD` | `0.05` | Peak amplitude that counts as low input |
| `ZOE_AUDIO_HIGH_THRESHOLD` | `0.3` | Peak amplitude that counts as strong input |
| `ZOE_AUDIO_LOW_SECONDS` | `3.0` | Consecutive low seconds before the microphone warning |
| `ZOE_AUDIO_STARTUP_SECONDS` | `3.0` | Startup window used for the peak-amplitude diagnostic |
| `ZOE_HTTP_TIMEOUT` | `15` | Seconds to wait for queue/trigger HTTP calls |
| `ZOE_VAD_MAX_SPEECH` | `15.0` | Maximum single VAD segment |
| `AUTO_TRIGGER_DELAY_SECONDS` | `2.0` | Quiet period before auto-display |
| `SAMPLE_RATE` | `16000` | Input sample rate |
| `CHUNK_MS` | `80` | Audio chunk / VAD tick |
| `CONFIDENCE_THRESHOLD` | `0.9` | Clean-word log target |
| `MIN_REFERENCE_CONFIDENCE` | `0.85` | Hard parser gate |
| `DEDUP_WINDOW_SECONDS` | `30` | Duplicate suppression window |
| `TAIL_WORDS` | `24` | Recent words considered for a reference |
| `HTTP_TIMEOUT_SECONDS` | `3.0` | Queue POST timeout |
| `DEEPSEEK_API_KEY` | `""` | DeepSeek key (optional; can be pushed at runtime) |
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com` | OpenAI-compatible endpoint |
| `DEEPSEEK_MODEL` | `deepseek-flash` | Model used for the fallback |
| `USE_LLM_FALLBACK` | `true` | Enable the DeepSeek correction layer |
| `DEEPSEEK_TIMEOUT` | `10.0` | Per-request timeout in seconds |
| `ZOE_BIBLE_DB` | app's `bible.db` | SQLite library used for paraphrase FTS |
| `ZOE_BIBLE_TRANSLATION` | `eng-kjv2006` | Initial paraphrase translation |
| `ZOE_PARAPHRASE_MIN_WORDS` | `5` | Shortest quote phrase checked |
| `ZOE_PARAPHRASE_MAX_WORDS` | `7` | Longest quote phrase checked |
| `ZOE_PARAPHRASE_STABILITY` | `0.2` | Seconds the buffer must stay unchanged |
| `ZOE_PARAPHRASE_DEDUP` | `10.0` | Suppress the same quote for N seconds |
| `ZOE_PARAPHRASE_INTERVAL` | `2.0` | Minimum time between paraphrase detections |

Environment overrides include `ZOE_QUEUE_ENDPOINT`, `ZOE_TRIGGER_ENDPOINT`,
`ZOE_DETECTION_ENDPOINT`, `ZOE_TRANSCRIPT_ENDPOINT`, `ZOE_SENSEVOICE_MODEL_DIR`,
`ZOE_ASR_LANGUAGE`, `ZOE_ASR_THREADS`, `ZOE_PARTIAL_INTERVAL`, `ZOE_VAD_*`,
`ZOE_RMS_THRESHOLD`, `ZOE_AUDIO_*`, `ZOE_HTTP_TIMEOUT`, `ZOE_DEBUG_ASR`,
`ZOE_AUTO_TRIGGER_DELAY`, `DEEPSEEK_API_KEY`, `DEEPSEEK_BASE_URL`,
`DEEPSEEK_MODEL`, `USE_LLM_FALLBACK`, `DEEPSEEK_TIMEOUT`, `ZOE_BIBLE_*`,
`ZOE_PARAPHRASE_*`, `USE_STREAMING_PARTIALS` and `ZOE_STREAMING_*`.

### Audio diagnostics and VAD

At session start the engine logs the selected input device, then prints one
line per second of microphone audio:

```text
Default microphone: MacBook Pro Microphone (device 0, 1 input channel(s), 48000 Hz default).
[AUDIO] Max amplitude: 0.041 (RMS 0.0062)
[AUDIO] Startup peak amplitude over first 3.0s: 0.041
```

- If the startup peak or three consecutive seconds stay below `0.05`, it
  prints:

  ```text
  [WARNING] Microphone volume is very low. Please check System Settings > Sound > Input, or use an external microphone.
  ```
- If the peak reaches `0.3` or more, it prints a one-time hint that strong
  input plus nonsense text points to background noise or an accent rather than
  low gain.
- The same diagnostics run for `--wav` files, so a recording can be checked
  without opening the microphone.

Silero VAD now requires a `0.5` speech threshold and waits `0.5 s` of silence
before endpointing. Segments whose RMS is below `ZOE_RMS_THRESHOLD` (`0.010`)
are dropped before SenseVoice, including partial preview decodes. This prevents
short noise bursts from being transcribed as scripture-like hallucinations.
For a genuinely quiet speaker, lower the VAD threshold to `0.3` and/or the RMS
gate with environment variables.

### Partial direct references and async ASR

Direct references no longer wait for the VAD final segment:

- Every partial is checked by a cheap book/Psalm prefilter, then by
  `extract_reference_with_metadata()`. A valid verse emits a `DETECTION`
  immediately and records the reference in `state.partial_references`.
- The final segment skips a reference that a partial already emitted, so the
  UI is not queued twice.
- Partial and final decoding run on one dedicated ASR worker. New partials
  coalesce to the newest snapshot; a final drops any pending partial. The
  audio/VAD thread never waits for SenseVoice.
- The partial snapshot is capped at `ZOE_PARTIAL_WINDOW` (2.5 s), the partial
  interval is 0.35 s, and VAD endpointing is 0.25 s.
- The paraphrase scanner waits 0.2 s for stability and deduplicates by
  **reference** for 10 s, so a longer phrase for the same verse cannot queue it
  twice.

DeepSeek now announces a slow check with `DETECTION_PENDING`, then emits the
real `DETECTION` or a `DETECTION_CANCELLED`. The studio renders a low-confidence
"Checking…" card while the API call runs.

**Measured limit:** on this 4-core/8 GB host, decoding a 2.5 s SenseVoice
partial still takes about 1.3 s under load. The audio-thread backlog is gone
(about 0.1 s), and the direct detection fires as soon as that partial is
decoded; the remaining direct-reference latency is the offline ASR decode, not
the parser, FTS5, or WebSocket. The paraphrase path reaches ~200 ms after the
partial because FTS5 is only 1–6 ms.

### Streaming Zipformer dual pipeline (Phase 10)

A small streaming transducer runs alongside SenseVoice on every 80 ms chunk:

- `streaming_asr.py` loads
  `streaming-zipformer/encoder-…int8.onnx`, `decoder-…int8.onnx`,
  `joiner-…int8.onnx`, and `tokens.txt` with
  `sherpa_onnx.OnlineRecognizer.from_transducer`.
- When `hotwords.txt` and `bpe.vocab` are present, it switches to
  `modified_beam_search` with the Bible book/alias list and
  `hotwords_score=1.8`. If the model or files reject hotwords, it logs a
  warning and falls back to `greedy_search`.
- The streaming text is used for the live transcript and immediate direct
  reference parsing (`source: "streaming"`). It does **not** feed the
  paraphrase FTS index; SenseVoice remains the high-quality text for that.
- SenseVoice still decodes the final VAD segment and sends
  `TRANSCRIPT_SETTLED`. If the final reference differs from the streaming
  reference, the engine emits `DETECTION_CORRECTION` so the UI can replace the
  tentative card/queue entry.
- If streaming text grows from a valid-but-incomplete reference (for example
  “verse six” → “verse sixteen”), the engine also emits a correction so the
  earlier card is not left behind.
- `USE_STREAMING_PARTIALS=true` enables the path. Set it to `false` for the
  Phase 9 SenseVoice-only partial path.

Measured with a real-time-paced “Turn to John chapter 3 verse 16” recording:

```
streaming "TO JOHN CHAPTER THREE VERSE SIX"      2,724 ms  (-40 ms from last word)
DETECTION John 3:6                                 2,726 ms
streaming "TO JOHN CHAPTER THREE VERSE SIXTEEN"  3,018 ms  (+254 ms)
DETECTION_CORRECTION John 3:6 -> John 3:16        3,019 ms  (+255 ms)
TRANSCRIPT_SETTLED SenseVoice text                4,370 ms
```

The streaming model is the small LibriSpeech Zipformer; it is more sensitive
to voice/accent than SenseVoice. If it becomes unreliable in a noisy room,
disable it and the Phase 9 partial path remains available.

### Paraphrase detection

`paraphrase_matcher.py` handles quotes that do not cite a reference ("The Lord
is my shepherd"). It opens the same `bible.db` the studio uses (passed through
`ZOE_BIBLE_DB`) and builds an **in-memory FTS5 index** for the selected
translation. For the KJV that is about 31k verses and takes roughly 0.3 s. The
source database is opened read-only and is never modified.

- A `RollingBuffer` keeps the last 15 words. Both `TRANSCRIPT_LIVE` partials and
  finalized segments feed it, without duplicating the in-progress segment.
- The scanner only queries after the buffer has been stable for **500 ms**.
- It tries the longest 5-7 word windows first and requires an exact FTS5 phrase
  match. Confidence is `0.86` for five words, up to `0.92` for seven.
- A direct reference found in the rolling buffer wins: the paraphrase scanner
  skips that sentence. The deterministic parser remains authoritative.
- Exact matches are deduplicated for **10 s**, with a **2 s** minimum gap
  between paraphrase detections.
- The studio sends `SET_BIBLE_CONFIG` with the selected `translationId`; the
  engine rebuilds the in-memory index when it changes.

Example event:

```json
{"type":"DETECTION","reference":"Psalms 23:1","confidence":0.89,
 "kind":"paraphrase","source":"paraphrase",
 "matched_text":"the lord is my shepherd","passed":true}
```

When the local index finds nothing, a stable buffer of at least five words with
scripture vocabulary (Lord, Jesus, shepherd, grace, …) can be sent to DeepSeek
as a paraphrase check. That call is throttled to at most once every six seconds
and skipped when the local match already succeeded.

### DeepSeek correction layer

`deepseek_extractor.py` uses the official OpenAI Python SDK with
`base_url=https://api.deepseek.com`. When a settled transcript cannot be parsed
deterministically, and a cheap scripture-vocabulary pre-filter passes, the
engine asks DeepSeek for `{book, chapter, verse}` using
`response_format={"type":"json_object"}`. The request runs on a daemon thread,
so it never blocks audio processing, and a sequence guard drops results that a
newer transcript has superseded.

The system prompt tells the model that the input is raw speech-to-text and may
contain phonetic errors, with the expected repairs (`5 Corinthians` →
`1 Corinthians`, `first grade` → `first chapter`). A deterministic transcript
pre-check also forces the `5 Corinthians` repair even if the model chooses the
wrong numbered book. `deepseek-flash` is tried first; because it is a reasoning
model, it gets a 1024-token completion budget, and the extractor retries with
`deepseek-chat` when the flash response is empty, `NONE`, or unusable. Both
models use the same JSON-object response format.

The Studio can push runtime settings over the WebSocket, so the key never has
to be baked into the binary:

```json
{"command":"SET_DEEPSEEK_CONFIG","apiKey":"sk-…","useLlmFallback":true}
{"command":"GET_DEEPSEEK_CONFIG"}
```

The engine replies with
`{"type":"DEEPSEEK_CONFIG","enabled":true,"hasKey":true,"model":"deepseek-flash"}`.

An empty `apiKey` leaves the current key unchanged (so an environment key is
not wiped on every connect); send `"clearApiKey": true` to remove it.

For a provisioned machine, the key may instead live in
`~/.zoe/deepseek.key` (mode `600`). `config.py` reads that file when
`DEEPSEEK_API_KEY` is not set, and the Tauri shell exposes it to the studio so
Settings → AI is pre-filled on first launch.


SenseVoice is CTC-only and does not expose per-word confidence. Final segments
are given a synthetic confidence of `0.95` so the existing deterministic parser
and confidence gate keep working.

## HTTP and WebSocket contract

The engine sends:

- **`POST /queue-verse`** → queue a resolved reference (the 2 s auto-trigger is armed).
- **`POST /trigger-display`** → push the queued verse live.
- **`POST /detection-event`** → every candidate, accepted or rejected.
- **`POST /transcript-update`** → live `guess` and committed `settled` text.

Zoe Studio exposes the React bridge at `ws://127.0.0.1:17891`:

| `type` | Example |
| --- | --- |
| `TRANSCRIPT` | `{"type":"TRANSCRIPT","text":"John three sixteen"}` |
| `TRANSCRIPT_LIVE` | `{"type":"TRANSCRIPT_LIVE","text":"sixteen","settled":"John three"}` |
| `AI_STATE` | `{"type":"AI_STATE","listening":true}` |
| `QUEUE_UPDATE` | `{"type":"QUEUE_UPDATE","title":"John 3:16","has_pending":true}` |
| `DETECTION` | `{"type":"DETECTION","raw":"John three sixteen","reference":"John 3:16","confidence":0.95,"passed":true,"kind":"direct","source":"sensevoice","matched_text":"John three sixteen"}` |
| `DETECTION` (paraphrase) | `{"type":"DETECTION","reference":"Psalms 23:1","confidence":0.89,"passed":true,"kind":"paraphrase","source":"paraphrase","matched_text":"the lord is my shepherd"}` |
| `DETECTION_PENDING` | `{"type":"DETECTION_PENDING","raw":"Turn to 5 Corinthians…","source":"deepseek"}` |
| `DETECTION_CANCELLED` | `{"type":"DETECTION_CANCELLED","raw":"Turn to 5 Corinthians…"}` |
| `DETECTION_CORRECTION` | `{"type":"DETECTION_CORRECTION","previous":"John 3:6","reference":"John 3:16","confidence":0.95,"passed":true,"kind":"direct","source":"streaming","matched_text":"JOHN CHAPTER THREE VERSE SIXTEEN"}` |
| `DEEPSEEK_CONFIG` | `{"type":"DEEPSEEK_CONFIG","enabled":true,"hasKey":true,"model":"deepseek-flash"}` |
| `BIBLE_CONFIG` | `{"type":"BIBLE_CONFIG","translation":"eng-kjv2006","ready":true,"verses":31102}` |
| `ERROR` | `{"type":"ERROR","error":"Unknown command"}` |

Commands from React:

```json
{ "command": "TRIGGER_DISPLAY" }
{ "command": "CLEAR_QUEUE" }
{ "command": "TOGGLE_LISTEN", "state": true }
{ "command": "SEARCH_VERSE", "reference": "John 3:16" }
{ "command": "SET_BIBLE_CONFIG", "translationId": "eng-kjv2006" }
{ "command": "SET_DEEPSEEK_CONFIG", "apiKey": "sk-…", "useLlmFallback": true }
```

## Standalone binary / Tauri sidecar

Build the engine binary:

```bash
cd zoe-engine
.venv/bin/python -m PyInstaller --noconfirm zoe-engine-bin.spec
```

The spec bundles sherpa-onnx, sounddevice and the OpenAI SDK (used by the
DeepSeek fallback). The output is `zoe-engine/dist/zoe-engine-bin` (about
55 MB). Models stay as separate resources so the onefile does not have to
extract a 228 MB model on every launch.

`zoe-ui/scripts/prepare-sensevoice.mjs` performs this build and stages:

```
zoe-ui/src-tauri/binaries/zoe-engine-<target-triple>
zoe-ui/src-tauri/sensevoice-runtime/models/sensevoice/...
zoe-ui/src-tauri/sensevoice-runtime/models/vad/silero_vad.onnx
```

At Tauri build time the models are copied to `Contents/Resources/models`. The
Rust backend sets `ZOE_ENGINE_BIN` and `ZOE_SENSEVOICE_MODEL_DIR` for the Java
backend, which launches the engine as a child process because it owns the
`START_LISTENING` / `STOP_LISTENING` stdin protocol. The Java manager stops the
engine on app exit.

### Cross-platform

`prepare-sensevoice.mjs` detects the host triple and builds with the local
virtualenv. It works on macOS x64/arm64, Windows x64 and Linux x64, subject to
PyInstaller/sherpa-onnx wheels for that platform. On Windows the sidecar name
gets `.exe`. The model files are platform-independent.

macOS requires `NSMicrophoneUsageDescription`; it is declared in
`zoe-ui/src-tauri/Info.plist`.

## Tests

```bash
# deterministic parser
python -m unittest -v test_scripture_parser

# detection telemetry / gate classification
python -m unittest -v test_detection_events

# DeepSeek fallback parsing and DETECTION wiring (no network)
python -m unittest -v test_deepseek_fallback

# audio diagnostics and VAD defaults
python -m unittest -v test_audio_diagnostics

# FTS5 paraphrase matcher, rolling buffer, and direct-priority scanner
python -m unittest -v test_paraphrase_matcher

# immediate partial direct-reference parsing
python -m unittest -v test_partial_reference

# streaming Zipformer wrapper smoke test (skipped if model is missing)
python -m unittest -v test_streaming_recognizer

# fixed 1280-sample chunking + live preview deduplication
python -m unittest -v test_streaming
```

End-to-end harness:

```bash
python test_e2e.py --text        # parser + HTTP queue/trigger, no model
python test_e2e.py --wav file.wav
python test_e2e.py --duration 60
```

`--text` sends directly to `/queue-verse`; the live engine treats chapter-only
references as paraphrase telemetry and does not auto-queue them.

## File layout

```
zoe-engine/
├── config.py                 # tunables and endpoints
├── main.py                   # VAD + SenseVoice loop, headless stdin control
├── scripture_parser.py       # deterministic parser (unchanged)
├── deepseek_extractor.py     # optional DeepSeek fallback (OpenAI SDK)
├── paraphrase_matcher.py     # in-memory FTS5 paraphrase detection
├── streaming_asr.py          # streaming Zipformer direct-reference path
├── ws_bridge.py              # WebSocket bridge for the React studio
├── zoe_client.py             # queue, trigger, detection, transcript clients
├── auto_trigger.py           # restartable 2 s quiet-period timer
├── requirements.txt
├── models/                   # downloaded ONNX models (gitignored)
├── dist/zoe-engine-bin       # PyInstaller output
├── test_scripture_parser.py
├── test_detection_events.py
├── test_deepseek_fallback.py
├── test_audio_diagnostics.py
├── test_paraphrase_matcher.py
├── test_partial_reference.py
├── test_streaming_recognizer.py
├── test_streaming.py
├── test_e2e.py
├── NOTICE.md
├── PHASE2_REPORT.md          # historical
├── PHASE3_REPORT.md          # historical
├── PHASE4_REPORT.md          # historical
└── README.md
```

## Troubleshooting

**No live transcript, but the engine is listening** — check macOS microphone
permission for the packaged app (`System Settings → Privacy & Security →
Microphone`) and confirm `audio input status` is not reporting an error.

**Transcripts look like hallucinations** — watch the `[AUDIO]` lines. A peak
below `0.05` means the microphone is muted, attenuated, or too far away; raise
the input gain or move closer. A peak above `0.3` means gain is fine, so reduce
background noise or speak closer to the mic. If quiet speech is being missed,
lower `ZOE_VAD_THRESHOLD` to `0.3`; if room noise is still transcribed, raise
`ZOE_RMS_THRESHOLD` and/or `ZOE_VAD_THRESHOLD`.

**`Missing SenseVoice model file`** — run `npm run prepare:sensevoice` from
`zoe-ui`, or set `ZOE_SENSEVOICE_MODEL_DIR` to a directory containing
`sensevoice/model.int8.onnx`, `sensevoice/tokens.txt`, and
`vad/silero_vad.onnx`.

**`Zoe Studio is not reachable`** — start the Java backend; GET on
`http://127.0.0.1:17890/queue-verse` should return 405.

**Engine crashes repeatedly** — check the Java `ZoeProcessManager` log; the
watchdog restarts up to 5 times. Launch the binary manually with `--debug-asr`
and inspect the sherpa-onnx error.
