"""Zoe Engine entry point.

Captures microphone audio in 80 ms chunks, segments speech with Silero VAD,
transcribes it with SenseVoiceSmall via sherpa-onnx, and sends confidently
parsed scripture references to Zoe Studio.

Use ``--headless`` when Zoe Studio owns the process.  In that mode the engine
does not touch the microphone until it receives ``START_LISTENING`` on stdin.
``STOP_LISTENING`` stops the stream and releases the device.  Progress is
reported back to the parent as ``ZOE_EVENT:`` lines on stdout.

SenseVoice is an offline CTC model.  VAD segments are the authoritative text
used for parsing and queueing; the in-progress VAD segment is decoded
periodically for the gray live transcript preview.
"""

from __future__ import annotations

import argparse
import logging
import os
import queue
import re
import signal
import sys
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable, List, Optional, Sequence, Tuple

import numpy as np
import sherpa_onnx

from config import (
    AUDIO_DIAGNOSTIC_HIGH_THRESHOLD,
    AUDIO_DIAGNOSTIC_LOW_SECONDS,
    AUDIO_DIAGNOSTIC_LOW_THRESHOLD,
    AUDIO_STARTUP_SECONDS,
    CHUNK_SAMPLES,
    CONFIDENCE_THRESHOLD,
    DEDUP_WINDOW_SECONDS,
    HTTP_DISABLED,
    MIN_REFERENCE_CONFIDENCE,
    PARAPHRASE_MIN_WORDS,
    SAMPLE_RATE,
    SENSEVOICE_MODEL_DIR,
    SENSEVOICE_LANGUAGE,
    SENSEVOICE_NUM_THREADS,
    SENSEVOICE_PARTIAL_INTERVAL_SECONDS,
    SENSEVOICE_PARTIAL_WINDOW_SECONDS,
    SENSEVOICE_RMS_THRESHOLD,
    SENSEVOICE_VAD_MAX_SPEECH_SECONDS,
    SENSEVOICE_VAD_MIN_SILENCE_SECONDS,
    SENSEVOICE_VAD_MIN_SPEECH_SECONDS,
    SENSEVOICE_VAD_THRESHOLD,
    TAIL_WORDS,
)
from scripture_parser import (
    CANONICAL_BOOKS,
    extract_reference_with_metadata,
    format_reference,
)
import deepseek_extractor
import paraphrase_matcher
import streaming_asr
import config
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
# Streaming / ASR diagnostics
# ---------------------------------------------------------------------------


def _debug_asr_enabled() -> bool:
    return os.environ.get("ZOE_DEBUG_ASR", "").strip().lower() in {
        "1",
        "true",
        "yes",
        "on",
    }


class FixedChunker:
    """Accumulate arbitrary sounddevice callback sizes into exact 80 ms chunks."""

    def __init__(self, chunk_samples: int = CHUNK_SAMPLES) -> None:
        self.chunk_samples = chunk_samples
        self.buffer = np.zeros(0, dtype=np.float32)

    def push(self, samples: Iterable[float]) -> List[np.ndarray]:
        data = np.asarray(samples, dtype=np.float32).reshape(-1)
        if data.size:
            self.buffer = np.concatenate([self.buffer, data])
        chunks: List[np.ndarray] = []
        while self.buffer.size >= self.chunk_samples:
            chunks.append(self.buffer[:self.chunk_samples].copy())
            self.buffer = self.buffer[self.chunk_samples:]
        return chunks

    def flush(self) -> Optional[np.ndarray]:
        if self.buffer.size == 0:
            return None
        chunk = self.buffer.copy()
        self.buffer = np.zeros(0, dtype=np.float32)
        return chunk


def _accept_audio(
    engine,
    chunk,
    on_partial,
    on_final,
    partial_worker=None,
    on_streaming_text=None,
) -> None:
    """Feed one exact audio chunk to the SenseVoice/VAD engine."""
    data = np.asarray(chunk, dtype=np.float32).reshape(-1)
    if data.size == 0:
        return
    if _debug_asr_enabled():
        print(
            f"[ASR] feed chunk_samples={data.size}",
            file=sys.stderr,
            flush=True,
        )
    engine.accept_audio(
        data,
        on_partial,
        on_final,
        partial_worker,
        on_streaming_text,
    )


def _flush_chunker(
    engine,
    chunker: FixedChunker,
    on_partial,
    on_final,
    partial_worker=None,
    on_streaming_text=None,
) -> None:
    partial = chunker.flush()
    if partial is not None:
        _accept_audio(
            engine,
            partial,
            on_partial,
            on_final,
            partial_worker,
            on_streaming_text,
        )


# ---------------------------------------------------------------------------
# Update processing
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
    # DeepSeek fallback guards: a newer transcript supersedes an in-flight
    # request, and the same messy segment is never sent twice.
    llm_sequence: int = 0
    llm_last_text: str = ""
    last_direct_time: float = 0.0
    llm_paraphrase_last: float = 0.0
    llm_paraphrase_text: str = ""
    paraphrase_scanner: Optional[Any] = None
    # References already emitted from a partial, so the final segment does not
    # broadcast/queue them a second time.
    partial_references: dict = field(default_factory=dict)
    # Last reference emitted from the streaming/SenseVoice partial path. The
    # final SenseVoice pass corrects it if the two disagree.
    last_partial_reference: Optional[str] = None
    last_partial_raw: str = ""
    last_partial_at: float = 0.0
    # The streaming transducer's latest reference; used for final correction.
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


