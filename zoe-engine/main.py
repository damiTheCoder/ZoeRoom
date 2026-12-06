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
import tempfile
import threading
import time
import wave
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
    SAMPLE_RATE,
    SENSEVOICE_MODEL_DIR,
    SENSEVOICE_LANGUAGE,
    SENSEVOICE_NUM_THREADS,
    SENSEVOICE_PARTIAL_INTERVAL_SECONDS,
    SENSEVOICE_PARTIAL_WINDOW_SECONDS,
    SENSEVOICE_RMS_THRESHOLD,
    SENSEVOICE_TRANSCRIBE_MIN_RMS,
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
import paraphrase_matcher
import phonetic_parser
import streaming_asr
import config
from auto_trigger import AutoTrigger
from ws_bridge import bridge
from zoe_client import send_detection_event, send_reference, send_transcript_update

LOGGER = logging.getLogger("zoe.engine")

# Raw microphone recording used by the Record -> Transcribe workflow. The UI
# receives the exact path in the AUDIO_SAVED message.
RECORDING_PATH = os.environ.get(
    "ZOE_RECORDING_PATH",
    os.path.join(tempfile.gettempdir(), "zoe_sermon.wav"),
)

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


def _pcm16_bytes(samples: Iterable[float]) -> bytes:
    """Convert float32 samples in [-1, 1] to little-endian PCM16 bytes."""
    data = np.asarray(samples, dtype=np.float32).reshape(-1)
    if data.size == 0:
        return b""
    clipped = np.clip(data, -1.0, 1.0)
    return (clipped * 32767.0).astype(np.int16).tobytes()


class _RecordingSink:
    """Thread-safe 16 kHz mono PCM16 WAV writer shared with the audio callback.

    The PortAudio callback writes full chunks while the session thread flushes
    the final partial chunk and closes the file. A lock keeps ``wave`` safe
    across those two threads.
    """

    def __init__(self, path: str) -> None:
        self.path = path
        self._lock = threading.Lock()
        self._wav: Optional[wave.Wave_write] = None
        self._frames = 0

    @property
    def is_open(self) -> bool:
        with self._lock:
            return self._wav is not None

    def open(self) -> None:
        with self._lock:
            if self._wav is not None:
                return
            wav = wave.open(self.path, "wb")
            wav.setnchannels(1)
            wav.setsampwidth(2)
            wav.setframerate(SAMPLE_RATE)
            self._wav = wav
            self._frames = 0

    def write(self, samples: Iterable[float]) -> None:
        payload = _pcm16_bytes(samples)
        if not payload:
            return
        with self._lock:
            if self._wav is None:
                return
            self._wav.writeframes(payload)
            self._frames += len(payload) // 2

    def close(self) -> Optional[dict]:
        with self._lock:
            wav = self._wav
            if wav is None:
                return None
            self._wav = None
            frames = self._frames
            self._frames = 0
            try:
                wav.close()
            except Exception:
                LOGGER.debug("Could not close recording WAV", exc_info=True)
        return {
            "path": self.path,
            "duration": round(frames / float(SAMPLE_RATE), 2),
            "frames": frames,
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
    on_audio=None,
) -> None:
    partial = chunker.flush()
    if partial is not None:
        if on_audio is not None:
            on_audio(partial)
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
    last_direct_time: float = 0.0
    paraphrase_scanner: Optional[Any] = None
    # Settled segments accumulated for the post-session Sermon Notes pane.
    session_text: List[str] = field(default_factory=list)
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
    fields = {"book": book, "chapter": chapter}
    if verse_group is None:
        return fields

    verse = int(verse_group)
    fields["verse"] = verse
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
    state: EngineState, text: str, now: float, source: str = "sensevoice"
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


