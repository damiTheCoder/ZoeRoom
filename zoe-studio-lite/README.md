# Lite Room

A premium, desktop-first live scripture presentation studio built with Tauri 2,
React, TypeScript, Vite, Tailwind CSS v4, shadcn/ui, Lucide, and SQLite. The
on-screen congregation brand is **Lite Room**.

## Phase 65 — Deepgram Nova-3 as sole ASR (current)

- **Deepgram Nova-3** streaming (`wss://api.deepgram.com/v1/listen`) is the
  sole cloud ASR. The previous hosted provider, its Vercel relay and all
  session-rotation logic have been removed. The engine authenticates with
  `Authorization: Token <DEEPGRAM_API_KEY>`. Release builds embed the key from
  the `DEEPGRAM_API_KEY` build secret in masked form inside the Tauri binary
  and pass it to the sidecar; local runs can also use the process environment
  or a local `zoe-engine/.env`. The key is never logged.
- Settings → General shows `Cloud ASR: Deepgram Nova-3`. The Live Transcript
  footer reads `DEEPGRAM NOVA-3 · ENGLISH · 16 KHZ`; loading/error states use
  Deepgram wording. Detection cards label Deepgram sources `Deepgram ASR`,
  and the recent-detections footer says `Deepgram + local parser`.
- The engine streams 16 kHz PCM16 mono as binary WebSocket frames with
  `model=nova-3`, `language=en`, `interim_results=true`, `endpointing=300`,
  `smart_format=true`, and all 66 Bible books plus singular `Psalm` as
  repeated `keyterm` query parameters. It sends `{"type":"KeepAlive"}` every
  few seconds during silence to keep the stream open. Interim `Results` update
  the gray live preview; final `Results` and `speech_final` settle each turn.
  Short turns (<3 words) and trailing noise artifacts (`Mm.`, `1st.`,
  `Lord Jesus.`, `Verse first.`) are filtered before parsing.
- Start/Stop lifecycle is serialized so rapid Stop → Record cycles never
  overlap sockets. Stop sends `CloseStream` and waits briefly for Deepgram to
  close, force-closing on timeout. Unexpected closes reconnect with bounded
  backoff. Detection sources are `deepgram` or `paraphrase`.

## Phase 59 — Curated translations, upward dropdown, hardened search

- Translation priority is **KJV, NKJV, NLT, NIV, MSG**, followed by the
  remaining translations alphabetically. This order applies in both the Rust
  `list_installed_translations` command and the online YouVersion version
  list. The Church Edition translation dropdown lists installed SQLite
  translations plus readable YouVersion English versions from
  `useVersions("en")`; licensed versions the App Key cannot read (403/404) are
  not offered.
- Settings → **General → Bible source** (Church Edition only) toggles
  **Use YouVersion (Online)** (default) and **Local SQLite (Offline)**,
  persisted in `localStorage["literoom:church-bible-source"]`. Offline mode
  bypasses the lazy YouVersion chunk entirely. The paid commercial edition has
  no toggle and never includes the YouVersion SDK in its bundle.
- The translation dropdown always opens **upward** through the Popover portal
  (`side="top"`, `avoidCollisions={false}`, `z-[100]`, scrollable max height)
  so it is never clipped by panel edges.
- Manual search handles compact type-to-live references (`jn316`), military
  format (`REV22 10`), abbreviated references (`1 cor 5 17`), and phrases
  (`the lord is my shepherd`). A missing verse clears stale results, reports
  `Verse not found · <reference>`, and the selected verse scrolls into view.
- Performance/size: `build.minify` uses `esbuild`; Settings, Slides, Songs,
  Timer and Backgrounds panels are lazy-loaded with `React.lazy`/`Suspense`;
  `TRANSCRIPT_LIVE` updates are throttled (~120 ms); projector writes and
  emissions are deduplicated (with a forced resend on projector ready);
  `bible.db` is `VACUUM`ed after FTS or translation metadata changes; unused
  `clsx`/`tailwind-merge` dependencies were removed.

## Phase 58 — Cloud ASR proxy-only, local ASR removed (superseded)

- All local ASR engines and models were removed: Moonshine Voice, X-ASR,
  Silero VAD, ONNX Runtime and their model directories, hotwords, vocab files
  and Settings → ASR Engine UI. The packaged engine sidecar is small (~26 MB)
  instead of hundreds of megabytes.
- Cloud ASR (now Direct Deepgram Nova-3, see Phase 65) is the only ASR
  engine. Clicking **Record** opens the cloud stream immediately. The engine
  authenticates directly with `DEEPGRAM_API_KEY`. Earlier phases used a Vercel
  relay and short-lived HMAC session token; those have been removed.
- Detection sources are `deepgram` or `paraphrase`; transcript and detection
  panels no longer show local-engine labels or model loading states.
- Projector state writes and broadcast/emission calls are deduplicated across
  identical states, while projector-ready resends the current payload
  forcefully so a newly opened or reloaded projector catches up.

## Phase 57 — YouVersion React SDK in the Church Edition only (superseded)

- The free **Local Church Edition** (`VITE_CHURCH_EDITION=true`) lists
  YouVersion Bible versions directly in the Scripture browser's existing
  translation dropdown, alongside the installed SQLite translations.
- Picking a YouVersion version opens a read-only online reader using
  `@youversion/platform-react-ui` (`YouVersionProvider` with
  `includeAuth={false}`, `theme="dark"` and a controlled `BibleReader.Root`).
  The version label in the dropdown and panel header follows the reader's own
  version changes. No sign-in, notes or account UI is offered. Picking an
  installed translation clears the YouVersion selection and returns to the
  local SQLite Bible.
- The SDK is lazy-loaded only in the Church Edition. Non-Church builds resolve
  `@/components/scripture-browser-panel` to `scripture-browser-panel.paid.tsx`
  in `vite.config.ts`, so the SDK and its dynamic import never enter the paid
  module graph. The paid commercial edition keeps `IS_CHURCH_EDITION=false`
  and remains 100% offline on the local SQLite database.
- The Church Edition build reads `VITE_YOUVERSION_APP_KEY` from the build
  environment (`.env.church` / `.env.church.local` locally, or the
  `VITE_YOUVERSION_APP_KEY` GitHub Actions secret in release CI). If the key is
  missing the dropdown shows a configuration message while installed SQLite
  translations keep working normally.
- The YouVersion reader starts on John 1 with the SDK's own version/chapter
  navigation and attribution. It is reading-only; detected references,
  projection queues and the deterministic parser still use the local SQLite
  Bible.

## Phase 56 — Local Moonshine Voice default, X-ASR experimental, Cloud ASR optional (superseded)

- **ASR Engine** in Settings now offered three choices: **Local (Moonshine,
  Free)** (default), **Cloud ASR (Paid)** (optional fallback) and
  **Local (X-ASR, Experimental)** (the older local engine).
- Moonshine runs the quantized **Medium Streaming English** model
  (`moonshine-voice` 0.1.6, ~447 MB) entirely on this computer, with no
  internet, no Vercel proxy and no AI credit. All 66 canonical Bible book
  names plus common spoken variants (`First Corinthians`, `Psalms`,
  `Song of Songs`, etc.) are registered as Moonshine key terms with a default
  `keyterm_boost` of `2.0` (configurable 1.5–3.0).
- The Live Transcript footer showed the selected engine
  (`MOONSHINE MEDIUM STREAMING · ENGLISH · 16 KHZ` / `X-ASR LOCAL · ENGLISH · 16 KHZ`
  / cloud engine label) with a model loading indicator while the
  first model load runs (~10–30 s for Moonshine, ~35 s for X-ASR). Recording
  starts once the selected local model is ready; model errors appear inline.
