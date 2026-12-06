"""Phase 12 checks: local FTS5 retrieval and no network during detection."""

from __future__ import annotations

import time
import unittest
from pathlib import Path
from unittest.mock import patch

import main
import zoe_client
from paraphrase_matcher import ParaphraseMatcher


def bible_db_path() -> Path:
    candidates = [
        Path.home()
        / "Library/Application Support/com.daminathan.zoe-studio-lite/bible.db",
        Path(__file__).resolve().parent.parent
        / "zoe-studio-lite/src-tauri/resources/bible.db",
    ]
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return candidates[0]


DB_PATH = bible_db_path()


@unittest.skipUnless(DB_PATH.is_file(), "Bible database is not available")
class FtsRetrievalTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.matcher = ParaphraseMatcher(
            db_path=str(DB_PATH), translation="eng-kjv2006"
        )

    def test_required_schema_and_query_are_used(self):
        # The matcher creates this exact table in memory while reading the
        # bundled bible.db.  Querying by translation is part of the contract.
        with self.matcher._lock:
            row = self.matcher._conn.execute(
                "SELECT name FROM sqlite_master "
                "WHERE type='table' AND name='verses_fts'"
            ).fetchone()
        self.assertIsNotNone(row)

    def test_quote_match_is_under_fifty_milliseconds(self):
        started = time.monotonic()
        match = self.matcher.search(
            "God so loved the world that he gave his only begotten son"
        )
        elapsed_ms = (time.monotonic() - started) * 1000
        self.assertIsNotNone(match)
        self.assertEqual(match["reference"], "John 3:16")
        self.assertLess(
            elapsed_ms,
            50.0,
            f"FTS5 paraphrase lookup took {elapsed_ms:.1f} ms",
        )

    def test_direct_detection_includes_full_verse_text(self):
        self.assertIn(
            "For God so loved the world",
            self.matcher.verse_text("John", 3, 16) or "",
        )


class NoNetworkTests(unittest.TestCase):
    def test_http_helpers_short_circuit_when_disabled(self):
        with patch.object(zoe_client, "HTTP_DISABLED", True), patch(
            "zoe_client.requests.post", side_effect=AssertionError("network")
        ):
            self.assertTrue(zoe_client.send_reference("John", 3, 16))
            self.assertTrue(
                zoe_client.send_detection_event(
                    "John 3:16", "John 3:16", 0.99, True, "direct"
                )
            )
            self.assertTrue(zoe_client.send_transcript_update("John 3:16"))

    def test_detection_payload_is_fully_local(self):
        events = []
        with patch.object(
            main.bridge,
            "broadcast",
            side_effect=lambda payload: events.append(payload),
        ), patch.object(main, "send_detection_event", return_value=True), patch.object(
            main, "send_reference", return_value=True
        ), patch.object(
            main.PARAPHRASE_MATCHER,
            "verse_text",
            return_value="For God so loved the world...",
        ), patch.object(
            main.PARAPHRASE_MATCHER,
            "status",
            return_value={
                "translation": "eng-kjv2006",
                "ready": True,
                "verses": 31102,
            },
        ):
            state = main.EngineState(quiet=True)
            main._maybe_emit_partial_reference(
                state,
                "Turn to John chapter 3 verse 16",
                time.monotonic(),
                source="streaming",
            )

        payload = next(
            event for event in events if event.get("type") == "DETECTION"
        )
        self.assertEqual(payload["reference"], "John 3:16")
        self.assertEqual(payload["text"], "For God so loved the world...")
        self.assertEqual(payload["translation"], "eng-kjv2006")


if __name__ == "__main__":
    unittest.main()
