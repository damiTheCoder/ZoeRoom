"""End-to-end harness for Zoe Engine.

Modes
-----
default      Capture the microphone for 60 seconds (requires Zoe Studio).
--text       Read lines from stdin, parse each one, queue it and trigger the
             display.  No microphone and no SenseVoice model are required,
             which makes the parser + HTTP path easy to test.
--wav PATH   Stream a 16 kHz mono WAV file through SenseVoice (useful on a
             machine without microphone permission).

Zoe Studio must be running and listening on http://127.0.0.1:17890
(``/queue-verse`` and ``/trigger-display``).
"""

from __future__ import annotations

import argparse
import logging
import sys
import time
from typing import Optional, Sequence

import requests

from config import SENSEVOICE_MODEL_DIR, ZOE_ENDPOINT
from main import ReferenceDeduplicator, run_audio_samples, run_microphone
from scripture_parser import extract_reference, format_reference
from zoe_client import send_reference, trigger_display

LOGGER = logging.getLogger("zoe.e2e")


def check_endpoint() -> bool:
    """Probe Zoe Studio.  A GET returns 405, which still proves it is alive."""
    try:
        response = requests.get(ZOE_ENDPOINT, timeout=3)
    except requests.RequestException as exc:
        LOGGER.error(
            "Zoe Studio is not reachable at %s: %s", ZOE_ENDPOINT, exc
        )
        LOGGER.error(
            "Start Zoe Studio first, then re-run this test. See README.md."
        )
        return False
    LOGGER.info(
        "Zoe Studio reachable at %s (probe HTTP %s)",
        ZOE_ENDPOINT,
        response.status_code,
    )
    return True


def run_text_mode(no_dedup: bool) -> int:
    dedup = ReferenceDeduplicator()
    detected = sent = 0

    print("Text mode. Type one reference per line; Ctrl+D to finish.", flush=True)
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue

        print(f"\nLINE:     {line!r}", flush=True)
        parsed = extract_reference(line)
        if parsed is None:
            print("PARSED:   rejected (see warning above)", flush=True)
            continue

        reference = format_reference(parsed)
        print(f"PARSED:   {parsed}", flush=True)
        detected += 1

        if not no_dedup and not dedup.should_send(reference, time.monotonic()):
            print(f"SKIPPED:  duplicate {reference!r}", flush=True)
            continue

        print(f"SENDING:  {reference!r}", flush=True)
        if send_reference(
            str(parsed["book"]),
            int(parsed["chapter"]),
            int(parsed["verse_start"]),
            int(parsed["verse_end"]),
        ):
            sent += 1
            dedup.mark_sent(reference, reference, line, time.monotonic())
            print("QUEUED:   HTTP 200 from Zoe Studio", flush=True)
            # Text mode is an operator tool, so display immediately instead of
            # waiting for the automatic 2 second quiet period.
            if trigger_display():
                print("DISPLAY:  HTTP 200 from Zoe Studio", flush=True)
            else:
                print("DISPLAY:  trigger failed (see error above)", flush=True)
        else:
            print("RESULT:   queue failed (see error above)", flush=True)

    print(
        f"\nDone. detected={detected} sent={sent}",
        flush=True,
    )
    return 0 if sent or detected == 0 else 1


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Zoe Engine end-to-end test")
    parser.add_argument(
        "--text", action="store_true", help="Read references from stdin"
    )
    parser.add_argument("--wav", default=None, help="Stream a WAV file instead")
    parser.add_argument(
        "--duration", type=float, default=60.0, help="Microphone duration (s)"
    )
    parser.add_argument("--device", type=int, default=None)
    parser.add_argument("--model", default=SENSEVOICE_MODEL_DIR)
    parser.add_argument("--quiet", action="store_true")
    parser.add_argument(
        "--no-dedup", action="store_true", help="Disable duplicate suppression"
    )
    parser.add_argument("--verbose", action="store_true")
    args = parser.parse_args(argv)

    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)-7s %(name)s: %(message)s",
        datefmt="%H:%M:%S",
    )

    if not check_endpoint():
        return 2

    if args.text:
        return run_text_mode(args.no_dedup)

    if args.wav:
        import soundfile as sf

        audio, sample_rate = sf.read(
            args.wav, dtype="float32", always_2d=True
        )
        if sample_rate != 16000:
            LOGGER.error(
                "WAV must be 16 kHz mono; got %s Hz. Use afconvert/ffmpeg.",
                sample_rate,
            )
            return 2
        samples = audio[:, 0]
        LOGGER.info("Loaded %d samples from %s", len(samples), args.wav)
        state = run_audio_samples(
            samples, model_dir=args.model or None, quiet=args.quiet
        )
        return 0 if state.sent else 1

    state = run_microphone(
        duration=args.duration,
        device=args.device,
        model_dir=args.model or None,
        quiet=args.quiet,
    )
    return 0 if state.sent else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(130)