- Detection cards labeled their source (`Moonshine local` / `X-ASR local` /
  `Cloud ASR`) and the recent-detections footer names the active local engine
  plus local parser.
- Engine choice is persisted in `localStorage["zoe.asrEngine"]` (default
  `moonshine`) and sent with `SET_ASR_ENGINE`; the engine reports
  `ASR_ENGINE_STATE` for the selected engine, keeps that engine's callbacks
  authoritative, and preloads local models in the background at startup and on
  engine switch.
- While Moonshine or X-ASR is selected the wallet/trial credit path is bypassed
  and the selected detection `source` label is preserved. References absent from
  the bundled Bible database (for example `1 Corinthians 5:17`, since
  1 Corinthians 5 ends at verse 13) show **Verse not found in this translation**
  with Add to Queue disabled; valid references such as `1 Corinthians 15:17`
  resolve verse text from local SQLite.

## Phase 55 — Local X-ASR default, Cloud ASR optional (superseded)

- **ASR Engine** in Settings defaults to **Local (X-ASR, Free)**: the bundled
  `sherpa-onnx` streaming transducer runs on this computer with no internet, no
  Vercel proxy and no AI credit. **Cloud ASR (Paid)** remains an optional
  fallback.
- The Live Transcript footer shows the active engine and language
  (local engine footer) plus a
  model loading indicator (`LOADING MODEL`, ~35 s first-start load) or model
  error. Detection cards label their source (local engine / cloud engine).
- Engine choice is persisted in `localStorage["zoe.asrEngine"]` and sent with
  `SET_ASR_ENGINE`; the engine reports `ASR_ENGINE_STATE` to every client,
  keeps the selected engine's callbacks authoritative and preloads the local
  model once at startup (reused across recording turns and engine switches).
- While Local is selected the wallet/trial credit path is bypassed. The React
  client preserves the engine's `source` label (`x-asr` / cloud) on
  detections. References that do not exist in the bundled Bible database (for
  example `1 Corinthians 5:17`, since 1 Corinthians 5 ends at verse 13) show
  **Verse not found in this translation** with Add to Queue disabled.

## Phase 54 — Qwen3-ASR-Flash-Realtime (superseded)

- **Record** streams 16 kHz PCM to Qwen through the Vercel relay
  (`/api/qwen-proxy`). The engine sends `session.update` with `pcm`, 16 kHz,
  English and server VAD (threshold `0.2`, silence `800 ms`), then streams
  Base64 `input_audio_buffer.append` events.
- Partials come from `conversation.item.input_audio_transcription.text`
  (`text` + `stash`); settled turns come from
  `conversation.item.input_audio_transcription.completed`. The local parser
  still resolves every reference against the offline Bible.
- **Stop** sends `session.finish` and waits for `session.finished` before
  disconnecting. Because the relay function is capped at five minutes, sessions
  rotate at a turn boundary near 4:40 and reconnect with backoff.
- The provider key never ships: the app sends a short-lived HMAC token and the
  relay injects `QWEN_API_KEY`. There is no in-app API-key field.
- This supersedes the Muse phases below (30, 31, 34, 37, 38). Their notes remain
  as history.

## Brand

- Product and installer name: **Zoe Studio Lite**
  (`com.zoestudio.lite`).
- On-screen brand: **Lite Room**.
- Logo: `src/assets/zoe-room-logo.png` (white background removed; transparent
  outside the circular mark), also used for the app icons and favicon.
- Typeface: **Glacial Indifference** (SIL Open Font License) is bundled in
  `src/assets/fonts/` and used for all UI text.
- Accent gradient: `linear-gradient(180deg, #4d99ff 0%, #2b21a2 100%)`,
  used for primary buttons, the active tab, and the slide/Present surfaces.
- Surfaces are borderless: grey rules, dividers, and scrollbar lines are
  removed; panels are separated by their dark surface tones.

## Phase 1 — UI foundation

- **Top navigation** — Scriptures / Slides / Songs tabs, live status, BLACK and
  CLEAR controls, outputs, themes, alerts, help, and settings.
- **Live transcript** — settled and in-progress speech, start/stop transcription
  controls, and an expanded transcript dialog.
- **Recent detections** — confidence-scored scripture matches with add-to-queue
  and present actions.
- **Live display** — the active verse, translation, and faded presentation
  history. Mirrors the projector exactly.
- **Main output** — a 16:9 blue-gradient projector preview with ON AIR state
  and a queue with play/remove actions.
- **Scripture browser** — translation picker, keyword search,
  reference search, history navigation, and the chapter verse list.
- **Preview** — a 16:9 preview of the selected verse before it goes live.

The interface uses a compact studio type scale: body copy at 12–14px, secondary
metadata at 11px, panel titles at 14px, and verse display text at 15–17px. All
controls, panel headers, and grid gaps are sized against that scale so the
dashboard stays legible on a 1280×760 window.

## Phase 2 — SQLite Bible and projector window

### Bible database

- `scripts/fetch-ebible-list.js` downloads the eBible.org catalogue and keeps
  English translations marked as redistributable/downloadable.
- `scripts/download-and-convert.js` downloads each `_usfx.zip`, streams the
  USFX XML with `sax`, extracts verses, and writes
  `src-tauri/resources/bible.db` with `better-sqlite3`.
- Schema: `verses (id, translation, book, chapter, verse, text)` plus a
  `translations` metadata table. The reference and lookup indexes are created
  after the bulk import.
- The bundled database contains **29 complete English translations** (KJV,
  ASV, BSB, WEB, BBE, DBY, YLT, and others) and works offline. eBible also
  publishes partial editions (OT-only, NT-only, Torah-only); the converter
  removes them so every shipped translation has all 66 books.
- `npm run bible:audit -- --strict` verifies all 66 books, every canonical
  chapter, and the four spot-check verses (`Genesis 1:1`,
  `1 Thessalonians 1:1`, `Song of Solomon 1:1`, `Revelation 22:21`).
- The database is bundled as a Tauri resource. On startup the Rust command
  `prepare_bible_database` copies a new/changed database into the app config
  directory, where `tauri-plugin-sql` opens it as `sqlite:bible.db`.
- `src/hooks/use-bible.ts` loads the selected translation’s chapter, resolves
  exact references, and searches the text. The local fallback dataset was
  removed; SQLite is the source of truth.

### Search flow

Type a reference such as `John 3:16` and press **Enter**. The app queries the
database, loads the chapter into the verse list, updates the Preview panel, and
enables Present. Plain text searches return up to 50 matching verses.

### Projector window

- The `projector` window is declared in `src-tauri/tauri.conf.json` with
  `decorations: false`, `visible: false`, and a black background. It starts
  windowed-hidden and is switched to fullscreen at runtime by Present; setting
  `fullscreen: true` at launch forces the window on screen on macOS, so the
  fullscreen step happens when the operator presents.
- `src/ProjectorView.tsx` renders the borderless output and listens for
  `push_verse`, `black_screen`, and `clear_screen` Tauri events.
- **Present** shows the window with `WebviewWindow.getByLabel("projector")`,
  enters fullscreen, focuses it so the webview paints, then emits the verse
  reference and text.
- The projector announces `projector_ready` whenever its webview mounts or
  becomes visible. The studio answers with the current slide, so the output
  stays in sync even if the window was hidden, reloaded, or moved to a
  fullscreen space.
- **BLACK** hides the verse on the projector. Toggling BLACK off restores the
  current verse.
