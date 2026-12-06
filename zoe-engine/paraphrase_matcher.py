"""Local paraphrase detection with an in-memory SQLite FTS5 index.

The explicit parser handles "John 3:16". This module handles the other half of
the problem: a pastor may quote scripture without saying where it is from
("The Lord is my shepherd"). A rolling buffer of recent words is checked for a
5-7 word phrase that appears verbatim in the selected Bible translation.

The source ``bible.db`` is large, so the index is built in memory for just the
selected translation (about 31k verses, roughly 1.2 s) and queried with FTS5.
The database itself is never modified; the same build also stores a verse-text
map so detections can include the full verse without a second SQLite query.
"""

from __future__ import annotations

import logging
import re
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence

import config
from scripture_parser import extract_reference_with_metadata

LOGGER = logging.getLogger("zoe.paraphrase")


def normalize_words(text: str) -> List[str]:
    """Lower-case, strip punctuation, and split into words."""
    cleaned = "".join(
        ch.lower() if (ch.isalnum() or ch.isspace()) else " " for ch in text or ""
    )
    return cleaned.split()


class RollingBuffer:
    """Keep the last N words, with a separate in-progress partial segment."""

    def __init__(self, max_words: int = 15) -> None:
        self.max_words = max_words
        self._lock = threading.Lock()
        self._settled: List[str] = []
        self._partial: List[str] = []

    def set_partial(self, text: str) -> None:
        with self._lock:
            self._partial = normalize_words(text)[-self.max_words :]

    def commit(self, text: str) -> None:
        with self._lock:
            words = normalize_words(text)
            self._settled = (self._settled + words)[-self.max_words :]
            self._partial = []

    def clear(self) -> None:
        with self._lock:
            self._settled = []
            self._partial = []

    def words(self) -> List[str]:
        with self._lock:
            return (self._settled + self._partial)[-self.max_words :]

    def text(self) -> str:
        return " ".join(self.words())