def _emit_detection(
    state: EngineState,
    raw: str,
    reference: Optional[str],
    confidence: float,
    passed: bool,
    kind: str,
    now: float,
    source: str = "sensevoice",
    matched_text: Optional[str] = None,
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


# ---------------------------------------------------------------------------
# DeepSeek fallback
# ---------------------------------------------------------------------------

# Cheap pre-filter for the paid fallback.  A transcript is only sent when it
# mentions a book or scripture vocabulary, so ordinary sermon sentences never
# cost an API call.  This is deliberately broader than
# ``_looks_like_reference``: ASR often mangles the book name ("June chapter
# four verse five"), and the LLM is what recovers it.
_LLM_HINTS: Tuple[str, ...] = (
    "chapter",
    "verse",
    "scripture",
    "passage",
    "book of",
    "gospel",
)


def _llm_candidate(text: str) -> bool:
    lower = text.lower()
    if any(book.lower() in lower for book in CANONICAL_BOOKS):
        return True
    return any(hint in lower for hint in _BOOK_HINTS + _LLM_HINTS)


def _format_llm_reference(reference: dict) -> Optional[str]:
    book = reference.get("book")
    chapter = reference.get("chapter")
    if not isinstance(book, str) or not book or chapter is None:
        return None
    verse = reference.get("verse")
    if verse is None:
        return f"{book} {int(chapter)}"
    return f"{book} {int(chapter)}:{int(verse)}"


def _apply_llm_detection(
    state: EngineState, raw: str, reference: dict
) -> None:
    """Turn a DeepSeek result into a DETECTION event for the studio."""
    formatted = _format_llm_reference(reference)
    if not formatted:
        return

    now = time.monotonic()
    verse = reference.get("verse")
    kind = str(reference.get("kind") or "direct").lower()

    # Match the deterministic parser: chapter-only matches are surfaced for
    # context but never auto-queued.
    if verse is None:
        _emit_detection(
            state,
            raw,
            formatted,
            0.99,
            False,
            "reference",
            now,
            source="deepseek",
            matched_text=raw,
        )
        return

    if not state.dedup.should_send(formatted, now):
        LOGGER.debug("Duplicate DeepSeek reference suppressed: %r", formatted)
        return

    state.dedup.mark_sent(formatted, raw, raw, now)
    state.detected += 1

    if kind == "paraphrase":
        confidence = 0.86
        emit_kind = "paraphrase"
    else:
        confidence = 0.99
        emit_kind = "direct"

    emitted = _emit_detection(
        state,
        raw,
        formatted,
        confidence,
        True,
        emit_kind,
        now,
        source="deepseek",
        matched_text=raw,
    )
    if emitted:
        LOGGER.info("DeepSeek %s %r from %r", emit_kind, formatted, raw)


def _apply_deepseek_message(message: dict) -> dict:
    """Apply a SET_DEEPSEEK_CONFIG payload and return the new status.

    An empty ``apiKey`` means "leave the current key unchanged", so a key
    supplied through the ``DEEPSEEK_API_KEY`` environment variable is not
    cleared by the studio's config push on every connection. Send
    ``{"clearApiKey": true}`` to remove a key deliberately.
    """
    api_key = message.get("apiKey")
    clear_key = bool(message.get("clearApiKey"))
    enabled = message.get("useLlmFallback")

    updates = {}
    if clear_key:
        updates["api_key"] = ""
    elif isinstance(api_key, str) and api_key.strip():
        updates["api_key"] = api_key
    if enabled is not None:
        updates["enabled"] = bool(enabled)

    deepseek_extractor.configure(**updates)
    return deepseek_extractor.status()


def _partial_reference_candidate(text: str) -> bool:
    """Cheap prefilter before running the parser on every partial."""
    lower = text.lower()
    if any(book.lower() in lower for book in CANONICAL_BOOKS):
        return True
    return any(hint in lower for hint in _BOOK_HINTS)


def _maybe_emit_partial_reference(
    state: EngineState, text: str, now: float, source: str = "sensevoice"
) -> None:
    """Parse a partial immediately and broadcast a direct detection."""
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
    # Remember the newest reference per source; the final SenseVoice segment
    # corrects the streaming card when the two disagree.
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


def _maybe_run_llm_fallback(state: EngineState, raw: str) -> None:
    """Extract a reference off the audio thread when the parser fails."""
    if not _llm_candidate(raw):
        return
    if not deepseek_extractor.is_available():
        LOGGER.debug("DeepSeek fallback skipped (disabled or missing key)")
        return

    normalized = _normalize(raw)
    if not normalized or normalized == state.llm_last_text:
        return

    state.llm_last_text = normalized
    state.llm_sequence += 1
    sequence = state.llm_sequence

    # Tell the studio a slow AI check is in progress instead of leaving the
    # pane blank for the duration of the API call.
    bridge.broadcast(
        {"type": "DETECTION_PENDING", "raw": raw, "source": "deepseek"}
    )

    def run() -> None:
        try:
            reference = deepseek_extractor.extract_reference_with_deepseek(raw)
        except Exception:  # pragma: no cover - defensive
            LOGGER.exception("DeepSeek fallback crashed")
            bridge.broadcast(
                {"type": "DETECTION_CANCELLED", "raw": raw}
            )
            return

        if not reference:
            bridge.broadcast(
                {"type": "DETECTION_CANCELLED", "raw": raw}
            )
            return
        if sequence != state.llm_sequence:
            LOGGER.debug("Dropping stale DeepSeek result for %r", raw)
            bridge.broadcast(
                {"type": "DETECTION_CANCELLED", "raw": raw}
            )
            return

        _apply_llm_detection(state, raw, reference)
        # The real DETECTION (if any) is already in flight; remove the
        # "Checking..." card either way.
        bridge.broadcast({"type": "DETECTION_CANCELLED", "raw": raw})

    threading.Thread(
        target=run, name="zoe-deepseek", daemon=True
    ).start()


# Broad scripture vocabulary used to decide whether an unmatched buffer is
# worth a paid paraphrase check. The local FTS index handles verbatim quotes;
# this is only the fallback for paraphrases it cannot find.
_PARAPHRASE_HINTS: Tuple[str, ...] = (
    "lord",
    "jesus",
    "christ",
    "shepherd",
    "salvation",
    "righteous",
    "gospel",
    "psalm",
    "scripture",
    "bible",
    "heaven",
    "kingdom",
    "faith",
    "grace",
    "mercy",
)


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


def _maybe_run_llm_paraphrase(state: EngineState, text: str) -> None:
    """Ask DeepSeek about a quote the local index could not match."""
    if not deepseek_extractor.is_available():
        return
    words = text.split()
    if len(words) < PARAPHRASE_MIN_WORDS:
        return

    lower = text.lower()
    if not any(hint in lower for hint in _PARAPHRASE_HINTS):
        return

    now = time.monotonic()
    if now - state.llm_paraphrase_last < 6.0:
        return

    normalized = _normalize(text)
    if not normalized:
        return
    if normalized in {state.llm_paraphrase_text, state.llm_last_text}:
        return

    state.llm_paraphrase_last = now
    state.llm_paraphrase_text = normalized
    state.llm_sequence += 1
    sequence = state.llm_sequence

    bridge.broadcast(
        {"type": "DETECTION_PENDING", "raw": text, "source": "deepseek"}
    )

    def run() -> None:
        try:
            reference = deepseek_extractor.extract_reference_with_deepseek(text)
        except Exception:  # pragma: no cover - defensive
            LOGGER.exception("DeepSeek paraphrase check crashed")
            bridge.broadcast(
                {"type": "DETECTION_CANCELLED", "raw": text}
            )
            return
        if not reference:
            bridge.broadcast(
                {"type": "DETECTION_CANCELLED", "raw": text}
            )
            return
        if sequence != state.llm_sequence:
            LOGGER.debug("Dropping stale DeepSeek paraphrase for %r", text)
            bridge.broadcast(
                {"type": "DETECTION_CANCELLED", "raw": text}
            )
            return
        _apply_llm_detection(state, text, reference)
        bridge.broadcast({"type": "DETECTION_CANCELLED", "raw": text})

    threading.Thread(
        target=run, name="zoe-deepseek-paraphrase", daemon=True
    ).start()


def _emit_detection_correction(
    state: EngineState,
    previous: str,
    reference: Optional[str],
    confidence: float = 0.0,
    passed: bool = False,
    kind: str = "direct",
    raw: str = "",
    source: str = "sensevoice",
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


def process_update(update, state: EngineState) -> None:
    """Handle one finalized SenseVoice segment.

    The segment text is split into synthetic high-confidence words so the
    existing deterministic parser and queue gate keep working unchanged.
    """
    _send_live_transcript(update, state)
    _print_update(update, state)

    words: List[Word] = [(str(word), float(conf)) for word, conf in update.words]
    if not words:
        return

    # Parse every finalized segment.  The VAD has already endpointed it, so
    # there is no per-80ms churn to suppress here.
    tail = words[-TAIL_WORDS:]
    tail_text = " ".join(word for word, _ in tail)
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
            # The streaming/SenseVoice partial suggested a reference, but the
            # final high-quality text has none. Remove the tentative card.
            _emit_detection_correction(
                state,
                previous,
                None,
                0.0,
                False,
                "direct",
                previous_raw or previous,
            )
            _clear_partial_reference(state)
        if raw and _looks_like_reference(raw):
            confidence = min(
                (conf for _, conf in tail[-8:]), default=0.0
            )
            _emit_detection(
                state, raw, None, confidence, False, "rejected", now
            )
        # The fast parser gave up.  Let DeepSeek recover the reference from
        # the messy transcript (unless the user turned the fallback off).
        if raw:
            _maybe_run_llm_fallback(state, raw)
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
            state, previous, reference, minimum, passed, kind, raw
        )
        _clear_partial_reference(state)
        return

    partial_at = state.partial_references.get(reference)
    if partial_at is not None and now - partial_at < 5.0:
        LOGGER.info("Final duplicate of partial reference %r suppressed", reference)
        _clear_partial_reference(state)
        return

    emitted = _emit_detection(
        state, raw, reference, minimum, passed, kind, now, matched_text=raw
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
# SenseVoice / sherpa-onnx
# ---------------------------------------------------------------------------


@dataclass
class ASRUpdate:
    time: float
    text: str
    words: List[Word] = field(default_factory=list)
    guess: List[Word] = field(default_factory=list)


def _model_root() -> Path:
    if SENSEVOICE_MODEL_DIR:
        return Path(SENSEVOICE_MODEL_DIR).expanduser().resolve()
    if getattr(sys, "frozen", False):
        return Path(getattr(sys, "_MEIPASS")) / "models"
    return Path(__file__).resolve().parent / "models"


def _strip_sensevoice_tags(text: str) -> str:
    cleaned = re.sub(r"<\|[^|]*\|>", " ", text or "")
    # SenseVoice sometimes joins a numeric verse to the next word ("16For").
    # Insert a boundary so the deterministic parser sees "16 For".
    cleaned = re.sub(r"(?<=\d)(?=[A-Za-z])", " ", cleaned)
    cleaned = re.sub(r"(?<=[A-Za-z])(?=\d)", " ", cleaned)
    return " ".join(cleaned.split()).strip()


def _audio_rms(samples) -> float:
    """Root-mean-square level of an audio buffer."""
    audio = np.asarray(samples, dtype=np.float32).reshape(-1)
    if audio.size == 0:
        return 0.0
    return float(np.sqrt(np.mean(np.square(audio))))


def _log_input_device(sd, device: Optional[int] = None) -> None:
    """Log the selected (or default) microphone so setup issues are visible."""
    try:
        if device is None:
            info = sd.query_devices(kind="input")
            label = "Default microphone"
        else:
            info = sd.query_devices(device, "input")
            label = "Selected microphone"
        name = info.get("name", "unknown")
        channels = info.get("max_input_channels", 0)
        samplerate = info.get("default_samplerate", 0)
        LOGGER.info(
            "%s: %s (device %s, %s input channel(s), %.0f Hz default).",
            label,
            name,
            info.get("index", "default" if device is None else device),
            channels,
            samplerate,
        )
    except Exception as exc:  # pragma: no cover - depends on host audio setup
        LOGGER.warning("Could not query microphone device: %s", exc)


class AudioDiagnostics:
    """Print the microphone level once per second and flag input problems.

    A full second of audio is accumulated so the log is stable regardless of
    the PortAudio block size. The peak over the first few seconds is reported
    once at startup; three consecutive low windows usually mean the operating
    system is muting/attenuating the input or the microphone is too far away.
    A high window means gain is fine and any remaining nonsense is more likely
    background noise or an accent.
    """

    def __init__(self) -> None:
        self.reset()

    def reset(self) -> None:
        """Reset counters for a fresh microphone session."""
        self.window_max = 0.0
        self.window_square_sum = 0.0
        self.window_samples = 0
        self.low_windows = 0
        self.low_warning_printed = False
        self.high_hint_printed = False
        self.startup_max = 0.0
        self.startup_samples = 0
        self.startup_reported = False

    def observe(self, samples) -> None:
        audio = np.asarray(samples, dtype=np.float32).reshape(-1)
        if audio.size == 0:
            return

        if not self.startup_reported:
            self.startup_max = max(
                self.startup_max, float(np.max(np.abs(audio)))
            )
            self.startup_samples += audio.size

        self.window_max = max(self.window_max, float(np.max(np.abs(audio))))
        self.window_square_sum += float(np.sum(np.square(audio)))
        self.window_samples += audio.size
        if self.window_samples < SAMPLE_RATE:
            return

        rms = float(
            np.sqrt(self.window_square_sum / max(1, self.window_samples))
        )
        print(
            f"[AUDIO] Max amplitude: {self.window_max:.3f} (RMS {rms:.4f})",
            file=sys.stderr,
            flush=True,
        )

        if (
            not self.startup_reported
            and self.startup_samples
            >= int(AUDIO_STARTUP_SECONDS * SAMPLE_RATE)
        ):
            self.startup_reported = True
            print(
                "[AUDIO] Startup peak amplitude over first "
                f"{AUDIO_STARTUP_SECONDS:.1f}s: {self.startup_max:.3f}",
                file=sys.stderr,
                flush=True,
            )
            if self.startup_max < AUDIO_DIAGNOSTIC_LOW_THRESHOLD:
                print(
                    "[WARNING] Microphone volume is very low. Please check "
                    "System Settings > Sound > Input, or use an external "
                    "microphone.",
                    file=sys.stderr,
                    flush=True,
                )
                self.low_warning_printed = True
                self.low_windows = 0

        if self.window_max < AUDIO_DIAGNOSTIC_LOW_THRESHOLD:
            self.low_windows += 1
            required = max(1, int(round(AUDIO_DIAGNOSTIC_LOW_SECONDS)))
            if not self.low_warning_printed and self.low_windows >= required:
                print(
                    "[WARNING] Microphone volume is very low. Please check "
                    "System Settings > Sound > Input, or use an external "
                    "microphone.",
                    file=sys.stderr,
                    flush=True,
                )
                self.low_warning_printed = True
        else:
            self.low_windows = 0
            self.low_warning_printed = False

        if (
            self.window_max >= AUDIO_DIAGNOSTIC_HIGH_THRESHOLD
            and not self.high_hint_printed
        ):
            print(
                "[AUDIO] Strong input detected. If transcripts are still "
                "nonsense, background noise or an accent may be challenging "
                "SenseVoice; try a closer microphone or noise reduction.",
                file=sys.stderr,
                flush=True,
            )
            self.high_hint_printed = True

        self.window_max = 0.0
        self.window_square_sum = 0.0
        self.window_samples = 0


class PartialASRWorker:
    """Dedicated ASR thread for partial and final decodes.

    Partials are coalesced: the worker always decodes the newest snapshot and
    drops stale ones. Finals are queued and prioritized; a pending partial is
    discarded when a final arrives. This keeps the audio/VAD thread free.
    """

    def __init__(
        self,
        transcribe,
        on_partial,
        on_final,
        max_partial_seconds: Optional[float] = None,
    ) -> None:
        self.transcribe = transcribe
        self.on_partial = on_partial
        self.on_final = on_final
        self.max_samples = int(
            (max_partial_seconds or SENSEVOICE_PARTIAL_WINDOW_SECONDS)
            * SAMPLE_RATE
        )
        self._condition = threading.Condition()
        self._partial: Optional[np.ndarray] = None
        self._finals: "queue.Queue[np.ndarray]" = queue.Queue()
        self._stop = False
        self._active = False
        self._last_partial_text = ""
        self._thread = threading.Thread(
            target=self._run, name="zoe-asr-worker", daemon=True
        )
        self._thread.start()

    def submit_partial(self, audio) -> None:
        data = np.asarray(audio, dtype=np.float32).reshape(-1)
        if data.size == 0:
            return
        if data.size > self.max_samples:
            data = data[-self.max_samples :].copy()
        else:
            data = data.copy()
        with self._condition:
            self._partial = data
            self._condition.notify()

    def submit_final(self, audio) -> None:
        data = np.asarray(audio, dtype=np.float32).reshape(-1)
        if data.size == 0:
            return
        with self._condition:
            # The final supersedes any pending partial for this segment.
            self._partial = None
            self._finals.put(data.copy())
            self._condition.notify()

    def _run(self) -> None:
        while True:
            with self._condition:
                while (
                    not self._stop
                    and self._partial is None
                    and self._finals.empty()
                ):
                    self._condition.wait(timeout=0.25)
                if self._stop:
                    return

                final = None
                try:
                    final = self._finals.get_nowait()
                except queue.Empty:
                    pass
                partial = None if final is not None else self._partial
                if partial is not None:
                    self._partial = None
                if final is None and partial is None:
                    continue
                self._active = True

            try:
                if final is not None:
                    text = self.transcribe(final)
                    with self._condition:
                        self._last_partial_text = ""
                        stopped = self._stop
                    if text and not stopped:
                        self.on_final(text)
                elif partial is not None:
                    text = self.transcribe(partial)
                    with self._condition:
                        stopped = self._stop
                    if (
                        text
                        and text != self._last_partial_text
                        and not stopped
                    ):
                        self._last_partial_text = text
                        self.on_partial(text)
            except Exception:
                LOGGER.exception("ASR worker decode failed")
            finally:
                with self._condition:
                    self._active = False
                    self._condition.notify_all()

    def wait_idle(self, timeout: float = 3.0) -> None:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            with self._condition:
                busy = (
                    self._active
                    or self._partial is not None
                    or not self._finals.empty()
                )
            if not busy:
                return
            time.sleep(0.02)

    def stop(self) -> None:
        with self._condition:
            self._stop = True
            self._partial = None
            self._condition.notify_all()
        if self._thread.is_alive():
            self._thread.join(timeout=2.0)


class SenseVoiceEngine:
    """VAD-segmented SenseVoiceSmall recognizer with optional partials."""

    def __init__(self, model_dir: Optional[str] = None) -> None:
        root = Path(model_dir).expanduser().resolve() if model_dir else _model_root()
        model_path = root / "sensevoice" / "model.int8.onnx"
        if not model_path.is_file():
            model_path = root / "sensevoice" / "model.onnx"
        tokens_path = root / "sensevoice" / "tokens.txt"
        vad_path = root / "vad" / "silero_vad.onnx"
        for path in (model_path, tokens_path, vad_path):
            if not path.is_file():
                raise SystemExit(f"Missing SenseVoice model file: {path}")

        LOGGER.info("Loading SenseVoice model from %s", model_path)
        self.recognizer = sherpa_onnx.OfflineRecognizer.from_sense_voice(
            model=str(model_path),
            tokens=str(tokens_path),
            num_threads=SENSEVOICE_NUM_THREADS,
            use_itn=True,
            language=SENSEVOICE_LANGUAGE,
            debug=False,
        )

        vad_config = sherpa_onnx.VadModelConfig()
        vad_config.silero_vad.model = str(vad_path)
        vad_config.silero_vad.threshold = SENSEVOICE_VAD_THRESHOLD
        vad_config.silero_vad.min_silence_duration = (
            SENSEVOICE_VAD_MIN_SILENCE_SECONDS
        )
        vad_config.silero_vad.min_speech_duration = (
            SENSEVOICE_VAD_MIN_SPEECH_SECONDS
        )
        vad_config.silero_vad.max_speech_duration = (
            SENSEVOICE_VAD_MAX_SPEECH_SECONDS
        )
        vad_config.sample_rate = SAMPLE_RATE
        vad_config.num_threads = 1
        vad_config.provider = "cpu"
        self.vad = sherpa_onnx.VoiceActivityDetector(
            vad_config, buffer_size_in_seconds=30
        )

        self.total_samples = 0
        self.last_partial_time = 0.0
        self.last_partial_text = ""
        self.audio_diagnostics = AudioDiagnostics()
        self.last_speech_state = False
        LOGGER.info(
            "SenseVoice ready (VAD threshold=%.2f, min_silence=%.2fs, "
            "rms_gate=%.4f).",
            SENSEVOICE_VAD_THRESHOLD,
            SENSEVOICE_VAD_MIN_SILENCE_SECONDS,
            SENSEVOICE_RMS_THRESHOLD,
        )

        self.streaming = None
        self.last_streaming_text = ""
        if config.USE_STREAMING_PARTIALS:
            stream_dir = config.STREAMING_MODEL_DIR or str(
                root / config.STREAMING_MODEL_SUBDIR
            )
            try:
                self.streaming = streaming_asr.StreamingRecognizer(
                    stream_dir, config.STREAMING_NUM_THREADS
                )
                LOGGER.info("Streaming partials enabled: %s", stream_dir)
            except Exception as exc:
                LOGGER.warning("Streaming partials disabled: %s", exc)
        else:
            LOGGER.info("Streaming partials disabled by USE_STREAMING_PARTIALS")

    def transcribe(self, samples: np.ndarray) -> str:
        audio = np.asarray(samples, dtype=np.float32).reshape(-1)
        if audio.size < int(0.2 * SAMPLE_RATE):
            return ""
        stream = self.recognizer.create_stream()
        stream.accept_waveform(SAMPLE_RATE, audio)
        self.recognizer.decode_stream(stream)
        raw_text = stream.result.text
        print(f"[ASR] Raw text: {raw_text!r}", file=sys.stderr, flush=True)
        return _strip_sensevoice_tags(raw_text)

    def accept_audio(
        self,
        samples,
        on_partial,
        on_final,
        worker=None,
        on_streaming_text=None,
    ) -> None:
        audio = np.asarray(samples, dtype=np.float32).reshape(-1)
        if audio.size == 0:
            return

        # Dual pipeline: the streaming transducer runs on every chunk for
        # instant direct-reference detection; SenseVoice remains the final.
        if self.streaming is not None and on_streaming_text is not None:
            try:
                stream_text = self.streaming.accept(audio)
                if stream_text and stream_text != self.last_streaming_text:
                    self.last_streaming_text = stream_text
                    on_streaming_text(stream_text)
                if self.streaming.is_endpoint():
                    self.streaming.reset()
                    self.last_streaming_text = ""
            except Exception:
                LOGGER.exception("Streaming ASR decode failed")

        self.audio_diagnostics.observe(audio)

        self.total_samples += audio.size
        now = self.total_samples / SAMPLE_RATE
        self.vad.accept_waveform(audio)
        speech = self.vad.is_speech_detected()
        if speech != self.last_speech_state:
            self.last_speech_state = speech
            if _debug_asr_enabled():
                print(
                    f"[ASR] VAD speech={speech}",
                    file=sys.stderr,
                    flush=True,
                )
        self._drain_finals(on_final, worker)

        if not speech:
            self.last_partial_text = ""
            return

        if now - self.last_partial_time < SENSEVOICE_PARTIAL_INTERVAL_SECONDS:
            return

        try:
            segment = self.vad.current_segment
            partial_audio = np.asarray(segment.samples, dtype=np.float32)
        except Exception:
            LOGGER.debug("Could not read the in-progress VAD segment", exc_info=True)
            return

        if partial_audio.size < int(0.4 * SAMPLE_RATE):
            return

        partial_rms = _audio_rms(partial_audio)
        if partial_rms < SENSEVOICE_RMS_THRESHOLD:
            if _debug_asr_enabled():
                print(
                    f"[ASR] Skipped low-level partial "
                    f"(rms={partial_rms:.4f} < {SENSEVOICE_RMS_THRESHOLD:.4f})",
                    file=sys.stderr,
                    flush=True,
                )
            return

        if worker is not None:
            worker.submit_partial(partial_audio)
        else:
            text = self.transcribe(partial_audio)
            if text and text != self.last_partial_text:
                self.last_partial_text = text
                on_partial(text)
        self.last_partial_time = now

    def _drain_finals(self, on_final, worker=None) -> None:
        while not self.vad.empty():
            segment = self.vad.front
            # The front reference is invalidated by pop(); copy the samples
            # before advancing the VAD queue.
            samples = np.asarray(segment.samples, dtype=np.float32).copy()
            self.vad.pop()
            rms = _audio_rms(samples)
            if rms < SENSEVOICE_RMS_THRESHOLD:
                # Silero occasionally emits a short noise burst as "speech".
                # Feeding that to SenseVoice is what produces wild
                # hallucinations, so drop low-energy segments entirely.
                if _debug_asr_enabled():
                    print(
                        f"[ASR] Skipped low-level segment "
                        f"(rms={rms:.4f} < {SENSEVOICE_RMS_THRESHOLD:.4f})",
                        file=sys.stderr,
                        flush=True,
                    )
                self.last_partial_text = ""
                continue
            if worker is not None:
                worker.submit_final(samples)
            else:
                text = self.transcribe(samples)
                if text:
                    on_final(text)
            self.last_partial_text = ""

    def flush(self, on_final, worker=None) -> None:
        # End the in-progress utterance so the VAD emits its final segment.
        silence_seconds = max(0.5, SENSEVOICE_VAD_MIN_SILENCE_SECONDS + 0.2)
        silence = np.zeros(int(SAMPLE_RATE * silence_seconds), dtype=np.float32)
        self.vad.accept_waveform(silence)
        self._drain_finals(on_final, worker)
        self.vad.flush()
        self._drain_finals(on_final, worker)
        self.last_partial_text = ""
        if self.streaming is not None:
            self.streaming.reset()
            self.last_streaming_text = ""


def _final_update(text: str) -> ASRUpdate:
    # SenseVoice is CTC-only and does not expose per-word confidences.  Treat
    # final segments as high confidence so the existing deterministic parser
    # and queue gate keep working unchanged.
    words = [(word, 0.95) for word in text.split() if word]
    return ASRUpdate(time=time.monotonic(), text=text, words=words, guess=[])


def _log_paraphrase_status() -> None:
    status = PARAPHRASE_MATCHER.status()
    if status["ready"]:
        LOGGER.info(
            "Paraphrase matching ready: translation=%s verses=%d",
            status["translation"],
            status["verses"],
        )
    else:
        LOGGER.info(
            "Paraphrase matching disabled (translation=%s, no accessible "
            "Bible database).",
            status["translation"],
        )


def _make_callbacks(state: EngineState, broadcast_partials: bool = True):
    if state.paraphrase_scanner is None:
        # The LLM paraphrase check is only useful when the local FTS index is
        # available; this also keeps unit tests fully offline.
        on_no_match = (
            (lambda text: _maybe_run_llm_paraphrase(state, text))
            if PARAPHRASE_MATCHER.is_ready()
            else None
        )
        state.paraphrase_scanner = paraphrase_matcher.ParaphraseScanner(
            PARAPHRASE_MATCHER,
            on_match=lambda match: _apply_paraphrase_match(state, match),
            on_no_match=on_no_match,
        )
    scanner = state.paraphrase_scanner

    def useful(text: str) -> bool:
        # This is an English scripture parser.  SenseVoice occasionally emits
        # an all-Japanese/CJK fragment for noise or silence; do not send those
        # to the transcript pane.
        return bool(re.search(r"[A-Za-z]", text))

    def on_partial(text: str) -> None:
        text = text.strip()
        if not text or not useful(text):
            return
        if _debug_asr_enabled():
            print(f"[ASR] partial text={text!r}", file=sys.stderr, flush=True)
        send_transcript_update(text, "")
        if broadcast_partials:
            bridge.broadcast({"type": "TRANSCRIPT_LIVE", "text": text})
        # Direct references must not wait for the VAD final segment.
        _maybe_emit_partial_reference(state, text, time.monotonic())
        scanner.feed_partial(text)

    def on_streaming_text(text: str) -> None:
        text = text.strip()
        if not text or not useful(text):
            return
        bridge.broadcast({"type": "TRANSCRIPT_LIVE", "text": text})
        # Instant direct-reference path; the paraphrase scanner stays on the
        # higher-quality SenseVoice partials/finals.
        _maybe_emit_partial_reference(
            state, text, time.monotonic(), source="streaming"
        )

    def on_final(text: str) -> None:
        text = text.strip()
        if not text or not useful(text):
            return
        update = _final_update(text)
        if _debug_asr_enabled():
            print(f"[ASR] update={update!r}", file=sys.stderr, flush=True)
            print(f"[ASR] update.text={update.text!r}", file=sys.stderr, flush=True)
            print(f"[ASR] update.words={update.words!r}", file=sys.stderr, flush=True)
            print(f"[ASR] update.guess={update.guess!r}", file=sys.stderr, flush=True)
        process_update(update, state)
        scanner.feed_final(text)

    return on_partial, on_final, on_streaming_text


def run_microphone(
    duration: Optional[float] = None,
    device: Optional[int] = None,
    model_dir: Optional[str] = None,
    quiet: bool = False,
) -> EngineState:
    """Capture the microphone for ``duration`` seconds (None = until Ctrl+C)."""
    _log_paraphrase_status()
    try:
        import sounddevice as sd
    except ImportError as exc:  # pragma: no cover
        raise SystemExit(
            "sounddevice is not installed. Run: pip install -r requirements.txt"
        ) from exc

    _log_input_device(sd, device)

    engine = SenseVoiceEngine(model_dir)
    state = EngineState(quiet=quiet)
    streaming_enabled = getattr(engine, "streaming", None) is not None
    on_partial, on_final, on_streaming_text = _make_callbacks(
        state, broadcast_partials=not streaming_enabled
    )
    partial_worker = PartialASRWorker(
        engine.transcribe, on_partial, on_final
    )
    chunker = FixedChunker()

    audio_queue: "queue.Queue[np.ndarray]" = queue.Queue()

    def callback(indata, frames, time_info, status) -> None:
        if status:
            LOGGER.warning("Audio input status: %s", status)
        for chunk in chunker.push(indata.copy().reshape(-1)):
            audio_queue.put(chunk)

    LOGGER.info(
        "Listening on device %s at %d Hz, %d ms chunks. Press Ctrl+C to stop.",
        "default" if device is None else device,
        SAMPLE_RATE,
        CHUNK_SAMPLES * 1000 // SAMPLE_RATE,
    )

    engine.audio_diagnostics.reset()

    started = time.monotonic()
    try:
        with sd.InputStream(
            samplerate=SAMPLE_RATE,
            channels=1,
            dtype="float32",
            blocksize=CHUNK_SAMPLES,
            device=device,
            callback=callback,
        ):
            while duration is None or (time.monotonic() - started) < duration:
                try:
                    chunk = audio_queue.get(timeout=1.0)
                except queue.Empty:
                    continue
                _accept_audio(
                    engine,
                    chunk,
                    on_partial,
                    on_final,
                    partial_worker,
                    on_streaming_text,
                )
    except KeyboardInterrupt:
        LOGGER.info("Stopping microphone capture ...")
    finally:
        _flush_chunker(
            engine,
            chunker,
            on_partial,
            on_final,
            partial_worker,
            on_streaming_text,
        )
        engine.flush(on_final, partial_worker)
        partial_worker.wait_idle(3.0)
        partial_worker.stop()
        if state.paraphrase_scanner is not None:
            state.paraphrase_scanner.wait_for_pending(2.0)
            state.paraphrase_scanner.stop()

    # Let a reference queued by the final segment auto-display before returning.
    state.trigger.wait()

    LOGGER.info(
        "Finished. detected=%d sent=%d confidence_rejected=%d duplicate_suppressed=%d",
        state.detected,
        state.sent,
        state.rejected_confidence,
        state.rejected_duplicate,
    )
    return state


def run_audio_samples(
    samples: Iterable[float],
    model_dir: Optional[str] = None,
    quiet: bool = False,
) -> EngineState:
    """Stream a pre-recorded 16 kHz mono float array (used by tests/--wav)."""
    _log_paraphrase_status()
    engine = SenseVoiceEngine(model_dir)
    state = EngineState(quiet=quiet)
    streaming_enabled = getattr(engine, "streaming", None) is not None
    on_partial, on_final, on_streaming_text = _make_callbacks(
        state, broadcast_partials=not streaming_enabled
    )
    partial_worker = PartialASRWorker(
        engine.transcribe, on_partial, on_final
    )
    chunker = FixedChunker()

    audio = np.asarray(list(samples), dtype=np.float32).reshape(-1)
    for chunk in chunker.push(audio):
        _accept_audio(
            engine,
            chunk,
            on_partial,
            on_final,
            partial_worker,
            on_streaming_text,
        )
    _flush_chunker(
        engine,
        chunker,
        on_partial,
        on_final,
        partial_worker,
        on_streaming_text,
    )
    engine.flush(on_final, partial_worker)
    partial_worker.wait_idle(3.0)
    partial_worker.stop()

    if state.paraphrase_scanner is not None:
        state.paraphrase_scanner.wait_for_pending(2.0)
        state.paraphrase_scanner.stop()

    # Honor the same quiet-period delay as the live microphone so the --wav
    # harness exercises the real queue -> trigger flow.
    state.trigger.wait()

    LOGGER.info(
        "Finished file. detected=%d sent=%d confidence_rejected=%d duplicate_suppressed=%d",
        state.detected,
        state.sent,
        state.rejected_confidence,
        state.rejected_duplicate,
    )
    return state


# ---------------------------------------------------------------------------
# Headless stdin control
# ---------------------------------------------------------------------------

EVENT_PREFIX = "ZOE_EVENT:"


def _emit_event(name: str, detail: str = "") -> None:
    """Send a control event to the parent process on stdout.

    Events are intentionally a separate line-based protocol so they can never
    be confused with transcript text.
    """
    payload = f"{EVENT_PREFIX} {name}"
    if detail:
        payload = f"{payload} {detail}"
    print(payload, file=sys.stdout, flush=True)


def _log_stats(state: EngineState, label: str) -> None:
    LOGGER.info(
        "%s. detected=%d sent=%d confidence_rejected=%d duplicate_suppressed=%d",
        label,
        state.detected,
        state.sent,
        state.rejected_confidence,
        state.rejected_duplicate,
    )


class MicrophoneListener:
    """Owns one background microphone session driven by START/STOP commands.

    A single worker thread waits for ``start()``.  While listening it feeds
    80 ms chunks to the SenseVoice/VAD engine until ``stop()`` flips the desired
    state.  Using a condition variable rather than spawning a thread per toggle
    makes rapid ON/OFF changes safe: the last command wins, and a slow model
    load is abandoned cleanly if STOP arrives first.
    """

    def __init__(
        self,
        model_dir: Optional[str] = None,
        device: Optional[int] = None,
        quiet: bool = False,
    ) -> None:
        self.model_dir = model_dir
        self.device = device
        self.quiet = quiet

        self._engine = None
        self._condition = threading.Condition()
        self._desired = False
        self._shutdown = False
        self._thread = threading.Thread(
            target=self._run, name="zoe-microphone", daemon=True
        )
        self._thread.start()

    # -- public control -----------------------------------------------------

    def start(self) -> None:
        with self._condition:
            if self._shutdown:
                return
            self._desired = True
            self._condition.notify_all()
        LOGGER.info("Microphone listen requested.")

    def stop(self) -> None:
        with self._condition:
            self._desired = False
            self._condition.notify_all()
        LOGGER.info("Microphone stop requested.")

    def shutdown(self) -> None:
        with self._condition:
            self._desired = False
            self._shutdown = True
            self._condition.notify_all()
        if self._thread is not threading.current_thread():
            self._thread.join(timeout=15.0)
            if self._thread.is_alive():
                LOGGER.warning("Microphone thread did not stop within 15 seconds.")

    # -- worker -------------------------------------------------------------

    def _is_desired(self) -> bool:
        with self._condition:
            return self._desired and not self._shutdown

    def _run(self) -> None:
        while True:
            with self._condition:
                while not self._desired and not self._shutdown:
                    self._condition.wait()
                if self._shutdown:
                    return
            try:
                self._listen_session()
            except Exception:
                # Never let the control worker die.
                LOGGER.exception("Unexpected microphone listener failure")
                self._fail("unexpected listener failure")

    def _listen_session(self) -> None:
        _emit_event("LISTENING_STARTING")
        bridge.set_listening(False)
        LOGGER.info("Starting microphone session ...")

        try:
            import sounddevice as sd
        except ImportError:
            self._fail(
                "sounddevice is not installed; run pip install -r requirements.txt"
            )
            return

        _log_input_device(sd, self.device)

        try:
            engine = self._get_engine()
        except SystemExit as exc:
            self._fail(str(exc))
            return
        except Exception as exc:  # pragma: no cover - environment dependent
            LOGGER.exception("Failed to load SenseVoice")
            self._fail(f"could not load SenseVoice: {exc}")
            return

        # STOP may have arrived while the model was loading.
        if not self._is_desired():
            LOGGER.info("Stop requested before the microphone opened.")
            _emit_event("LISTENING_STOPPED")
            bridge.set_listening(False)
            return

        state = EngineState(quiet=self.quiet)
        streaming_enabled = getattr(engine, "streaming", None) is not None
        on_partial, on_final, on_streaming_text = _make_callbacks(
            state, broadcast_partials=not streaming_enabled
        )
        partial_worker = PartialASRWorker(
            engine.transcribe, on_partial, on_final
        )
        chunker = FixedChunker()
        audio_queue: "queue.Queue[np.ndarray]" = queue.Queue()
        listening = False

        def callback(indata, frames, time_info, status) -> None:
            if status:
                LOGGER.warning("Audio input status: %s", status)
            # Copy because PortAudio reuses the buffer, then emit exact 80 ms
            # chunks regardless of the block size PortAudio chose.
            for chunk in chunker.push(indata.copy().reshape(-1)):
                audio_queue.put(chunk)

        engine.audio_diagnostics.reset()

        try:
            with sd.InputStream(
                samplerate=SAMPLE_RATE,
                channels=1,
                dtype="float32",
                blocksize=CHUNK_SAMPLES,
                device=self.device,
                callback=callback,
            ):
                listening = True
                LOGGER.info(
                    "Listening on device %s at %d Hz, %d ms chunks.",
                    "default" if self.device is None else self.device,
                    SAMPLE_RATE,
                    CHUNK_SAMPLES * 1000 // SAMPLE_RATE,
                )
                _emit_event("LISTENING_STARTED")
                bridge.set_listening(True)

                while self._is_desired():
                    try:
                        chunk = audio_queue.get(timeout=0.25)
                    except queue.Empty:
                        continue
                    _accept_audio(
                        engine,
                        chunk,
                        on_partial,
                        on_final,
                        partial_worker,
                        on_streaming_text,
                    )
        except Exception as exc:  # pragma: no cover - environment dependent
            LOGGER.error("Microphone session failed: %s", exc)
            if listening:
                try:
                    _flush_chunker(
                        engine,
                        chunker,
                        on_partial,
                        on_final,
                        partial_worker,
                        on_streaming_text,
                    )
                    engine.flush(on_final, partial_worker)
                except Exception:
                    LOGGER.debug("Could not finalize SenseVoice stream", exc_info=True)
            partial_worker.wait_idle(3.0)
            partial_worker.stop()
            if state.paraphrase_scanner is not None:
                state.paraphrase_scanner.stop()
            # The operator did not ask to display anything; leave the verse
            # queued for a manual push.
            state.trigger.cancel()
            self._fail(f"microphone error: {exc}")
            return

        # Normal stop.
        try:
            _flush_chunker(
                engine,
                chunker,
                on_partial,
                on_final,
                partial_worker,
                on_streaming_text,
            )
            engine.flush(on_final, partial_worker)
        except Exception:
            LOGGER.debug("Could not finalize SenseVoice stream", exc_info=True)

        partial_worker.wait_idle(3.0)
        partial_worker.stop()

        if state.paraphrase_scanner is not None:
            state.paraphrase_scanner.wait_for_pending(2.0)
            state.paraphrase_scanner.stop()

        # Stopping the listener cancels the auto-display; the queued verse is
        # still available in the UI for a manual push.
        state.trigger.cancel()

        _log_stats(state, "Finished listening")
        LOGGER.info("Microphone session stopped.")
        _emit_event("LISTENING_STOPPED")
        bridge.set_listening(False)

    def _get_engine(self):
        if self._engine is None:
            self._engine = SenseVoiceEngine(self.model_dir)
        return self._engine

    def _fail(self, message: str) -> None:
        # Force the desired state off so the worker waits for a fresh START
        # instead of retrying a failing device in a tight loop.
        with self._condition:
            self._desired = False
        LOGGER.error("Zoe Engine listening failed: %s", message)
        _emit_event("LISTENING_FAILED", message.replace("\n", " "))
        bridge.set_listening(False)


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def _configure_logging(verbose: bool) -> None:
    logging.basicConfig(
        level=logging.DEBUG if verbose else logging.INFO,
        format="%(asctime)s %(levelname)-7s %(name)s: %(message)s",
        datefmt="%H:%M:%S",
    )


def run_headless(
    model_dir: Optional[str] = None,
    device: Optional[int] = None,
    quiet: bool = False,
) -> int:
    """Start cleanly and listen for stdin commands from Zoe Studio.

    Supported commands (one per line)::

        START_LISTENING   load SenseVoice if needed and open the microphone
        STOP_LISTENING    stop the stream and release the microphone
        PING              reply with ``ZOE_EVENT: PONG``

    The model is loaded lazily on the first START, so Zoe Studio starts
    quickly and an audio/model problem never blocks application startup.

    The same commands are also accepted over the WebSocket bridge on
    ``ws://127.0.0.1:17893``.
    """
    LOGGER.info("Zoe Engine starting in headless mode (stdin + WebSocket control).")
    _log_paraphrase_status()
    print(
        "Zoe Engine started in headless mode. "
        "Waiting for START_LISTENING/STOP_LISTENING...",
        flush=True,
    )

    stop = threading.Event()
    listener = MicrophoneListener(model_dir=model_dir, device=device, quiet=quiet)

    def handle_command(command: str) -> None:
        if command == "START_LISTENING":
            listener.start()
        elif command == "STOP_LISTENING":
            listener.stop()
        elif command == "PING":
            _emit_event("PONG")
        else:
            # Config commands are handled below, which receives the payload.
            if command not in {
                "SET_DEEPSEEK_CONFIG",
                "GET_DEEPSEEK_CONFIG",
                "SET_BIBLE_CONFIG",
                "GET_BIBLE_CONFIG",
            }:
                LOGGER.warning("Unknown command: %r", command)

    def handle_config(message: dict) -> None:
        command = str(message.get("command", "")).strip().upper()
        if command == "SET_DEEPSEEK_CONFIG":
            status = _apply_deepseek_message(message)
            LOGGER.info(
                "DeepSeek settings updated: enabled=%s key_set=%s model=%s",
                status["enabled"],
                status["hasKey"],
                status["model"],
            )
            bridge.broadcast(
                {"type": "DEEPSEEK_CONFIG", **status}
            )
        elif command == "GET_DEEPSEEK_CONFIG":
            bridge.broadcast(
                {"type": "DEEPSEEK_CONFIG", **deepseek_extractor.status()}
            )
        elif command == "SET_BIBLE_CONFIG":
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
        listener.shutdown()
        bridge.set_listening(False)
        bridge.stop()

    LOGGER.info("Zoe Engine stopped.")
    return 0


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Zoe Engine perception layer")
    parser.add_argument(
        "--model",
        default=SENSEVOICE_MODEL_DIR,
        help="SenseVoice model directory (defaults to bundled models)",
    )
    parser.add_argument("--device", type=int, default=None, help="Input device index")
    parser.add_argument(
        "--duration", type=float, default=None, help="Stop after N seconds"
    )
    parser.add_argument("--quiet", action="store_true", help="Hide per-update text")
    parser.add_argument("--verbose", action="store_true", help="Debug logging")
    parser.add_argument(
        "--list-devices", action="store_true", help="List audio devices and exit"
    )
    parser.add_argument(
        "--headless",
        action="store_true",
        help="Start without the microphone and wait for START_LISTENING/STOP_LISTENING on stdin",
    )
    parser.add_argument(
        "--debug-asr",
        action="store_true",
        help="Print raw SenseVoice updates and audio chunk sizes to stderr",
    )
    parser.add_argument(
        "--wav",
        default=None,
        help="Transcribe a 16 kHz mono PCM16 WAV file and exit",
    )
    args = parser.parse_args(argv)

    if args.debug_asr:
        os.environ["ZOE_DEBUG_ASR"] = "1"

    _configure_logging(args.verbose)

    if args.wav:
        import wave

        try:
            with wave.open(args.wav, "rb") as wav:
                if (
                    wav.getframerate() != SAMPLE_RATE
                    or wav.getnchannels() != 1
                    or wav.getsampwidth() != 2
                ):
                    raise SystemExit(
                        f"{args.wav} must be 16 kHz mono PCM16 "
                        f"(got {wav.getframerate()} Hz, "
                        f"{wav.getnchannels()} channel(s), "
                        f"{wav.getsampwidth() * 8}-bit)"
                    )
                frames = wav.readframes(wav.getnframes())
        except (OSError, wave.Error) as exc:
            raise SystemExit(f"Could not read {args.wav}: {exc}") from exc

        samples = np.frombuffer(frames, dtype=np.int16).astype(np.float32) / 32768.0
        state = run_audio_samples(
            samples, model_dir=args.model or None, quiet=args.quiet
        )
        return 0 if state.sent else 1

    if args.headless:
        return run_headless(
            model_dir=args.model or None,
            device=args.device,
            quiet=args.quiet,
        )

    if args.list_devices:
        import sounddevice as sd

        print(sd.query_devices())
        return 0

    run_microphone(
        duration=args.duration,
        device=args.device,
        model_dir=args.model or None,
        quiet=args.quiet,
    )
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except SystemExit:
        raise
    except Exception:
        LOGGER.exception("Zoe Engine stopped unexpectedly")
        sys.exit(1)
