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
    def test_gate_sends_preroll_speech_and_trailing_silence(self) -> None:
        probabilities = [
            0.0,
            0.0,
            0.0,
            0.0,
            0.9,
            0.9,
            0.0,
            0.0,
            0.0,
            0.9,
            0.0,
            0.0,
            0.0,
        ]
        gate = SpeechGate(
            ScriptedVad(probabilities),
            threshold=0.5,
            silence_ms=300,
            preroll_ms=300,
        )
        results = [gate.feed(CHUNK) for _ in probabilities]

        # The first four chunks are silence; only the last three are pre-roll.
        self.assertFalse(any(result.start for result in results[:4]))
        self.assertTrue(results[4].start)
        self.assertEqual(len(results[4].chunks), 4)

        self.assertFalse(any(result.end for result in results[:8]))
        self.assertTrue(results[8].end)
        self.assertEqual(len(results[8].chunks), 1)
        self.assertFalse(gate.active)

        # A new utterance after the pause opens a fresh turn.
        self.assertTrue(results[9].start)
        self.assertTrue(results[12].end)
        self.assertEqual(gate.turns, 2)
        self.assertGreater(gate.sent_audio_ms, 0)
        self.assertIn("2 speech turns", gate.summary())

    def test_gate_keeps_silence_out_of_the_turn(self) -> None:
        gate = SpeechGate(
            ScriptedVad([0.0] * 20),
            threshold=0.5,
            silence_ms=300,
            preroll_ms=300,
        )
        results = [gate.feed(CHUNK) for _ in range(20)]

        self.assertFalse(any(result.start for result in results))
        self.assertFalse(any(result.chunks for result in results))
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

        vad = ScriptedVad([0.0] * 6 + [0.9] * 6 + [0.0] * 4)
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
            await feed(4)  # pure silence
            await asyncio.sleep(0.4)
            self.assertEqual(
                connection_count, 0, "silence must not open a Muse session"
            )

            await feed(12)  # speech plus the trailing pause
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
        # Six pre-roll/speech chunks plus the 300 ms closing pause are uploaded;
        # the leading silence and post-turn silence are not.
        self.assertGreater(audio_bytes, 0)
        self.assertLess(audio_bytes, 14 * len(CHUNK))


if __name__ == "__main__":
    unittest.main()
