"""Streaming Zipformer transducer for near-instant partial text.

SenseVoice is an offline model: it re-decodes a growing segment and is the
authoritative final transcript, but its partials are too slow for instant
reference detection. This module runs a small streaming transducer on every
80 ms audio chunk alongside SenseVoice.
"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Optional

import numpy as np
import sherpa_onnx

import config

LOGGER = logging.getLogger("zoe.streaming")


def _pick(root: Path, prefix: str) -> Optional[Path]:
    candidates = sorted(root.glob(f"{prefix}*.onnx"))
    if not candidates:
        return None
    # Prefer the int8 encoder/joiner when both variants are present.
    candidates.sort(key=lambda path: ("int8" not in path.name, path.name))
    return candidates[0]


class StreamingRecognizer:
    """Thin wrapper around sherpa-onnx OnlineRecognizer (transducer)."""

    def __init__(
        self,
        model_dir: str,
        num_threads: int = 2,
    ) -> None:
        root = Path(model_dir).expanduser().resolve()
        tokens = root / "tokens.txt"
        encoder = _pick(root, "encoder")
        decoder = _pick(root, "decoder")
        joiner = _pick(root, "joiner")
        missing = [
            str(path)
            for path, value in (
                (tokens, tokens.is_file()),
                (encoder, encoder is not None and encoder.is_file()),
                (decoder, decoder is not None and decoder.is_file()),
                (joiner, joiner is not None and joiner.is_file()),
            )
            if not value
        ]
        if missing:
            raise FileNotFoundError(
                "Streaming model is incomplete: " + ", ".join(missing)
            )

        self.recognizer = sherpa_onnx.OnlineRecognizer.from_transducer(
            tokens=str(tokens),
            encoder=str(encoder),
            decoder=str(decoder),
            joiner=str(joiner),
            num_threads=num_threads,
            sample_rate=config.SAMPLE_RATE,
            feature_dim=80,
            enable_endpoint_detection=True,
            # A short trailing silence keeps the streaming sentence aligned with
            # the VAD/SenseVoice endpoint without waiting for a long pause.
            rule1_min_trailing_silence=0.5,
            rule2_min_trailing_silence=0.3,
            decoding_method="greedy_search",
            provider="cpu",
        )
        self.stream = self.recognizer.create_stream()
        self.last_text = ""
        LOGGER.info("Streaming Zipformer ready: %s", root)

    def accept(self, samples) -> str:
        """Feed 80 ms of audio and return the current streaming hypothesis."""
        audio = np.asarray(samples, dtype=np.float32).reshape(-1)
        if audio.size == 0:
            return self.last_text

        self.stream.accept_waveform(config.SAMPLE_RATE, audio)
        while self.recognizer.is_ready(self.stream):
            self.recognizer.decode_stream(self.stream)

        text = self.recognizer.get_result(self.stream).strip()
        self.last_text = text
        return text

    def is_endpoint(self) -> bool:
        return bool(self.recognizer.is_endpoint(self.stream))

    def reset(self) -> None:
        self.recognizer.reset(self.stream)
        self.last_text = ""
