"""Local voice activity detection for Muse cost control.

The engine never sends the whole service to Muse.  A small Silero VAD model
runs on the CPU for every 100 ms microphone chunk; one Muse realtime session is
opened per detected speech turn and closed as soon as the speaker pauses.  That
keeps silence off the cloud entirely, so billing is limited to speech.

Muse has no client-side turn commit: ``endStream`` ends the whole session, and
the server closes a stream that stops sending audio.  A speech turn therefore
maps to one short WebSocket session rather than a long-lived stream with gaps.

If the ONNX model or runtime is unavailable the gate falls back to an RMS
energy detector so recording still works; the engine logs the fallback.
"""

from __future__ import annotations

import logging
import math
import os
import struct
import sys
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import List, Optional, Sequence

LOGGER = logging.getLogger("zoe.vad")

SAMPLE_RATE = 16000
WINDOW_SAMPLES = 512  # Silero VAD frame size at 16 kHz
WINDOW_BYTES = WINDOW_SAMPLES * 2
BYTES_PER_SECOND = SAMPLE_RATE * 2

DEFAULT_THRESHOLD = float(os.environ.get("ZOE_VAD_THRESHOLD", "0.5"))
# A 150 ms pause is enough to end a turn; shorter than Phase 31's 300 ms.
DEFAULT_SILENCE_MS = float(os.environ.get("ZOE_VAD_SILENCE_MS", "150"))
# Keep 1.5 s of pre-speech context in the rolling buffer.
DEFAULT_PREROLL_MS = float(os.environ.get("ZOE_VAD_PREROLL_MS", "1500"))
# Do not open Muse until speech has lasted half a second (rejects coughs).
DEFAULT_CONFIRM_MS = float(os.environ.get("ZOE_VAD_CONFIRM_MS", "500"))
DEFAULT_ENERGY_RMS = float(os.environ.get("ZOE_VAD_ENERGY_RMS", "0.01"))


def _chunk_ms(pcm: bytes) -> float:
    return len(pcm) / float(BYTES_PER_SECOND) * 1000.0


def _model_candidates(explicit: Optional[str] = None) -> Sequence[Path]:
    candidates: List[Path] = []
    if explicit:
        candidates.append(Path(explicit))
    env = os.environ.get("ZOE_VAD_MODEL", "").strip()
    if env:
        candidates.append(Path(env))
    here = Path(__file__).resolve().parent
    candidates.append(here / "models" / "silero_vad.onnx")
    bundled = getattr(sys, "_MEIPASS", None)
    if bundled:
        candidates.append(Path(bundled) / "models" / "silero_vad.onnx")
    return candidates


