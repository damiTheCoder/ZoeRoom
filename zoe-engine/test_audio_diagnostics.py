"""Tests for the audio-level diagnostics and VAD defaults."""

from __future__ import annotations

import io
import unittest
from contextlib import redirect_stderr

import numpy as np

import config
import main


class AudioDiagnosticsTests(unittest.TestCase):
    def test_default_vad_is_noise_resistant(self):
        self.assertGreaterEqual(config.SENSEVOICE_VAD_THRESHOLD, 0.5)
        self.assertGreaterEqual(config.SENSEVOICE_VAD_MIN_SILENCE_SECONDS, 0.25)
        self.assertLessEqual(config.SENSEVOICE_VAD_MIN_SILENCE_SECONDS, 0.5)
        self.assertGreaterEqual(config.SENSEVOICE_VAD_MIN_SPEECH_SECONDS, 0.25)
        self.assertGreater(config.SENSEVOICE_RMS_THRESHOLD, 0.0)

    def test_latency_tuning_defaults(self):
        self.assertLessEqual(config.SENSEVOICE_PARTIAL_INTERVAL_SECONDS, 0.4)
        self.assertLessEqual(config.PARAPHRASE_STABILITY_SECONDS, 0.25)
        self.assertGreater(config.SENSEVOICE_PARTIAL_WINDOW_SECONDS, 0.0)

    def test_low_input_prints_level_and_warning(self):
        diagnostics = main.AudioDiagnostics()
        buffer = io.StringIO()
        with redirect_stderr(buffer):
            for _ in range(3):
                diagnostics.observe(
                    np.full(config.SAMPLE_RATE, 0.01, dtype=np.float32)
                )

        output = buffer.getvalue()
        self.assertEqual(output.count("[AUDIO] Max amplitude:"), 3, output)
        self.assertIn("[AUDIO] Max amplitude: 0.010", output)
        self.assertIn("[AUDIO] Startup peak amplitude over first", output)
        self.assertEqual(
            output.count(
                "[WARNING] Microphone volume is very low. Please check "
                "System Settings > Sound > Input, or use an external "
                "microphone."
            ),
            1,
            output,
        )

    def test_high_input_prints_hint_once(self):
        diagnostics = main.AudioDiagnostics()
        buffer = io.StringIO()
        with redirect_stderr(buffer):
            for _ in range(3):
                diagnostics.observe(
                    np.full(config.SAMPLE_RATE, 0.4, dtype=np.float32)
                )

        output = buffer.getvalue()
        self.assertEqual(output.count("[AUDIO] Strong input detected."), 1, output)
        self.assertIn("background noise or an accent", output)
        self.assertIn("[AUDIO] Startup peak amplitude over first", output)
        self.assertNotIn("[WARNING] Microphone volume is very low.", output)

    def test_reset_starts_a_new_startup_window(self):
        diagnostics = main.AudioDiagnostics()
        with redirect_stderr(io.StringIO()):
            for _ in range(3):
                diagnostics.observe(
                    np.full(config.SAMPLE_RATE, 0.01, dtype=np.float32)
                )
        self.assertTrue(diagnostics.startup_reported)

        diagnostics.reset()
        self.assertFalse(diagnostics.startup_reported)
        self.assertEqual(diagnostics.startup_samples, 0)
        buffer = io.StringIO()
        with redirect_stderr(buffer):
            for _ in range(3):
                diagnostics.observe(
                    np.full(config.SAMPLE_RATE, 0.4, dtype=np.float32)
                )
        self.assertIn("[AUDIO] Startup peak amplitude over first", buffer.getvalue())
        self.assertNotIn("[WARNING] Microphone volume is very low.", buffer.getvalue())

    def test_rms_helper(self):
        silence = np.zeros(100, dtype=np.float32)
        loud = np.full(100, 0.25, dtype=np.float32)
        self.assertEqual(main._audio_rms(silence), 0.0)
        self.assertAlmostEqual(main._audio_rms(loud), 0.25, places=5)


if __name__ == "__main__":
    unittest.main()
