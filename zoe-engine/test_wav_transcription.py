"""Tests for the Record -> Transcribe WAV pipeline."""

import threading
import wave

import numpy as np
import pytest

from main import SAMPLE_RATE, SenseVoiceEngine, _RecordingSink


def test_recording_sink_writes_valid_16khz_mono_wav(tmp_path):
    path = tmp_path / "sermon.wav"
    sink = _RecordingSink(str(path))
    sink.open()

    t = np.arange(SAMPLE_RATE, dtype=np.float32) / SAMPLE_RATE
    samples = 0.5 * np.sin(2 * np.pi * 440.0 * t)
    sink.write(samples)

    info = sink.close()
    assert info is not None
    assert info["path"] == str(path)
    assert info["frames"] == SAMPLE_RATE
    assert info["duration"] == 1.0
    # Closing twice is safe and reports nothing new.
    assert sink.close() is None

    with wave.open(str(path), "rb") as wav:
        assert wav.getnchannels() == 1
        assert wav.getsampwidth() == 2
        assert wav.getframerate() == SAMPLE_RATE
        assert wav.getnframes() == SAMPLE_RATE
        data = np.frombuffer(wav.readframes(SAMPLE_RATE), dtype=np.int16)

    assert data.size == SAMPLE_RATE
    assert int(np.max(np.abs(data))) <= 32767


def test_recording_sink_clips_out_of_range_samples(tmp_path):
    path = tmp_path / "clipped.wav"
    sink = _RecordingSink(str(path))
    sink.open()
    sink.write(np.array([-2.0, -1.0, 0.0, 1.0, 2.0], dtype=np.float32))
    info = sink.close()
    assert info is not None
    assert info["frames"] == 5

    with wave.open(str(path), "rb") as wav:
        data = np.frombuffer(wav.readframes(5), dtype=np.int16)
    assert data[0] == -32767
    assert data[-1] == 32767


def test_transcribe_file_covers_long_audio_in_chunks(monkeypatch):
    engine = SenseVoiceEngine.__new__(SenseVoiceEngine)
    engine._decode_lock = threading.Lock()

    calls = []

    def fake_transcribe(samples):
        calls.append(samples.size)
        return f"chunk{len(calls)}"

    monkeypatch.setattr(engine, "transcribe", fake_transcribe)

    audio = np.full(int(95 * SAMPLE_RATE), 0.1, dtype=np.float32)
    text = engine.transcribe_file(audio, chunk_seconds=30.0)

    assert text.startswith("chunk1")
    assert len(calls) >= 3
    # Every sample is assigned to exactly one chunk.
    assert sum(calls) == audio.size


def test_transcribe_file_skips_silence(monkeypatch):
    engine = SenseVoiceEngine.__new__(SenseVoiceEngine)
    engine._decode_lock = threading.Lock()
    calls = []
    monkeypatch.setattr(
        engine, "transcribe", lambda samples: calls.append(samples.size) or "noise"
    )

    audio = np.zeros(int(10 * SAMPLE_RATE), dtype=np.float32)
    assert engine.transcribe_file(audio) == ""
    assert calls == []


def test_transcribe_wav_reads_pcm16_file(monkeypatch, tmp_path):
    path = tmp_path / "saved.wav"
    samples = np.linspace(-0.5, 0.5, SAMPLE_RATE, dtype=np.float32)
    with wave.open(str(path), "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(SAMPLE_RATE)
        wav.writeframes((samples * 32767.0).astype(np.int16).tobytes())

    engine = SenseVoiceEngine.__new__(SenseVoiceEngine)
    engine._decode_lock = threading.Lock()
    monkeypatch.setattr(engine, "transcribe", lambda samples: "hello")

    assert engine.transcribe_wav(str(path)) == "hello"


def test_transcribe_wav_rejects_wrong_sample_rate(tmp_path):
    path = tmp_path / "wrong.wav"
    with wave.open(str(path), "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(8000)
        wav.writeframes(b"\x00\x00" * 100)

    engine = SenseVoiceEngine.__new__(SenseVoiceEngine)
    engine._decode_lock = threading.Lock()

    with pytest.raises(ValueError, match="16 kHz mono PCM16"):
        engine.transcribe_wav(str(path))


class _FakeSegment:
    def __init__(self, samples):
        self.samples = samples


class _FakeVad:
    def __init__(self, segments):
        self._segments = list(segments)

    def reset(self):
        pass

    def accept_waveform(self, samples):
        pass

    def flush(self):
        pass

    def empty(self):
        return not self._segments

    @property
    def front(self):
        return _FakeSegment(self._segments[0])

    def pop(self):
        self._segments.pop(0)


def test_transcribe_vad_skips_silence_and_keeps_speech(monkeypatch):
    engine = SenseVoiceEngine.__new__(SenseVoiceEngine)
    engine._decode_lock = threading.Lock()
    engine.vad = _FakeVad(
        [
            np.zeros(SAMPLE_RATE, dtype=np.float32),
            np.full(SAMPLE_RATE, 0.1, dtype=np.float32),
            np.full(SAMPLE_RATE, 0.1, dtype=np.float32),
            np.zeros(SAMPLE_RATE, dtype=np.float32),
        ]
    )

    calls = []

    def fake_transcribe(samples):
        calls.append(samples.size)
        return "speech"

    monkeypatch.setattr(engine, "transcribe", fake_transcribe)

    text = engine.transcribe_vad(
        np.zeros(4 * SAMPLE_RATE, dtype=np.float32), chunk_seconds=30.0
    )

    assert text == "speech speech"
    assert calls == [SAMPLE_RATE, SAMPLE_RATE]


def test_transcribe_vad_splits_long_speech_segment(monkeypatch):
    engine = SenseVoiceEngine.__new__(SenseVoiceEngine)
    engine._decode_lock = threading.Lock()
    engine.vad = _FakeVad(
        [np.full(40 * SAMPLE_RATE, 0.1, dtype=np.float32)]
    )

    calls = []

    def fake_transcribe(samples):
        calls.append(samples.size)
        return "speech"

    monkeypatch.setattr(engine, "transcribe", fake_transcribe)

    text = engine.transcribe_vad(
        np.zeros(40 * SAMPLE_RATE, dtype=np.float32), chunk_seconds=30.0
    )

    assert text == "speech speech"
    assert len(calls) == 2
    assert max(calls) <= 30 * SAMPLE_RATE
    assert sum(calls) == 40 * SAMPLE_RATE
