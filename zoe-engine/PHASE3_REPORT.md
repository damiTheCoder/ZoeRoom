# Zoe Studio — Phase 3 Report

Status: **complete**. Zoe Studio now:

- accepts single verses, verse ranges and chapter-only references,
- launches the Python Zoe Engine automatically as a child process,
- forwards engine logs into the Zoe Studio log,
- restarts a crashed engine after 5 seconds (max 5 attempts), and
- kills the engine when Zoe Studio shuts down.

No LLM is used. The parser remains fully deterministic.

## Java changes

| File | Change |
| --- | --- |
| `zoe-studio/src/main/java/org/praisenter/ui/ZoeControlServer.java` | Range/chapter parsing, multi-verse lookup, combined text and titles |
| `zoe-studio/src/main/java/org/praisenter/ui/ZoeProcessManager.java` | New: ProcessBuilder lifecycle, log pump, watchdog, shutdown hook |
| `zoe-studio/src/main/java/org/praisenter/ui/LifecycleHandler.java` | Starts the engine after the HTTP server; stops it during disposal |
| `zoe-studio/src/main/java/org/praisenter/data/bible/BibleReferenceSet.java` | Detects consecutive verse ranges for a correct `John 3:16-18` title |

### Endpoint formats

```text
John 3:16          single verse
John 3:16-18       verse range (also "16 to 18" / "16 through 18")
Psalm 23           whole chapter (singular "Psalm" is normalised to "Psalms")
John 3:16,17       rejected with HTTP 400
```

### Process manager configuration

```bash
-Dzoe.ai.enabled=false              # disable the Python child process
-Dzoe.engine.dir=/path/to/zoe-engine # explicit checkout location
```

If `zoe.engine.dir` is not set, the manager walks upward from the JVM working
directory and the packaged app location looking for `zoe-engine/main.py`.

## Python changes

| File | Change |
| --- | --- |
| `zoe-engine/scripture_parser.py` | New return shape `{book, chapter, verse_start, verse_end}`; ranges and chapters accepted; comma lists still rejected |
| `zoe-engine/zoe_client.py` | Sends `John 3:16`, `John 3:16-18` or `Psalm 23` |
| `zoe-engine/main.py` | New `--headless` mode; sends `verse_start`/`verse_end` |
| `zoe-engine/test_e2e.py` | Updated for the new parser/client shape |
| `zoe-engine/test_scripture_parser.py` | Ranges and chapters are now valid; malformed ranges/lists still tested |
| `zoe-engine/README.md` | Phase 3 usage, endpoint formats and Java properties |

Chapter-only references use `verse_start = 1` and `verse_end = 999`; the Java
backend iterates the real chapter verses, so the sentinel never indexes a real
verse.

## Verification

### 1. Clean Java build

```text
$ mvn clean install
Tests run: 53, Failures: 0, Errors: 0, Skipped: 0
BUILD SUCCESS
```

### 2. Java auto-starts the Python engine

```text
INFO ... ZoeControlServer.start:95 Zoe control server listening on http://127.0.0.1:17890/show-verse
INFO ... ZoeProcessManager.launch:147 Zoe Engine started (pid 7219, dir '/Users/daminathan/Desktop/Zoe Studio/zoe-engine', command '.../.venv/bin/python -u main.py --headless').
INFO ... [zoe-engine] Zoe Engine started in headless mode. Waiting for shutdown...
```

### 3. Endpoint requests

```text
$ curl -X POST ... -d '{"reference":"John 3:16"}'
{"status":"ok"}
HTTP 200

$ curl -X POST ... -d '{"reference":"John 3:16-18"}'
{"status":"ok"}
HTTP 200

$ curl -X POST ... -d '{"reference":"Psalm 23"}'
{"status":"ok"}
HTTP 200
```

Zoe Studio resolved and displayed the combined content:

```text
Resolved 'John 3:16' to 1 verse(s), title 'John 3:16', text length 141.
Displayed 'John 3:16' (1 verse) from 'King James Version' on display 'Projector'

Resolved 'John 3:16-18' to 3 verse(s), title 'John 3:16-18', text length 426.
Displayed 'John 3:16-18' (3 verses) from 'King James Version' on display 'Projector'

Resolved 'Psalm 23' to 6 verse(s), title 'Psalms 23', text length 612.
Displayed 'Psalm 23' (6 verses) from 'King James Version' on display 'Projector'
```

The combined text lengths confirm all verses were passed to the template, not
just the first verse. The range title is `John 3:16-18`; the chapter title is
`Psalms 23`.

> macOS Screen Recording permission is not available to this terminal, so a
> projector screenshot could not be captured. The `displaySlide` call,
> `Displayed ...` logs and the combined text lengths above verify the content
> that was sent to the template.

### 4. Python parser + HTTP client

```text
LINE:     'John 3:16'
PARSED:   {'book': 'John', 'chapter': 3, 'verse_start': 16, 'verse_end': 16}
RESULT:   HTTP 200 from Zoe Studio

LINE:     'John 3:16-18'
PARSED:   {'book': 'John', 'chapter': 3, 'verse_start': 16, 'verse_end': 18}
RESULT:   HTTP 200 from Zoe Studio

LINE:     'Psalm 23'
PARSED:   {'book': 'Psalms', 'chapter': 23, 'verse_start': 1, 'verse_end': 999}
SENDING:  'Psalms 23'
RESULT:   HTTP 200 from Zoe Studio

LINE:     'John 3:16,17'
WARNING zoe.scripture: Rejected comma/list reference: 'John 3:16,17'
Done. detected=3 sent=3
```

### 5. Watchdog restart

The Python process was force-killed while Zoe Studio stayed running:

```text
WARN  Zoe Engine exited unexpectedly with code 137.
INFO  Restarting Zoe Engine in 5 seconds (attempt 1/5).
INFO  Zoe Engine started (pid 6929, ...)
```

### 6. Shutdown

```text
before: java=6870 python=6929
after:  java=gone python=gone
port free
```

### 7. Disable switch

```text
INFO ZoeProcessManager.start:51 Zoe AI engine is disabled (zoe.ai.enabled=false).
no python child
```

### 8. Parser tests

```text
$ .venv/bin/python -m pytest -q test_scripture_parser.py
16 passed, 91 subtests passed
```

## Notes

- `--headless` intentionally skips the microphone and Earlybird so the Java
  child starts in about 2 seconds and cannot fail because of an audio device.
  Standalone `python main.py` still runs the full microphone pipeline.
- The engine log is merged stdout/stderr with a `[zoe-engine]` prefix.
- If the engine directory cannot be found, Zoe Studio logs a warning and keeps
  running; the HTTP endpoint remains usable.
- Comma lists remain unsupported by design.
