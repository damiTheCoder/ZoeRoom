"""Zoe Engine entry point.

Streams 16 kHz mono PCM microphone audio directly to the Deepgram Nova-3
streaming API (`wss://api.deepgram.com/v1/listen`) over a WebSocket.  Interim
results drive the live preview and each final speech turn runs through the
deterministic scripture parser.  Verse text still comes from the local SQLite
Bible database.

Use ``--headless`` when Zoe Studio owns the process.  In that mode the engine
does not touch the microphone until it receives ``START_RECORDING`` on stdin
or over the WebSocket bridge.  ``STOP_RECORDING`` ends the ASR stream and
releases the device.
"""

from __future__ import annotations

import argparse
import logging
import queue
import re
import signal
import sys
import threading
import time
from dataclasses import dataclass, field
from typing import Any, Callable, List, Optional, Sequence, Tuple

from config import (
    CONFIDENCE_THRESHOLD,
    DEDUP_WINDOW_SECONDS,
    HTTP_DISABLED,
    MIN_REFERENCE_CONFIDENCE,
    TAIL_WORDS,
)
from scripture_parser import (
    CANONICAL_BOOKS,
    extract_reference_with_metadata,
    format_reference,
)
import paraphrase_matcher
from deepgram_asr import (
    MODEL as DEEPGRAM_MODEL,
    DeepgramListener,
    is_artifact_text,
    sanitize_transcript,
    transcript_word_count,
)
import phonetic_parser
from auto_trigger import AutoTrigger
from ws_bridge import bridge
from zoe_client import send_detection_event, send_reference, send_transcript_update

LOGGER = logging.getLogger("zoe.engine")

# Built once per process and rebuilt when the studio changes translation.
PARAPHRASE_MATCHER = paraphrase_matcher.ParaphraseMatcher()

Word = Tuple[str, float]


# ---------------------------------------------------------------------------
# Deduplication
# ---------------------------------------------------------------------------


def _normalize(text: str) -> str:
    """Lower-case and strip punctuation so repeat detection is stable."""
    cleaned = "".join(
        ch.lower() if (ch.isalnum() or ch.isspace()) else " " for ch in text
    )
    return " ".join(cleaned.split())


class ReferenceDeduplicator:
    """Suppress the same reference for 30 s unless it was clearly repeated."""

    def __init__(self, window_seconds: float = DEDUP_WINDOW_SECONDS) -> None:
        self.window_seconds = window_seconds
        self.last_ref: Optional[str] = None
        self.last_time: float = 0.0
        self.last_raw_norm: Optional[str] = None
        self.last_count: int = 0
        self.diverged: bool = True

    def observe(self, text: str) -> None:
        """Track whether the transcript moved away from the last reference."""
        if not self.last_raw_norm:
            return
        norm = _normalize(text)
        count = norm.count(self.last_raw_norm)
        if count == 0:
            # The pastor moved on.
            self.diverged = True
        elif count > self.last_count:
            # The same reference was spoken again after the last send.
            self.diverged = True

    def should_send(self, reference: str, now: float) -> bool:
        if self.last_ref is None:
            return True
        if reference != self.last_ref:
            return True
        if now - self.last_time >= self.window_seconds:
            return True
        return self.diverged

    def mark_sent(self, reference: str, raw: str, text: str, now: float) -> None:
        self.last_ref = reference
        self.last_time = now
        self.last_raw_norm = _normalize(raw)
        self.last_count = _normalize(text).count(self.last_raw_norm)
        self.diverged = False


# ---------------------------------------------------------------------------
# Confidence mapping
# ---------------------------------------------------------------------------


def _word_spans(words: Sequence[Word]) -> List[Tuple[int, int]]:
    """Character spans for ``" ".join(w for w, _ in words)``."""
    spans: List[Tuple[int, int]] = []
    position = 0
    for word, _ in words:
        start = position
        end = start + len(word)
        spans.append((start, end))
        position = end + 1  # the joining space
    return spans


def _reference_words(
    words: Sequence[Word], start: int, end: int, ranges=None
) -> Tuple[List[str], List[float]]:
    """Return the words (and confidences) overlapping the reference spans.

    ``ranges`` is the list of character ranges of the words that form the
    reference (book name plus numbers).  When it is absent, the single
    ``start``/``end`` span is used.
    """
    if not ranges:
        ranges = [(start, end)]

    matched_words: List[str] = []
    confidences: List[float] = []
    for (word, confidence), (word_start, word_end) in zip(
        words, _word_spans(words)
    ):
        if any(word_end > range_start and word_start < range_end
               for range_start, range_end in ranges):
            matched_words.append(word)
            confidences.append(float(confidence))
    return matched_words, confidences


def _normalize_tail_words(
    words: Sequence[Word],
) -> Tuple[str, List[Word]]:
    """Normalize spoken text and keep word confidences aligned to its spans.

    Normalization can change token length (``three`` -> ``3``), merge two
    words (``twenty one`` -> ``21``) or split one (``leukogenesis`` ->
    ``luke genesis``).  Fast-path per-word normalization keeps exact
    confidences; for phrase-level rewrites every normalized token inherits
    the minimum confidence in the tail, which keeps the gate conservative.
    """
    raw_text = " ".join(word for word, _ in words)
    normalized = phonetic_parser.normalize_text(raw_text)
    normalized_tokens = normalized.split()
    per_word: List[Word] = []
    for word, confidence in words:
        parts = phonetic_parser.normalize_text(word).split()
        for part in parts or [word]:
            per_word.append((part, float(confidence)))
    if [token for token, _ in per_word] == normalized_tokens:
        return normalized, per_word
    if not normalized_tokens:
        return normalized, []
    minimum = min((float(conf) for _, conf in words), default=0.0)
    return normalized, [
        (token, minimum) for token in normalized_tokens
    ]


