# Zoe Engine

> **Phase 34 update — instant latency and strict cost protection.** The engine
> keeps a 10-second local audio ring but uploads only confirmed speech. A
> 500 ms speech confirmation rejects coughs and chair squeaks; confirmed turns
> include 1.5 s of pre-speech context. A 150 ms pause closes the turn, sends
> `endStream`, and returns to local silence. A raw TCP socket to Muse is
> pre-connected during silence so the WebSocket upgrade starts immediately when
> speech is confirmed, without opening a session or sending audio early.
> Cumulative partials still appear while speaking, and each `speechComplete`
> turn is parsed locally. Set the Muse API key in Zoe Studio Settings (or
> provide `META_MODEL_API_KEY` / `MODEL_API_KEY`). Scripture parsing, detection
> and verse text remain local.

Zoe Engine is the **local speech perception layer** for Zoe Studio. While the
operator records, a local VAD gate finds speech turns, those turns stream to
**Meta Muse Voice Transcribe** over a realtime WebSocket, and settled text is
parsed with **deterministic rules only** before results reach Zoe Studio over
the local WebSocket bridge.

The Python engine is compiled with **PyInstaller** into a standalone
`zoe-engine-bin` sidecar. End users do **not** need Python or a terminal, and
the only cloud dependency is the Muse speech-to-text hop.

```
microphone ──16 kHz PCM16──▶ local Silero VAD gate
                                  │              │
                     silence stays local       speech turn
                                  │              ▼
                                  │      Muse realtime session
                                  │      (connect → stream → endStream)
                                  │              │
                                  │       partials / speechComplete
                                  │              ▼
                                  └──────▶ deterministic scripture parser
                                                 │
                                        local SQLite verse lookup
                                                 │
                                                 ▼
                              TRANSCRIPT_LIVE / TRANSCRIPT_SETTLED / DETECTION
                                                 │
                                                 ▼
                                          React studio UI
```

## Current scope

- English scripture references (the parser is English-first).
- Local Silero VAD (`local_vad.py`) gates every microphone chunk before upload.
- 10-second local audio ring, 500 ms speech confirmation, 150 ms pause cutoff.
- One Muse realtime session per confirmed speech turn through `muse_asr.py`.
- A pre-connected TCP socket is reused for the next Muse upgrade.
- Cumulative Muse partials drive the gray live transcript (`TRANSCRIPT_LIVE`);
  each settled `speechComplete` turn drives parsing, queuing and telemetry.
- Chapter-only references (`Psalm 23`) are shown as **Paraphrase Match** but are
  not auto-queued.
- Comma lists (`John 3:16,17`) are rejected because multi-reference selection is
  not implemented.
- The engine starts idle. The studio sends `START_RECORDING` /
  `STOP_RECORDING` over the WebSocket bridge (`START_LISTENING` /
  `STOP_LISTENING` remain aliases).
- The engine binary never needs Python at runtime; Python is only needed to
  build the binary.

## Muse Voice Transcribe (realtime)

`START_RECORDING` opens the microphone but **not** a Muse session. Each speech
turn detected by the local VAD opens a short session, streams that turn's raw
signed 16-bit little-endian mono PCM at 16 kHz (32,000 bytes per second), and
sends `{"type": "endStream"}` on the pause. Muse has no client-side turn
commit, and the server closes streams that stop sending audio, so a session per
turn is how silence stays off the cloud. The 150 ms pause that closes the VAD
gate is sent before `endStream` so Muse can endpoint the turn.

The first JSON text frame is the handshake; the `Authorization` header is not
read by this endpoint:

```json
{
  "authorization": { "accessToken": "Bearer <API_KEY>" },
  "audioEncoding": "PCM_16KHZ",
  "model": "muse-voice-transcribe-1.0",
  "mode": "ENDPOINTING",
  "partialMode": "CUMULATIVE",
  "keywords": ["Genesis", "Exodus", "..."],
  "languageBias": ["English"]
}
```

`keywords` carries all 66 Bible book names (plus bare names such as
`Corinthians` and `Thessalonians`) to bias recognition toward scripture.

`transcript` events are cumulative: each one replaces the gray interim line in
the studio. `speechComplete` settles a turn; that text runs through the
deterministic parser / phonetic normalizer, and matching references become
`DETECTION` messages whose verse text comes from the local SQLite Bible.