- **CLEAR** removes the verse from the projector entirely.
- The Live display pane is driven by the same state, so it always mirrors what
  the congregation sees.
- A `BroadcastChannel` + `localStorage` fallback mirrors the projector in a
  second browser tab during frontend-only development.

## Phase 3 — SenseVoice AI

### Engine sidecar

- The old `zoe-engine` source is extended with `ws_bridge.py`, a thread-safe
  WebSocket bridge on `ws://127.0.0.1:17893`.
- Rebuild the standalone engine with PyInstaller:

  ```bash
  cd ../zoe-engine
  .venv/bin/python -m PyInstaller --noconfirm zoe-engine-bin.spec
  cp dist/zoe-engine-bin \
     ../zoe-studio-lite/src-tauri/binaries/zoe-engine-bin-x86_64-apple-darwin
  ```

- The bundled models live in `src-tauri/resources/models/`:
  `sensevoice/model.int8.onnx`, `sensevoice/tokens.txt`, and
  `vad/silero_vad.onnx`. They are declared as Tauri resources.
- `src-tauri/tauri.conf.json` declares the engine with
  `bundle.externalBin = ["binaries/zoe-engine-bin"]`.
- `src-tauri/src/lib.rs` spawns the sidecar on startup, passes
  `ZOE_SENSEVOICE_MODEL_DIR` pointing at the bundled models, sets
  `ZOE_HTTP_DISABLED=1` (the React studio uses WebSocket, not the old Java
  backend), and streams engine logs to the terminal.
- On app exit the sidecar receives `STOP_LISTENING`, then `SIGTERM`, so the
  microphone is released and the engine shuts down cleanly.

### WebSocket protocol

The engine broadcasts JSON messages:

```json
{"type":"TRANSCRIPT_LIVE","text":"John chapter 3"}
{"type":"TRANSCRIPT_SETTLED","text":"John chapter 3 verse 16."}
{"type":"DETECTION","reference":"John 3:16","confidence":0.95,"passed":true,"kind":"direct"}
{"type":"AI_STATE","listening":true}
```

The studio sends:

```json
{"command":"START_LISTENING"}
{"command":"STOP_LISTENING"}
```

### Studio integration

- `src/hooks/useZoeSocket.ts` connects to the bridge, reconnects every second,
  and exposes the live/settled transcript, listening state, and a detection
  callback.
- The Live transcript pane renders partial text in gray and settled text in
  white, labels the in-progress line **Listening**, and auto-scrolls to the
  bottom.
- Each `DETECTION` is resolved against SQLite through `useBible().findVerse`,
  then inserted at the top of Recent detections with a percentage confidence.
- The detection's **Present** button uses the same projector flow as the rest
  of the studio.
- The Start/Stop button sends the microphone command and follows `AI_STATE`, so
  the UI stays in sync even if the engine fails or stops on its own.
- macOS microphone access is declared in `src-tauri/Info.plist`
  (`NSMicrophoneUsageDescription`) and `src-tauri/entitlements.plist`
  (`com.apple.security.device.audio-input`).

### AI verification

1. `npm run tauri dev` — the logs should show `[zoe-engine] sidecar started`
   and `WebSocket bridge listening on ws://127.0.0.1:17893`.
2. Click **Start transcribing** and say “John chapter three verse sixteen.”
3. The transcript shows gray live text followed by a white settled line.
4. Recent detections shows **JOHN 3:16** with a confidence score.
5. Click **Present** — Preview updates and the fullscreen projector shows the
   verse.
6. Click **Stop transcribing**; the button returns to the green microphone
   state.

## Phase 4 — eBible Bible library

### Build the database

```bash
npm run bible:fetch     # refresh src/data/ebible-translations.json
npm run bible:convert   # download USFX zips and build resources/bible.db
# or both:
npm run bible:build
```

- The list keeps `languageNameInEnglish === "English"` entries that are marked
  `Redistributable` and `downloadable`. The current eBible catalogue yields
  53 English editions; only the **29** that contain all 66 canonical books are
  bundled. Pass `--keep-partial` to the converter to retain the others for
  research.
- The converter uses `unzipper` for the archive and `sax` to stream each
  15–20 MB USFX XML file, skipping footnote/cross-reference content and
  collecting only `verse` text.
- Book names come from each archive’s `BookNames.xml` (with a canonical
  fallback), so names such as `1 Samuel` and `Psalms` line up with the app’s
  reference parser.
- Duplicate apocryphal verse identifiers are collapsed, then the unique
  reference index and lookup indexes are created.
- The generated database is **~207 MB** with **981,302 verses** across 29
  complete translations. It is bundled as a Tauri resource and copied to the
  app config directory on the first launch or when the bundled file changes.

### Version switching

- `list_installed_translations` reads the SQLite `translations` table and
  returns every translation with verses, KJV first.
- `src/hooks/use-versions.ts` loads that list for the Settings → Versions tab
  and the main dropdown.
- The control-bar dropdown is populated only from installed translations. It
  shows the short code (KJV, ASV, WEB, BSB…) and the full name.
- Selecting a version updates `selectedTranslation`, reloads the current
  chapter from SQLite, and keeps the same verse number in the Preview.
- AI detections resolve through `findVerseForTranslation(selectedTranslationId,
  …)`, so the detected verse text always matches the active version.
- Everything after the initial database copy is local and works with Wi-Fi
  turned off.

### Version verification

1. `npm run bible:build` (already generated in this workspace).
2. `npm run tauri dev`.
3. Open the version dropdown; it lists 29 complete translations.
4. Select **ASV**, search `John 3:16`; the ASV text appears.
5. Select **WEB**, search `John 3:16`; the text changes to the WEB wording.
6. Speak “John 3:16” and verify Recent detections uses the selected version.
7. Disable network access; switching versions and searching still works from
   the local SQLite file.

## Phase 5 — Operator keyboard shortcuts

The operator can run a service without touching the mouse:

| Shortcut | Action |
| --- | --- |
| `Space` | Present the first queued verse live, or the newest detection / highlighted verse when the queue is empty. |
| `Escape` | Cancel a pending auto-fire without touching the current output. With nothing pending, clear the queue and the live output (`CLEAR`). |
| `Cmd/Ctrl + K` | Focus and select the Scripture search field. |
| `ArrowUp` / `ArrowDown` | Move the highlighted verse through the current list or search results. |
| `Enter` | Push the highlighted verse into the Preview pane. |

Implementation:

- `src/hooks/useKeyboardShortcuts.ts` attaches one global `keydown` listener and
  reads its handlers through a ref, so the listener never goes stale.
- Keys are ignored while the target is an `input`, `textarea`, `select`,
  `contenteditable`, or a search/textbox role, so typing a space in the search
  box types a space instead of going live.
- Shortcuts are also paused while a dialog, menu, or listbox is open, so Radix
  controls keep their own keyboard behaviour.
- `Cmd/Ctrl + K` works from anywhere, including inside a text field.
- Visible hints: the Preview **Present** button carries a `Space` badge, the
  first queue item shows `Space` beside **Next**, the Preview footer lists
  `↑ ↓ browse · Space present · Esc clear · ⌘K search`, and **Get help** lists
  every binding.

Verification performed:

1. `Space` with a queued verse moved it ON AIR and removed it from the queue.
2. `Space` again after clearing used the newest Recent detection.
3. `Escape` cleared the live display and queue.
4. `Cmd/Ctrl + K` focused the search field.
5. `Space` inside the search field appended a space and did not present.
6. `ArrowUp` / `ArrowDown`, `Enter`, and `Space` each fired only outside text
   fields.

## Phase 6 — Auto-queue and safety timer