# ---------------------------------------------------------------------------
# Detection telemetry
# ---------------------------------------------------------------------------

# Book-name and number hints used only when the parser cannot produce a
# structured reference.  This lets the operator see near-miss phrases without
# flooding the UI with every ordinary sentence.
_BOOK_HINTS: Tuple[str, ...] = (
    "psalm",
    "revelations",
    "song of songs",
    "preacher",
)
_NUMBER_WORDS = frozenset(
    """
    zero one two three four five six seven eight nine ten eleven twelve
    thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty
    thirty forty fifty sixty seventy eighty ninety hundred first second third
    1st 2nd 3rd
    """.split()
)


def _looks_like_reference(text: str) -> bool:
    """Return true for a near-miss phrase such as ``Romans eight twenty eight``."""
    lower = text.lower()
    has_book = any(book.lower() in lower for book in CANONICAL_BOOKS) or any(
        hint in lower for hint in _BOOK_HINTS
    )
    if not has_book:
        return False
    tokens = re.findall(r"[a-z0-9]+", lower)
    return any(token.isdigit() for token in tokens) or any(
        token in _NUMBER_WORDS for token in tokens
    )


def _raw_detection_key(raw: str) -> str:
    """Use a book-level key so partial ASR updates reuse one UI row."""
    lower = raw.lower()
    for book in CANONICAL_BOOKS:
        if book.lower() in lower:
            return f"raw:{book.lower()}"
    for hint in _BOOK_HINTS:
        if hint in lower:
            return f"raw:{hint}"
    return f"raw:{_normalize(raw)}"


@dataclass
class DetectionTracker:
    """Throttle detection telemetry so one phrase does not fill the UI."""

    last_key: Optional[str] = None
    last_confidence: float = -1.0
    last_passed: Optional[bool] = None
    last_emit: float = 0.0

    def should_emit(
        self, key: str, confidence: float, passed: bool, now: float
    ) -> bool:
        if key != self.last_key:
            return True
        if passed != self.last_passed:
            return True
        if now - self.last_emit >= 5.0:
            return True
        return (
            abs(confidence - self.last_confidence) >= 0.04
            and now - self.last_emit >= 0.5
        )

    def mark(
        self, key: str, confidence: float, passed: bool, now: float
    ) -> None:
        self.last_key = key
        self.last_confidence = confidence
        self.last_passed = passed
        self.last_emit = now


# ---------------------------------------------------------------------------
# Engine state
# ---------------------------------------------------------------------------


@dataclass
class EngineState:
    quiet: bool = False
    dedup: ReferenceDeduplicator = field(default_factory=ReferenceDeduplicator)
    trigger: AutoTrigger = field(default_factory=AutoTrigger)
    detections: DetectionTracker = field(default_factory=DetectionTracker)
    last_live_guess: str = ""
    last_live_settled: str = ""
    detected: int = 0
    sent: int = 0
    rejected_confidence: int = 0
    rejected_duplicate: int = 0
    last_direct_time: float = 0.0
    paraphrase_scanner: Optional[Any] = None
    # Settled segments accumulated for the post-session Sermon Notes pane.
    session_text: List[str] = field(default_factory=list)
    # References already emitted from a partial, so the final segment does not
    # broadcast/queue them a second time.
    partial_references: dict = field(default_factory=dict)
    # Last reference emitted from an earlier partial path. Retained so a
    # settled turn can correct a tentative card if one is ever emitted again.
    last_partial_reference: Optional[str] = None
    last_partial_raw: str = ""
    last_partial_at: float = 0.0
    # Optional streaming reference; a settled turn can correct it.
    streaming_reference: Optional[str] = None
    streaming_raw: str = ""
    streaming_at: float = 0.0


def _print_update(update, state: EngineState) -> None:
    if state.quiet:
        return
    print(f"[{update.time:7.2f}s] {update.text}", flush=True)
    if update.words:
        print(
            "           "
            + " | ".join(f"{word} {conf:.2f}" for word, conf in update.words),
            flush=True,
        )
    if update.guess:
        # Debug only.  Never feed this to the parser.
        print(
            "           guess (ignored): "
            + " | ".join(f"{word} {conf:.2f}" for word, conf in update.guess),
            flush=True,
        )


def _send_live_transcript(update, state: EngineState) -> None:
    """Send the current guess/settled text to the UI on every update."""
    guess = " ".join(str(word) for word, _ in update.guess).strip()
    settled = " ".join(str(word) for word, _ in update.words).strip()
    if not guess and not settled:
        return
    if guess == state.last_live_guess and settled == state.last_live_settled:
        return
    state.last_live_guess = guess
    state.last_live_settled = settled
    send_transcript_update(guess, settled)
    if settled:
        bridge.broadcast({"type": "TRANSCRIPT_SETTLED", "text": settled})