class ParaphraseMatcher:
    """FTS5 phrase search over the selected translation."""

    def __init__(
        self,
        db_path: Optional[str] = None,
        translation: Optional[str] = None,
        min_words: Optional[int] = None,
        max_words: Optional[int] = None,
    ) -> None:
        self._lock = threading.RLock()
        self._db_path = (db_path if db_path is not None else config.BIBLE_DB_PATH).strip()
        self._translation = (
            translation if translation is not None else config.BIBLE_TRANSLATION
        ).strip()
        self._min_words = min_words or config.PARAPHRASE_MIN_WORDS
        self._max_words = max_words or config.PARAPHRASE_MAX_WORDS
        self._conn: Optional[sqlite3.Connection] = None
        self._ready = False
        self._verse_count = 0
        self._verses: Dict[tuple, str] = {}
        self._rebuild()

    # -- configuration / status ---------------------------------------------

    def configure(
        self, *, db_path: Optional[str] = None, translation: Optional[str] = None
    ) -> None:
        with self._lock:
            changed = False
            if db_path is not None and db_path.strip() != self._db_path:
                self._db_path = db_path.strip()
                changed = True
            if translation is not None and translation.strip() != self._translation:
                self._translation = translation.strip()
                changed = True
        if changed:
            self._rebuild()

    def status(self) -> Dict[str, Any]:
        with self._lock:
            return {
                "translation": self._translation,
                "ready": self._ready,
                "verses": self._verse_count,
            }

    def is_ready(self) -> bool:
        with self._lock:
            return self._ready

    # -- index ---------------------------------------------------------------

    def _rebuild(self) -> None:
        with self._lock:
            self._ready = False
            self._verse_count = 0
            self._verses = {}
            if self._conn is not None:
                try:
                    self._conn.close()
                except sqlite3.Error:
                    pass
                self._conn = None

            if not self._db_path:
                LOGGER.info(
                    "Paraphrase matching disabled: ZOE_BIBLE_DB is not set."
                )
                return

            path = Path(self._db_path).expanduser()
            if not path.is_file():
                LOGGER.warning(
                    "Paraphrase matching disabled: Bible database not found at %s",
                    path,
                )
                return

            try:
                started = time.monotonic()
                source = sqlite3.connect(str(path), timeout=5.0)
                rows = source.execute(
                    "SELECT book, chapter, verse, text FROM verses "
                    "WHERE translation = ?",
                    (self._translation,),
                ).fetchall()
                source.close()

                if not rows:
                    LOGGER.warning(
                        "Paraphrase matching disabled: no verses for translation %r",
                        self._translation,
                    )
                    return

                conn = sqlite3.connect(":memory:", check_same_thread=False)
                conn.execute(
                    "CREATE VIRTUAL TABLE verses_fts USING fts5("
                    "text, translation UNINDEXED, book UNINDEXED, "
                    "chapter UNINDEXED, verse UNINDEXED)"
                )
                fts_rows = [
                    (text, self._translation, book, int(chapter), int(verse))
                    for book, chapter, verse, text in rows
                ]
                conn.executemany(
                    "INSERT INTO verses_fts("
                    "text, translation, book, chapter, verse) "
                    "VALUES(?, ?, ?, ?, ?)",
                    fts_rows,
                )
                conn.commit()
                # Warm the FTS5 segment reader once. The first query otherwise
                # pays a one-off page/schema cost that can exceed the <50 ms
                # detection target on a cold or busy machine.
                conn.execute(
                    "SELECT rowid FROM verses_fts "
                    "WHERE verses_fts MATCH ? AND translation = ? LIMIT 1",
                    ("the", self._translation),
                ).fetchone()
                verses = {
                    (book, int(chapter), int(verse)): text
                    for book, chapter, verse, text in rows
                }
            except sqlite3.Error as exc:
                LOGGER.warning("Could not build paraphrase index: %s", exc)
                return

            self._conn = conn
            self._verses = verses
            self._verse_count = len(rows)
            self._ready = True
            LOGGER.info(
                "Paraphrase index ready: translation=%s verses=%d in %.2fs",
                self._translation,
                self._verse_count,
                time.monotonic() - started,
            )

    # -- verse lookup --------------------------------------------------------

    def verse_text(
        self, book: str, chapter: int, verse: int
    ) -> Optional[str]:
        """Return the indexed text for one verse without touching SQLite again.

        The dictionary is filled while the FTS index is built, so direct
        detections can include the full verse in the same WebSocket payload.
        """
        with self._lock:
            if not self._ready:
                return None
            return self._verses.get((book, int(chapter), int(verse)))

    # -- search --------------------------------------------------------------

    def _candidates(self, words: Sequence[str]) -> List[List[str]]:
        """Longest 5-7 word windows, preferring the start of the quote."""
        candidates: List[List[str]] = []
        max_length = min(self._max_words, len(words))
        for length in range(max_length, self._min_words - 1, -1):
            for start in range(0, len(words) - length + 1):
                candidates.append(list(words[start : start + length]))
                if len(candidates) >= 18:
                    return candidates
        return candidates

    def search(self, text: str) -> Optional[Dict[str, Any]]:
        words = normalize_words(text)
        if len(words) < self._min_words:
            return None

        with self._lock:
            if not self._ready or self._conn is None:
                return None

            for phrase in self._candidates(words):
                query = '"' + " ".join(phrase) + '"'
                try:
                    row = self._conn.execute(
                        "SELECT book, chapter, verse, text FROM verses_fts "
                        "WHERE verses_fts MATCH ? AND translation = ? "
                        "ORDER BY rank LIMIT 1",
                        (query, self._translation),
                    ).fetchone()
                except sqlite3.Error as exc:
                    LOGGER.debug("FTS query failed for %r: %s", query, exc)
                    continue
                if row is None:
                    continue

                words_matched = len(phrase)
                confidence = min(0.96, 0.86 + 0.03 * (words_matched - 5))
                book, chapter, verse, verse_text = row
                return {
                    "book": book,
                    "chapter": int(chapter),
                    "verse": int(verse),
                    "reference": f"{book} {int(chapter)}:{int(verse)}",
                    "matched_text": " ".join(phrase),
                    "word_count": words_matched,
                    "confidence": round(confidence, 2),
                    "verse_text": verse_text,
                }

        return None