def process_update(update, state: EngineState) -> None:
    """Handle one finalized SenseVoice segment.

    The segment text is split into synthetic high-confidence words so the
    existing deterministic parser and queue gate keep working unchanged.
    """
    _send_live_transcript(update, state)
    _print_update(update, state)

    if update.text.strip():
        state.session_text.append(update.text.strip())

    words: List[Word] = [(str(word), float(conf)) for word, conf in update.words]
    if not words:
        return

    # Parse every finalized segment.  The VAD has already endpointed it, so
    # there is no per-80ms churn to suppress here.
    tail = words[-TAIL_WORDS:]
    tail_text = phonetic_parser.normalize_text(
        " ".join(word for word, _ in tail)
    )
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
        # The live ASR worker and the saved-audio transcription worker share
        # this recognizer. Serialize decode calls so the ONNX runtime is never
        # entered from two threads at once.
        self._decode_lock = threading.Lock()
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
        with self._decode_lock:
            stream = self.recognizer.create_stream()
            stream.accept_waveform(SAMPLE_RATE, audio)
            self.recognizer.decode_stream(stream)
            raw_text = stream.result.text
        print(f"[ASR] Raw text: {raw_text!r}", file=sys.stderr, flush=True)
        return _strip_sensevoice_tags(raw_text)

    def transcribe_file(
        self,
        samples: np.ndarray,
        chunk_seconds: float = 30.0,
    ) -> str:
        """Transcribe a long recording without exceeding the model's memory.

        Audio is decoded in roughly 30-second windows. Each boundary is nudged
        to the quietest point within two seconds so a word is not cut in half.
        This is the fallback used when the VAD is unavailable.
        """
        audio = np.asarray(samples, dtype=np.float32).reshape(-1)
        if audio.size == 0:
            return ""

        chunk_samples = max(int(chunk_seconds * SAMPLE_RATE), SAMPLE_RATE)
        minimum_samples = int(5.0 * SAMPLE_RATE)
        texts: List[str] = []
        position = 0
        total = audio.size

        while position < total:
            end = min(total, position + chunk_samples)
            if end < total:
                end = self._find_silence_boundary(audio, end)
                if end < position + minimum_samples:
                    end = min(total, position + chunk_samples)

            chunk = audio[position:end]
            position = end
            if chunk.size < int(0.2 * SAMPLE_RATE):
                continue

            # Skip near-silent windows. SenseVoice otherwise invents a short
            # phrase from room noise on long pauses.
            rms = _audio_rms(chunk)
            if rms < SENSEVOICE_TRANSCRIBE_MIN_RMS:
                continue

            text = self.transcribe(chunk).strip()
            if text:
                texts.append(text)

        return " ".join(texts).strip()

    def transcribe_vad(
        self,
        samples: np.ndarray,
        chunk_seconds: float = 30.0,
    ) -> str:
        """Transcribe only VAD-confirmed speech, capped at ~30 second chunks.

        Silero discards room noise and long pauses, which prevents SenseVoice
        from inventing text on silence. Each speech segment is then decoded
        through the normal 30-second splitter so a long utterance can never be
        handed to the offline recognizer as one huge array.
        """
        audio = np.asarray(samples, dtype=np.float32).reshape(-1)
        if audio.size == 0:
            return ""

        vad = getattr(self, "vad", None)
        if vad is None:
            return self.transcribe_file(audio, chunk_seconds=chunk_seconds)

        minimum_samples = int(0.2 * SAMPLE_RATE)
        # Silero starts a segment a little after the first phoneme. Prepend the
        # same gap from the original audio so the first word is not clipped.
        prefix_samples = int(0.25 * SAMPLE_RATE)
        texts: List[str] = []

        def drain_segments() -> None:
            while not vad.empty():
                segment = vad.front
                # The front reference is invalidated by pop().
                segment_samples = np.asarray(
                    segment.samples, dtype=np.float32
                ).copy()
                segment_start = int(getattr(segment, "start", 0) or 0)
                vad.pop()
                if segment_start > 0:
                    prefix_start = max(0, segment_start - prefix_samples)
                    prefix = audio[prefix_start:segment_start]
                    if prefix.size:
                        segment_samples = np.concatenate(
                            [prefix, segment_samples]
                        )
                if segment_samples.size < minimum_samples:
                    continue
                if _audio_rms(segment_samples) < SENSEVOICE_TRANSCRIBE_MIN_RMS:
                    continue
                text = self.transcribe_file(
                    segment_samples, chunk_seconds=chunk_seconds
                ).strip()
                if text:
                    texts.append(text)

        try:
            vad.reset()
        except Exception:
            LOGGER.debug("Could not reset VAD for file transcription", exc_info=True)

        block = max(int(0.5 * SAMPLE_RATE), 1)
        for start in range(0, audio.size, block):
            vad.accept_waveform(audio[start : start + block])
            drain_segments()

        vad.flush()
        drain_segments()
        return " ".join(texts).strip()

    @staticmethod
    def _find_silence_boundary(
        audio: np.ndarray,
        target: int,
        search_seconds: float = 2.0,
        window_seconds: float = 0.06,
    ) -> int:
        """Return the quietest sample position near ``target``."""
        half = int(search_seconds * SAMPLE_RATE)
        window = max(1, int(window_seconds * SAMPLE_RATE))
        start = max(0, target - half)
        stop = min(audio.size, target + half)
        if stop - start <= window:
            return target

        best = target
        best_energy = float("inf")
        for offset in range(start, stop - window, window):
            energy = float(np.mean(np.square(audio[offset : offset + window])))
            if energy < best_energy:
                best_energy = energy
                best = offset + window // 2
        return best

    def transcribe_wav(
        self,
        path: str,
        chunk_seconds: float = 30.0,
    ) -> str:
        """Load a 16 kHz mono PCM16 WAV file and transcribe all of it."""
        with wave.open(path, "rb") as wav:
            if (
                wav.getframerate() != SAMPLE_RATE
                or wav.getnchannels() != 1
                or wav.getsampwidth() != 2
            ):
                raise ValueError(
                    f"{path} must be 16 kHz mono PCM16 "
                    f"(got {wav.getframerate()} Hz, "
                    f"{wav.getnchannels()} channel(s), "
                    f"{wav.getsampwidth() * 8}-bit)"
                )
            frames = wav.readframes(wav.getnframes())

        samples = (
            np.frombuffer(frames, dtype=np.int16).astype(np.float32) / 32768.0
        )
        # Short clips benefit from VAD filtering because they often contain
        # only room noise. Long sermons use the bounded 30-second splitter so a
        # single continuous VAD segment cannot grow into a huge Python list.
        duration = samples.size / float(SAMPLE_RATE)
        if duration <= 60.0 and getattr(self, "vad", None) is not None:
            return self.transcribe_vad(samples, chunk_seconds=chunk_seconds)
        return self.transcribe_file(samples, chunk_seconds=chunk_seconds)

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
        state.paraphrase_scanner = paraphrase_matcher.ParaphraseScanner(
            PARAPHRASE_MATCHER,
            on_match=lambda match: _apply_paraphrase_match(state, match),
        )
    scanner = state.paraphrase_scanner

    def useful(text: str) -> bool:
        # This is an English scripture parser.  SenseVoice occasionally emits
        # an all-Japanese/CJK fragment for noise or silence; do not send those
        # to the transcript pane.
        return bool(re.search(r"[A-Za-z]", text))

    def on_partial(text: str) -> None:
        text = phonetic_parser.normalize_text(text.strip())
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
        text = phonetic_parser.normalize_text(text.strip())
        if not text or not useful(text):
            return
        bridge.broadcast({"type": "TRANSCRIPT_LIVE", "text": text})
        # Instant direct-reference path; the paraphrase scanner stays on the
        # higher-quality SenseVoice partials/finals.
        _maybe_emit_partial_reference(
            state, text, time.monotonic(), source="streaming"
        )

    def on_final(text: str) -> None:
        text = phonetic_parser.normalize_text(text.strip())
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


