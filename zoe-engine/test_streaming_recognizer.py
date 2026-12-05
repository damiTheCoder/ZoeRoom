"""Smoke test for the streaming Zipformer wrapper (skipped without the model)."""

from __future__ import annotations

import unittest
from pathlib import Path

import numpy as np

from streaming_asr import StreamingRecognizer


def model_dir() -> Path:
    candidates = [
        Path(__file__).resolve().parent.parent
        / "zoe-studio-lite/src-tauri/resources/models/streaming-zipformer",
        Path(
            "/Users/daminathan/Desktop/ZoeRoom/zoe-studio-lite/src-tauri/"
            "resources/models/streaming-zipformer"
        ),
    ]
    for candidate in candidates:
        if (candidate / "tokens.txt").is_file():
            return candidate
    return candidates[0]


MODEL = model_dir()


@unittest.skipUnless(MODEL.is_dir(), "streaming Zipformer model is not installed")
class StreamingRecognizerTests(unittest.TestCase):
    def test_accepts_audio_and_resets(self):
        recognizer = StreamingRecognizer(str(MODEL), num_threads=1)
        text = recognizer.accept(np.zeros(1600, dtype=np.float32))
        self.assertIsInstance(text, str)
        recognizer.reset()
        self.assertEqual(recognizer.last_text, "")


if __name__ == "__main__":
    unittest.main()