`STOP_RECORDING` closes the microphone, flushes the in-flight turn, and waits
for the server to close with `1000`. A single turn is rotated proactively at
about 55 minutes and after a `1011` "Max session duration reached" close;
unexpected closes retry with backoff (`1008` and `1013` surface a clear operator
message). Because the VAD splits normal speech at pauses, this limit is rarely
reached.

Configuration:

| Variable | Default | Meaning |
| --- | --- | --- |
| `META_MODEL_API_KEY` / `MODEL_API_KEY` | empty | Fallback key when the UI has not sent one. |
| `ZOE_MUSE_WS_URL` | `wss://api.meta.ai/v1/asr/realtime` | Endpoint override. |
| `ZOE_MUSE_MODEL` | `muse-voice-transcribe-1.0` | Model id. |
| `ZOE_MUSE_MODE` | `ENDPOINTING` | `ENDPOINTING`, `PUSH_TO_TALK` or `DIARIZATION`. |
| `ZOE_MUSE_LANGUAGE` | `English` | Language bias; set empty to let Muse detect it. |
| `ZOE_MUSE_SESSION_SECONDS` | `3300` | Proactive rotation threshold (60 minute cap minus margin). |

The studio sends `SET_ASR_KEY` over the local WebSocket when the key changes;
recording refuses to start without a key.

## Local VAD gate (cost control)

`local_vad.py` runs `models/silero_vad.onnx` on the CPU through
`onnxruntime`. Microphone audio arrives in 50 ms chunks, is split into
512-sample Silero frames, and is scored against a `0.5` threshold.

- **10-second ring** — the engine keeps the last 10 seconds locally for context
  and diagnostics. It is never uploaded while idle.
- **Confirmation** — speech must last 500 ms before Muse opens. A cough or chair
  squeak is discarded and counted as an ignored burst.
- **Context** — a confirmed turn uploads 1.5 seconds of audio from before onset,
  plus the confirmation speech, so the first syllable is not clipped.
- **Pause** — 150 ms of silence closes the gate on 50 ms chunks. Those trailing
  chunks are sent so Muse can endpoint, then `endStream` finalizes the session.
- **Idle** — no Muse session and no uploaded audio. The microphone and VAD keep
  running locally, so the next word opens a new session immediately.
- **Pre-warm** — during silence a raw TCP socket to `api.meta.ai:443` is kept
  ready. At confirmation it is handed to the WebSocket client, which performs
  TLS and the HTTP upgrade over it. No session or audio frame is sent early.
- **Cost** — Muse bills processed audio seconds, so only speech plus about
  1.5 s of context and 0.15 s of trailing pause per turn is billed.
- **Verification** — the engine logs a counter at the end of every recording:
  `Local VAD summary: 12 speech turns, 2 noise bursts ignored, sent 48.3s of
  speech, skipped 351.7s of silence (88% saved)`.

| Variable | Default | Meaning |
| --- | --- | --- |
| `ZOE_VAD_MODEL` | bundled `models/silero_vad.onnx` | Override the model path. |
| `ZOE_VAD_THRESHOLD` | `0.5` | Speech probability that starts confirmation. |
| `ZOE_VAD_CONFIRM_MS` | `500` | Continuous speech required to open Muse. |
| `ZOE_VAD_SILENCE_MS` | `150` | Silence needed to close a turn. |
| `ZOE_VAD_PREROLL_MS` | `1500` | Context audio sent before speech onset. |
| `ZOE_VAD_ENERGY_RMS` | `0.01` | RMS threshold for the fallback detector. |
| `ZOE_MUSE_PREWARM` | `1` | Pre-connect a TCP socket during silence. |
| `ZOE_MUSE_PREWARM_SECONDS` | `10` | How long a pre-warmed socket stays fresh. |

If the model or `onnxruntime` cannot load, the gate logs a warning and falls
back to an RMS energy detector; recording continues, but speech detection is
less accurate. The model is ~2 MB and ships in the sidecar.

## Requirements (development/build)

- Python **3.12**
- The `zoe-engine/.venv` virtualenv
- A microphone and macOS microphone permission for live testing
- Node/Rust stack from `zoe-studio-lite` for the Tauri app

## Install

```bash
cd zoe-engine

python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
```

The runtime uses `websockets` (Muse realtime client and the local studio
control bridge), `sounddevice` (16 kHz PCM capture), `onnxruntime` + `numpy`
(local Silero VAD) and `requests` (local studio HTTP endpoints). `pyinstaller`
builds the sidecar; `pytest` runs the tests.

## Models

