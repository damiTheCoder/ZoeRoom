"""Tests for the phonetic reference normalizer."""

from __future__ import annotations

import time
import unittest
from unittest.mock import patch

import main
from phonetic_parser import normalize_text


class PhoneticNormalizerTests(unittest.TestCase):
    def test_corinthians_variants(self):
        self.assertEqual(
            normalize_text("Turn to first cor chapter five verse seventeen"),
            "Turn to 1 corinthians chapter five verse seventeen",
        )
        self.assertEqual(
            normalize_text("Turn to 5 Corinthians chapter five verse 17"),
            "Turn to 2 Corinthians chapter five verse 17",
        )
        self.assertEqual(
            normalize_text("2nd cor chapter 5 verse 17"),
            "2 corinthians chapter 5 verse 17",
        )

    def test_chapter_and_verse_shorthand(self):
        self.assertEqual(
            normalize_text("John cha 3 vers 16"), "John chapter 3 verse 16"
        )
        self.assertEqual(
            normalize_text("JOHN CH 3 VERS 16"), "JOHN CHAPTER 3 VERSE 16"
        )

    def test_ordinary_words_are_untouched(self):
        self.assertEqual(
            normalize_text("which Christ is the shepherd"),
            "which Christ is the shepherd",
        )

    def test_normalization_is_idempotent(self):
        once = normalize_text("first cor cha five vers seventeen")
        self.assertEqual(normalize_text(once), once)


class PhoneticIntegrationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.detections = []
        self.references = []
        self.patches = [
            patch.object(
                main.bridge,
                "broadcast",
                side_effect=lambda payload: self.detections.append(payload),
            ),
            patch.object(main, "send_detection_event", return_value=True),
            patch.object(
                main,
                "send_reference",
                side_effect=lambda *args, **kwargs: (
                    self.references.append(args) or True
                ),
            ),
            patch.object(
                main.PARAPHRASE_MATCHER,
                "verse_text",
                return_value="For God so loved the world...",
            ),
            patch.object(
                main.PARAPHRASE_MATCHER,
                "status",
                return_value={
                    "translation": "eng-kjv2006",
                    "ready": True,
                    "verses": 31102,
                },
            ),
        ]
        for patcher in self.patches:
            patcher.start()

    def tearDown(self) -> None:
        for patcher in self.patches:
            patcher.stop()

    def emitted(self):
        return [
            event
            for event in self.detections
            if event.get("type") == "DETECTION"
        ]

    def test_streaming_partial_is_normalized_before_parsing(self):
        state = main.EngineState(quiet=True)
        main._maybe_emit_partial_reference(
            state,
            "TURN TO FIRST COR CHAPTER FIVE VERSE SEVENTEEN",
            time.monotonic(),
            source="streaming",
        )

        detections = self.emitted()
        self.assertTrue(detections)
        self.assertEqual(detections[-1]["reference"], "1 Corinthians 5:17")
        self.assertEqual(detections[-1]["book"], "1 Corinthians")
        self.assertEqual(detections[-1]["chapter"], 5)
        self.assertEqual(detections[-1]["verse"], 17)
        self.assertEqual(
            detections[-1]["text"], "For God so loved the world..."
        )
        self.assertEqual(
            detections[-1]["translation"], "eng-kjv2006"
        )


if __name__ == "__main__":
    unittest.main()
