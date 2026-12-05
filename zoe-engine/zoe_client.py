"""HTTP client for the Zoe Studio control endpoints.

Phase 5 uses a two-step display flow:

1. ``POST /queue-verse`` stores the resolved verse in Zoe Studio without
   changing the projector.
2. ``POST /trigger-display`` pushes the queued verse to the projector.
"""

from __future__ import annotations

import logging
from typing import Dict, Optional

import requests

from config import (
    DETECTION_HTTP_TIMEOUT_SECONDS,
    HTTP_DISABLED,
    HTTP_TIMEOUT_SECONDS,
    TRANSCRIPT_HTTP_TIMEOUT_SECONDS,
    ZOE_DETECTION_ENDPOINT,
    ZOE_QUEUE_ENDPOINT,
    ZOE_TRANSCRIPT_ENDPOINT,
    ZOE_TRIGGER_ENDPOINT,
)

LOGGER = logging.getLogger("zoe.client")


def send_reference(
    book: str,
    chapter: int,
    verse_start: int,
    verse_end: Optional[int] = None,
) -> bool:
    """Queue a single verse, verse range or chapter in Zoe Studio.

    Formats are ``Book Chapter:Verse``, ``Book Chapter:Start-End`` and
    ``Book Chapter`` (chapter-only).  Returns ``True`` only for HTTP 200.
    """
    if HTTP_DISABLED:
        # The React studio receives detections over WebSocket instead.
        return True

    if verse_end is None:
        verse_end = verse_start

    if verse_end >= 999:
        reference = f"{book} {chapter}"
    elif verse_start == verse_end:
        reference = f"{book} {chapter}:{verse_start}"
    else:
        reference = f"{book} {chapter}:{verse_start}-{verse_end}"

    return send_reference_string(reference)


def send_reference_string(reference: str) -> bool:
    """Queue an already-formatted reference (used by ``--text`` mode)."""
    if HTTP_DISABLED:
        return True

    payload: Dict[str, str] = {"reference": reference}
    try:
        response = requests.post(
            ZOE_QUEUE_ENDPOINT, json=payload, timeout=HTTP_TIMEOUT_SECONDS
        )
    except requests.RequestException as exc:
        LOGGER.error(
            "Could not reach Zoe Studio at %s: %s", ZOE_QUEUE_ENDPOINT, exc
        )
        return False

    LOGGER.info(
        "POST %s %s -> HTTP %s %s",
        ZOE_QUEUE_ENDPOINT,
        payload,
        response.status_code,
        response.text.strip(),
    )

    if response.status_code != 200:
        body: Optional[object]
        try:
            body = response.json()
        except ValueError:
            body = response.text
        LOGGER.error(
            "Zoe Studio rejected reference %r (HTTP %s): %s",
            reference,
            response.status_code,
            body,
        )
        return False

    return True


def send_detection_event(
    raw: str,
    reference: Optional[str],
    confidence: float,
    passed_gate: bool,
    kind: str = "rejected",
    key: Optional[str] = None,
) -> bool:
    """Report every parsed (or near-parsed) reference candidate.

    This is operator telemetry, not a display decision.  It is sent for
    candidates that fail the confidence gate, chapter-only references, and raw
    text that looks like a reference but could not be parsed.  The Java backend
    forwards it to the React UI over WebSocket.
    """
    if HTTP_DISABLED:
        return True

    payload: Dict[str, object] = {
        "raw": raw or "",
        "reference": reference,
        "confidence": round(float(confidence), 4),
        "passed_gate": bool(passed_gate),
        "kind": kind,
        "key": key or reference or raw or "",
    }
    try:
        response = requests.post(
            ZOE_DETECTION_ENDPOINT,
            json=payload,
            timeout=DETECTION_HTTP_TIMEOUT_SECONDS,
        )
    except requests.RequestException as exc:
        LOGGER.debug(
            "Could not reach Zoe Studio at %s: %s", ZOE_DETECTION_ENDPOINT, exc
        )
        return False

    if response.status_code != 200:
        LOGGER.debug(
            "Zoe Studio rejected detection event %r (HTTP %s): %s",
            payload,
            response.status_code,
            response.text.strip(),
        )
        return False

    LOGGER.debug(
        "Detection event %r -> HTTP 200", payload
    )
    return True


def send_transcript_update(text: str, settled: str = "") -> bool:
    """Send the live transcript preview to Zoe Studio.

    ``text`` is the guessed next-word preview from ``update.guess`` and
    ``settled`` is the committed text from ``update.words``.  The Java backend
    forwards both over WebSocket as ``TRANSCRIPT_LIVE``.
    """
    if HTTP_DISABLED:
        return True

    payload: Dict[str, str] = {
        "text": text or "",
        "settled": settled or "",
    }
    try:
        response = requests.post(
            ZOE_TRANSCRIPT_ENDPOINT,
            json=payload,
            timeout=TRANSCRIPT_HTTP_TIMEOUT_SECONDS,
        )
    except requests.RequestException as exc:
        LOGGER.debug(
            "Could not reach Zoe Studio at %s: %s", ZOE_TRANSCRIPT_ENDPOINT, exc
        )
        return False

    if response.status_code != 200:
        LOGGER.debug(
            "Zoe Studio rejected transcript update %r (HTTP %s): %s",
            payload,
            response.status_code,
            response.text.strip(),
        )
        return False

    return True


def trigger_display() -> bool:
    """Ask Zoe Studio to push the latest queued verse to the projector."""
    if HTTP_DISABLED:
        return True

    try:
        response = requests.post(
            ZOE_TRIGGER_ENDPOINT, json={}, timeout=HTTP_TIMEOUT_SECONDS
        )
    except requests.RequestException as exc:
        LOGGER.error(
            "Could not reach Zoe Studio at %s: %s", ZOE_TRIGGER_ENDPOINT, exc
        )
        return False

    LOGGER.info(
        "POST %s -> HTTP %s %s",
        ZOE_TRIGGER_ENDPOINT,
        response.status_code,
        response.text.strip(),
    )

    if response.status_code != 200:
        LOGGER.error(
            "Zoe Studio could not trigger the queued verse (HTTP %s): %s",
            response.status_code,
            response.text.strip(),
        )
        return False

    return True
