"""Tests for the post-session Sermon Notes summary."""

from __future__ import annotations

import time
import unittest
from unittest.mock import patch

import main


class SessionSummaryTests(unittest.TestCase):
    def setUp(self) -> None:
        self.events = []
        self.patches = [
            patch.object(
                main.bridge,
                "broadcast",
                side_effect=lambda payload: self.events.append(payload),
            ),
            patch.object(main, "send_detection_event", return_value=True),
            patch.object(main, "send_reference", return_value=True),
        ]
        for patcher in self.patches:
            patcher.start()

    def tearDown(self) -> None:
        for patcher in self.patches:
            patcher.stop()

    def test_settled_segments_accumulate_and_summarize(self):
        state = main.EngineState(quiet=True)
        for text in (
            "Good morning church.",
            "Today we turn to the book of John.",
        ):
            update = main.ASRUpdate(
                time=time.monotonic(),
                text=text,
                words=[(word, 0.95) for word in text.split()],
                guess=[],
            )
            main.process_update(update, state)

        self.assertEqual(
            state.session_text,
            ["Good morning church.", "Today we turn to the book of John."],
        )

        self.events.clear()
        main._emit_session_summary(state)
        summaries = [
            event for event in self.events if event.get("type") == "SESSION_SUMMARY"
        ]
        self.assertEqual(len(summaries), 1)
        self.assertEqual(
            summaries[0]["text"],
            "Good morning church. Today we turn to the book of John.",
        )


if __name__ == "__main__":
    unittest.main()