_DISPLAY_REFERENCE_RE = re.compile(r"^(.+?)\s+(\d+)(?::(\d+))?$")


def _detection_verse_fields(reference: Optional[str]) -> dict:
    """Build the full-verse fields sent alongside a DETECTION.

    The engine already holds the active translation's verses in memory for the
    FTS index, so the UI gets the reference and text in one WebSocket message
    instead of issuing its own SQLite lookup.
    """
    if not reference:
        return {}
    match = _DISPLAY_REFERENCE_RE.match(reference.strip())
    if match is None:
        return {}

    book = match.group(1).strip()
    chapter = int(match.group(2))
    verse_group = match.group(3)
    # Chapter-only references resolve to the chapter's opening verse so the
    # studio can show and present them instead of dropping the detection.
    verse = int(verse_group) if verse_group is not None else 1
    fields = {"book": book, "chapter": chapter, "verse": verse}
    text = PARAPHRASE_MATCHER.verse_text(book, chapter, verse)
    if text:
        fields["text"] = text
        status = PARAPHRASE_MATCHER.status()
        if status.get("translation"):
            fields["translation"] = status["translation"]
    return fields


def _emit_detection(
    state: EngineState,
    raw: str,
    reference: Optional[str],
    confidence: float,
    passed: bool,
    kind: str,
    now: float,
    source: str = "deepgram",
    matched_text: Optional[str] = None,
    transcript: str = "",
) -> bool:
    """Send one throttled detection event and return whether it was emitted."""
    raw = (raw or "").strip()
    if not raw and not reference:
        return False

    key = f"ref:{reference}" if reference else _raw_detection_key(raw)
    if not state.detections.should_emit(key, confidence, passed, now):
        return False

    state.detections.mark(key, confidence, passed, now)
    if reference:
        bridge.broadcast(
            {
                "type": "DETECTION",
                "reference": reference,
                "confidence": round(float(confidence), 4),
                "passed": bool(passed),
                "kind": kind,
                "source": source,
                "raw": raw,
                "matched_text": (matched_text or raw).strip(),
                "transcript": (transcript or raw).strip(),
                **_detection_verse_fields(reference),
            }
        )
    send_detection_event(
        raw or (reference or ""),
        reference,
        confidence,
        passed,
        kind,
        key,
    )
    return True


def _partial_reference_candidate(text: str) -> bool:
    """Cheap prefilter before running the parser on every partial."""
    lower = text.lower()
    if any(book.lower() in lower for book in CANONICAL_BOOKS):
        return True
    return any(hint in lower for hint in _BOOK_HINTS)


def _maybe_emit_partial_reference(
    state: EngineState, text: str, now: float, source: str = "deepgram"
) -> None:
    """Parse a partial immediately and broadcast a direct detection."""
    text = phonetic_parser.normalize_text(text)
    if not _partial_reference_candidate(text):
        return

    metadata = extract_reference_with_metadata(text)
    if metadata is None:
        return

    # Chapter-only partials do not produce a queued verse; wait for the verse.
    if int(metadata.get("verse_end", 0)) >= 999:
        return

    words: List[Word] = [(word, 0.95) for word in text.split() if word]
    matched_words, confidences = _reference_words(
        words,
        int(metadata["_start"]),
        int(metadata["_end"]),
        metadata.get("_ranges"),
    )
    if not confidences:
        return

    reference = format_reference(metadata)
    minimum = min(confidences)
    if minimum < MIN_REFERENCE_CONFIDENCE:
        return

    raw = str(metadata.get("raw") or reference).strip()
    # Remember the newest reference per source so a settled turn can correct
    # a tentative card when the two disagree.
    previous_streaming = state.streaming_reference
    previous_streaming_at = state.streaming_at
    if source == "streaming":
        state.streaming_reference = reference
        state.streaming_raw = raw
        state.streaming_at = now
    else:
        state.last_partial_reference = reference
        state.last_partial_raw = raw
        state.last_partial_at = now

    # Streaming output can grow from a valid-but-wrong reference (e.g. "verse
    # six") to the full one ("verse sixteen"). Replace the earlier card rather
    # than leaving both in Recent Detections.
    if (
        source == "streaming"
        and previous_streaming
        and previous_streaming != reference
        and now - previous_streaming_at < 10.0
    ):
        _emit_detection_correction(
            state,
            previous_streaming,
            reference,
            minimum,
            True,
            "direct",
            raw,
            source="streaming",
        )
        state.last_direct_time = now
        state.detected += 1
        state.partial_references[reference] = now
        state.dedup.mark_sent(reference, raw, text, now)
        if send_reference(
            str(metadata["book"]),
            int(metadata["chapter"]),
            int(metadata["verse_start"]),
            int(metadata["verse_end"]),
        ):
            state.sent += 1
            if not HTTP_DISABLED:
                state.trigger.arm()
        LOGGER.info(
            "Streaming reference corrected %r -> %r",
            previous_streaming,
            reference,
        )
        return

    seen_at = state.partial_references.get(reference)
    if seen_at is not None and now - seen_at < 5.0:
        return

    state.last_direct_time = now
    emitted = _emit_detection(
        state,
        raw,
        reference,
        minimum,
        True,
        "direct",
        now,
        source=source,
        matched_text=raw,
    )
    if not emitted:
        return

    state.detected += 1
    state.partial_references[reference] = now
    state.dedup.mark_sent(reference, raw, text, now)

    if send_reference(
        str(metadata["book"]),
        int(metadata["chapter"]),
        int(metadata["verse_start"]),
        int(metadata["verse_end"]),
    ):
        state.sent += 1
        if not HTTP_DISABLED:
            state.trigger.arm()

    LOGGER.info("Partial reference: %r (min %.2f)", reference, minimum)


