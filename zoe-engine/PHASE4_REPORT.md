# Zoe Studio — Phase 4 Report

Status: **complete**. Zoe Studio can now start and stop live microphone
capture without restarting the engine:

- the Python engine starts **idle** and listens for `START_LISTENING` /
  `STOP_LISTENING` on stdin,
- `START_LISTENING` lazily loads Earlybird and opens the microphone,
- `STOP_LISTENING` stops the stream and releases the audio device,
- the Java process manager keeps the child's stdin open, sends the commands and
  turns `ZOE_EVENT:` lines into UI state, and
- the footer has a **Zoe AI Listen** toggle that shows Starting / LIVE / Failed.

No LLM is used. The deterministic parser and the existing HTTP endpoint are
unchanged.

## Java changes

| File | Change |
| --- | --- |
| `zoe-studio/src/main/java/org/praisenter/ui/ZoeProcessManager.java` | Retains the child stdin writer, adds `setListening(boolean)`, `State`, `getState()` and state listeners; parses `ZOE_EVENT:` lines; resets to `STOPPED` on crash/restart |
| `zoe-studio/src/main/java/org/praisenter/ui/FooterPane.java` | New **Zoe AI Listen** `ToggleButton` in the always-visible footer; ON → `setListening(true)`, OFF → `setListening(false)`; labels and colours for Starting/LIVE/Failed |
| `zoe-studio/src/main/java/org/praisenter/ui/LifecycleHandler.java` | Unchanged start/stop wiring from Phase 3 (still starts the engine idle and stops it on shutdown) |

### State model

```text
STOPPED   engine running, microphone closed
STARTING  START_LISTENING sent; model loading / device opening
LISTENING microphone open, audio streaming
FAILED    model or microphone error, or the engine is not running
```

`setListening(true)` is optimistic: it moves to `STARTING` immediately and the
engine confirms with `LISTENING_STARTED` or `LISTENING_FAILED`. A crash always
resets the state to `STOPPED` before the 5-second restart.

## Python changes

| File | Change |
| --- | --- |
| `zoe-engine/main.py` | New `MicrophoneListener` worker; stdin command loop in `--headless`; `ZOE_EVENT:` reporting; lazy Earlybird loading; clean stop/EOF/signal handling |
| `zoe-engine/README.md` | Phase 4 stdin protocol, events, toggle behaviour, troubleshooting and file layout |

### Stdin / stdout protocol

Commands (one per line, case-insensitive):

```text
START_LISTENING
STOP_LISTENING
PING
```

Events (stdout, one per line):

```text
ZOE_EVENT: READY
ZOE_EVENT: LISTENING_STARTING
ZOE_EVENT: LISTENING_STARTED
ZOE_EVENT: LISTENING_STOPPED
ZOE_EVENT: LISTENING_FAILED <reason>
ZOE_EVENT: PONG
```

The listener uses one condition-driven worker thread. The **last command
wins**, so rapid ON/OFF toggling and a STOP that arrives while the model is
loading are both handled without spawning threads or leaving the device open.

## Verification

### 1. Clean Java build

```text
$ mvn clean install
Tests run: 53, Failures: 0, Errors: 0, Skipped: 0
BUILD SUCCESS
```

### 2. Headless protocol

```text
ZOE_EVENT: READY
ZOE_EVENT: PONG
Unknown command: 'BOGUS'
stdin closed; shutting down.
Zoe Engine stopped.
```

Closing stdin (parent exit) shuts the engine down cleanly with exit code 0.

### 3. Microphone start / stop

`START_LISTENING` loaded Earlybird, opened the default device and streamed
transcripts; `STOP_LISTENING` released it:

```text
ZOE_EVENT: LISTENING_STARTING
Loading Earlybird model sahilmahendrakar/Earlybird-29M ...
Earlybird ready.
Listening on device default at 16000 Hz, 80 ms chunks.
ZOE_EVENT: LISTENING_STARTED
[   0.08s] ...
Microphone stop requested.
Microphone session stopped.
ZOE_EVENT: LISTENING_STOPPED
```

### 4. STOP during model load

A STOP sent while the model was still loading was honoured; the microphone was
never opened:

```text
Loading Earlybird model ...
Earlybird ready.
Stop requested before the microphone opened.
ZOE_EVENT: LISTENING_STOPPED
```

### 5. Microphone failure

An invalid device (`--device 999`) is reported to Java and does not crash the
engine or the app:

```text
ZOE_EVENT: LISTENING_FAILED microphone error: Error querying device 999
ZOE_EVENT: PONG
```

### 6. Java ↔ Python control and crash recovery

A small harness drove the real `ZoeProcessManager`:

```text
STATE STOPPED
RUNNING true
STATE STARTING
SEND_START true
STATE LISTENING
STATE_AFTER_START LISTENING
STATE STOPPED
SEND_STOP true
STATE_AFTER_STOP STOPPED
```

Force-killing the engine while listening reset the state immediately, then the
watchdog restarted it:

