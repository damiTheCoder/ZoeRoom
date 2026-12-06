# Zoe Room

Live scripture detection and projection for church services.

Zoe Room listens to the service through the microphone, transcribes it locally
with SenseVoice, detects scripture references in real time, and lets the
operator push a verse to the congregation display. Reference detection and
manual search are 100% local: a deterministic parser, phonetic normalization,
smart search, SQLite FTS5 phrase search, and an optional Type-to-Live mode for
compressed references. No API key or network request is used.

## Repository layout

```text
zoe-studio-lite/   React + Tauri desktop app (SQLite Bible, projector, UI)
zoe-engine/        Python perception engine (SenseVoice, streaming Zipformer, VAD, parser)
```

- `zoe-studio-lite/README.md` — app features, phases, build and verification.
- `zoe-engine/README.md` — engine pipeline, configuration, tests, sidecar build.

## Quick start

```bash
cd zoe-studio-lite
npm install
npm run bible:build        # optional: regenerate the bundled Bible database
npm run tauri dev          # native desktop app
```

The engine sidecar is built with PyInstaller:

```bash
cd ../zoe-engine
python -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python -m PyInstaller --noconfirm zoe-engine-bin.spec
cp dist/zoe-engine-bin \
   ../zoe-studio-lite/src-tauri/binaries/zoe-engine-bin-x86_64-apple-darwin
```

## Large assets are intentionally excluded

To keep the repository small and cloneable, these runtime files are **not**
committed:

| Asset | Location | How to obtain it |
| --- | --- | --- |
| Bible database (~288 MB) | `zoe-studio-lite/src-tauri/resources/bible.db` | `npm run bible:build` |
| SenseVoice + Silero VAD models (~229 MB) | `zoe-studio-lite/src-tauri/resources/models/` | Download from the sherpa-onnx releases, as described in `zoe-engine/README.md` |
| Streaming Zipformer (~68 MB) | `zoe-studio-lite/src-tauri/resources/models/streaming-zipformer/` | Download `sherpa-onnx-streaming-zipformer-en-2023-06-26` from the sherpa-onnx releases, then copy `zoe-engine/hotwords.txt` and `zoe-engine/bpe.vocab` beside `tokens.txt` |
| Packaged sidecar (~53 MB) | `zoe-studio-lite/src-tauri/binaries/` | Build with PyInstaller (above) |

## Verification

```bash
cd zoe-engine
.venv/bin/python -m pytest -q \
  test_scripture_parser.py \
  test_detection_events.py \
  test_phonetic_parser.py \
  test_local_retrieval.py \
  test_audio_diagnostics.py \
  test_paraphrase_matcher.py \
  test_partial_reference.py \
  test_streaming_recognizer.py \
  test_streaming.py
```

```bash
cd zoe-studio-lite
npm run build
npm run bible:audit
cd src-tauri && cargo check
```
