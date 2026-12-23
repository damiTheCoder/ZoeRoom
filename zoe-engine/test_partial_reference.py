"""Tests for immediate direct-reference parsing on ASR partials."""

from __future__ import annotations

import time
import unittest
from unittest.mock import patch

import main


class PartialReferenceTests(unittest.TestCase):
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

    def test_partial_emits_direct_reference_immediately(self):
        state = main.EngineState(quiet=True)
        now = time.monotonic()
        main._maybe_emit_partial_reference(
            state, "Turn with me to John chapter 3 verse 16.", now
        )

        detections = self.emitted()
        self.assertTrue(detections, "partial did not emit a DETECTION")
        self.assertEqual(detections[-1]["reference"], "John 3:16")
        self.assertEqual(detections[-1]["kind"], "direct")
        self.assertEqual(
            detections[-1]["matched_text"], "John chapter 3 verse 16"
        )
        self.assertIn("John 3:16", state.partial_references)
        self.assertEqual(len(self.references), 1)

    def test_repeated_partial_is_suppressed(self):
        state = main.EngineState(quiet=True)
        now = time.monotonic()
        main._maybe_emit_partial_reference(
            state, "Turn with me to John chapter 3 verse 16.", now
        )
        main._maybe_emit_partial_reference(
            state, "Turn with me to John chapter 3 verse 16.", now + 0.1
        )
        self.assertEqual(len(self.emitted()), 1)
        self.assertEqual(len(self.references), 1)

    def test_final_does_not_repeat_partial_detection(self):
        state = main.EngineState(quiet=True)
        now = time.monotonic()
        text = "Turn with me to John chapter 3 verse 16."
        main._maybe_emit_partial_reference(state, text, now)
        self.assertEqual(len(self.emitted()), 1)

        update = main.ASRUpdate(
            time=now + 0.4,
            text=text,
            words=[(word, 0.95) for word in text.split()],
        )
        main.process_update(update, state)

        self.assertEqual(len(self.emitted()), 1, "final duplicated the detection")
        self.assertEqual(len(self.references), 1)

    def test_ordinary_speech_does_not_run_the_parser(self):
        state = main.EngineState(quiet=True)
        with patch.object(
            main, "extract_reference_with_metadata"
        ) as parser:
            main._maybe_emit_partial_reference(
                state, "Good morning church, let us pray.", time.monotonic()
            )
            parser.assert_not_called()

    def test_chapter_only_partial_waits_for_a_verse(self):
        state = main.EngineState(quiet=True)
        main._maybe_emit_partial_reference(
            state, "Turn with me to John chapter 3.", time.monotonic()
        )
        self.assertEqual(self.emitted(), [])

    def test_streaming_reference_is_corrected_by_final(self):
        state = main.EngineState(quiet=True)
        now = time.monotonic()
        state.streaming_reference = "John 3:16"
        state.streaming_raw = "JOHN 3 16"
        state.streaming_at = now

        text = "Genesis 1:1"
        update = main.ASRUpdate(
            time=now + 0.5,
            text=text,
            words=[(word, 0.95) for word in text.split()],
        )
        main.process_update(update, state)

        corrections = [
            event
            for event in self.detections
            if event.get("type") == "DETECTION_CORRECTION"
        ]
        self.assertTrue(corrections, "no DETECTION_CORRECTION emitted")
        self.assertEqual(corrections[-1]["previous"], "John 3:16")
        self.assertEqual(corrections[-1]["reference"], "Genesis 1:1")
        self.assertEqual(corrections[-1]["source"], "deepgram")

    def test_streaming_growth_corrects_the_earlier_card(self):
        state = main.EngineState(quiet=True)
        now = time.monotonic()
        main._maybe_emit_partial_reference(
            state,
            "TO JOHN CHAPTER THREE VERSE SIX",
            now,
            source="streaming",
        )
        main._maybe_emit_partial_reference(
            state,
            "TO JOHN CHAPTER THREE VERSE SIXTEEN",
            now + 0.3,
            source="streaming",
        )

        detections = self.emitted()
        corrections = [
            event
            for event in self.detections
            if event.get("type") == "DETECTION_CORRECTION"
        ]
        self.assertEqual(detections[0]["reference"], "John 3:6")
        self.assertTrue(corrections, "streaming growth was not corrected")
        self.assertEqual(corrections[-1]["previous"], "John 3:6")
        self.assertEqual(corrections[-1]["reference"], "John 3:16")
        self.assertEqual(corrections[-1]["source"], "streaming")

    def test_trailing_noise_is_removed_from_settled_text(self):
        base = "Turn with me to First Corinthians chapter five verse seventeen"
        for noise in ("Mm.", "1st.", "Lord Jesus.", "Verse first."):
            self.assertEqual(
                main._prepare_settled_text(f"{base} {noise}"), base
            )
            self.assertEqual(
                main._prepare_settled_text(f"{base}. {noise}"), f"{base}."
            )
        self.assertEqual(main._prepare_settled_text("Mm. 1st."), "")

    def test_short_draft_noise_is_empty(self):
        for noise in ("Mm.", "1st.", "Lord Jesus.", "Verse first."):
            self.assertEqual(main._prepare_draft_text(noise), "")

    def test_final_without_reference_removes_streaming_card(self):
        state = main.EngineState(quiet=True)
        now = time.monotonic()
        state.streaming_reference = "John 3:16"
        state.streaming_raw = "JOHN 3 16"
        state.streaming_at = now

        text = "Good morning church"
        update = main.ASRUpdate(
            time=now + 0.5,
            text=text,
            words=[(word, 0.95) for word in text.split()],
        )
        main.process_update(update, state)

        corrections = [
            event
            for event in self.detections
            if event.get("type") == "DETECTION_CORRECTION"
        ]
        self.assertTrue(corrections)
        self.assertEqual(corrections[-1]["previous"], "John 3:16")
        self.assertIsNone(corrections[-1]["reference"])
        self.assertFalse(corrections[-1]["passed"])


if __name__ == "__main__":
    unittest.main()
