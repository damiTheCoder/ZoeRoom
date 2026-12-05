# Zoe Engine — Phase 2 Report

> **Phase 3 supersedes parts of this report:** ranges and chapter-only
> references are now supported. See `PHASE3_REPORT.md` for the current
> endpoint formats and process integration.

Status: **complete**. Zoe Engine captures microphone audio (or a WAV/text
harness), transcribes with Earlybird-29M, parses scripture references with
deterministic rules only, applies a confidence gate and deduplication, and
POSTs `{"reference": "Book Chapter:Verse"}` to Zoe Studio.

No LLM is called anywhere in this phase, and no Zoe Studio Java code was
modified.

## Files

| File | Purpose |
| --- | --- |
| `config.py` | Endpoint, audio, Earlybird, confidence, dedup and HTTP constants |
| `main.py` | Microphone loop, Earlybird stream integration, gate, dedup |
| `scripture_parser.py` | Deterministic reference parser (all 66 books) |
| `zoe_client.py` | HTTP POST client with 3 s timeout |
| `test_e2e.py` | 60 s mic harness plus `--text` and `--wav` modes |
| `test_scripture_parser.py` | 13 test methods / 75 subtests |
| `earlybird.py` | Vendored official Earlybird module (MIT, see `NOTICE.md`) |
| `compat.py` | torch 2.2.2 shims for Intel macOS |
| `patch_transformers.py` | Relaxes transformers 5.2.0's `torch >= 2.4` check |
| `requirements.txt` | Pinned runtime and test dependencies |
| `README.md` | Install, run, configuration and troubleshooting |
| `NOTICE.md` | Third-party attribution |

## Environment

- Python 3.12.16 in `zoe-engine/.venv`
- `torch==2.2.2` (last Intel macOS x86_64 wheel)
- `transformers==5.2.0` (first release with Moonshine streaming)
- `numpy==1.26.4`, `sounddevice==0.5.6`, `soundfile==0.14.0`,
  `requests==2.34.2`, `safetensors==0.8.0`, `huggingface-hub==1.33.0`
- Zoe Studio running on `http://127.0.0.1:17890/show-verse`

Intel macOS compatibility steps (documented in the README):

```bash
pip install -r requirements.txt
python patch_transformers.py
```

`kernels` must be absent or `< 0.11`; it is not needed by Earlybird.

## End-to-end: text mode (parser + HTTP)

```bash
cd zoe-engine
printf 'John 3:16\nPsalm 23\nJohn 3:16-18\nJohn 3:16,17\n' \
  | .venv/bin/python test_e2e.py --text
```

Observed output:

```text
22:47:18 INFO    zoe.e2e: Zoe Studio reachable at http://127.0.0.1:17890/show-verse (probe HTTP 405)
Text mode. Type one reference per line; Ctrl+D to finish.

LINE:     'John 3:16'
PARSED:   {'book': 'John', 'chapter': 3, 'verse': 16, 'raw': 'John 3:16'}
SENDING:  'John 3:16'
22:47:18 INFO    zoe.client: POST http://127.0.0.1:17890/show-verse {'reference': 'John 3:16'} -> HTTP 200 {"status":"ok"}
RESULT:   HTTP 200 from Zoe Studio

LINE:     'Psalm 23'
22:47:18 WARNING zoe.scripture: Rejected chapter-only reference (not supported yet): 'Psalm 23'
PARSED:   rejected (see warning above)

LINE:     'John 3:16-18'
22:47:18 WARNING zoe.scripture: Rejected range reference (not supported yet): 'John 3:16-18'
PARSED:   rejected (see warning above)

LINE:     'John 3:16,17'
22:47:18 WARNING zoe.scripture: Rejected comma/list reference (not supported yet): 'John 3:16,17'
PARSED:   rejected (see warning above)

Done. detected=1 sent=1
```

Zoe Studio confirmed the display update:

```text
INFO 2026-12-03T22:47:18,418 [JavaFX Application Thread]
org.praisenter.ui.ZoeControlServer.showVerse:210
Displayed 'John 3:16' from 'King James Version' on display 'Projector'
```

## End-to-end: real Earlybird audio (`--wav`)

The WAV harness streams a 16 kHz mono file through the real model. This run
shows Earlybird's confidence for the reference improving from `0.84` to
`0.90`, then the HTTP send:

```text
[   3.36s] Psalm 23 verse 1, Psalm 23 verse 1
           Psalm 0.89 | 23 0.67 | verse 0.68 | 1, 0.46 | Psalm 0.98 | 23 0.92 | verse 0.98 | 1 0.84
22:42:23 WARNING zoe.engine: Confidence gate rejected 'Psalms 23:1' (min 0.84 < 0.85; words: Psalm=0.98, 23=0.92, 1=0.84)
[   3.44s] Psalm 23 verse 1, Psalm 23 verse 1
           Psalm 0.77 | 23 0.53 | verse 0.60 | 1, 0.43 | Psalm 0.94 | 23 0.91 | verse 0.97 | 1 0.90
22:42:23 INFO    zoe.engine: Detected reference: 'Psalms 23:1'
22:42:23 INFO    zoe.engine:   words: Psalm=0.94, 23=0.91, 1=0.90
22:42:23 INFO    zoe.client: POST http://127.0.0.1:17890/show-verse {'reference': 'Psalms 23:1'} -> HTTP 200 {"status":"ok"}
22:42:23 INFO    zoe.engine: Sent 'Psalms 23:1' to Zoe Studio
```

The transcript was `Psalm 23 verse 1, Psalm 23 verse 1`; the parser selected
the final occurrence and normalised `Psalm` to the canonical `Psalms`.

The source audio was generated with macOS TTS:

```bash
say -v Samantha -r 150 -o /tmp/p_2.aiff \
  "Psalm twenty three verse one. Psalm twenty three verse one."
afconvert -f WAVE -d LEI16@16000 -c 1 /tmp/p_2.aiff /tmp/p_2.wav
.venv/bin/python test_e2e.py --wav /tmp/p_2.wav
```

## Unit tests

```text
$ .venv/bin/python -m pytest -q test_scripture_parser.py
.............                                                         [100%]
13 passed, 75 subtests passed in 0.12s
```

Coverage includes written references, spoken numbers, spoken separators,
numbered books, aliases and misrecognitions (`jn`, `first corinthians`,
`revelations`, `philipians`…), surrounding speech, ranges, comma lists,
chapter-only references, invalid chapter/verse numbers and metadata spans.

System Python 3.9 also runs the parser tests without any dependencies:

```text
$ python3 -m unittest -v test_scripture_parser
Ran 13 tests in 0.229s
OK
```

## Behavioural notes

- Only `update.words` is parsed. `update.guess` is printed for debugging and
  never used for a display decision.
- Parsing runs on every 80 ms update because Earlybird may refine word
  confidence without changing the transcript.
- The gate covers the book name and chapter/verse numbers, not connector words
  such as “chapter”/“verse”.
- A reference is sent only once per 30 s unless the transcript diverged or the
  reference was repeated.
- A failed POST is not recorded as sent, so the next confident update retries.
- Spoken-number confidence from synthetic TTS is often below 0.85; this is
  Earlybird's reported confidence and the gate intentionally stays
  conservative. Text mode and the WAV run above demonstrate the full path.

## Constraints honoured

- No LLM calls.
- No Zoe Studio Java changes.
- No ranges, comma lists or chapter-only references sent.
- No use of Earlybird's `guess` field for decisions.
