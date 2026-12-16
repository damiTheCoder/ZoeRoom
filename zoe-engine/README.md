# Zoe Engine

> **Soniox real-time transcription (`stt-rt-v6`).** Record opens one Soniox
> realtime session and streams 16 kHz PCM continuously in 100 ms binary frames
> until Stop. Endpoint detection segments the speech; provisional tokens show
> the live transcript immediately and are parsed for scripture references as
> they arrive, so a detection can fire before the turn settles. The local
> parser, phonetic normalizer and SQLite Bible still resolve every reference.
>
> **Credentials stay server-side.** The packaged app never receives the
> provider key. It sends a short-lived HMAC session token to the Vercel relay
> (`/api/soniox-proxy`), which verifies the token, rate limits the session and
> opens Soniox with `SONIOX_API_KEY` in the `Authorization` header. A relay
> function lives at most five minutes, so the engine rotates at an endpoint
> around 4:40 and reconnects automatically after any close.
>
> **Production TLS and supervision.** The Soniox WebSocket builds its TLS
> context from the bundled **certifi** CA store instead of the frozen
> interpreter's default trust paths. The desktop app restarts this sidecar if
> it ever exits and writes its output to
> `<app_config_dir>/logs/zoe-engine.log`. Microphone streams are closed on the
> streaming worker to avoid a PortAudio callback race during Stop.

Zoe Engine is the **local speech perception layer** for Zoe Studio. While the
operator records, it streams microphone audio to **Soniox** over a realtime
WebSocket, parses settled speech turns with **deterministic rules only**, and
sends the results to Zoe Studio over the local WebSocket bridge.

The Python engine is compiled with **PyInstaller** into a standalone
`zoe-engine-bin` sidecar. End users do **not** need Python or a terminal, and
the only cloud dependency is the speech-to-text hop.

```
microphone ──16 kHz PCM16──▶ Soniox realtime WebSocket ──partials/turns──▶ engine
                                                                           │
                                                                           ▼
                                                          deterministic scripture parser
                                                                           │
                                                         local SQLite verse lookup
                                                                           │
                                                                           ▼
                                               TRANSCRIPT_LIVE / TRANSCRIPT_SETTLED
                                                        / DETECTION (bridge)
                                                                           │
                                                                           ▼
                                                                React studio UI
```

## Current scope

- English scripture references (the parser is English-first).
- Soniox `stt-rt-v6` streaming through `soniox_asr.py`.
- Cumulative partials drive the gray live transcript (`TRANSCRIPT_LIVE`); each
  settled turn drives parsing, queuing and telemetry.
- Chapter-only references (`Psalm 23`) are shown as **Paraphrase Match** but are
  not auto-queued.
- Comma lists (`John 3:16,17`) are rejected because multi-reference selection is
  not implemented.
- The engine starts idle. The studio sends `START_RECORDING` /
  `STOP_RECORDING` over the WebSocket bridge (`START_LISTENING` /
  `STOP_LISTENING` remain aliases).
- The engine binary never needs Python at runtime; Python is only needed to
  build the binary.

## Soniox real-time transcription

The engine opens the relay (or Soniox directly in development) on
`START_RECORDING` and streams signed 16-bit little-endian mono PCM at 16 kHz as
binary WebSocket frames in 100 ms blocks.

The credential is a bearer token in the WebSocket upgrade request. Through the
relay it is a short-lived HMAC token; the relay replaces it with
`SONIOX_API_KEY` in the `Authorization` header. Soniox `stt-rt-v6` requires the
key in the header, never in the JSON body.

Immediately after connecting the engine sends this JSON text frame:

```json
{
  "model": "stt-rt-v6",
  "audio_format": "pcm_s16le",
  "sample_rate": 16000,
  "num_channels": 1,
  "language_hints": ["en"],
  "enable_endpoint_detection": true
}
```

Soniox replies with JSON text messages carrying `tokens`. Each token has `text`
and `is_final`. Final tokens are sent once and accumulate for the current
segment; non-final tokens are the complete current provisional tail and replace
the previous provisional set on every response. Their concatenation drives the
gray interim line. A final `<end>` token marks the endpoint: accumulated final
tokens are flushed as one settled turn and run through the deterministic parser
/ phonetic normalizer, and matching references become `DETECTION` messages
whose verse text comes from the local SQLite Bible. Final `<fin>` markers are
ignored.

`STOP_RECORDING` sends an empty text frame, waits for Soniox to finalize the
tail (`finished: true`) and close, then disconnects. Sessions rotate at an
endpoint after about 280 seconds (before the relay's five-minute function
limit); unexpected closes retry with backoff. JSON pings (`{"type":"ping","id":N}`)
are sent when the stream has been idle for five seconds so Soniox does not close
the connection early.

Configuration:

| Variable | Default | Meaning |
| --- | --- | --- |
| `ASR_SESSION_TOKEN` | empty | Short-lived token for the Vercel relay (set by the app). |
| `SONIOX_API_KEY` / `SONIOX_SESSION_TOKEN` | empty | Direct provider key for local development only. |
| `ZOE_ASR_WS_URL` | `wss://stt-rt.soniox.com/transcribe-websocket` | Endpoint override (the app points this at the relay). |
| `ZOE_ASR_LANGUAGE` | `en` | Comma-separated language hints. |
| `ZOE_ASR_SESSION_SECONDS` | `280` | Proactive rotation threshold. |

`SET_ASR_KEY` overrides the credential for local debugging; the packaged app
does not expose a key field.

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

The runtime uses `websockets` (Soniox realtime client and the local studio
control bridge), `sounddevice` (16 kHz PCM capture) and `requests` (local studio
HTTP endpoints). `pyinstaller` builds the sidecar; `pytest` runs the tests.

## Models

None. Speech-to-text runs in Soniox, so the engine does not
bundle SenseVoice/Zipformer ONNX models or VAD files. The bundled SQLite
Bible is the only runtime data asset.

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

The ASR endpoint and rotation variables (`ZOE_ASR_*`, `ASR_SESSION_TOKEN`,
`SONIOX_API_KEY`) are listed in the realtime section above. `config.py` still
defines the historical SenseVoice/VAD constants as inert values so external
scripts that import the module do not break; the Soniox engine never reads
them.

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


The provider does not expose per-word confidence. Settled turns are given a synthetic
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
| `ASR_STATUS` | `{"type":"ASR_STATUS","message":"Transcription connection lost. Reconnecting…"}` |
| `ASR_ERROR` | `{"type":"ASR_ERROR","message":"Soniox rejected the transcription credential. Try again shortly."}` |
| `RECORDING_STARTED` | the ASR stream and microphone are active |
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

The spec bundles sounddevice, websockets, requests and the local WebSocket
server. The output is `zoe-engine/dist/zoe-engine-bin` (about 13 MB). No ASR
model files are bundled; Soniox performs the speech-to-text hop in the cloud.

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
  test_soniox_stream.py
```

`test_soniox_stream.py` covers the start-request payload, Authorization header,
token accumulation and endpoint splitting, the empty-frame stream end
handshake, error mapping and automatic reconnection against a loopback
WebSocket server.

## File layout

```
zoe-engine/
├── config.py                 # tunables and endpoints
├── main.py                   # engine state, parser pipeline, headless control
├── soniox_asr.py             # Soniox realtime WebSocket client (mic -> PCM)
├── scripture_parser.py       # deterministic parser
├── phonetic_parser.py        # word-bounded ASR reference normalization
├── paraphrase_matcher.py     # in-memory FTS5 paraphrase + verse text
├── ws_bridge.py              # WebSocket bridge for the React studio
├── zoe_client.py             # queue, trigger, detection, transcript clients
├── auto_trigger.py           # restartable 2 s quiet-period timer
├── requirements.txt
├── zoe-engine-bin.spec       # PyInstaller build
├── dist/zoe-engine-bin       # PyInstaller output
├── test_scripture_parser.py
├── test_detection_events.py
├── test_phonetic_parser.py
├── test_local_retrieval.py
├── test_paraphrase_matcher.py
├── test_partial_reference.py
├── test_soniox_stream.py
├── NOTICE.md
├── PHASE2_REPORT.md          # historical
├── PHASE3_REPORT.md          # historical
├── PHASE4_REPORT.md          # historical
└── README.md
```

## Troubleshooting

**No live transcript, but the engine is listening** — check macOS microphone
permission for the packaged app (`System Settings → Privacy & Security →
Microphone`). The Live Transcript footer should say "Soniox live transcription";
if it says "Engine offline", the local WebSocket bridge is down.

**Soniox rejects the credential** — check `SONIOX_API_KEY` in the Vercel
Production environment. A `401`/`403` upgrade or a `1008` close stops the
stream instead of retrying.

**The stream reconnects repeatedly** — the Vercel relay function is capped at
five minutes, so the engine rotates at an endpoint near 4:40 and reconnects
with backoff after unexpected closes. Check the engine log for the close reason;
persistent `1013`/`429` means rate limiting.

**No audio reaches Soniox** — confirm the microphone is not muted, the correct
input device is selected (`--device N`), and the macOS input level is audible.

**Zoe Studio is not reachable** — the Tauri app starts the sidecar and its
WebSocket bridge on `127.0.0.1:17893`; the legacy HTTP endpoints on
`127.0.0.1:17890` are disabled by `ZOE_HTTP_DISABLED=1`.

**Engine crashes repeatedly** — launch the binary manually with
`--headless --verbose` and inspect the traceback; the Tauri supervisor restarts
the sidecar a limited number of times.