> **Superseded by Phase 10.5.** The 2-second auto-present timer has been
> removed; detections now wait for explicit **Add to queue** / **Present**.
> This section is retained as implementation history.

A spoken verse no longer changes the projector the instant it is detected.
Instead it waits two seconds in the queue, so a correction such as
“John 3:16 … wait, Romans 8:28” never flickers the wrong verse on screen.

Flow:

1. The engine sends `DETECTION`. The app resolves the reference against the
   selected translation and records it in **Recent detections**.
2. If the detection confidence is **above `0.85`**, the verse is also added to
   the queue (newest first). It is **not** pushed to the live display yet.
3. A **2-second** timer starts for the newest queued verse.
4. If another high-confidence `DETECTION` arrives first, the old timer is
   replaced and the superseded automatic verse is removed from the queue.
5. When the timer elapses, the verse is still in the queue, it is pushed to the
   live display and projector, then removed from the queue.
6. Manual **Add to queue** actions start the same 2-second timer.

Operator overrides:

| Action | Result |
| --- | --- |
| `Space` | Cancel the timer and push the pending verse to the projector immediately. |
| `Escape` | Cancel the timer and clear the queue. The current live output is left untouched. |
| Queue **Clear all** | Cancel the timer and clear the queue. |
| Remove a queued card | Cancel the timer if that card was the pending verse. |

Implementation:

- `src/hooks/useAutoQueue.ts` owns the countdown. `arm()` restarts the timer for
  a new verse, `cancel()` stops it, and `onFire` runs only when the countdown
  elapses.
- `App.tsx` gates detections at `confidence > 0.85`, keeps a sequence number so
  late DB lookups cannot override a newer detection, and stores a ref to the
  latest `presentVerse` for the timer callback.
- The queue card for the pending verse shows an **Auto** badge, a shrinking
  orange progress bar, and “Auto-presenting in 2s… (Press Esc to cancel)”.
  The queue footer switches to `Auto in 2s · Esc cancels · Space fires now`.

Verification performed (detections simulated through the same processing path):

1. A `0.96` detection appeared in the queue with a 2s countdown and fired
   automatically; the queue returned to 0 and the output went ON AIR.
2. A correction replaced John 3:16 with Romans 8:28; only Romans stayed queued
   and reached the projector.
3. `Escape` during the countdown cleared Romans and left the live John 3:16
   untouched.
4. `Space` during the countdown pushed Psalm 23 immediately.
5. A `0.5` detection stayed in Recent detections only; adding it manually
   started the timer and it auto-fired.
6. Queue **Clear all** cancelled the countdown and the verse never fired.

## Phase 12 — Local retrieval (replaces the former LLM layer)

DeepSeek and the OpenAI SDK have been removed. Reference detection is now
100% local:

- `zoe-engine/phonetic_parser.py` repairs common ASR clips before the parser
  runs (`5 Corinthians` → `2 Corinthians`, `first cor` → `1 Corinthians`,
  `cha`/`ch` → `chapter`, `vers` → `verse`).
- The deterministic parser remains authoritative for explicit references.
- `paraphrase_matcher.py` builds an in-memory SQLite FTS5 table from `bible.db`
  for the selected translation and queries phrases of five or more words. A
  match emits a normal `kind: "paraphrase"` detection.
- Every `DETECTION` now carries `book`, `chapter`, `verse`, `translation`, and
  the **full verse text**. The React card renders from that payload immediately
  with no follow-up SQLite lookup.
- The former Settings → AI toggle, API-key field, DeepSeek badge, and
  “Checking…” card are gone. Settings → Detection reports that retrieval is
  offline.

Measured locally:

| Case | Result |
| --- | --- |
| “God so loved the world that he gave his only begotten son” | John 3:16 paraphrase in **2–8 ms** FTS5 time |
| “Turn to first cor chapter five verse seventeen” | `1 Corinthians 5:17` reference |
| “Turn to 5 Corinthians chapter five verse 17” | `2 Corinthians 5:17` with full verse text |
| Network requests during detection | none (`ZOE_HTTP_DISABLED=1`) |

## Phase 7.5 — Transcription diagnostics and VAD fix

Wild transcripts such as “There is our Bible to the book of 5 Corinthians” or
“first grade 5 F 7” come from SenseVoice being handed noise segments, not from
the scripture parser. Phase 7.5 adds input diagnostics, a stricter VAD, and a
noise gate before transcription.

Audio diagnostics:

- The engine prints one line per second of input:
  `[AUDIO] Max amplitude: 0.041 (RMS 0.0062)`.
- If the peak stays below `0.05` for three seconds, it warns to check the
  system microphone input, raise the gain, or move closer to the mic.
- If the peak reaches `0.3`, it prints a one-time hint that strong input plus
  nonsense text points to background noise or an accent instead of low gain.
- The same diagnostics run for `--wav` recordings.

VAD and noise gate:

- Silero VAD threshold is now `0.5` (was `0.3`) and the silence endpoint is
  `0.5 s` (was `0.35 s`), with a `0.25 s` minimum speech segment.
- A segment is only transcribed when its RMS is at least `0.010`. The same gate
  applies to partial preview decodes, so short noise bursts never become text.
- For a genuinely quiet pastor, set `ZOE_VAD_THRESHOLD=0.3` and optionally
  lower `ZOE_RMS_THRESHOLD`.

Phonetic repairs:

- `phonetic_parser.py` normalizes clipped references before parsing, including
  `5 Corinthians` → `2 Corinthians`, `first cor` → `1 Corinthians`,
  `cha`/`ch` → `chapter`, and `vers` → `verse`.
- The deterministic parser validates the resulting book, chapter, and verse.

Verification performed:

1. A 3.5 s low-noise WAV printed `[AUDIO] Max amplitude: 0.016`, warned about
   low input, and produced **no** transcript or detection.
2. A spoken “Turn to First Corinthians chapter 5 verse 17” WAV peaked at
   `0.699`, printed the strong-input hint, and detected **1 Corinthians 5:17**.
3. A real `process_update` with “Turn to first cor chapter 5 verse 17”
   normalized to `1 Corinthians 5:17` and emitted a local direct detection.
4. All engine tests pass, including audio diagnostics and phonetic tests.

## Phase 8 / 8.5 — Paraphrase detection and transcript highlighting

Quoted scripture is now detected even when the pastor does not say a
reference.

Engine:

- `paraphrase_matcher.py` opens the studio's `bible.db` read-only and builds an
  in-memory **SQLite FTS5** index for the selected translation (about 31k verses,
  roughly 0.3 s for the KJV).
- A `RollingBuffer` keeps the last 15 words from partial and settled
  transcripts.
- A scanner waits for **500 ms of stability**, then checks the longest 5-7 word
  windows. An exact phrase match emits:
  `{"type":"DETECTION","reference":"Psalms 23:1","confidence":0.89,"kind":"paraphrase","source":"paraphrase","matched_text":"the lord is my shepherd","passed":true}`.
- Direct references always win. If the rolling buffer contains an explicit
  reference, the paraphrase scanner skips that sentence.
- Paraphrase matches are deduplicated for 10 seconds with a 2-second minimum
  gap, so pausing to think cannot queue a burst of near-duplicates.
- The studio sends `SET_BIBLE_CONFIG` whenever the selected translation
  changes; the engine rebuilds the index for that translation.
- If the local index misses, no network fallback is attempted; the buffer
  simply waits for more words or a direct reference.

UI:

- Direct detections highlight the spoken reference in **orange**; paraphrase
  matches highlight the quoted phrase in **yellow**. Both fade out after six
  seconds and use a subtle pulse.
