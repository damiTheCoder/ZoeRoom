# Zoe Room

Live scripture detection and projection for church services.

Zoe Room runs a local Silero VAD on the service microphone with a 10-second
audio ring, a 500 ms speech confirmation, and a 150 ms pause cutoff. Only
confirmed speech is sent to **Meta Muse Voice Transcribe**; silence and short
noise bursts stay on the machine and are never billed. The live transcript is
parsed for scripture references, and the operator pushes a verse to the
congregation display. Reference detection, verse lookup and manual search stay local: a
deterministic parser, phonetic normalization, smart search and SQLite FTS5
operate against the offline Bible database. Only the speech-to-text hop uses
the cloud and needs a Muse API key.

## Repository layout

```text
zoe-studio-lite/   React + Tauri desktop app (SQLite Bible, projector, UI)
zoe-engine/        Python perception engine (Muse Voice Transcribe, parser, detection)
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
| Packaged sidecar (~49 MB) | `zoe-studio-lite/src-tauri/binaries/` | Build with PyInstaller (above) |

## Verification

```bash
cd zoe-engine
.venv/bin/python -m pytest -q \
  test_scripture_parser.py \
  test_detection_events.py \
  test_phonetic_parser.py \
  test_local_retrieval.py \
  test_paraphrase_matcher.py \
  test_partial_reference.py \
  test_muse_stream.py \
  test_vad_gate.py
```

```bash
cd zoe-studio-lite
npm run build
npm run bible:audit
cd src-tauri && cargo test --lib --no-default-features
```
