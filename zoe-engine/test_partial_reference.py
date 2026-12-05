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


if __name__ == "__main__":
    unittest.main()