def _apply_paraphrase_match(state: EngineState, match: dict) -> None:
    """Broadcast a local FTS5 paraphrase hit."""
    now = time.monotonic()
    # A direct reference in the same sentence always wins.
    if now - state.last_direct_time < 3.0:
        LOGGER.debug(
            "Paraphrase %r suppressed by a recent direct reference",
            match.get("reference"),
        )
        return

    reference = str(match.get("reference") or "")
    matched = str(match.get("matched_text") or "").strip()
    if not reference or not matched:
        return
    confidence = float(match.get("confidence", 0.86))

    emitted = _emit_detection(
        state,
        matched,
        reference,
        confidence,
        True,
        "paraphrase",
        now,
        source="paraphrase",
        matched_text=matched,
    )
    if emitted:
        state.detected += 1
        LOGGER.info(
            "Paraphrase match: %r -> %r (%.2f)", matched, reference, confidence
        )


def _emit_detection_correction(
    state: EngineState,
    previous: str,
    reference: Optional[str],
    confidence: float = 0.0,
    passed: bool = False,
    kind: str = "direct",
    raw: str = "",
    source: str = "deepgram",
) -> None:
    """Tell the studio that a newer transcript replaced a partial hit."""
    bridge.broadcast(
        {
            "type": "DETECTION_CORRECTION",
            "previous": previous,
            "reference": reference,
            "confidence": round(float(confidence), 4),
            "passed": bool(passed),
            "kind": kind,
            "source": source,
            "matched_text": raw or reference or "",
            "raw": raw,
            **_detection_verse_fields(reference),
        }
    )
    send_detection_event(
        raw or reference or previous,
        reference,
        confidence,
        passed,
        kind,
        f"correction:{previous}",
    )
    LOGGER.info("Corrected streaming reference %r -> %r", previous, reference)


def _recent_partial_reference(
    state: EngineState, now: float
) -> Tuple[Optional[str], str]:
    if (
        state.streaming_reference
        and now - state.streaming_at < 10.0
    ):
        return state.streaming_reference, state.streaming_raw
    if (
        state.last_partial_reference
        and now - state.last_partial_at < 10.0
    ):
        return state.last_partial_reference, state.last_partial_raw
    return None, ""


def _clear_partial_reference(state: EngineState) -> None:
    state.last_partial_reference = None
    state.last_partial_raw = ""
    state.streaming_reference = None
    state.streaming_raw = ""


def _strip_reference_tail_noise(text: str) -> str:
    """Drop a short trailing noise fragment after a complete reference.

    Deepgram can append short word-like artifacts after the sentence that
    carries the reference.  Known artifacts are already removed by
    ``sanitize_transcript``; if a tiny tail follows a sentence whose prefix
    parses as a valid reference, truncate to that reference sentence.  The
    same check also handles an artifact suffix with no sentence punctuation.
    """
    def prefix_has_complete_reference(prefix: str) -> bool:
        metadata = extract_reference_with_metadata(prefix)
        return (
            metadata is not None
            and int(metadata.get("verse_end", 0)) < 999
        )

    cleaned = " ".join((text or "").split())
    if not cleaned:
        return ""
    match = re.match(r"^(.*[.!?])\s+(.+)$", cleaned, re.S)
    if match is not None:
        prefix = match.group(1).strip()
        tail = match.group(2).strip()
        if (
            prefix
            and tail
            and transcript_word_count(tail) <= 3
            and prefix_has_complete_reference(prefix)
        ):
            return prefix
    words = cleaned.split()
    for tail_len in range(3, 0, -1):
        if len(words) <= tail_len:
            continue
        tail = " ".join(words[-tail_len:])
        if not is_artifact_text(tail):
            continue
        prefix = " ".join(words[:-tail_len])
        if prefix_has_complete_reference(prefix):
            return prefix
    return cleaned


def _prepare_draft_text(text: str) -> str:
    return _strip_reference_tail_noise(sanitize_transcript(text))


def _prepare_settled_text(text: str) -> str:
    return _strip_reference_tail_noise(sanitize_transcript(text))