class SileroVad:
    """Streaming Silero VAD over the ONNX model (v4 and v5 layouts)."""

    def __init__(
        self,
        model_path: Optional[str] = None,
        threshold: float = DEFAULT_THRESHOLD,
    ) -> None:
        import numpy as np
        import onnxruntime as ort

        path = next(
            (candidate for candidate in _model_candidates(model_path) if candidate.is_file()),
            None,
        )
        if path is None:
            raise FileNotFoundError(
                "Could not find models/silero_vad.onnx for the local VAD gate"
            )

        options = ort.SessionOptions()
        options.intra_op_num_threads = 1
        options.inter_op_num_threads = 1
        options.log_severity_level = 3
        self._session = ort.InferenceSession(
            str(path),
            sess_options=options,
            providers=["CPUExecutionProvider"],
        )
        self._np = np
        self.threshold = float(threshold)
        self.model_path = str(path)

        inputs = {item.name: item for item in self._session.get_inputs()}
        self._input_names = set(inputs)
        self._stateful = "state" in inputs
        if self._stateful:
            self._state = np.zeros((2, 1, 128), dtype=np.float32)
            # Silero v5 keeps 64 samples of the previous frame as context.
            self._context = np.zeros((1, 64), dtype=np.float32)
        else:
            self._h = np.zeros((2, 1, 64), dtype=np.float32)
            self._c = np.zeros((2, 1, 64), dtype=np.float32)
            self._context = None

        sample_rate_input = inputs.get("sr")
        self._sample_rate_scalar = (
            sample_rate_input is not None and len(sample_rate_input.shape) == 0
        )
        self._sample_rate = np.asarray(SAMPLE_RATE, dtype=np.int64)
        if not self._sample_rate_scalar:
            self._sample_rate = self._sample_rate.reshape(1)
        self._pending = np.zeros(0, dtype=np.float32)
        self._lock = threading.Lock()

    @property
    def backend(self) -> str:
        return "silero-onnx"

    def reset(self) -> None:
        with self._lock:
            if self._stateful:
                self._state = self._np.zeros((2, 1, 128), dtype=self._np.float32)
                self._context = self._np.zeros((1, 64), dtype=self._np.float32)
            else:
                self._h = self._np.zeros((2, 1, 64), dtype=self._np.float32)
                self._c = self._np.zeros((2, 1, 64), dtype=self._np.float32)
            self._pending = self._np.zeros(0, dtype=self._np.float32)

    def process(self, pcm: bytes) -> float:
        if not pcm:
            return 0.0
        with self._lock:
            samples = self._np.frombuffer(pcm, dtype=self._np.int16).astype(
                self._np.float32
            ) / 32768.0
            if self._pending.size:
                samples = self._np.concatenate([self._pending, samples])
            if samples.size < WINDOW_SAMPLES:
                self._pending = samples
                return 0.0

            probability = 0.0
            offset = 0
            while samples.size - offset >= WINDOW_SAMPLES:
                frame = samples[offset : offset + WINDOW_SAMPLES].reshape(1, -1)
                offset += WINDOW_SAMPLES
                probability = max(probability, self._run_frame(frame))
            self._pending = samples[offset:]
            return probability

    def _run_frame(self, frame) -> float:
        np = self._np
        model_input = frame
        if self._stateful and self._context is not None:
            model_input = np.concatenate([self._context, frame], axis=1)
            self._context = model_input[:, -64:]

        feed = {"input": model_input}
        if "sr" in self._input_names:
            feed["sr"] = self._sample_rate
        if self._stateful:
            feed["state"] = self._state
        else:
            feed["h"] = self._h
            feed["c"] = self._c

        outputs = self._session.run(None, feed)
        value = float(np.asarray(outputs[0]).reshape(-1)[-1])
        if self._stateful:
            self._state = outputs[1]
        else:
            self._h, self._c = outputs[1], outputs[2]
        return value


class EnergyVad:
    """RMS fallback used only when the Silero model cannot be loaded."""

    def __init__(self, threshold: float = DEFAULT_ENERGY_RMS) -> None:
        self.threshold = float(threshold)
        self.backend = "energy-fallback"

    def reset(self) -> None:
        return

    def process(self, pcm: bytes) -> float:
        if len(pcm) < 2:
            return 0.0
        samples = struct.unpack(f"<{len(pcm) // 2}h", pcm)
        rms = math.sqrt(sum(sample * sample for sample in samples) / len(samples))
        rms /= 32768.0
        return 1.0 if rms >= self.threshold else 0.0


class LocalVad:
    """Silero VAD with a logged RMS fallback."""

    def __init__(
        self,
        model_path: Optional[str] = None,
        threshold: float = DEFAULT_THRESHOLD,
    ) -> None:
        try:
            self._impl = SileroVad(model_path=model_path, threshold=threshold)
            LOGGER.info(
                "Local VAD ready: silero-onnx (%s)", self._impl.model_path
            )
        except Exception as exc:
            self._impl = EnergyVad()
            LOGGER.warning(
                "Silero VAD unavailable (%s); using RMS energy fallback", exc
            )

    @property
    def backend(self) -> str:
        return self._impl.backend

    def reset(self) -> None:
        self._impl.reset()

    def process(self, pcm: bytes) -> float:
        return self._impl.process(pcm)


@dataclass
class GateResult:
    """One VAD decision and the audio that should be sent for it."""

    chunks: List[bytes] = field(default_factory=list)
    start: bool = False
    end: bool = False
    is_speech: bool = False
    probability: float = 0.0
    chunk_ms: float = 0.0


