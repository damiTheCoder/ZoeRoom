# Zoe Engine

Zoe Engine is the **speech perception layer** for Lite Room. While the operator
records, it streams 16 kHz mono signed-16-bit PCM microphone audio directly to
the **Deepgram Nova-3 streaming API** (`wss://api.deepgram.com/v1/listen`),
parses settled speech turns with **deterministic rules only**, and sends
results to the Tauri studio over a local WebSocket bridge.

**Cloud-only ASR (Phase 58).** All local ASR engines and models were removed
(Moonshine Voice, X-ASR/`sherpa-onnx`, Silero VAD, ONNX Runtime, Muse,
SenseVoice). The engine has no local speech-to-text fallback and no model
downloads. The packaged PyInstaller sidecar is ~26 MB.

**Deepgram credential.** The engine authenticates directly to Deepgram with
`Authorization: Token <DEEPGRAM_API_KEY>`, read from the process environment
or a local `.env` file (`cwd/.env`, `cwd/zoe-engine/.env`, an ancestor
`zoe-engine/.env`, or the module directory's `.env`). The key is never logged.
The Tauri shell resolves `DEEPGRAM_API_KEY` from its environment or from the
build-time masked key embedded in release builds, then passes it to the
sidecar (along with optional `ZOE_ASR_WS_URL`).

```
microphone ──16 kHz PCM16──▶ Deepgram Nova-3 streaming
                              (wss://api.deepgram.com/v1/listen)
                                        │
                                        ▼
                         deterministic scripture parser
                           + phonetic normalizer
                           + local SQLite/FTS5 Bible lookup
                                        │
                                        ▼
                       TRANSCRIPT_LIVE / TRANSCRIPT_SETTLED
                            / DETECTION / ASR_* (bridge)
                                        │
                                        ▼
                                React studio UI
```

## Current scope

- English scripture references (the parser is English-first).
- Deepgram Nova-3 is the only ASR engine.
- Interim `Results` messages drive the gray live transcript
  (`TRANSCRIPT_LIVE`); final `Results` become settled transcript lines
  (`TRANSCRIPT_SETTLED`) and drive parsing, queuing and telemetry.
- Chapter-only references (`Psalm 23`) are shown as **Paraphrase Match** but
  are not auto-queued.
- Comma lists (`John 3:16,17`) are rejected because multi-reference selection is
  not implemented.
- The engine starts idle. The studio sends `START_RECORDING` /
  `STOP_RECORDING` over the WebSocket bridge (`START_LISTENING` /
  `STOP_LISTENING` remain aliases). Starting recording opens the Deepgram
  stream immediately.
- The engine binary never needs Python at runtime; Python is only needed to
  build the binary.

## Deepgram cloud transcription

`deepgram_asr.py` streams microphone audio directly to Deepgram Nova-3
(`wss://api.deepgram.com/v1/listen`, overridable with `ZOE_ASR_WS_URL`).

- Authentication: `Authorization: Token <DEEPGRAM_API_KEY>`. The key is read
  from the process environment or a local `.env` file and is never logged.
- Audio: 16 kHz, mono, signed 16-bit little-endian PCM, captured in 40 ms
  blocks (640 samples) via `sounddevice` and sent as binary WebSocket frames.
- Query parameters: `model=nova-3`, `language=en`,
  `interim_results=true`, `endpointing=300`, `smart_format=true`,
  `encoding=linear16`, `sample_rate=16000`, `channels=1`, and a repeated
  `keyterm` parameter for each of the 66 Bible books plus singular `Psalm`.
- Responses: `Results` with `is_final: false` update the gray live preview
  (`TRANSCRIPT_LIVE`); `is_final: true` emits a settled line
  (`TRANSCRIPT_SETTLED`); `speech_final: true` marks the end of an utterance
  and clears any remaining preview. `Error` events map to user-facing messages
  (auth, credit, permissions, rate limits, invalid session).
- Keepalive: `{"type":"KeepAlive"}` is sent every 4 seconds while the audio
  queue is empty so Deepgram does not time out an idle stream.
- Noise filtering: settled turns shorter than 3 words are ignored before the
  parser with a debug log; known trailing artifacts (`Mm.`, `1st.`,
  `Lord Jesus.`, `Verse first.`, speaker/sound tags) are stripped. If a
  settled segment starts with a valid reference followed by short trailing
  noise, the reference is parsed and the rest discarded.
- Lifecycle: start/stop is serialized so rapid Stop → Record cycles never
  overlap sockets. Stop sends `{"type":"CloseStream"}`, waits up to 5 seconds
  for Deepgram to close, then force-closes the transport. Unexpected closes
  reconnect with bounded backoff; auth failures (`401`/`403`, close `1008`)
  stop the stream with a user-facing error instead of retrying.
- Up to ~18 seconds of captured audio is buffered across reconnects; longer
  backlogs drop the oldest audio so streaming stays near real time.

Configuration:

| Variable | Default | Meaning |
| --- | --- | --- |
| `DEEPGRAM_API_KEY` | empty | Deepgram API key (`Token` auth); required to record |
| `ZOE_ASR_WS_URL` | `wss://api.deepgram.com/v1/listen` | WebSocket endpoint override |
| `ZOE_ASR_LANGUAGE` | `en` | Language hint (first value, default `en`) |
| `ZOE_WS_PORT` | `17893` | Local WebSocket bridge port |

## Run

### Headless (what Lite Room uses)

```bash
python main.py --headless
```

The process opens the WebSocket bridge on `127.0.0.1:17893` and waits for
`START_RECORDING` / `STOP_RECORDING` / `PING` on stdin or the bridge. The
microphone is opened lazily on the first start. The studio also sends
`SET_BIBLE_CONFIG`, `GET_BIBLE_CONFIG` and the test hook
`SIMULATE_TRANSCRIPT`.

### Options

```bash
python main.py --headless --verbose   # debug logging
python main.py --list-devices         # list audio devices
python main.py --headless --device N  # select an input device
```

## Configuration (`config.py`)

| Setting | Default | Meaning |
| --- | --- | --- |
| `ZOE_BASE_URL` | `http://127.0.0.1:17890` | Legacy studio base URL |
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

### Paraphrase detection

`paraphrase_matcher.py` handles quotes that do not cite a reference ("The Lord
is my shepherd"). It opens the same `bible.db` the studio uses (passed through
`ZOE_BIBLE_DB`) read-only and builds an in-memory FTS5 table for the selected
translation:

```sql
CREATE VIRTUAL TABLE verses_fts USING fts5(
  text,
  translation UNINDEXED,
  book UNINDEXED,
  chapter UNINDEXED,
  verse UNINDEXED
);
```

- A `RollingBuffer` keeps the last 15 words. Both `TRANSCRIPT_LIVE` partials and
  finalized segments feed it, without duplicating the in-progress segment.
- The scanner only queries after the buffer has been stable for **0.2 s**.
- It tries the longest 5–7 word windows first and requires an FTS5 phrase
  match. Confidence is `0.86` for five words, up to `0.92` for seven.
- A direct reference found in the rolling buffer wins: the paraphrase scanner
  skips that sentence. The deterministic parser remains authoritative.
- Exact matches are deduplicated for **10 s**, with a **2 s** minimum gap
  between paraphrase detections.
- The studio sends `SET_BIBLE_CONFIG` with the selected `translationId`; the
  engine rebuilds the in-memory index when it changes.
- While the index is built, the engine keeps a `(book, chapter, verse)` text
  map. Every `DETECTION` includes the full verse text, so the React studio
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

`phonetic_parser.py` is a small, word-bounded dictionary applied to every live
partial and settled transcript before it reaches the parser (`5 Corinthians`
→ `2 Corinthians`, `first cor` → `1 Corinthians`, `cha`/`ch` → `chapter`,
`vers`/`vrs` → `verse`). Replacements are case-aware; ordinary words such as
“which” and “Christ” are untouched.

Deepgram results do not expose calibrated per-word confidence in the engine's
deterministic pipeline; settled turns use synthetic `0.97` so the parser and
confidence gate keep working.

## HTTP and WebSocket contract

When `ZOE_HTTP_DISABLED` is unset (legacy backend), the engine can still post
`/queue-verse`, `/trigger-display`, `/detection-event` and
`/transcript-update`. The Tauri app uses the local bridge at
`ws://127.0.0.1:17893` and disables legacy HTTP with `ZOE_HTTP_DISABLED=1`.

Engine → studio messages:

| `type` | Payload |
| --- | --- |
| `TRANSCRIPT_LIVE` | `{"type":"TRANSCRIPT_LIVE","text":"Turn with me to Genesis"}` — cumulative; replaces the gray line, empty clears it |
| `TRANSCRIPT_SETTLED` | `{"type":"TRANSCRIPT_SETTLED","text":"Turn with me to Genesis chapter one verse eight."}` |
| `DETECTION` | parsed reference, confidence, `kind`, `source` (`deepgram` or `paraphrase`), `matched_text`, full verse `text` and `translation` |
| `DETECTION_CORRECTION` | replaces an earlier tentative reference (streaming → settled) |
| `ASR_STATUS` | connection status or reconnecting message |
| `ASR_ERROR` | `{"type":"ASR_ERROR","message":"Deepgram rejected the transcription credential. Check DEEPGRAM_API_KEY and try again."}` |
| `RECORDING_STARTED` | the Deepgram stream and microphone are active |
| `AI_STATE` | `{"listening":true}` while streaming |
| `BIBLE_CONFIG` | `{"translation":"eng-kjv2006","ready":true,"verses":31102}` |

Commands from the studio:

```json
{ "command": "START_RECORDING" }
{ "command": "STOP_RECORDING" }
{ "command": "SET_BIBLE_CONFIG", "translationId": "eng-kjv2006" }
{ "command": "GET_BIBLE_CONFIG" }
{ "command": "SIMULATE_TRANSCRIPT", "text": "Genesis chapter one verse eight" }
{ "command": "PING" }
```

`START_LISTENING` / `STOP_LISTENING` remain accepted as aliases. Queue/display
control (`TRIGGER_DISPLAY`, `CLEAR_QUEUE`, manual search) is handled in the
Tauri process, not by the Python bridge.

## Standalone binary / Tauri sidecar

Build the engine binary:

```bash
cd zoe-engine
.venv/bin/python -m PyInstaller --noconfirm zoe-engine-bin.spec
```

The spec bundles sounddevice/PortAudio, websockets, requests, certifi and
numpy. No model assets are downloaded or embedded. The output is
`zoe-engine/dist/zoe-engine-bin` (~26 MB on macOS x86_64).

Copy the binary to the Tauri sidecar name for the host triple:

```
zoe-studio-lite/src-tauri/binaries/zoe-engine-bin-<target-triple>
```

The Rust backend launches it with `--headless --quiet`, sets `ZOE_WS_PORT`,
passes `DEEPGRAM_API_KEY` (resolved from its environment or the build-time
embedded key) and optional `ZOE_ASR_WS_URL` to the engine, and stops it on app
exit. On Windows the sidecar name gets `.exe`. macOS requires
`NSMicrophoneUsageDescription`, declared in
`zoe-studio-lite/src-tauri/Info.plist`.

## Tests

```bash
cd zoe-engine
.venv/bin/python -m pytest -q
```

The suite covers the deterministic parser (`test_scripture_parser.py`),
detection events (`test_detection_events.py`), phonetic normalization
(`test_phonetic_parser.py`), local retrieval (`test_local_retrieval.py`),
paraphrase matching (`test_paraphrase_matcher.py`), partial references
(`test_partial_reference.py`) and the Deepgram streaming client
(`test_deepgram_stream.py`). The Deepgram tests cover the URL query parameters
and 66+ keyterms, `Authorization: Token` header, interim/final/speech_final
mapping, KeepAlive frames, binary PCM16 streaming, `CloseStream` and
force-close timeout, error mapping, short-turn and trailing-noise filtering,
serialized start/stop lifecycle, rapid Stop → Record cycles, and automatic
reconnection against a loopback WebSocket server.

## File layout

```
zoe-engine/
├── config.py                 # tunables and endpoints
├── main.py                   # engine state, parser pipeline, headless control
├── deepgram_asr.py          # Deepgram Nova-3 realtime WebSocket client
├── scripture_parser.py       # deterministic parser
├── phonetic_parser.py        # word-bounded ASR reference normalization
├── paraphrase_matcher.py     # in-memory FTS5 paraphrase + verse text
├── ws_bridge.py              # WebSocket bridge for the React studio
├── zoe_client.py             # queue, trigger, detection, transcript clients
├── auto_trigger.py           # restartable 2 s quiet-period timer
├── requirements.txt
├── zoe-engine-bin.spec       # PyInstaller build
├── dist/zoe-engine-bin       # PyInstaller output (gitignored)
├── test_scripture_parser.py
├── test_detection_events.py
├── test_phonetic_parser.py
├── test_local_retrieval.py
├── test_paraphrase_matcher.py
├── test_partial_reference.py
├── test_deepgram_stream.py
├── NOTICE.md
├── PHASE2_REPORT.md          # historical
├── PHASE3_REPORT.md          # historical
├── PHASE4_REPORT.md          # historical
└── README.md
```

## Troubleshooting

**No live transcript, but the engine is listening** — check macOS microphone
permission for the packaged app (`System Settings → Privacy & Security →
Microphone`) and confirm the selected input device (`--device N`). The Live
Transcript footer should say `DEEPGRAM NOVA-3 · ENGLISH · 16 KHZ`; if it says
"Engine offline", the local WebSocket bridge is down.

**Deepgram rejects the credential** — confirm the build was given
`DEEPGRAM_API_KEY` (release builds embed the GitHub Actions secret; local runs
can use the app's environment or `zoe-engine/.env`) and restart the app. A
`401`/`403` upgrade or a `1008` close stops the stream instead of retrying.

**The stream reconnects repeatedly** — unexpected closes reconnect with
bounded backoff. Check the engine log for the close reason; persistent errors
mean Deepgram is rate-limited or unreachable. Deepgram TLS uses the CA store
bundled by `certifi`.

**Zoe Studio is not reachable** — the Tauri app starts the sidecar and its
WebSocket bridge on `127.0.0.1:17893`; legacy HTTP endpoints on
`127.0.0.1:17890` are disabled by `ZOE_HTTP_DISABLED=1`.

**Engine crashes repeatedly** — launch the binary manually with
`--headless --verbose` and inspect the traceback; the Tauri supervisor restarts
the sidecar a limited number of times. Engine output is also written to
`<app_config_dir>/logs/zoe-engine.log`.