def process_update(
    update, state: EngineState, source: Optional[str] = None
) -> None:
    """Handle one settled speech turn from the selected ASR engine.

    The turn text is split into synthetic high-confidence words so the
    deterministic parser and queue gate keep working unchanged.  ``source``
    is the runtime engine/source label; tests omitting it keep the legacy
    defaults.
    """
    _send_live_transcript(update, state)
    _print_update(update, state)

    if update.text.strip():
        state.session_text.append(update.text.strip())

    words: List[Word] = [(str(word), float(conf)) for word, conf in update.words]
    if not words:
        return

    # Parse every settled turn.  The ASR service already endpointed it, so there is
    # no per-chunk churn to suppress here.
    tail = words[-TAIL_WORDS:]
    tail_text, tail = _normalize_tail_words(tail)
    state.dedup.observe(tail_text)

    now = time.monotonic()
    metadata = extract_reference_with_metadata(tail_text)
    if metadata is not None:
        # Direct references are authoritative for this sentence; the
        # paraphrase scanner uses this timestamp to stay out of the way.
        state.last_direct_time = now
    if metadata is None:
        raw = tail_text.strip()
        previous, previous_raw = _recent_partial_reference(state, now)
        if previous:
            # An earlier partial suggested a reference, but the settled turn
            # has none. Remove the tentative card.
            _emit_detection_correction(
                state,
                previous,
                None,
                0.0,
                False,
                "direct",
                previous_raw or previous,
                source=source or "deepgram",
            )
            _clear_partial_reference(state)
        if raw and _looks_like_reference(raw):
            confidence = min(
                (conf for _, conf in tail[-8:]), default=0.0
            )
            _emit_detection(
                state,
                raw,
                None,
                confidence,
                False,
                "rejected",
                now,
                source=source or "deepgram",
                transcript=update.text,
            )
        return

    matched_words, confidences = _reference_words(
        tail,
        int(metadata["_start"]),
        int(metadata["_end"]),
        metadata.get("_ranges"),
    )
    if not confidences:
        return

    reference = format_reference(metadata)
    minimum = min(confidences)
    raw = str(metadata.get("raw") or reference).strip()
    chapter_only = int(metadata.get("verse_end", 0)) >= 999
    passed = minimum >= MIN_REFERENCE_CONFIDENCE and not chapter_only

    if chapter_only:
        kind = "reference"
    elif passed:
        kind = "direct"
    else:
        kind = "rejected"

    previous, _previous_raw = _recent_partial_reference(state, now)
    if previous and previous != reference:
        _emit_detection_correction(
            state,
            previous,
            reference,
            minimum,
            passed,
            kind,
            raw,
            source=source or "deepgram",
        )
        _clear_partial_reference(state)
        return

    partial_at = state.partial_references.get(reference)
    if partial_at is not None and now - partial_at < 5.0:
        LOGGER.info("Final duplicate of partial reference %r suppressed", reference)
        _clear_partial_reference(state)
        return

    emitted = _emit_detection(
        state,
        raw,
        reference,
        minimum,
        passed,
        kind,
        now,
        source=source or "deepgram",
        matched_text=raw,
        transcript=update.text,
    )
    _clear_partial_reference(state)

    if chapter_only:
        if emitted:
            LOGGER.info(
                "Detected chapter-only %r (min %.2f); not queueing "
                "(chapter-only reference)",
                reference,
                minimum,
            )
        return

    if minimum < MIN_REFERENCE_CONFIDENCE:
        if emitted:
            state.rejected_confidence += 1
            LOGGER.warning(
                "Confidence gate rejected %r (min %.2f < %.2f; words: %s)",
                reference,
                minimum,
                MIN_REFERENCE_CONFIDENCE,
                ", ".join(
                    f"{word}={conf:.2f}"
                    for word, conf in zip(matched_words, confidences)
                ),
            )
        return

    if not state.dedup.should_send(reference, now):
        state.rejected_duplicate += 1
        LOGGER.debug("Duplicate suppressed: %r", reference)
        return

    if minimum < CONFIDENCE_THRESHOLD:
        LOGGER.info(
            "Accepting %r with moderate confidence %.2f (target %.2f)",
            reference,
            minimum,
            CONFIDENCE_THRESHOLD,
        )

    state.detected += 1
    LOGGER.info("Detected reference: %r", reference)
    LOGGER.info(
        "  words: %s",
        ", ".join(
            f"{word}={conf:.2f}"
            for word, conf in zip(matched_words, confidences)
        ),
    )

    if send_reference(
        str(metadata["book"]),
        int(metadata["chapter"]),
        int(metadata["verse_start"]),
        int(metadata["verse_end"]),
    ):
        state.sent += 1
        state.dedup.mark_sent(reference, str(metadata["raw"]), tail_text, now)
        LOGGER.info("Detected for the studio: %r", reference)
        if not HTTP_DISABLED:
            # Failsafe for the legacy HTTP backend: wait for the pastor to
            # finish the sentence before the projector changes.  The React
            # studio drives display explicitly, so no timer is needed there.
            state.trigger.arm()
    else:
        LOGGER.warning("Could not queue %r in Zoe Studio", reference)


# ---------------------------------------------------------------------------
# ASR update type
# ---------------------------------------------------------------------------


@dataclass
class ASRUpdate:
    time: float
    text: str
    words: List[Word] = field(default_factory=list)
    guess: List[Word] = field(default_factory=list)


def _log_paraphrase_status() -> None:
    status = PARAPHRASE_MATCHER.status()
    LOGGER.info(
        "Paraphrase index: translation=%s ready=%s verses=%s",
        status.get("translation"),
        status.get("ready"),
        status.get("verses"),
    )


def _emit_event(name: str, detail: str = "") -> None:
    suffix = f" {detail}" if detail else ""
    print(f"ZOE_EVENT: {name}{suffix}", flush=True)
    LOGGER.info("Event: %s%s", name, suffix)