The sidecar bundles `models/silero_vad.onnx` (~2 MB) for the local VAD gate.
Speech-to-text runs in Meta Muse Voice Transcribe, so no SenseVoice/Zipformer
ASR models are required; the bundled SQLite Bible is the only other runtime
data asset.

## Run

### Headless (what Zoe Studio uses)

```bash
python main.py --headless
```

The process prints `ZOE_EVENT: READY` and then waits for `START_RECORDING` /
`STOP_RECORDING` / `PING` on stdin, or the same commands over the WebSocket
bridge (`ZOE_WS_PORT`, default `17893`). The studio also sends `SET_ASR_KEY`,
`SET_BIBLE_CONFIG` and `SIMULATE_TRANSCRIPT`.

### Microphone

```bash
python main.py --headless --verbose   # debug logging
python main.py --list-devices         # list audio devices
```

Without `--headless` the engine explains that local ASR has been removed.
`--device N` selects a specific input device. Recording only starts after the
studio (or a manual WebSocket/stdio command) sends `START_RECORDING`.

## Configuration (`config.py`)

| Setting | Default | Meaning |
| --- | --- | --- |
| `ZOE_BASE_URL` | `http://127.0.0.1:17890` | Legacy Zoe Studio base URL |
| `ZOE_QUEUE_ENDPOINT` | `<base>/queue-verse` | Queue a resolved reference |
| `ZOE_TRIGGER_ENDPOINT` | `<base>/trigger-display` | Push the queued reference live |
| `ZOE_DETECTION_ENDPOINT` | `<base>/detection-event` | Report every detection candidate |
| `ZOE_TRANSCRIPT_ENDPOINT` | `<base>/transcript-update` | Stream live preview text |
| `ZOE_HTTP_DISABLED` | unset | Skip legacy HTTP telemetry (Tauri sets `1`) |
| `AUTO_TRIGGER_DELAY_SECONDS` | `2.0` | Quiet period before auto-display |
| `CONFIDENCE_THRESHOLD` | `0.9` | Clean-word log target |
| `MIN_REFERENCE_CONFIDENCE` | `0.85` | Hard parser gate |
| `DEDUP_WINDOW_SECONDS` | `30` | Duplicate suppression window |
| `TAIL_WORDS` | `24` | Recent words considered for a reference |
| `ZOE_BIBLE_DB` | app's `bible.db` | SQLite library used for paraphrase FTS |
| `ZOE_BIBLE_TRANSLATION` | `eng-kjv2006` | Initial paraphrase translation |
| `ZOE_PARAPHRASE_MIN_WORDS` | `5` | Shortest quote phrase checked |
| `ZOE_PARAPHRASE_MAX_WORDS` | `7` | Longest quote phrase checked |
| `ZOE_PARAPHRASE_STABILITY` | `0.2` | Seconds the buffer must stay unchanged |
| `ZOE_PARAPHRASE_DEDUP` | `10.0` | Suppress the same quote for N seconds |
| `ZOE_PARAPHRASE_INTERVAL` | `2.0` | Minimum time between paraphrase detections |

The Muse handshake and rotation variables (`ZOE_MUSE_*`, `META_MODEL_API_KEY`)
are listed in the realtime section above. `config.py` still defines the
historical SenseVoice/VAD constants as inert values so external scripts that
import the module do not break; the Muse engine never reads them.

### Paraphrase detection

`paraphrase_matcher.py` handles quotes that do not cite a reference ("The Lord
is my shepherd"). It opens the same `bible.db` the studio uses (passed through
`ZOE_BIBLE_DB`) and builds an in-memory FTS5 table for the selected translation:

```sql
CREATE VIRTUAL TABLE verses_fts USING fts5(
  text,
  translation UNINDEXED,
  book UNINDEXED,
  chapter UNINDEXED,
  verse UNINDEXED
);
```

For the KJV that is about 31k verses and takes roughly 1.2 s at startup. The
source database is opened read-only and is never modified; the FTS table is
rebuilt when the studio changes translation. Queries use the requested shape:

```sql
SELECT book, chapter, verse, text FROM verses_fts
WHERE verses_fts MATCH ? AND translation = ?
ORDER BY rank LIMIT 1;
```

Measured query latency on this host is **2–8 ms** for a five-to-seven word
phrase, so a paraphrase detection is ready well under the 50 ms target.

- A `RollingBuffer` keeps the last 15 words. Both `TRANSCRIPT_LIVE` partials and
  finalized segments feed it, without duplicating the in-progress segment.