- Recent detections use a green dot + **DIRECT REFERENCE** for direct hits, and
  a yellow dot + **PARAPHRASE MATCH** for quotes. The confidence percentage sits
  next to the badge.
- Both the live pane and the expanded transcript dialog render highlights.

Verification performed:

1. A spoken “The Lord is my shepherd, I shall not want” WAV produced a
   `Psalms 23:1` paraphrase match with `matched_text` from the transcript.
2. A spoken “Turn to Psalm 23, the Lord is my shepherd” detected the
   chapter-only direct reference and suppressed the paraphrase for that
   sentence.
3. The FTS5 matcher returned John 3:16 for “For God so loved the world” and
   nothing for unrelated speech.
4. All engine tests pass, including paraphrase, dedup, and direct-priority
   tests.

## Phase 9 — Latency optimization

Changes:

- **Direct references on partials.** Every ASR partial is checked by a cheap
  book/Psalm prefilter and then by `extract_reference_with_metadata()`. A valid
  verse emits a `DETECTION` immediately; the final segment sees the reference in
  `state.partial_references` and does not queue it again.
- **Async ASR worker.** Partial and final decoding run on one dedicated
  `PartialASRWorker`. Partials coalesce to the newest snapshot and a final drops
  any pending partial, so the audio/VAD thread no longer waits for SenseVoice.
  The partial window is capped at 2.5 s.
- **Tighter timing.** `ZOE_PARTIAL_INTERVAL` 0.6 s → **0.35 s**,
  `ZOE_VAD_MIN_SILENCE` 0.5 s → **0.25 s**, and
  `ZOE_PARAPHRASE_STABILITY` 0.5 s → **0.2 s**.
- **Paraphrase dedup by reference.** The same verse is suppressed for 10 s even
  if a longer phrase matches later.
- **Optimistic UI.** A `DETECTION` immediately renders the Recent Detections
  card and queue entry. Since Phase 12 the payload also includes the full verse
  text, so there is no follow-up SQLite lookup at all.

Measured on the 4-core/8 GB host:

| Measurement | Phase 8 | Phase 9 |
| --- | ---: | ---: |
| Audio-thread backlog during a sentence | 1.0–1.9 s | **~0.1 s** |
| Paraphrase: full-quote partial → detection | ~505 ms | **~212 ms** |
| Paraphrase: detection relative to last word | −460 ms (mid-speech) | −460 ms |
| Direct: full-reference partial → detection | only after final | **as soon as the partial decodes** |
| Direct: last word → detection | 1.7–2.6 s | **~1.6 s on this host** |
| Direct: remaining bottleneck | VAD final + blocking decode | **SenseVoice partial decode (~1.3 s for 2.5 s audio)** |

The audio backlog and the artificial stability delay are gone. The paraphrase
path meets the ~200 ms target. The direct path is now limited by the offline
SenseVoice decode on this hardware; a streaming/faster ASR or a model that can
decode a 2.5 s window in <0.5 s is required to hit <0.5 s consistently on this
4-core machine.

Regression tests: **73 passed, 91 subtests**, including partial-reference
dedup, async worker tests, paraphrase dedup by reference, and the new timing
defaults.

## Phase 10 — Streaming Zipformer dual pipeline

Phase 9 left direct references limited by SenseVoice's offline decode. Phase 10
adds a small streaming transducer alongside it:

- `sherpa-onnx-streaming-zipformer-en-2023-06-26` lives in
  `src-tauri/resources/models/streaming-zipformer/` and is loaded by
  `zoe-engine/streaming_asr.py`.
- Every 80 ms chunk is fed to both the streaming recognizer and the
  VAD/SenseVoice pipeline.
- Streaming text drives the live transcript and immediate direct-reference
  parsing. SenseVoice remains the final transcript and the paraphrase source.
- If the final SenseVoice reference differs, the engine emits
  `DETECTION_CORRECTION`. If the streaming text grows from a partial reference
  (“verse six” → “verse sixteen”), that correction also replaces the earlier
  card.
- `USE_STREAMING_PARTIALS=true` enables the path; set it to `false` for the
  SenseVoice-only Phase 9 behavior. If the model directory is absent, the
  engine logs a warning and falls back automatically.

Measured on the 4-core host with a real-time-paced “Turn to John chapter 3
verse 16” recording:

| Stage | Time |
| --- | ---: |
| Streaming “TO JOHN CHAPTER THREE VERSE SIX” | 2,724 ms |
| Tentative John 3:6 detection | 2,726 ms |
| Streaming “TO JOHN CHAPTER THREE VERSE SIXTEEN” | 3,018 ms |
| **John 3:6 → John 3:16 correction** | **3,019 ms (+255 ms after last word)** |
| SenseVoice settled transcript | 4,370 ms |

The white/settled transcript still comes from SenseVoice and matches
“Turn to John chapter 3 verse 16.” The paraphrase FTS path is unchanged and
still uses SenseVoice text.

The small streaming model is trained on LibriSpeech and is more voice-sensitive
than SenseVoice; the macOS “Daniel” TTS was recognized fully, while some other
TTS voices dropped the final “sixteen”. In a noisy room it can be disabled with
`USE_STREAMING_PARTIALS=false`.

## Phase 10.5 — Continuous transcript and manual queue

- **Continuous transcript.** `LiveTranscriptPanel` no longer renders “SETTLED”
  labels, timestamps, or one block per sentence. Settled segments are joined
  into one flowing paragraph; the gray live partial appends to the end and is
  replaced as words arrive. Orange direct and yellow paraphrase highlights
  still wrap the matched text inside the paragraph and fade after six seconds.
- **Manual queue only.** `useAutoQueue` and the 2-second timer are removed.
  A detection appears in Recent Detections but is never queued or presented
  automatically.
- **Operator control.** **Add to queue** and **Present** are the only ways a
  detected verse enters the queue or goes live. `Space` presents the first
  queued verse, otherwise the newest detection, otherwise the highlighted
  verse. `Escape` clears the queue and output.
- **Queue UI cleanup.** The Auto badge, countdown text, and progress bar are
  gone. The queue footer reads “Manual queue”; queue items show **Next** +
  **Space** only.

Verification performed:

1. A long transcript renders as one continuous paragraph with no timestamps.
2. A detection highlights inside the paragraph without splitting it.
3. The detection appears in Recent Detections and does **not** change the
   projector until the operator acts.
4. `Space` / **Present** pushes the verse live; **Add to queue** prepares it
   for the next manual present.

## Phase 10.6 — Bible hotwords, ITN, and microphone diagnostics

Accuracy work that leaves the ASR models unchanged:

- **Streaming hotwords.** `zoe-engine/hotwords.txt` contains the 66 Bible books
  plus spoken aliases (`FIRST CORINTHIANS`, `SECOND CORINTHIANS`,
  `SONG OF SONGS`, `PSALM TWENTY THREE`) and `VERSE`. The file uses the
  streaming model's uppercase BPE casing; numbered books are spoken ordinals.
  `streaming_asr.py` loads it with `bpe.vocab` in `modified_beam_search` at
  `hotwords_score=1.8`, and falls back to `greedy_search` with a warning if
  hotwords are unavailable.
- **SenseVoice ITN.** `use_itn=True` remains enabled, so final text keeps
  digits (`John chapter 3 verse 16`, `1 Corinthians chapter 5 verse 17`).
- **Microphone startup check.** The engine logs the selected input device, the
  peak amplitude over the first three seconds, and an explicit warning when
  that peak stays below `0.05`.

Verification on the bundled `speech.wav`, `john316-rt.wav`, and
`psalm23-rt.wav`:

| Case | Streaming | Final SenseVoice |
| --- | --- | --- |
| First Corinthians | `RETURNED TO FIRST CORINTHIANS CHAPTER FIVE VERSE SE` → `1 Corinthians 5` | `To 1 Corinthians chapter 5 verse 17.` |
| John 3:16 | `…JOHN CHAPTER THREE VERSE SIXTEEN` → `John 3:16` | `Turn to John chapter 3 verse 16.` |
| Psalm 23 | `THE LORD IS MY SHEPHERD I SHALL NOT WANT` (no reference) | `The Lord is my shepherd, I shall not want.` |

`VERSE` was added to the hotword list because the streaming model otherwise
heard “vers”, which truncated direct references to chapter-only matches. Set
`ZOE_HOTWORDS_SCORE=1.2` if a future model starts inserting book names that
were not spoken.

## Phase 12.5 — Smart manual search

The search bar now uses the same local retrieval rules as live detection:

- A new Tauri command, `smart_search(query, translation)`, normalizes phonetic
  abbreviations (`1 cor 5 17` → `1 Corinthians 5:17`, `5 cor` →
  `2 Corinthians`, `cha`/`ch` → `chapter`, `vers` → `verse`) and parses the
  reference in Rust.
- A valid reference loads that chapter, selects the requested verse, and marks
  the result **Direct Match**.
- Text that is not a reference runs through SQLite FTS5 (`verses_fts`) and
  selects the best matching verse/chapter, marked **Semantic Match**.
- The React search is debounced by **150 ms**. Clearing the box returns to
  Genesis 1.
- `Enter` confirms the selected verse into Preview, `Arrow Down` moves focus
  into the verse list, and `Cmd/Ctrl+K` focuses and selects the search text.

The indexes are built lazily per translation the first time that translation is
searched, then reused.

## Phase 14 — Type-to-Live search

Operators can now type ultra-compressed references and broadcast them
automatically:

- Supported forms include `jn316` → John 3:16, `exo38` → Exodus 3:8,
  `rev2210` → Revelation 22:10, and `1cor517` → 1 Corinthians 5:17.
- The Rust parser extracts an optional numeric book prefix, a book
  abbreviation, and a compressed digit string. It tries the valid
  chapter/verse splits against the database, so `2210` resolves to 22:10 and
  `316` to 3:16.
- A search is only executed after **200 ms** without typing. Intermediate
  strings such as `rev2` or `rev22` never fire.
- **Auto-Present** (lightning toggle by the search bar) pushes a resolved verse
  straight to Live Display and the projector. When it is off, the search only
  updates Preview as before.
- Auto-Present only broadcasts an existing verse from a direct reference. It
  does not fire on chapter-only or semantic results.
- A missing verse (for example `1cor517`, since 1 Corinthians 5 has 13 verses)
  leaves the projector unchanged, flashes the input red, and shows
  **Verse not found**.
- While Auto-Present is enabled the search input has an orange glow.

## Phase 16 — Bulletproof compressed parser

The compressed search now applies the **First Three Rule** and validates every
possible split against SQLite:

- Book aliases use the first three letters, ignoring spaces and numbers:
  `gen`, `exo`, `cor`, `joh`, `mat`, `rev`, and the rest of the 66 books.
  Numbered books accept a prefix (`2cor`, `1joh`, `3joh`) and default to book 1
  when no prefix is given (`cor` → 1 Corinthians).
- For a compact string, every chapter/verse split is tried against the active
  translation. Leading-zero splits are rejected so `rev2010` cannot become
  Revelation 2:010.
- When more than one split exists, the smaller chapter wins. Examples:
  - `rev174` → Revelation 17:4
  - `joh316` → John 3:16
  - `1cor22` → 1 Corinthians 2:2
  - `2cor517` → 2 Corinthians 5:17
  - `rev2010` → Revelation 20:10
  - `mat51` → Matthew 5:1
- If no split exists, the result is `missing`; Auto-Present does not fire and
  the input flashes red with “Verse not found”.

## Phase 17 & 18 — Database audit, legal translations, Military Fast search

- `npm run bible:audit` checks every translation against the 66-book canon and
  reports missing books. `--fix` normalizes known USFX/name variants in place:
  `First Corinthians` → `1 Corinthians`, `NEHEMIAH.` → `Nehemiah`,
  `Song of Songs` / `Song` → `Song of Solomon`, Messianic names such as
  `Yochanan` / `Jacob` / `Judah`, and ordinal prefixes.
- The USFX importer now prefers the canonical code table before
  `BookNames.xml`, preventing labels like “Thessalonians” or all-caps names
  from splitting a book.
- The library includes the public-domain **WEB, RV, YLT, DARBY, and ASV**
  editions; `fetch-ebible-list.js` keeps them even if eBible’s CSV flags change.
- The scripture browser’s translation picker is now a searchable
  Popover + Command combobox. Typing `WEB` or `World` filters the list, and the
  active translation is checked and highlighted.
- Military Fast format uses no space between book and chapter and one space
  before the verse: `REV22 10`, `PSA10 9`, `1PET2 10`. These bypass smart
  splitting.
- Zero-space forms such as `jn316` and `rev2010` still use database-validated
  smart splitting.
- The search placeholder is `REV22 10 or JN3 16`, with the hint
  “Type Book+Chapter, Space, Verse. Example: REV22 10”.

Audit result for the bundled database: 29 complete 66-book translations,
including KJV, ASV, RV, WEB, YLT, DARBY, BSB, and the Messianic editions.
The remaining entries are intentionally partial editions (for example
Septuagint, Tanakh-only, or New-Testament-only).

## Phase 20 — Audio Capture and Sermon Notes

- The former Live Transcript pane is now **Audio Capture**:
  - the top is a dark rounded console with centered white frequency bars that
    read real microphone amplitude through the Web Audio API;
  - the bars pulse while listening and settle flat/dim while stopped;
  - the bottom is a separate rounded control card with a full-width pill
    button, green on standby and red while recording.
  - Continuous transcript text is no longer rendered.
- The former Recent Detections pane is now **Sermon Notes**:
  - the engine accumulates every finalized transcript segment for the session;
  - on `STOP_LISTENING` it sends
    `{"type":"SESSION_SUMMARY","text":"…"}` over the WebSocket;
  - React fills the notes pane from that message;
  - the header has **Copy sermon notes** (with a “Copied!” toast) and
    **Clear Notes**.
- The visualizer is canvas-based and responds to the listening state, so it
  animates only while audio capture is active.

### Drag a verse into the queue

- Verse rows in the Scripture browser are draggable.
- While dragging, a floating preview card with an opaque grey `#1b1b1f`
  background and a thick black border follows the pointer.
- Dragging uses pointer events rather than HTML5 drag-and-drop so it also
  works inside the desktop WKWebView shell.
- Drop the verse anywhere over the **Queue** panel to append it. The queue
  shows a dashed blue drop target while the verse is held over it.
- Dropping a verse that is already queued is a no-op.

## Phase 21 — Record / Transcribe (superseded by Phase 30)

- The single Audio Capture button is now two horizontal controls:
  - **Record / Stop**: green while idle, red while recording, and
    **Starting...** while the engine loads SenseVoice and opens the device.
  - **Transcribe**: disabled until a recording exists; it turns into
    **Processing...** with a spinner while offline transcription runs.
- `START_RECORDING` opens the microphone and writes a 16 kHz mono PCM16 WAV
  (default `zoe_sermon.wav` in the system temp directory, override with
  `ZOE_RECORDING_PATH`).