def _configure_logging(verbose: bool) -> None:
    logging.basicConfig(
        level=logging.DEBUG if verbose else logging.INFO,
        format="%(asctime)s %(levelname)-7s %(name)s: %(message)s",
        datefmt="%H:%M:%S",
    )


DEEPGRAM_SESSION_CLOSE_WAIT_SECONDS = 5.0


class DeepgramSessionController:
    """Serialize Deepgram start/stop without overlapping WebSockets.

    ``deepgram_session_state`` is always one of:
      * ``idle``    - no session is open or closing
      * ``open``    - exactly one Deepgram session is active
      * ``closing`` - Stop was requested and we are waiting for session_done
                      (or a clean code-1000 close) before marking it closed
    """

    def __init__(
        self,
        listener: DeepgramListener,
        on_status: Optional[Callable[[str], None]] = None,
        close_wait_seconds: float = DEEPGRAM_SESSION_CLOSE_WAIT_SECONDS,
    ) -> None:
        self._listener = listener
        self._on_status = on_status
        self._close_wait_seconds = close_wait_seconds
        self._cond = threading.Condition()
        self.deepgram_session_state = "idle"
        self._desired_active = False
        self._start_requested = False
        self._start_deadline: Optional[float] = None
        self._command_generation = 0
        self._shutdown = False
        self._thread: Optional[threading.Thread] = None

    # -- public thread-safe commands ---------------------------------------

    def start(self) -> None:
        with self._cond:
            if self._thread is not None and self._thread.is_alive():
                return
            self._shutdown = False
            self._thread = threading.Thread(
                target=self._run, name="zoe-deepgram-lifecycle", daemon=True
            )
            self._thread.start()

    def request_start(self) -> None:
        with self._cond:
            if self._shutdown:
                return
            now = time.monotonic()
            self._command_generation += 1
            self._desired_active = True
            self._start_requested = True
            state = self.deepgram_session_state
            if state == "closing":
                if self._start_deadline is None:
                    self._start_deadline = now + self._close_wait_seconds
            elif state == "open":
                # Close the current session first, then open the new one.
                self._start_deadline = now + self._close_wait_seconds
            self._cond.notify_all()

    def request_stop(self) -> None:
        clear_waiting = False
        with self._cond:
            self._command_generation += 1
            clear_waiting = (
                self.deepgram_session_state == "closing"
                and self._desired_active
            )
            self._desired_active = False
            self._start_requested = False
            self._start_deadline = None
            self._cond.notify_all()
        if clear_waiting:
            self._status("")

    def shutdown(self, timeout: float = 6.0) -> None:
        with self._cond:
            self._shutdown = True
            self._desired_active = False
            self._start_requested = False
            self._cond.notify_all()
            thread = self._thread
        if thread is not None and thread is not threading.current_thread():
            thread.join(timeout=timeout)

    @property
    def state(self) -> str:
        with self._cond:
            return self.deepgram_session_state

    # -- controller loop ----------------------------------------------------

    def _status(self, message: str) -> None:
        if self._on_status is None:
            return
        try:
            self._on_status(message)
        except Exception:
            LOGGER.exception("ASR status callback failed")

    def _set_state_locked(self, state: str) -> None:
        if self.deepgram_session_state == state:
            return
        LOGGER.info(
            "Deepgram session state: %s -> %s",
            self.deepgram_session_state,
            state,
        )
        self.deepgram_session_state = state
        self._cond.notify_all()

    def _run(self) -> None:
        while True:
            action = ""
            with self._cond:
                while not action:
                    if self._shutdown:
                        return
                    state = self.deepgram_session_state
                    alive = self._listener.is_alive()
                    now = time.monotonic()
                    if state == "idle":
                        if self._desired_active:
                            action = "start"
                        else:
                            self._cond.wait(timeout=0.2)
                    elif state == "open":
                        if not alive:
                            # Session ended on its own (error/close).
                            self._set_state_locked("idle")
                            self._desired_active = False
                            self._start_requested = False
                            self._start_deadline = None
                            continue
                        if not self._desired_active:
                            action = "stop"
                        elif self._start_requested:
                            action = "restart"
                        else:
                            self._cond.wait(timeout=0.05)
                    else:  # closing
                        if not alive:
                            self._set_state_locked("idle")
                            if not self._desired_active:
                                self._start_deadline = None
                            continue
                        if (
                            self._desired_active
                            and self._start_deadline is not None
                        ):
                            if now >= self._start_deadline:
                                action = "force_close_start"
                            else:
                                self._cond.wait(
                                    timeout=min(
                                        0.05,
                                        max(0.0, self._start_deadline - now),
                                    )
                                )
                        else:
                            self._cond.wait(timeout=0.05)

            if action == "start":
                self._start_session()
            elif action in ("stop", "restart"):
                self._stop_session(action == "restart")
            elif action == "force_close_start":
                self._force_close_for_start()

    def _start_session(self) -> None:
        with self._cond:
            if self._shutdown:
                return
            if not self._desired_active or self.deepgram_session_state != "idle":
                return
            # Defensive: never open a second Deepgram WebSocket.
            if self._listener.is_alive():
                self._set_state_locked("closing")
                if self._desired_active and self._start_deadline is None:
                    self._start_deadline = (
                        time.monotonic() + self._close_wait_seconds
                    )
                return
            generation = self._command_generation
            self._start_requested = False
        started = bool(self._listener.start())
        with self._cond:
            if started:
                self._start_deadline = None
                self._set_state_locked("open")
                if self._command_generation == generation:
                    self._start_requested = False
                elif self._desired_active and self._start_requested:
                    # A new Start clicked while this session was opening:
                    # close this one before opening another.
                    if self._start_deadline is None:
                        self._start_deadline = (
                            time.monotonic() + self._close_wait_seconds
                        )
            else:
                self._desired_active = False
                self._start_requested = False
                self._start_deadline = None
                self._set_state_locked("idle")

    def _stop_session(self, restart: bool) -> None:
        with self._cond:
            self._start_requested = False
        self._listener.stop()
        with self._cond:
            if not self._listener.is_alive():
                self._set_state_locked("idle")
            else:
                self._set_state_locked("closing")
                if restart and self._desired_active:
                    if self._start_deadline is None:
                        self._start_deadline = (
                            time.monotonic() + self._close_wait_seconds
                        )
            if not self._desired_active:
                self._start_deadline = None

    def _force_close_for_start(self) -> None:
        LOGGER.warning(
            "Deepgram session still closing after %.1fs; force-closing "
            "the previous session",
            self._close_wait_seconds,
        )
        self._listener.force_close()
        closed = self._listener.wait_closed(1.0)
        with self._cond:
            if closed or not self._listener.is_alive():
                self._set_state_locked("idle")
                self._start_deadline = None
            else:
                # Never overlap sockets; retry shortly.
                self._start_deadline = time.monotonic() + 1.0