def _emit_session_summary(state: EngineState) -> None:
    """Send the finalized session transcript for the Sermon Notes pane."""
    text = " ".join(part for part in state.session_text if part).strip()
    LOGGER.info("Session summary ready: %d characters", len(text))
    bridge.broadcast({"type": "SESSION_SUMMARY", "text": text})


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
        self._engine_lock = threading.Lock()
        self._condition = threading.Condition()
        self._desired = False
        self._record_requested = False
        self._recording = False
        self._session_active = False
        self._shutdown = False
        self._thread = threading.Thread(
            target=self._run, name="zoe-microphone", daemon=True
        )
        self._thread.start()

    # -- public control -----------------------------------------------------

    def start(self, record: bool = False) -> None:
        with self._condition:
            if self._shutdown:
                return
            if record and self._session_active and not self._recording:
                # A session is already running without a WAV writer. Restarting
                # from inside the control thread is unsafe, so ask the operator
                # to stop first instead of silently recording nothing.
                reject = True
            else:
                reject = False
                self._record_requested = record
                self._desired = True
                self._condition.notify_all()
        if reject:
            bridge.broadcast(
                {
                    "type": "RECORDING_ERROR",
                    "message": "Stop the current audio session before recording.",
                }
            )
            LOGGER.warning("Rejected START_RECORDING while already listening.")
            return
        LOGGER.info("Microphone listen requested (record=%s).", record)

    def stop(self) -> None:
        with self._condition:
            self._desired = False
            self._condition.notify_all()
        LOGGER.info("Microphone stop requested.")

    def is_recording(self) -> bool:
        with self._condition:
            return self._recording

    def is_session_active(self) -> bool:
        with self._condition:
            return self._session_active

    def transcribe_saved_audio(self, path: Optional[str] = None) -> str:
        """Transcribe the last recording offline, in ~30 second windows."""
        if self.is_session_active():
            raise RuntimeError("Stop the recording before transcribing.")
        target = path or RECORDING_PATH
        if not os.path.exists(target):
            raise FileNotFoundError(f"No recording found at {target}")
        engine = self._get_engine()
        LOGGER.info("Transcribing saved audio from %s", target)
        return engine.transcribe_wav(target)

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
                self._session_active = True
            try:
                self._listen_session()
            except Exception:
                # Never let the control worker die.
                LOGGER.exception("Unexpected microphone listener failure")
                self._fail("unexpected listener failure")
            finally:
                with self._condition:
                    self._session_active = False
                    self._recording = False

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

        with self._condition:
            record = self._record_requested

        sink: Optional[_RecordingSink] = None
        if record:
            sink = _RecordingSink(RECORDING_PATH)
            try:
                sink.open()
            except Exception as exc:
                LOGGER.exception("Could not open recording file")
                bridge.broadcast(
                    {
                        "type": "RECORDING_ERROR",
                        "message": f"Could not open {RECORDING_PATH}: {exc}",
                    }
                )
                self._fail(f"could not open recording file: {exc}")
                return
            with self._condition:
                self._recording = True
            bridge.broadcast(
                {"type": "RECORDING_STARTED", "path": RECORDING_PATH}
            )
            LOGGER.info("Recording microphone audio to %s", RECORDING_PATH)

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
                if sink is not None:
                    sink.write(chunk)

        def finish_recording() -> None:
            nonlocal sink
            if sink is None:
                return
            info = sink.close()
            sink = None
            with self._condition:
                self._recording = False
                # The WAV is fully closed, so transcription may start as soon
                # as the UI receives AUDIO_SAVED even if the worker thread has
                # not unwound yet.
                self._session_active = False
            if info is not None:
                LOGGER.info(
                    "Saved %.2f s of audio to %s",
                    info["duration"],
                    info["path"],
                )
                bridge.broadcast({"type": "AUDIO_SAVED", **info})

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
                        on_audio=sink.write if sink is not None else None,
                    )
                    engine.flush(on_final, partial_worker)
                except Exception:
                    LOGGER.debug("Could not finalize SenseVoice stream", exc_info=True)
            partial_worker.wait_idle(3.0)
            partial_worker.stop()
            if state.paraphrase_scanner is not None:
                state.paraphrase_scanner.stop()
            # Keep the partial session notes even when the device failed.
            _emit_session_summary(state)
            # The operator did not ask to display anything; leave the verse
            # queued for a manual push.
            state.trigger.cancel()
            finish_recording()
            self._fail(f"microphone error: {exc}")
            return
        else:
            # Normal stop.
            try:
                _flush_chunker(
                    engine,
                    chunker,
                    on_partial,
                    on_final,
                    partial_worker,
                    on_streaming_text,
                    on_audio=sink.write if sink is not None else None,
                )
                engine.flush(on_final, partial_worker)
            except Exception:
                LOGGER.debug("Could not finalize SenseVoice stream", exc_info=True)

            partial_worker.wait_idle(3.0)
            partial_worker.stop()

            if state.paraphrase_scanner is not None:
                state.paraphrase_scanner.wait_for_pending(2.0)
                state.paraphrase_scanner.stop()

            # Stopping the listener cancels the auto-display; the queued verse
            # is still available in the UI for a manual push.
            state.trigger.cancel()

            _emit_session_summary(state)
            _log_stats(state, "Finished listening")
            LOGGER.info("Microphone session stopped.")
            _emit_event("LISTENING_STOPPED")
            bridge.set_listening(False)
        finally:
            finish_recording()

    def _get_engine(self):
        with self._engine_lock:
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
        START_RECORDING   open the microphone and write a 16 kHz mono WAV
        STOP_RECORDING    close the WAV and broadcast AUDIO_SAVED
        TRANSCRIBE_AUDIO  transcribe the saved WAV offline with SenseVoice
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

    transcription_lock = threading.Lock()
    transcribing = False

    def start_transcription() -> None:
        nonlocal transcribing
        with transcription_lock:
            if transcribing:
                bridge.broadcast(
                    {
                        "type": "TRANSCRIPTION_ERROR",
                        "message": "A transcription is already running.",
                    }
                )
                return
            if listener.is_session_active():
                bridge.broadcast(
                    {
                        "type": "TRANSCRIPTION_ERROR",
                        "message": "Stop the recording before transcribing.",
                    }
                )
                return
            if not os.path.exists(RECORDING_PATH):
                bridge.broadcast(
                    {
                        "type": "TRANSCRIPTION_ERROR",
                        "message": "No recording is available yet.",
                    }
                )
                return
            transcribing = True

        bridge.broadcast(
            {"type": "TRANSCRIPTION_STARTED", "path": RECORDING_PATH}
        )
        LOGGER.info("Transcription requested for %s", RECORDING_PATH)

        def work() -> None:
            nonlocal transcribing
            try:
                text = listener.transcribe_saved_audio(RECORDING_PATH)
                bridge.broadcast({"type": "SESSION_SUMMARY", "text": text})
                bridge.broadcast({"type": "TRANSCRIPTION_DONE", "text": text})
                LOGGER.info("Transcription finished: %d characters", len(text))
            except Exception as exc:
                LOGGER.exception("Saved-audio transcription failed")
                bridge.broadcast(
                    {"type": "TRANSCRIPTION_ERROR", "message": str(exc)}
                )
            finally:
                with transcription_lock:
                    transcribing = False

        threading.Thread(
            target=work, name="zoe-transcribe", daemon=True
        ).start()

    def handle_command(command: str) -> None:
        if command == "START_LISTENING":
            listener.start(record=False)
        elif command == "STOP_LISTENING":
            listener.stop()
        elif command == "START_RECORDING":
            if transcribing:
                bridge.broadcast(
                    {
                        "type": "RECORDING_ERROR",
                        "message": "Wait for transcription to finish before recording.",
                    }
                )
            else:
                listener.start(record=True)
        elif command == "STOP_RECORDING":
            listener.stop()
        elif command == "TRANSCRIBE_AUDIO":
            start_transcription()
        elif command == "PING":
            _emit_event("PONG")
        else:
            # Config commands are handled below, which receives the payload.
            if command not in {
                "SET_BIBLE_CONFIG",
                "GET_BIBLE_CONFIG",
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
