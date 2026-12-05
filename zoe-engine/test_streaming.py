"""Unit tests for fixed audio chunking and live transcript previews."""

from __future__ import annotations

import unittest
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

import main
from main import EngineState, FixedChunker


class FixedChunkerTests(unittest.TestCase):
    def test_holds_partial_and_splits_oversized_callbacks(self):
        chunker = FixedChunker(1280)

        self.assertEqual(chunker.push(np.zeros(600, dtype=np.float32)), [])

        chunks = chunker.push(np.ones(700, dtype=np.float32))
        self.assertEqual(len(chunks), 1)
        self.assertEqual(chunks[0].size, 1280)

        chunks = chunker.push(np.ones(2000, dtype=np.float32))
        self.assertEqual(len(chunks), 1)
        self.assertEqual(chunks[0].size, 1280)

        tail = chunker.flush()
        self.assertIsNotNone(tail)
        self.assertEqual(tail.size, 740)
        self.assertIsNone(chunker.flush())

    def test_exact_multiple_produces_no_tail(self):
        chunker = FixedChunker(1280)
        chunks = chunker.push(np.ones(2560, dtype=np.float32))
        self.assertEqual(len(chunks), 2)
        self.assertEqual([chunk.size for chunk in chunks], [1280, 1280])
        self.assertIsNone(chunker.flush())


class LiveTranscriptTests(unittest.TestCase):
    def test_sends_guess_and_settled_and_suppresses_duplicates(self):
        calls = []

        def capture(*args):
            calls.append(args)
            return True

        with patch.object(main, "send_transcript_update", side_effect=capture):
            state = EngineState()
            update = SimpleNamespace(
                words=[("John", 0.9), ("three", 0.8)],
                guess=[("sixteen", 0.4)],
            )

            main._send_live_transcript(update, state)
            self.assertEqual(calls, [("sixteen", "John three")])

            main._send_live_transcript(update, state)
            self.assertEqual(len(calls), 1)

            update.guess = [("sixteen", 0.7), ("and", 0.2)]
            main._send_live_transcript(update, state)
            self.assertEqual(len(calls), 2)
            self.assertEqual(calls[1], ("sixteen and", "John three"))

            main._send_live_transcript(
                SimpleNamespace(words=[], guess=[]), state
            )
            self.assertEqual(len(calls), 2)


if __name__ == "__main__":
    unittest.main()