- `STOP_RECORDING` flushes the final partial 80 ms chunk, closes the WAV, and
  sends `{"type":"AUDIO_SAVED","path":"…","duration":…,"frames":…}`.
- `TRANSCRIBE_AUDIO` filters clips up to 60 seconds with Silero VAD so room
  noise cannot become text. Longer recordings are decoded in roughly
  30-second windows, nudging each boundary to the quietest point within two
  seconds so words are not cut in half. Near-silent windows are skipped with
  `ZOE_TRANSCRIBE_MIN_RMS` (defaults to `ZOE_RMS_THRESHOLD`, `0.010`).
- The full text is sent as `SESSION_SUMMARY`; React fills Sermon Notes and
  re-enables both buttons.
- Recording a second time overwrites the previous WAV.

## Phase 22 — Slides and Songs

- **Slides** stores custom announcements in `studio.db` with `id`, `title`,
  `content`, `background_color`, plus imported `media_path`, `media_type`, and
  `media_name`.
  - The left pane lists saved slides and has the **Add image or video** button.
    Imported files are saved as media slides in the **Media library** below the
    slide list; click a media tile to present it immediately.
  - PNG, JPG, WEBP, GIF, BMP, MP4, MOV, M4V, and WEBM are supported.
  - Images and videos are streamed through Tauri's asset protocol, so large
    files are not base64-encoded into the WebView. Videos loop muted.
  - The right pane edits the selected slide's title, body, and background color,
    and can replace or remove its media.
  - A live 16:9 preview updates as you type and shows the imported media.
  - **Present** or **Space** sends the selected slide to the Live Display and
    projector. Leave the title and body empty to present a design or video on
    its own.
- **Songs** stores `id`, `title`, `author`, and multiline `lyrics` in the same
  studio database.
  - The left pane has a search field and song list; the right pane edits the
    title, author, and lyrics.
  - **Import Song** opens a paste dialog for title, author, and lyrics.
  - **Present** or **Space** sends the lyrics to the Live Display and projector.
- `studio.db` lives beside `bible.db` in the app config directory. Keeping it
  separate means a Bible update never overwrites user-created slides or songs.
- The projector and Live Display use one typed payload:
  `VERSE`, `SLIDE`, or `SONG`. Verses render largest, songs slightly smaller
  with preserved line breaks, and slides are centered and bold on their chosen
  background.
- `Space`, `Escape`, and `ArrowUp` / `ArrowDown` work in all three tabs.
  Switching tabs resets the active selection to the first item in that tab.

## Phase 23 — Premium splash screen

- `src-tauri/splash.html` is a 900 × 600 undecorated startup window with a
  40/60 split: a dark-blue mountain-matched left panel and a mountain-image-only
  right panel, flush with no gap.
- The left panel uses the Zoe Room logo and wordmark, **Zoe Room**, **AI
  Presentation Engine**, a thin divider, version/copyright, a blinking
  initialization status, and a thin light-blue loading bar along the bottom
  edge.
- The right panel uses `public/splash-mountain.jpg` full-bleed. Replace that
  file with another image to customise the splash.
- The main React window loads at splash size behind the splash. React emits
  `app_ready` after a short ~250 ms grace period, so the splash never blocks the
  UI; the Bible database and AI engine finish loading in the visible window.
- Rust waits for `app_ready`, keeps the splash visible for a brief ~350 ms
  minimum, runs a fast CSS finish animation, closes the splash, and reveals
  the main window.
- A 15-second Rust fallback and a 12-second React fallback reveal the main
  window if a dependency fails, so the app never stays stuck on the splash.
- Vite serves `src-tauri/splash.html` at `/splash.html` in development and
  emits it into `dist/splash.html` for production.

## Phase 24 — Production release

- Product name: **Zoe Studio Lite**; version `1.0.3`; identifier
  `com.zoestudio.lite`.
- The Windows MSI uses the `en-US` WiX language.
- `NSMicrophoneUsageDescription` is present in `src-tauri/Info.plist`.
- `.github/workflows/release.yml` builds on `v*` tags:
  - macOS Universal: builds the Python engine for Apple Silicon and Intel,
    bundles both engines as resources, and produces one `.dmg` that runs
    natively on both architectures.
  - Windows x64: sidecar `.exe` + `npm run tauri build` → `.msi` and `.exe`.
- The `v1.0.3` workflow produces:
  - `Zoe Studio Lite_1.0.3_universal.dmg`
  - `Zoe Studio Lite_1.0.3_x64_en-US.msi`
  - `Zoe Studio Lite_1.0.3_x64-setup.exe`
  These are uploaded as the `zoe-studio-lite-macos-universal` and
  `zoe-studio-lite-windows-x64` workflow artifacts.
- Both macOS engines are packaged under `Contents/Resources/binaries/`; the
  matching slice is selected at runtime from `target_arch`. This avoids
  lipo-ing PyInstaller one-file executables, which cannot be merged safely.
- The large Bible database is not committed. The workflow downloads the
  `runtime-assets` GitHub release before building.
- On first launch, the app migrates slides, songs, media, and the warm Bible
  database from the old development identifier
  `com.daminathan.zoe-studio-lite` into `com.zoestudio.lite`.

## Phase 30 — Muse realtime streaming (superseded by Phase 54)

- **Record** opens the microphone; detected speech turns stream 16 kHz mono PCM
  to `wss://api.meta.ai/v1/asr/realtime`; **Stop** sends `endStream` and
  releases the microphone.
- Muse partials are cumulative: the gray interim line is replaced in place, and
  each `speechComplete` turn is appended as white settled text.
- The handshake biases all 66 Bible book names. The engine rotates the session
  near Muse's 60 minute cap and reconnects automatically after a close; the
  transcript panel shows a **RECONNECTING** badge and status while it does.
- Settled text runs through the local deterministic parser / phonetic
  normalizer and the offline SQLite Bible. Only the speech-to-text hop leaves
  the machine.
- Add the key under **Settings → Muse API key**. It is stored in
  `localStorage` on this computer.
- This replaces Phase 21's WAV Record/Transcribe workflow; the Audio Capture
  and Sermon Notes panels have been removed.

## Phase 31 — Local VAD cost gate (superseded by Phase 37)

- A local Silero VAD runs on the CPU for every microphone chunk, so silence
  never opens a Muse session and is never billed.
- Speech onset includes 300 ms of pre-roll. A 300 ms pause closes the turn and
  finalizes its short Muse session with `endStream`; the next words open a new
  session.
- The Live Transcript footer now reads "Listening for speech. Only your voice
  is sent to Muse."
- The engine logs a per-recording counter, for example
  `Local VAD summary: 12 speech turns, sent 48.3s of speech, skipped 351.7s of
  silence (88% saved)`.
- If the VAD model cannot load, the engine falls back to an RMS energy gate so
  recording still works, and logs a warning.

## Phase 34 — Instant latency and strict cost protection (superseded by Phase 37)

- The engine keeps a **10-second local audio ring** but only uploads confirmed
  speech; silence and background noise never reach Muse.
- Speech must last **500 ms** before a session opens, so a cough or chair squeak
  is ignored and counted in the log.
- Confirmed turns send **1.5 s of pre-speech context**, then stream live audio.
- A **150 ms pause** ends the turn immediately with `endStream`, so the final
  transcript and detection arrive without the old 300 ms wait.
- During silence the engine keeps a pre-connected TCP socket to Muse. TLS and
  the WebSocket upgrade still happen only after speech is confirmed.
- The log summary now includes ignored noise bursts, for example:
  `Local VAD summary: 12 speech turns, 2 noise bursts ignored, sent 48.3s of
  speech, skipped 351.7s of silence (88% saved)`.

