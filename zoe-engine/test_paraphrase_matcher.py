"""Tests for the local paraphrase matcher and rolling scanner."""

from __future__ import annotations

import time
import unittest
from pathlib import Path
from types import SimpleNamespace

from paraphrase_matcher import (
    ParaphraseMatcher,
    ParaphraseScanner,
    RollingBuffer,
    normalize_words,
)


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


class RollingBufferTests(unittest.TestCase):
    def test_partial_replaced_and_final_committed(self):
        buffer = RollingBuffer(max_words=5)
        buffer.set_partial("the lord is")
        self.assertEqual(buffer.text(), "the lord is")
        buffer.set_partial("the lord is my shepherd")
        self.assertEqual(buffer.text(), "the lord is my shepherd")
        buffer.commit("the lord is my shepherd i shall not want")
        self.assertEqual(buffer.text(), "shepherd i shall not want")

    def test_normalize_strips_punctuation_and_case(self):
        self.assertEqual(
            normalize_words("The LORD is my shepherd; I shall not want."),
            ["the", "lord", "is", "my", "shepherd", "i", "shall", "not", "want"],
        )


@unittest.skipUnless(DB_PATH.is_file(), "Bible database is not available")
class RealParaphraseMatcherTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.matcher = ParaphraseMatcher(
            db_path=str(DB_PATH), translation="eng-kjv2006"
        )

    def test_psalm_23_quote(self):
        match = self.matcher.search(
            "The Lord is my shepherd, I shall not want."
        )
        self.assertIsNotNone(match, "Psalm 23:1 was not matched")
        self.assertEqual(match["reference"], "Psalms 23:1")
        self.assertIn("the lord is my shepherd", match["matched_text"])
        self.assertGreaterEqual(match["confidence"], 0.86)

    def test_psalm_146_1_quote(self):
        match = self.matcher.search("Praise the Lord, O my soul")
        self.assertIsNotNone(match, "Psalms 146:1 was not matched")
        self.assertEqual(match["reference"], "Psalms 146:1")

    def test_john_3_16_quote(self):
        match = self.matcher.search("For God so loved the world")
        self.assertIsNotNone(match, "John 3:16 was not matched")
        self.assertEqual(match["reference"], "John 3:16")
        self.assertIn("For God so loved the world", match["verse_text"])
        self.assertIn(
            "For God so loved the world",
            self.matcher.verse_text("John", 3, 16) or "",
        )

    def test_unrelated_sentence_does_not_match(self):
        self.assertIsNone(self.matcher.search("Please turn off the lights"))


class FakeMatcher:
    def __init__(self, match=None):
        self.match = match
        self.calls = []

    def search(self, text):
        self.calls.append(text)
        return self.match


class ParaphraseScannerTests(unittest.TestCase):
    def make_scanner(self, matcher):
        matches = []
        scanner = ParaphraseScanner(
            matcher,
            on_match=matches.append,
            stability_seconds=0.05,
            dedup_seconds=10.0,
            min_interval_seconds=0.0,
        )
        return scanner, matches

    def test_direct_reference_wins_over_paraphrase(self):
        matcher = FakeMatcher(
            {
                "reference": "Psalms 23:1",
                "matched_text": "the lord is my shepherd",
                "confidence": 0.86,
            }
        )
        scanner, matches = self.make_scanner(matcher)
        try:
            scanner.feed_final("Turn to Psalm 23, the Lord is my shepherd")
            time.sleep(0.25)
            self.assertEqual(matches, [])
            self.assertEqual(matcher.calls, [])
        finally:
            scanner.stop()

    def test_paraphrase_match_is_emitted(self):
        match = {
            "reference": "Psalms 23:1",
            "matched_text": "the lord is my shepherd",
            "confidence": 0.86,
        }
        scanner, matches = self.make_scanner(FakeMatcher(match))
        try:
            scanner.feed_final("The Lord is my shepherd")
            time.sleep(0.25)
            self.assertEqual(len(matches), 1)
            self.assertEqual(matches[0]["reference"], "Psalms 23:1")
        finally:
            scanner.stop()

    def test_exact_match_is_deduplicated(self):
        match = {
            "reference": "Psalms 23:1",
            "matched_text": "the lord is my shepherd",
            "confidence": 0.86,
        }
        scanner, matches = self.make_scanner(FakeMatcher(match))
        try:
            scanner.feed_final("The Lord is my shepherd")
            time.sleep(0.2)
            scanner.feed_final("The Lord is my shepherd I shall not want")
            time.sleep(0.2)
            self.assertEqual(len(matches), 1)
        finally:
            scanner.stop()

    def test_no_match_invokes_fallback_callback(self):
        calls = []
        scanner = ParaphraseScanner(
            FakeMatcher(None),
            on_match=lambda match: None,
            on_no_match=calls.append,
            stability_seconds=0.05,
            dedup_seconds=10.0,
            min_interval_seconds=0.0,
        )
        try:
            scanner.feed_final("Grace and peace to you")
            time.sleep(0.25)
            self.assertEqual(calls, ["grace and peace to you"])
        finally:
            scanner.stop()

    def test_same_reference_with_different_phrases_is_deduplicated(self):
        class PhraseMatcher:
            def search(self, text):
                return {
                    "reference": "Psalms 23:1",
                    "matched_text": text.strip().lower(),
                    "confidence": 0.86,
                }

        scanner, matches = self.make_scanner(PhraseMatcher())
        try:
            scanner.feed_final("The Lord is my shepherd")
            time.sleep(0.2)
            scanner.feed_final("The Lord is my shepherd I shall")
            time.sleep(0.2)
            self.assertEqual(len(matches), 1)
        finally:
            scanner.stop()


if __name__ == "__main__":
    unittest.main()
