"""Tests for the local VAD gate and speech-turn session gating."""

from __future__ import annotations

import asyncio
import json
import unittest
from collections import deque

import muse_asr
from local_vad import SpeechGate
from websockets.asyncio.server import serve
from websockets.exceptions import ConnectionClosed

CHUNK = b"\x00\x00" * 1600  # 100 ms of 16 kHz mono PCM16


class ScriptedVad:
    backend = "scripted"

    def __init__(self, probabilities) -> None:
        self._values = deque(probabilities)

    def reset(self) -> None:
        return

    def process(self, pcm: bytes) -> float:
        return self._values.popleft() if self._values else 0.0


class SpeechGateTests(unittest.TestCase):
    def test_cough_is_rejected_before_opening(self) -> None:
        gate = SpeechGate(
            ScriptedVad([0.0, 0.9, 0.9, 0.9, 0.0, 0.0, 0.0]),
            threshold=0.5,
            confirm_ms=500,
            silence_ms=150,
        )
        results = [gate.feed(CHUNK) for _ in range(7)]

        self.assertFalse(any(result.start for result in results))
        self.assertFalse(any(result.chunks for result in results))
        self.assertEqual(gate.rejected_bursts, 1)
        self.assertEqual(gate.turns, 0)
        self.assertEqual(gate.sent_audio_ms, 0)

    def test_confirmation_includes_context_and_closes_on_150ms(self) -> None:
        probabilities = [0.0] * 4 + [0.9] * 5 + [0.0] * 2
        gate = SpeechGate(
            ScriptedVad(probabilities),
            threshold=0.5,
            confirm_ms=500,
            silence_ms=150,
            preroll_ms=1500,
        )
        results = [gate.feed(CHUNK) for _ in probabilities]

        # Four leading silence chunks are kept as context.
        self.assertFalse(any(result.start for result in results[:8]))
        self.assertTrue(results[8].start)  # 500 ms of speech confirmed
        self.assertEqual(len(results[8].chunks), 9)  # 4 context + 5 speech
        self.assertFalse(results[9].end)
        self.assertTrue(results[10].end)  # 150 ms pause
        self.assertEqual(gate.turns, 1)
        self.assertIn("1 speech turns", gate.summary())

    def test_gate_never_starts_for_a_cough(self) -> None:
        gate = SpeechGate(
            ScriptedVad([0.0] * 5 + [0.9] * 3 + [0.0] * 20),
            threshold=0.5,
            confirm_ms=500,
            silence_ms=150,
        )
        results = [gate.feed(CHUNK) for _ in range(28)]

        self.assertFalse(any(result.start for result in results))
        self.assertEqual(gate.sent_audio_ms, 0)


class GatedSessionTests(unittest.IsolatedAsyncioTestCase):
    async def test_silence_opens_no_session_and_only_speech_is_uploaded(self) -> None:
        connection_count = 0
        audio_bytes = 0
        finals: list = []
        errors: list = []

        async def handler(websocket) -> None:
            nonlocal connection_count, audio_bytes
            connection_count += 1
            handshake = json.loads(await websocket.recv())
            self.assertEqual(handshake["mode"], "ENDPOINTING")
            await websocket.send(json.dumps({"sessionId": "gated"}))
            try:
                async for message in websocket:
                    if isinstance(message, (bytes, bytearray)):
                        audio_bytes += len(message)
                        continue
                    if json.loads(message).get("type") == "endStream":
                        break
            except ConnectionClosed:
                return
            await websocket.send(
                json.dumps(
                    {
                        "type": "speechComplete",
                        "transcript": "Turn with me to Genesis chapter one verse eight.",
                        "turnId": 1,
                    }
                )
            )
            await websocket.close(code=1000)

        server = await serve(handler, "127.0.0.1", 0)
        port = server.sockets[0].getsockname()[1]
        original_url = muse_asr.DEFAULT_WS_URL
        muse_asr.DEFAULT_WS_URL = f"ws://127.0.0.1:{port}/v1/asr/realtime"

        vad = ScriptedVad([0.0] * 100 + [0.9] * 6 + [0.0] * 4)
        listener = muse_asr.MuseListener(
            on_partial=lambda _text: None,
            on_final=finals.append,
            on_state=lambda _active: None,
            on_error=errors.append,
            on_status=lambda _message: None,
            vad=vad,
        )
        listener.set_api_key("test-key")
        listener._active = True

        async def feed(chunks: int) -> None:
            while listener._audio_queue is None:
                await asyncio.sleep(0.01)
            for _ in range(chunks):
                listener._offer_audio(CHUNK)
                await asyncio.sleep(0.02)

        try:
            session = asyncio.create_task(listener._run_session())
            await feed(100)  # ten seconds of pure silence
            await asyncio.sleep(0.4)
            self.assertEqual(
                connection_count, 0, "silence must not open a Muse session"
            )
            self.assertEqual(len(listener._rolling_audio), 100)

            await feed(10)  # confirmed speech plus the trailing pause
            deadline = asyncio.get_running_loop().time() + 8
            while not finals and asyncio.get_running_loop().time() < deadline:
                await asyncio.sleep(0.02)

            listener._active = False
            listener._stop_event.set()
            await asyncio.wait_for(session, timeout=8)
        finally:
            muse_asr.DEFAULT_WS_URL = original_url
            server.close()
            await server.wait_closed()

        self.assertEqual(connection_count, 1)
        self.assertEqual(errors, [])
        self.assertEqual(
            finals, ["Turn with me to Genesis chapter one verse eight."]
        )
        # 1.5 s of context, the confirmed speech turn, and the 150 ms closing
        # pause are uploaded; the other ~8.7 s of silence is not.
        self.assertGreater(audio_bytes, 0)
        self.assertLess(audio_bytes, 110 * len(CHUNK))
        self.assertLess(audio_bytes, 30 * len(CHUNK))


if __name__ == "__main__":
    unittest.main()