class SpeechGate:
    """Confirm real speech, then emit one uploadable audio turn.

    A single cough or chair squeak does not open Muse: the gate waits for
    ``confirm_ms`` of continuous speech.  Short rejected bursts are discarded,
    while confirmed turns include ``preroll_ms`` of audio from before onset.
    """

    def __init__(
        self,
        vad,
        threshold: float = DEFAULT_THRESHOLD,
        silence_ms: float = DEFAULT_SILENCE_MS,
        preroll_ms: float = DEFAULT_PREROLL_MS,
        confirm_ms: float = DEFAULT_CONFIRM_MS,
    ) -> None:
        self.vad = vad
        self.threshold = float(threshold)
        self.silence_ms = float(silence_ms)
        self.preroll_ms = float(preroll_ms)
        self.confirm_ms = float(confirm_ms)
        self.active = False
        self.pending = False
        self._silence = 0.0
        self._context: List[bytes] = []
        self._context_ms = 0.0
        self._candidate: List[bytes] = []
        self._candidate_ms = 0.0
        self.captured_audio_ms = 0.0
        self.sent_audio_ms = 0.0
        self.turns = 0
        self.rejected_bursts = 0

    def reset(self) -> None:
        self.active = False
        self.pending = False
        self._silence = 0.0
        self._context.clear()
        self._context_ms = 0.0
        self._candidate.clear()
        self._candidate_ms = 0.0
        self.captured_audio_ms = 0.0
        self.sent_audio_ms = 0.0
        self.turns = 0
        self.rejected_bursts = 0
        self.vad.reset()

    def _remember_context(self, chunk: bytes) -> None:
        chunk_ms = _chunk_ms(chunk)
        self._context.append(chunk)
        self._context_ms += chunk_ms
        while self._context and self._context_ms > self.preroll_ms:
            dropped = self._context.pop(0)
            self._context_ms -= _chunk_ms(dropped)

    def _confirm(self, result: GateResult) -> None:
        self.pending = False
        self.active = True
        self.turns += 1
        self._silence = 0.0
        result.start = True
        result.chunks.extend(self._context)
        result.chunks.extend(self._candidate)
        self._context.clear()
        self._context_ms = 0.0
        self._candidate.clear()
        self._candidate_ms = 0.0

    def feed(self, chunk: bytes) -> GateResult:
        chunk_ms = _chunk_ms(chunk)
        self.captured_audio_ms += chunk_ms
        probability = self.vad.process(chunk)
        speech = probability >= self.threshold
        result = GateResult(
            is_speech=speech,
            probability=probability,
            chunk_ms=chunk_ms,
        )

        if self.active:
            result.chunks.append(chunk)
            if speech:
                self._silence = 0.0
            else:
                self._silence += chunk_ms
                if self._silence >= self.silence_ms:
                    self.active = False
                    result.end = True
                    self._silence = 0.0
        elif speech:
            self._candidate.append(chunk)
            self._candidate_ms += chunk_ms
            self.pending = True
            if self._candidate_ms >= self.confirm_ms:
                self._confirm(result)
        elif self.pending:
            # Not enough continuous speech: a cough or transient noise.
            self.pending = False
            self.rejected_bursts += 1
            self._candidate.clear()
            self._candidate_ms = 0.0
            self._remember_context(chunk)
        else:
            self._remember_context(chunk)

        if result.chunks:
            self.sent_audio_ms += sum(_chunk_ms(item) for item in result.chunks)
        return result

    def summary(self) -> str:
        skipped = max(0.0, self.captured_audio_ms - self.sent_audio_ms)
        saved = (skipped / self.captured_audio_ms * 100.0) if self.captured_audio_ms else 0.0
        ignored = (
            f", {self.rejected_bursts} noise bursts ignored"
            if self.rejected_bursts
            else ""
        )
        return (
            f"{self.turns} speech turns{ignored}, "
            f"sent {self.sent_audio_ms / 1000.0:.1f}s of speech, "
            f"skipped {skipped / 1000.0:.1f}s of silence "
            f"({saved:.0f}% saved)"
        )