def run_headless(
    device: Optional[int] = None,
    quiet: bool = False,
) -> int:
    """Start cleanly and listen for stdin commands from Zoe Studio.

    Supported commands (one per line)::

        START_RECORDING   open the Deepgram realtime stream
        STOP_RECORDING    end the ASR stream and release the microphone
        PING              reply with ``ZOE_EVENT: PONG``

    The microphone is opened lazily on the first START, so Zoe Studio starts
    quickly and an audio/API problem never blocks application startup.

    The same commands are also accepted over the WebSocket bridge on
    ``ws://127.0.0.1:17893``.  ``START_LISTENING``/``STOP_LISTENING`` remain
    accepted as aliases for older clients.
    """
    LOGGER.info("Zoe Engine starting in headless mode (stdin + WebSocket control).")
    LOGGER.info("Cloud ASR: Deepgram Nova-3 (%s)", DEEPGRAM_MODEL)
    _log_paraphrase_status()
    print(
        "Zoe Engine started in headless mode. "
        "Waiting for START_RECORDING/STOP_RECORDING...",
        flush=True,
    )

    stop = threading.Event()
    state = EngineState(quiet=quiet)
    state.paraphrase_scanner = paraphrase_matcher.ParaphraseScanner(
        PARAPHRASE_MATCHER,
        on_match=lambda match: _apply_paraphrase_match(state, match),
    )
    scanner = state.paraphrase_scanner

    def on_draft(text: str) -> None:
        # Every cleaned Deepgram draft drives the gray live preview.  The live
        # text is replaced on each update; an empty string clears it on commit.
        clean = phonetic_parser.normalize_text(sanitize_transcript(text))
        bridge.broadcast({"type": "TRANSCRIPT_LIVE", "text": clean})

    def on_partial(text: str) -> None:
        # Deepgram interim Results feed the partial path directly.  The
        # deterministic parser still ignores very short fragments and strips
        # trailing transcription noise before looking for a reference.
        clean = _prepare_draft_text(text)
        if not clean:
            return
        words = transcript_word_count(clean)
        if words < 3:
            LOGGER.debug(
                "Filtered short Deepgram draft turn (%d words): %r", words, text
            )
            return
        clean = phonetic_parser.normalize_text(clean)
        if not clean:
            return
        # The scanner expects the complete current turn, which is exactly
        # what a cumulative ASR partial carries.
        scanner.feed_partial(clean)
        # Detect a reference from the partial itself; do not wait for
        # speechComplete. The settled turn suppresses the duplicate.
        _maybe_emit_partial_reference(
            state, clean, time.monotonic(), source="deepgram"
        )

    def on_final(text: str) -> None:
        clean = _prepare_settled_text(text)
        if not clean:
            return
        words_count = transcript_word_count(clean)
        if words_count < 3:
            LOGGER.debug(
                "Filtered short Deepgram settled turn (%d words): %r",
                words_count,
                text,
            )
            return
        text = phonetic_parser.normalize_text(clean)
        if not text:
            return
        words: List[Word] = [(word, 0.97) for word in text.split() if word]
        if not words:
            return
        # Each settled turn is new, so allow a repeated sentence to be
        # broadcast again even if the operator said it verbatim.
        state.last_live_guess = ""
        state.last_live_settled = ""
        process_update(
            ASRUpdate(
                time=time.monotonic(),
                text=text,
                words=words,
                guess=[],
            ),
            state,
            source="deepgram",
        )
        scanner.feed_final(text)

    def on_state(active: bool) -> None:
        if active:
            bridge.broadcast({"type": "RECORDING_STARTED"})
        bridge.set_listening(active)

    def on_error(message: str) -> None:
        LOGGER.warning("ASR live error: %s", message)
        bridge.broadcast({"type": "ASR_ERROR", "message": message})
        bridge.set_listening(False)

    def on_status(message: str) -> None:
        if message:
            LOGGER.info("ASR status: %s", message)
        bridge.broadcast({"type": "ASR_STATUS", "message": message or ""})

    deepgram_listener = DeepgramListener(
        on_partial=on_partial,
        on_final=on_final,
        on_state=on_state,
        on_error=on_error,
        on_status=on_status,
        on_draft=on_draft,
        device=device,
        quiet=quiet,
    )

    deepgram_controller = DeepgramSessionController(
        deepgram_listener,
        on_status=on_status,
        close_wait_seconds=DEEPGRAM_SESSION_CLOSE_WAIT_SECONDS,
    )
    deepgram_controller.start()

    def handle_command(command: str) -> None:
        if command in {"START_RECORDING", "START_LISTENING"}:
            deepgram_controller.request_start()
        elif command in {"STOP_RECORDING", "STOP_LISTENING"}:
            deepgram_controller.request_stop()
        elif command == "PING":
            _emit_event("PONG")
        elif command not in {
            "SET_BIBLE_CONFIG",
            "GET_BIBLE_CONFIG",
            "SIMULATE_TRANSCRIPT",
        }:
            LOGGER.warning("Unknown command: %r", command)

    def handle_config(message: dict) -> None:
        command = str(message.get("command", "")).strip().upper()
        if command == "SET_BIBLE_CONFIG":
            translation = message.get("translationId") or message.get(
                "translation"
            )
            if isinstance(translation, str) and translation.strip():
                PARAPHRASE_MATCHER.configure(translation=translation.strip())
            status = PARAPHRASE_MATCHER.status()
            LOGGER.info(
                "Paraphrase translation updated: %s (ready=%s, verses=%s)",
                status["translation"],
                status["ready"],
                status["verses"],
            )
            bridge.broadcast({"type": "BIBLE_CONFIG", **status})
        elif command == "GET_BIBLE_CONFIG":
            bridge.broadcast(
                {"type": "BIBLE_CONFIG", **PARAPHRASE_MATCHER.status()}
            )
        elif command == "SIMULATE_TRANSCRIPT":
            # Test hook: feed a sentence through the same settled-transcript
            # path used by the live ASR stream. Useful for parser/UI
            # verification without microphone audio.
            text = str(message.get("text") or "").strip()
            if text:
                LOGGER.info("Simulated transcript: %s", text)
                on_final(text)

    bridge.start(handle_command, handle_config)
    bridge.set_listening(False)

    def request_stop(signum, frame) -> None:  # noqa: ANN001
        LOGGER.info("Headless shutdown requested (signal %s).", signum)
        stop.set()

    for sig in (signal.SIGTERM, signal.SIGINT):
        try:
            signal.signal(sig, request_stop)
        except (ValueError, OSError):
            # Not the main thread or the platform does not support it.
            pass

    commands: "queue.Queue[Optional[str]]" = queue.Queue()

    def read_stdin() -> None:
        try:
            for line in sys.stdin:
                commands.put(line)
        except Exception:  # pragma: no cover - defensive
            LOGGER.debug("stdin reader stopped", exc_info=True)
        finally:
            # EOF means the parent closed our stdin (or went away).
            commands.put(None)

    reader = threading.Thread(target=read_stdin, name="zoe-stdin", daemon=True)
    reader.start()
    _emit_event("READY")

    try:
        while not stop.is_set():
            try:
                line = commands.get(timeout=1.0)
            except queue.Empty:
                continue

            if line is None:
                LOGGER.info("stdin closed; shutting down.")
                break

            command = line.strip().upper()
            if not command:
                continue
            handle_command(command)
    except KeyboardInterrupt:
        LOGGER.info("Headless shutdown requested.")
    finally:
        deepgram_controller.shutdown()
        deepgram_listener.shutdown()
        if state.paraphrase_scanner is not None:
            state.paraphrase_scanner.wait_for_pending(2.0)
            state.paraphrase_scanner.stop()
        bridge.set_listening(False)
        bridge.stop()

    LOGGER.info("Zoe Engine stopped.")
    return 0


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Zoe Engine perception layer")
    parser.add_argument("--device", type=int, default=None, help="Input device index")
    parser.add_argument("--quiet", action="store_true", help="Hide per-update text")
    parser.add_argument("--verbose", action="store_true", help="Debug logging")
    parser.add_argument(
        "--list-devices", action="store_true", help="List audio devices and exit"
    )
    parser.add_argument(
        "--headless",
        action="store_true",
        help="Wait for START_RECORDING/STOP_RECORDING on stdin and WebSocket",
    )
    args = parser.parse_args(argv)

    _configure_logging(args.verbose)

    if args.headless:
        return run_headless(device=args.device, quiet=args.quiet)

    if args.list_devices:
        import sounddevice as sd

        print(sd.query_devices())
        return 0

    print(
        "Run with --headless; Zoe Studio opens the Deepgram realtime stream "
        "over the WebSocket bridge.",
        flush=True,
    )
    return 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except SystemExit:
        raise
    except Exception:
        LOGGER.exception("Zoe Engine stopped unexpectedly")
        sys.exit(1)
