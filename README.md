# Lite Room

Live scripture detection and projection for church services.

Lite Room uses **Deepgram Nova-3 streaming speech-to-text**
(`wss://api.deepgram.com/v1/listen`) directly from the Python engine. The
engine reads `DEEPGRAM_API_KEY` from its process environment or a local
`zoe-engine/.env` file and authenticates with `Authorization: Token <key>`.
Clicking **Record** opens the Deepgram WebSocket stream immediately. All local
ASR engines and models (Moonshine, X-ASR, Silero/Muse artifacts) have been
removed, so the packaged sidecar is small (~26 MB).

Set up Deepgram at <https://console.deepgram.com> (the free tier includes
credit and does not require a card), create an API key, and add it as
`DEEPGRAM_API_KEY`:

```bash
# zoe-engine/.env (gitignored) for local runs
DEEPGRAM_API_KEY=your-key-here
```

Or export it in the environment that launches the app. Never commit the key.
Release installers embed the key at build time from the `DEEPGRAM_API_KEY`
GitHub Actions secret (`src-tauri/build.rs` masks it in the binary and
`src-tauri/src/lib.rs` passes it to the sidecar), so packaged apps transcribe
out of the box without any manual environment setup.

Reference detection, verse lookup and manual search stay local: a deterministic
parser, phonetic normalization, smart search and SQLite FTS5 operate against
the bundled offline Bible database.

## Repository layout

```text
zoe-studio-lite/   React + Tauri desktop app (SQLite Bible, projector, UI)
zoe-engine/        Python perception engine (Deepgram Nova-3 ASR, parser, detection)
zoe-landing/       Next.js landing page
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

The engine sidecar is built with PyInstaller and bundles only the Python
runtime, `numpy`, `sounddevice`/PortAudio, `websockets`, `requests` and
`certifi`. No local speech models are downloaded or bundled.

```bash
cd zoe-engine
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python -m PyInstaller --noconfirm zoe-engine-bin.spec
cp dist/zoe-engine-bin \
   ../zoe-studio-lite/src-tauri/binaries/zoe-engine-bin-x86_64-apple-darwin
```

### Local Church edition

The permanent, unlocked build for a single church is compiled with
`VITE_CHURCH_EDITION=true`. It never starts a trial, never shows the payment
lock, and hides the Subscription tab.

Settings → **General → Bible source** (Church Edition only) chooses:

- **Use YouVersion (Online)** (default) — adds read-only YouVersion versions
  from `useVersions("en")` to the translation dropdown alongside installed
  SQLite translations. Picking a YouVersion version opens the online reader;
  picking an installed translation returns to SQLite.
- **Local SQLite (Offline)** — uses only installed SQLite translations and does
  not load the YouVersion SDK or make online version requests.

The dropdown prioritises **KJV, NKJV, NLT, NIV, MSG**, then lists remaining
translations alphabetically. Locally installed SQLite translations and
YouVersion entries share the same priority order. Licensed YouVersion
versions that the supplied App Key cannot read (403/404 on chapters) are not
listed; installed SQLite translations provide those Bibles offline.

Set the YouVersion Platform App Key in `.env.church.local` (gitignored) or as
the `VITE_YOUVERSION_APP_KEY` GitHub Actions secret:

```bash
# .env.church.local
VITE_YOUVERSION_APP_KEY=your-app-key
```

The paid commercial edition does not bundle or call the YouVersion SDK; it
remains entirely on the local SQLite Bible. Paid builds also exclude the
Church-only source toggle.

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
| Packaged sidecar | `zoe-studio-lite/src-tauri/binaries/` | Build with PyInstaller (above) |

## Troubleshooting the packaged app

The desktop shell restarts the Python sidecar automatically if it exits. Its
output is written to `<app_config_dir>/logs/zoe-engine.log`:

- macOS: `~/Library/Application Support/com.literoom.app/logs/zoe-engine.log`
- macOS Church Edition: `~/Library/Application Support/com.literoom.church/logs/zoe-engine.log`
- Windows: `%APPDATA%\com.literoom.app\logs\zoe-engine.log`

If Record stays disabled, check that this file ends with `WebSocket bridge
listening on ws://127.0.0.1:17893`. Deepgram TLS uses the CA store bundled by
`certifi`; upstream failures are reported in the Live Transcript pane and in
this log. A `401`/`403` from Deepgram means `DEEPGRAM_API_KEY` is missing or
invalid.

## Verification

```bash
cd zoe-engine
.venv/bin/python -m pytest -q
```

```bash
cd zoe-studio-lite
npm run build
npm run build:church
npm run bible:audit
cd src-tauri && cargo test --lib --no-default-features
```