```text
STATE_BEFORE_CRASH LISTENING
KILLING 7612
STATE STOPPED
STATE_AFTER_CRASH STOPPED
RUNNING_AFTER_RESTART true
```

### 7. Spoken reference → display (model + parser + HTTP)

A clean 16 kHz mono WAV of the spoken phrase *“Psalm twenty three”* was streamed
through the real Earlybird model. The reference cleared the confidence gate,
was POSTed and was displayed by Zoe Studio:

```text
WARNING zoe.engine: Confidence gate rejected 'Psalms 23' (min 0.84 < 0.85; ...)
INFO zoe.engine: Accepting 'Psalms 23' with moderate confidence 0.87 (target 0.90)
INFO zoe.engine: Detected reference: 'Psalms 23'
INFO zoe.client: POST http://127.0.0.1:17890/show-verse {'reference': 'Psalms 23'} -> HTTP 200 {"status":"ok"}
INFO zoe.engine: Finished file. detected=1 sent=1 confidence_rejected=9 duplicate_suppressed=3
```

Zoe Studio side:

```text
INFO ZoeControlServer.showVerse:219 Resolved 'Psalms 23' to 6 verse(s), title 'Psalms 23', text length 612.
INFO ZoeControlServer.showVerse:232 Displayed 'Psalms 23' (6 verses) from 'King James Version' on display 'Projector'
```

This proves the complete perception path (speech → Earlybird → deterministic
parser → confidence gate → HTTP 200 → display) without an LLM.

### 8. Parser tests

```text
$ .venv/bin/python -m pytest -q test_scripture_parser.py
16 passed, 91 subtests passed
```

## Test-input limitation: speaker-to-microphone TTS

Live microphone capture was verified with real audio (the engine streamed
transcripts and released the device). Positive detection through the
**built-in microphone while playing macOS `say` through the speakers** was not
achieved, because the 29M model is uncertain on synthetic speech and the
confidence gate is intentionally strict (every reference word must be
`>= 0.85`).

Representative output:

```text
[13.84s] 2016, I'm going to just go to America. John 3, 16.
         John 0.89 | 3, 0.28 | 16. 0.59
WARNING zoe.scripture: Rejected comma/list reference: 'John 3, 16'

[15.84s] ... John chapter 3, verse 16.
         John 0.36 | chapter 0.56 | 3, 0.37 | verse 0.98 | 16. 0.41
WARNING zoe.engine: Confidence gate rejected 'John 3:16' (min 0.36 < 0.85; ...)
```

Two separate issues appear here, both by design:

1. The model sometimes inserts a comma between chapter and verse
   (`John 3, 16`). The parser treats a comma between two plain numbers as a
   list and rejects it, matching the Phase 2/3 rule that comma lists are
   unsupported. The parser *does* accept `John chapter three, verse sixteen`
   (comma followed by `verse` is treated as a spoken pause) and it correctly
   produced `John 3:16` from that transcript.
2. The committed word confidence for `three,` was ~0.4–0.5, below the 0.85
   gate. Synthetic TTS is simply hard for this model; the gate rejected it
   rather than displaying a guess.

With clean digital audio (the WAV test above) the same model reached
`min 0.87` and the reference was accepted. A human speaker near the microphone
should be clearer than speaker-to-microphone TTS.

## UI toggle

`FooterPane` adds the control to the always-visible footer:

```java
ToggleButton button = new ToggleButton("Zoe AI Listen");
...
button.selectedProperty().addListener((obs, wasSelected, isSelected) -> {
    if (!isSelected) {
        ZoeProcessManager.setListening(false);
        return;
    }
    ZoeProcessManager.setListening(true);
});
```

Engine state updates are applied on the JavaFX thread:

```text
STARTING   "Zoe AI Starting..."  orange, selected
LISTENING  "Zoe AI LIVE"         red, selected
FAILED     "Zoe AI Failed"       dark red, unselected
STOPPED    "Zoe AI Listen"       default, unselected
```

The toggle is disabled when `-Dzoe.ai.enabled=false`. A `syncing` guard prevents
engine-driven label/selection updates from being echoed back as user commands,
and the state listener is removed when the footer leaves the scene.

> **Visual capture limitation.** This machine has a single 1280×800 display.
> `LifecycleHandler.MIN_HEIGHT` is 800 and macOS reserves a 25 px menu bar, so
> the 800 px-tall window always extends ~25 px below the screen and the footer
> is clipped. The main window also cannot be resized below 800 px. Full-screen
> and window-region screenshots therefore show the slide content but not the
> footer. The toggle is constructed and its state transitions are verified
> through the process-manager harness; a screenshot needs a taller display or a
> temporarily reduced minimum window height.

## Notes

- The engine starts in ~2 seconds because `--headless` does not import/load
  Earlybird until the first `START_LISTENING`.
- A microphone failure is reported as `LISTENING_FAILED`, turns the toggle to
  `Zoe AI Failed`, and does not restart the process.
- Comma lists remain unsupported by design; ranges and chapter-only references
  continue to work.
- The existing endpoint (`POST /show-verse`) is unchanged.