- The scanner only queries after the buffer has been stable for **0.2 s**.
- It tries the longest 5-7 word windows first and requires an exact FTS5 phrase
  match. Confidence is `0.86` for five words, up to `0.92` for seven.
- A direct reference found in the rolling buffer wins: the paraphrase scanner
  skips that sentence. The deterministic parser remains authoritative.
- Exact matches are deduplicated for **10 s**, with a **2 s** minimum gap
  between paraphrase detections.
- The studio sends `SET_BIBLE_CONFIG` with the selected `translationId`; the
  engine rebuilds the in-memory index when it changes.
- While the index is built, the engine also keeps a `(book, chapter, verse)`
  text map. Every `DETECTION` includes the full verse text, so the React studio
  renders the card without a second SQLite query.

Example event:

```json
{"type":"DETECTION","reference":"John 3:16","book":"John","chapter":3,
 "verse":16,"translation":"eng-kjv2006","confidence":0.92,
 "kind":"paraphrase","source":"paraphrase",
 "text":"For God so loved the world, that he gave his only begotten Son, …",
 "matched_text":"god so loved the world that he","passed":true}
```

### Phonetic reference normalization

`phonetic_parser.py` is a small, word-bounded dictionary applied to every
live partial and settled transcript before it reaches the parser:

| Spoken / ASR text | Normalized |
| --- | --- |
| `5 Corinthians` | `2 Corinthians` |
| `first cor` / `1st cor` | `1 Corinthians` |
| `second cor` / `2nd cor` | `2 Corinthians` |
| `cha` / `ch` | `chapter` |
| `vers` / `vrs` | `verse` |

The replacements are case-aware, so uppercase streaming text stays uppercase.
Ordinary words such as “which” and “Christ” are untouched. The deterministic
parser still owns book/chapter/verse validation; the normalizer only repairs
the words ASR commonly clips.


Muse does not expose per-word confidence. Settled turns are given a synthetic
confidence of `0.97` so the deterministic parser and confidence gate keep
working.

## HTTP and WebSocket contract

When `ZOE_HTTP_DISABLED` is unset (legacy backend), the engine still posts:

- **`POST /queue-verse`** → queue a resolved reference (the 2 s auto-trigger is armed).
- **`POST /trigger-display`** → push the queued verse live.
- **`POST /detection-event`** → every candidate, accepted or rejected.
- **`POST /transcript-update`** → live `guess` and committed `settled` text.

The Tauri app uses the local bridge at `ws://127.0.0.1:17893` instead.
Engine → studio messages:

| `type` | Payload |
| --- | --- |
| `TRANSCRIPT_LIVE` | `{"type":"TRANSCRIPT_LIVE","text":"Turn with me to Genesis"}` — cumulative; replaces the gray line, empty clears it |
| `TRANSCRIPT_SETTLED` | `{"type":"TRANSCRIPT_SETTLED","text":"Turn with me to Genesis chapter one verse eight."}` |
| `DETECTION` | parsed reference, confidence, `kind`, `source`, `matched_text`, full verse `text` and `translation` |
| `DETECTION_CORRECTION` | replaces an earlier tentative reference (streaming → settled) |
| `ASR_STATUS` | `{"type":"ASR_STATUS","message":"Muse connection lost. Reconnecting…"}` |
| `ASR_ERROR` | `{"type":"ASR_ERROR","message":"Muse rejected the API key. Add a valid key in Settings."}` |
| `RECORDING_STARTED` | the Muse stream and microphone are active |
| `ASR_KEY_STATE` | `{"configured":true}` after `SET_ASR_KEY` |
| `AI_STATE` | `{"listening":true}` while streaming |
| `BIBLE_CONFIG` | `{"translation":"eng-kjv2006","ready":true,"verses":31102}` |
| `SESSION_SUMMARY` | rolling transcript summary text |

Commands from the studio:

```json
{ "command": "START_RECORDING" }
{ "command": "STOP_RECORDING" }
{ "command": "SET_ASR_KEY", "apiKey": "..." }
{ "command": "SET_BIBLE_CONFIG", "translationId": "eng-kjv2006" }
{ "command": "SIMULATE_TRANSCRIPT", "text": "Genesis chapter one verse eight" }
{ "command": "PING" }
```

`START_LISTENING` / `STOP_LISTENING` remain accepted as aliases. The Tauri
process owns queue/display control (`TRIGGER_DISPLAY`, `CLEAR_QUEUE`,
manual search), so those commands are handled on the Rust side, not by the
Python bridge.

