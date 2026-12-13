# Lite Room

Live scripture detection and projection for church services.

Lite Room streams the service microphone to **Qwen3-ASR-Flash-Realtime** over a
realtime WebSocket, detects scripture references from the live partial
transcript, and lets the operator push a verse to the congregation display.
The provider performs endpointing; the engine streams continuously until Stop.
Reference detection, verse lookup and manual search stay local: a deterministic
parser, phonetic normalization, smart search and SQLite FTS5 operate against the
offline Bible database. Only the speech-to-text hop uses the cloud, and the
provider key stays server-side in the Vercel relay.

## Repository layout

```text
zoe-studio-lite/   React + Tauri desktop app (SQLite Bible, projector, UI)
zoe-engine/        Python perception engine (Qwen ASR, parser, detection)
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

### Local Church edition

The permanent, unlocked build for a single church is compiled with
`VITE_CHURCH_EDITION=true`. It never starts a trial, never shows the payment
lock, and hides the Subscription tab.

```bash
cd zoe-studio-lite
npm run tauri:build:church -- --target universal-apple-darwin --bundles dmg
```

Pushing a tag that ends in `-church` (for example `v1.1.0-church`) builds the
Church Edition installers in GitHub Actions. Its download page lives at
`/church` on the landing site and is password protected.

## Large assets are intentionally excluded

To keep the repository small and cloneable, these runtime files are **not**
committed:

| Asset | Location | How to obtain it |
| --- | --- | --- |
| Bible database (~288 MB) | `zoe-studio-lite/src-tauri/resources/bible.db` | `npm run bible:build` |
| Packaged sidecar (~13 MB) | `zoe-studio-lite/src-tauri/binaries/` | Build with PyInstaller (above) |

## Troubleshooting the packaged app

The desktop shell restarts the Python sidecar automatically if it exits. Its
output is written to `<app_config_dir>/logs/zoe-engine.log`:

- macOS: `~/Library/Application Support/com.zoestudio.lite/logs/zoe-engine.log`
- Windows: `%APPDATA%\com.zoestudio.lite\logs\zoe-engine.log`

If Record stays disabled, check that this file ends with `WebSocket bridge
listening on ws://127.0.0.1:17893`. Qwen TLS uses the CA store bundled by
`certifi`; a certificate failure is reported in the Live Transcript pane and
in this log.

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
  test_qwen_stream.py
```

```bash
cd zoe-studio-lite
npm run build
npm run bible:audit
cd src-tauri && cargo test --lib --no-default-features
```