## Phase 37 — Direct Muse streaming (superseded by Phase 54)

- **Record** opens one Muse WebSocket immediately and streams 80 ms PCM blocks
  continuously until **Stop** sends `endStream`.
- The local VAD gate, 10-second ring, silence cutoff and pre-warm logic are
  removed. Muse performs its own endpointing.
- Partial `TRANSCRIPT_LIVE` text is displayed immediately and also parsed for
  scripture references, so `DETECTION` can fire before `speechComplete`.
- The Live Transcript footer reads "Streaming to Muse. Text appears while you
  speak." No silence/cost summary is logged.

## Phase 38 — Production reliability

- Muse TLS now uses the CA bundle shipped with **certifi** (pinned in
  `zoe-engine/requirements.txt` and collected by the PyInstaller spec), so
  `wss://` verification no longer depends on the build machine's OpenSSL
  directory.
- The Rust backend supervises the sidecar. If the Python engine exits
  unexpectedly it is restarted after 500 ms, and the Record button recovers as
  soon as the bridge reconnects.
- Engine stdout/stderr is appended to
  `~/Library/Application Support/com.zoestudio.lite/logs/zoe-engine.log`
  (rotated at 2 MB) on macOS, or the equivalent `app_config_dir/logs` path on
  Windows/Linux.
- Microphone streams are stopped on the control thread but closed on the
  streaming worker, avoiding a PortAudio callback race during Stop.
- Release builds ad-hoc sign the app bundle (`signingIdentity: "-"`) and both
  engine sidecars, so an unsigned `arm64` slice cannot be rejected on Apple
  Silicon. Notarization still requires a Developer ID certificate.

## Install

### macOS

1. Download the `.dmg` from the GitHub Actions artifact or release.
2. Open the DMG and drag **Lite Room** into **Applications**.
3. For an ad-hoc/local build, right-click the app and choose **Open**, or use
   **System Settings → Privacy & Security → Open Anyway**.
4. On first launch, click **Record** and allow microphone access when macOS
   asks. If it was denied, enable **Lite Room** under
   **System Settings → Privacy & Security → Microphone**.
5. App data lives in
   `~/Library/Application Support/com.zoestudio.lite` (`bible.db`,
   `studio.db`, `media/`, and `logs/zoe-engine.log`).

### Windows

1. Download the `.msi` or NSIS setup `.exe` from the GitHub Actions artifact or
   release.
2. Run the installer. If SmartScreen appears, choose **More info → Run anyway**.
3. Allow microphone access under
   **Settings → Privacy & security → Microphone** and enable
   **Let desktop apps access your microphone**.
4. If no input is detected, choose the correct microphone as the Windows
   default input device, then restart the app.
5. App data lives in `%APPDATA%\com.zoestudio.lite` (`bible.db`, `studio.db`,
   and `media\`).

### Microphone troubleshooting

- Click **Record** once and wait for the macOS/Windows permission prompt.
- macOS development builds also need microphone access for the terminal or
  editor that launched `npm run tauri dev`.
- Windows only exposes microphone permission to the packaged app after the
  privacy setting above is enabled; a restart of the app is required after
  changing it.
- If the level meter stays flat, confirm the correct input device in the OS
  sound settings and check that no other app is holding the microphone.

## Run

```bash
npm install
npm run bible:build # optional: regenerate the bundled 29-translation DB
npm run dev         # frontend preview; the SQLite library needs the desktop shell
npm run tauri dev   # native desktop app with SQLite, AI, and projector
```

Open `http://localhost:1420/?view=projector` in a second tab to preview the
projector without the native shell. Bible browsing and AI detection require
the native app because they use the bundled SQLite database and sidecar.

Build the frontend and check the Rust side:

```bash
npm run build
cd src-tauri && cargo check
```

### Production build

The packaged app needs the engine sidecar and the bundled `bible.db` (no
speech models are shipped; ASR runs through Deepgram Nova-3). - For local builds, place the engine sidecar and `bible.db` in
  `src-tauri/binaries/` and `src-tauri/resources/` before running:

```bash
# macOS Intel example
cd zoe-engine
.venv/bin/python -m PyInstaller --noconfirm zoe-engine-bin.spec
cp dist/zoe-engine-bin \
   ../zoe-studio-lite/src-tauri/binaries/zoe-engine-bin-x86_64-apple-darwin

cd ../zoe-studio-lite
npm run tauri build

# Ad-hoc sign the resulting app
codesign --force --deep --sign - \
  "src-tauri/target/release/bundle/macos/Zoe Studio Lite.app"
```

For a universal macOS build, place both engine binaries in
`src-tauri/binaries/` (`zoe-engine-bin-aarch64-apple-darwin` and
`zoe-engine-bin-x86_64-apple-darwin`), then build with:

```bash
rustup target add aarch64-apple-darwin x86_64-apple-darwin
npm run tauri build -- --target universal-apple-darwin
```

The app bundles both engines as resources and starts the one matching the
running architecture. On Windows, build with PyInstaller and copy
`zoe-engine-bin.exe` to
`src-tauri/binaries/zoe-engine-bin-x86_64-pc-windows-msvc.exe`, then run
`npm run tauri build -- --bundles msi,nsis`.

The GitHub Actions workflow handles the sidecar and runtime assets
automatically when a `v*` tag is pushed.

## Structure

```text
src/
  App.tsx                     Studio state, search, and projector wiring
  ProjectorView.tsx           Borderless congregation output
  components/top-nav.tsx      Navigation, outputs, themes, dialogs
  components/studio-panel.tsx Shared panel chrome and icon buttons
  components/settings-dialog.tsx Lazy Settings dialog and Church Bible source toggle
  components/scripture-browser-panel.tsx Church wrapper (lazy YouVersion or offline)
  components/scripture-browser-panel.paid.tsx Paid build alias (SQLite only)
  components/panels/          Transcript, detections, display, output,
                              browser, YouVersion reader, and preview panes
  components/ui/              shadcn/ui primitives
  assets/zoe-room-logo.png    Transparent Zoe Room mark
  assets/fonts/               Glacial Indifference OTF files
  components/version-manager.tsx Installed-version browser in Settings
  data/ebible-translations.json  Redistributable English eBible catalogue
  data/bible.ts               Types, reference parsing, and book aliases
  hooks/use-bible.ts          SQLite chapter/reference/search queries
  hooks/use-versions.ts       Installed translation metadata
  hooks/useKeyboardShortcuts.ts Global operator shortcut listener
  hooks/useZoeSocket.ts       WebSocket bridge, transcript, detection, AI state
  lib/projector.ts            Projector window, events, and fallbacks
  index.css                   Tailwind theme and responsive studio grid
scripts/fetch-ebible-list.js  Download and filter the eBible catalogue
scripts/download-and-convert.js USFX zip → SQLite Bible conversion
src-tauri/binaries/           Packaged Deepgram engine sidecar (~26 MB)
src-tauri/resources/bible.db  29-translation SQLite Bible
src-tauri/splash.html         Premium startup window (Vite serves at /splash.html)
src-tauri/Info.plist          Microphone usage description
src-tauri/entitlements.plist  Audio-input entitlement
public/splash-mountain.jpg    Splash artwork (replace to customise)
public/fonts/                 Glacial Indifference for the splash
.github/workflows/release.yml macOS + Windows tagged release builds
src-tauri/                    Tauri 2 desktop shell, bible.db, sidecar
```

## Next up

- Add in-app Bible library management (import/remove custom USFX files).
- Persist the selected translation and queue/history state.
- Add real multi-output support.