## Standalone binary / Tauri sidecar

Build the engine binary:

```bash
cd zoe-engine
.venv/bin/python -m PyInstaller --noconfirm zoe-engine-bin.spec
```

The spec bundles sounddevice, websockets, onnxruntime, the Silero VAD model,
requests and the local WebSocket server. The output is
`zoe-engine/dist/zoe-engine-bin` (about 49 MB with onnxruntime). No ASR model
files are bundled; Muse performs the speech-to-text hop in the cloud.

Copy the binary to the Tauri sidecar name for the host triple:

```
zoe-studio-lite/src-tauri/binaries/zoe-engine-bin-<target-triple>
```

The Rust backend launches it with `--headless --quiet`, sets `ZOE_WS_PORT`, and
stops the engine on app exit. On Windows the sidecar name gets `.exe`. macOS
requires `NSMicrophoneUsageDescription`, declared in
`zoe-studio-lite/src-tauri/Info.plist`.

## Tests

```bash
cd zoe-engine
source .venv/bin/activate
python -m pytest -q \
  test_scripture_parser.py \
  test_detection_events.py \
  test_phonetic_parser.py \
  test_local_retrieval.py \
  test_paraphrase_matcher.py \
  test_partial_reference.py \
  test_muse_stream.py \
  test_vad_gate.py
```

`test_muse_stream.py` covers the handshake and Bible keywords, cumulative
partials, settled turns, close-code classification and automatic reconnection
against a loopback WebSocket server. `test_vad_gate.py` verifies that silence
opens no session, rejects short noise bursts, and uploads only confirmed
speech plus 1.5 s of context and the closing pause.
`fake_muse_ws.py` is a manual stand-in for browser/UI verification without a
cloud key.

## File layout

```
zoe-engine/
├── config.py                 # tunables and endpoints
├── main.py                   # engine state, parser pipeline, headless control
├── muse_asr.py               # Muse per-turn realtime WebSocket client
├── local_vad.py              # Silero VAD gate (speech-only upload)
├── models/silero_vad.onnx    # ~2 MB local VAD model
├── scripture_parser.py       # deterministic parser
├── phonetic_parser.py        # word-bounded ASR reference normalization
├── paraphrase_matcher.py     # in-memory FTS5 paraphrase + verse text
├── ws_bridge.py              # WebSocket bridge for the React studio
├── zoe_client.py             # queue, trigger, detection, transcript clients
├── auto_trigger.py           # restartable 2 s quiet-period timer
├── requirements.txt
├── zoe-engine-bin.spec       # PyInstaller build
├── fake_muse_ws.py           # loopback Muse stand-in for local verification
├── dist/zoe-engine-bin       # PyInstaller output
├── test_scripture_parser.py
├── test_detection_events.py
├── test_phonetic_parser.py
├── test_local_retrieval.py
├── test_paraphrase_matcher.py
├── test_partial_reference.py
├── test_muse_stream.py
├── test_vad_gate.py
├── NOTICE.md
├── PHASE2_REPORT.md          # historical
├── PHASE3_REPORT.md          # historical
├── PHASE4_REPORT.md          # historical
└── README.md
```

## Troubleshooting

**No live transcript, but the engine is listening** — check macOS microphone
permission for the packaged app (`System Settings → Privacy & Security →
Microphone`). The Live Transcript footer should say "Muse live transcription";
if it says "Engine offline", the local WebSocket bridge is down.

**Muse rejects the API key** — add a valid Meta Model API key in Zoe Studio
Settings. A `1008` close or an `error` event mentioning authentication stops
the stream instead of retrying.

**The stream reconnects repeatedly** — Muse allows one realtime session for 60
minutes. The engine rotates at a turn boundary near 55 minutes and reconnects
with backoff after unexpected closes. Check the engine log for the close reason;
persistent `1013` means rate limiting.

**No audio reaches Muse** — confirm the microphone is not muted, the correct
input device is selected (`--device N`), and the macOS input level is audible.

**Zoe Studio is not reachable** — the Tauri app starts the sidecar and its
WebSocket bridge on `127.0.0.1:17893`; the legacy HTTP endpoints on
`127.0.0.1:17890` are disabled by `ZOE_HTTP_DISABLED=1`.

**Engine crashes repeatedly** — launch the binary manually with
`--headless --verbose` and inspect the traceback; the Tauri supervisor restarts
the sidecar a limited number of times.