class ParaphraseScanner:
    """Scan the rolling buffer only after it has been stable for a moment."""

    def __init__(
        self,
        matcher: ParaphraseMatcher,
        on_match: Callable[[Dict[str, Any]], None],
        on_no_match: Optional[Callable[[str], None]] = None,
        *,
        max_words: int = 15,
        stability_seconds: Optional[float] = None,
        dedup_seconds: Optional[float] = None,
        min_interval_seconds: Optional[float] = None,
    ) -> None:
        self.matcher = matcher
        self.on_match = on_match
        self.on_no_match = on_no_match
        self.buffer = RollingBuffer(max_words=max_words)
        self.stability_seconds = (
            stability_seconds
            if stability_seconds is not None
            else config.PARAPHRASE_STABILITY_SECONDS
        )
        self.dedup_seconds = (
            dedup_seconds
            if dedup_seconds is not None
            else config.PARAPHRASE_DEDUP_SECONDS
        )
        self.min_interval_seconds = (
            min_interval_seconds
            if min_interval_seconds is not None
            else config.PARAPHRASE_MIN_INTERVAL_SECONDS
        )

        self._lock = threading.Lock()
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._last_change = 0.0
        self._last_scanned = ""
        self._last_sent: Dict[str, float] = {}
        self._last_emit = 0.0
        self._thread = threading.Thread(
            target=self._run, name="zoe-paraphrase", daemon=True
        )
        self._thread.start()

    # -- feeding -------------------------------------------------------------

    def feed_partial(self, text: str) -> None:
        self.buffer.set_partial(text)
        self._touch()

    def feed_final(self, text: str) -> None:
        self.buffer.commit(text)
        self._touch()

    def _touch(self) -> None:
        with self._lock:
            self._last_change = time.monotonic()
        self._wake.set()

    # -- worker --------------------------------------------------------------

    def _run(self) -> None:
        while not self._stop.is_set():
            self._wake.wait(timeout=0.1)
            self._wake.clear()
            if self._stop.is_set():
                break

            # Wait for the transcript to stop changing. New words reset this.
            while not self._stop.is_set():
                with self._lock:
                    elapsed = time.monotonic() - self._last_change
                if elapsed >= self.stability_seconds:
                    break
                time.sleep(min(0.1, self.stability_seconds - elapsed))
            if self._stop.is_set():
                break

            text = self.buffer.text()
            if not text or text == self._last_scanned:
                continue
            self._last_scanned = text

            # Direct references are authoritative: never add a paraphrase for
            # the same buffer (e.g. "Turn to Psalm 23, the Lord is my shepherd").
            if extract_reference_with_metadata(text) is not None:
                continue

            match = self.matcher.search(text)
            if match is None:
                if self.on_no_match is not None:
                    self.on_no_match(text)
                continue

            now = time.monotonic()
            # Deduplicate by reference, not the exact phrase: the same verse
            # often matches a longer phrase a moment later and must not be
            # queued twice.
            key = str(match["reference"])
            with self._lock:
                if now - self._last_sent.get(key, 0.0) < self.dedup_seconds:
                    continue
                if now - self._last_emit < self.min_interval_seconds:
                    continue
                self._last_sent[key] = now
                self._last_emit = now

            self.on_match(match)

    # -- lifecycle -----------------------------------------------------------

    def wait_for_pending(self, timeout: float = 2.0) -> None:
        """Block until the latest buffer has been scanned (used by --wav)."""
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            buffer_text = self.buffer.text()
            with self._lock:
                changed_at = self._last_change
            if (
                self._last_scanned == buffer_text
                and time.monotonic() - changed_at >= self.stability_seconds
            ):
                return
            time.sleep(0.05)

    def stop(self) -> None:
        self._stop.set()
        self._wake.set()
        if self._thread.is_alive():
            self._thread.join(timeout=2.0)
