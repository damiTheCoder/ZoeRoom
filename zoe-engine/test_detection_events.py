"""Unit tests for detection telemetry and the queue gate.

These tests do not load SenseVoice.  They feed synthetic ``update.words`` into
``process_update`` and capture the HTTP calls that would have been made.
"""

from __future__ import annotations

import unittest
from types import SimpleNamespace
from unittest.mock import patch

import main
from main import DetectionTracker, EngineState, _looks_like_reference, _raw_detection_key


class DetectionEventTests(unittest.TestCase):
    def setUp(self) -> None:
        self.detections = []
        self.references = []
        self.patches = [
            patch.object(
                main,
                "send_detection_event",
                side_effect=lambda *args, **kwargs: (
                    self.detections.append(args) or True
                ),
            ),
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

    def run_update(self, words, text=None):
        state = EngineState(quiet=True)
        state.trigger = SimpleNamespace(
            arm=lambda: None,
            cancel=lambda: None,
            wait=lambda timeout=None: True,
        )
        update = SimpleNamespace(
            time=1.0,
            text=text or " ".join(word for word, _ in words),
            words=words,
            guess=[],
        )
        main.process_update(update, state)
        return state

    def last_detection(self):
        self.assertTrue(self.detections, "expected a detection event")
        return self.detections[-1]

    def test_high_confidence_reference_is_queued(self):
        state = self.run_update(
            [
                ("John", 0.99),
                ("chapter", 0.99),
                ("three", 0.97),
                ("verse", 0.99),
                ("sixteen", 0.96),
            ]
        )
        raw, reference, confidence, passed, kind, key = self.last_detection()
        self.assertEqual(reference, "John 3:16")
        self.assertEqual(kind, "direct")
        self.assertTrue(passed)
        self.assertGreaterEqual(confidence, 0.85)
        self.assertIn("John", raw)
        self.assertEqual(key, "ref:John 3:16")
        self.assertEqual(state.sent, 1)
        self.assertEqual(len(self.references), 1)

    def test_chapter_only_is_reported_but_not_queued(self):
        state = self.run_update(
            [("Psalm", 0.95), ("twenty", 0.93), ("three", 0.94)]
        )
        raw, reference, confidence, passed, kind, key = self.last_detection()
        self.assertEqual(reference, "Psalms 23")
        self.assertEqual(kind, "reference")
        self.assertFalse(passed)
        self.assertGreaterEqual(confidence, 0.60)
        self.assertEqual(key, "ref:Psalms 23")
        self.assertEqual(state.sent, 0)
        self.assertEqual(self.references, [])

    def test_chapter_only_detection_resolves_to_opening_verse(self):
        spoken = "let's open our bible to the book of Matthew chapter nine"
        events = []
        with patch.object(
            main.bridge, "broadcast", side_effect=events.append
        ), patch.object(
            main.PARAPHRASE_MATCHER,
            "verse_text",
            side_effect=lambda book, chapter, verse: (
                f"{book} {chapter}:{verse} opening verse"
            ),
        ), patch.object(
            main.PARAPHRASE_MATCHER,
            "status",
            return_value={
                "translation": "eng-kjv2006",
                "ready": True,
                "verses": 31102,
            },
        ):
            self.run_update(
                [(word, 0.97) for word in spoken.split()]
            )

        detection = next(
            event
            for event in events
            if event.get("type") == "DETECTION"
        )
        self.assertEqual(detection["reference"], "Matthew 9")
        self.assertEqual(detection["kind"], "reference")
        self.assertEqual(detection["book"], "Matthew")
        self.assertEqual(detection["chapter"], 9)
        self.assertEqual(detection["verse"], 1)
        self.assertEqual(detection["text"], "Matthew 9:1 opening verse")
        self.assertEqual(detection["translation"], "eng-kjv2006")

    def test_spoken_matthew_chapters_produce_verse_payloads(self):
        for spoken, chapter in (
            (
                "let's open our bible to the book of Matthew chapter five",
                5,
            ),
            ("Matthew chapter five", 5),
            ("The book of Matthew chapter nine", 9),
        ):
            with self.subTest(spoken=spoken):
                events = []
                self.detections.clear()
                with patch.object(
                    main.bridge, "broadcast", side_effect=events.append
                ), patch.object(
                    main.PARAPHRASE_MATCHER,
                    "verse_text",
                    side_effect=lambda book, ch, verse: (
                        f"{book} {ch}:{verse} text"
                    ),
                ):
                    self.run_update(
                        [(word, 0.97) for word in spoken.split()]
                    )
                detection = next(
                    event
                    for event in events
                    if event.get("type") == "DETECTION"
                )
                self.assertEqual(detection["reference"], f"Matthew {chapter}")
                self.assertEqual(detection["book"], "Matthew")
                self.assertEqual(detection["chapter"], chapter)
                self.assertEqual(detection["verse"], 1)
                self.assertEqual(
                    detection["text"], f"Matthew {chapter}:1 text"
                )

    def test_low_confidence_reference_is_reported_but_not_queued(self):
        state = self.run_update(
            [("John", 0.90), ("three", 0.72), ("sixteen", 0.70)]
        )
        raw, reference, confidence, passed, kind, key = self.last_detection()
        self.assertEqual(reference, "John 3:16")
        self.assertEqual(kind, "rejected")
        self.assertFalse(passed)
        self.assertAlmostEqual(confidence, 0.70, places=2)
        self.assertEqual(key, "ref:John 3:16")
        self.assertEqual(state.sent, 0)
        self.assertEqual(self.references, [])

    def test_unparsed_near_miss_reports_raw_text(self):
        state = self.run_update(
            [
                ("Romans", 0.80),
                ("chapter", 0.90),
                ("eight", 0.60),
                ("verse", 0.90),
                ("twenty", 0.55),
                ("eight", 0.50),
                ("and", 0.90),
                ("nine", 0.50),
            ]
        )
        raw, reference, confidence, passed, kind, key = self.last_detection()
        self.assertIsNone(reference)
        self.assertEqual(kind, "rejected")
        self.assertFalse(passed)
        self.assertGreater(len(raw), 0)
        self.assertEqual(key, "raw:romans")
        self.assertEqual(state.sent, 0)
        self.assertEqual(self.references, [])

    def test_non_reference_sentence_is_ignored(self):
        state = self.run_update(
            [("I", 0.9), ("do", 0.9), ("not", 0.9), ("know", 0.9)]
        )
        self.assertEqual(self.detections, [])
        self.assertEqual(state.sent, 0)


class DetectionTrackerTests(unittest.TestCase):
    def test_emits_on_new_key_and_status_change(self):
        tracker = DetectionTracker()
        self.assertTrue(tracker.should_emit("ref:John 3:16", 0.75, False, 0.0))
        tracker.mark("ref:John 3:16", 0.75, False, 0.0)
        self.assertFalse(tracker.should_emit("ref:John 3:16", 0.75, False, 0.1))
        self.assertTrue(tracker.should_emit("ref:John 3:16", 0.75, True, 0.2))
        tracker.mark("ref:John 3:16", 0.75, True, 0.2)
        self.assertFalse(tracker.should_emit("ref:John 3:16", 0.75, True, 0.6))
        self.assertTrue(tracker.should_emit("ref:John 3:16", 0.80, True, 0.8))

    def test_emits_again_after_quiet_period(self):
        tracker = DetectionTracker()
        tracker.mark("raw:romans", 0.70, False, 0.0)
        self.assertTrue(tracker.should_emit("raw:romans", 0.70, False, 5.1))


class DetectionHintTests(unittest.TestCase):
    def test_looks_like_reference(self):
        self.assertTrue(_looks_like_reference("Romans eight twenty eight"))
        self.assertTrue(_looks_like_reference("Psalm twenty three"))
        self.assertTrue(_looks_like_reference("John 3:16"))
        self.assertFalse(_looks_like_reference("I do not know"))
        self.assertFalse(_looks_like_reference("The Lord is my shepherd"))

    def test_raw_keys_are_book_level(self):
        self.assertEqual(_raw_detection_key("Romans eight twenty"), "raw:romans")
        self.assertEqual(_raw_detection_key("Psalm twenty"), "raw:psalm")
        self.assertEqual(_raw_detection_key("John three"), "raw:john")


if __name__ == "__main__":
    unittest.main()
