"""Unit tests for the Muse realtime streaming client.

These tests never touch the microphone or the network beyond a loopback
WebSocket server.  They cover the handshake shape, cumulative partial handling,
settled turn handling and reconnection after Muse's session limit.
"""

from __future__ import annotations

import asyncio
import json
import unittest
from unittest.mock import patch

import muse_asr
from websockets.asyncio.server import serve
from websockets.exceptions import ConnectionClosed


class AlwaysSpeech:
    backend = "test-speech"

    def reset(self) -> None:
        return

    def process(self, pcm: bytes) -> float:
        return 1.0


class NeverSpeech:
    backend = "test-silence"

    def reset(self) -> None:
        return

    def process(self, pcm: bytes) -> float:
        return 0.0


def make_listener(vad=None):
    partials: list = []
    finals: list = []
    states: list = []
    errors: list = []
    statuses: list = []
    listener = muse_asr.MuseListener(
        on_partial=partials.append,
        on_final=finals.append,
        on_state=states.append,
        on_error=errors.append,
        on_status=statuses.append,
        vad=vad,
    )
    listener.set_api_key("test-key")
    return listener, partials, finals, states, errors, statuses


class HandshakeTests(unittest.TestCase):
    def test_handshake_carries_credentials_audio_and_keywords(self) -> None:
        listener, *_ = make_listener()
        payload = listener._handshake()

        self.assertEqual(
            payload["authorization"]["accessToken"], "Bearer test-key"
        )
        self.assertEqual(payload["audioEncoding"], "PCM_16KHZ")
        self.assertEqual(payload["model"], "muse-voice-transcribe-1.0")
        self.assertEqual(payload["mode"], "ENDPOINTING")
        self.assertEqual(payload["partialMode"], "CUMULATIVE")
        self.assertEqual(payload["keywords"], muse_asr.KEYWORDS)
        self.assertGreaterEqual(len(payload["keywords"]), 66)
        for book in muse_asr.CANONICAL_BOOKS:
            self.assertIn(book, payload["keywords"])
        # Bare names improve biasing for "First Corinthians" style speech.
        for book in ("Genesis", "Corinthians", "Thessalonians", "Habakkuk"):
            self.assertIn(book, payload["keywords"])
        self.assertEqual(len(set(payload["keywords"])), len(payload["keywords"]))

    def test_close_code_classification(self) -> None:
        self.assertEqual(muse_asr._classify_close(1000, "")[0], "ended")
        self.assertEqual(
            muse_asr._classify_close(1011, "Max session duration reached")[0],
            "rotate",
        )
        self.assertEqual(muse_asr._classify_close(1013, "slow down")[0], "retry")
        self.assertEqual(muse_asr._classify_close(1006, "abnormal")[0], "retry")
        with self.assertRaises(muse_asr.MuseStreamError):
            muse_asr._classify_close(1008, "invalid request")

    def test_friendly_error_message(self) -> None:
        self.assertIn(
            "API key",
            muse_asr._friendly_error_message("invalid api key"),
        )
        self.assertIn(
            "rate limiting",
            muse_asr._friendly_error_message("rate limit exceeded"),
        )


class EventHandlingTests(unittest.TestCase):
    def test_cumulative_partials_replace_and_settle(self) -> None:
        listener, partials, finals, *_ = make_listener()

        listener._handle_event(
            {
                "type": "transcript",
                "transcript": "Turn with me to",
                "final": False,
            }
        )
        listener._handle_event(
            {
                "type": "transcript",
                "transcript": "Turn with me to Genesis",
                "final": False,
            }
        )
        listener._handle_event(
            {
                "type": "speechComplete",
                "transcript": "Turn with me to Genesis chapter one verse eight.",
                "turnId": 1,
            }
        )

        # Each partial is delivered as the complete current hypothesis.
        self.assertEqual(
            partials, ["Turn with me to", "Turn with me to Genesis", ""]
        )
        self.assertEqual(
            finals, ["Turn with me to Genesis chapter one verse eight."]
        )

    def test_final_true_settles_in_push_to_talk(self) -> None:
        listener, partials, finals, *_ = make_listener()
        with patch.object(muse_asr, "MODE", "PUSH_TO_TALK"):
            listener._handle_event(
                {
                    "type": "transcript",
                    "transcript": "Genesis chapter one verse eight",
                    "final": True,
                }
            )
        self.assertEqual(finals, ["Genesis chapter one verse eight"])
        self.assertEqual(partials, ["Genesis chapter one verse eight", ""])

    def test_speech_start_clears_previous_partial(self) -> None:
        listener, partials, finals, *_ = make_listener()
        listener._handle_event(
            {"type": "transcript", "transcript": "old words", "final": False}
        )
        listener._handle_event({"type": "speechStart", "turnId": 2})
        self.assertEqual(partials, ["old words", ""])
        self.assertEqual(finals, [])

    def test_error_event_is_user_facing(self) -> None:
        listener, _partials, _finals, _states, errors, _statuses = make_listener()
        with self.assertRaises(muse_asr.MuseStreamError) as caught:
            listener._handle_event(
                {"type": "error", "message": "invalid api key"}
            )
        self.assertIn("API key", str(caught.exception))
        self.assertEqual(errors, [])


async def _feed(listener, count: int) -> None:
    """Push raw microphone chunks after the session queue exists."""

    while listener._audio_queue is None:
        await asyncio.sleep(0.01)
    for _ in range(count):
        listener._offer_audio(b"\x00\x00" * 1600)
        await asyncio.sleep(0.05)


class ReconnectTests(unittest.IsolatedAsyncioTestCase):
    async def test_reconnects_after_session_limit_and_settles(self) -> None:
        handshakes: list = []
        connection_count = 0

        async def handler(websocket) -> None:
            nonlocal connection_count
            connection_count += 1
            index = connection_count
            raw = await websocket.recv()
            handshakes.append(json.loads(raw))
            await websocket.send(json.dumps({"sessionId": f"session-{index}"}))

            if index == 1:
                await websocket.send(
                    json.dumps({"type": "speechStart", "turnId": 1})
                )
                await websocket.send(
                    json.dumps(
                        {
                            "type": "transcript",
                            "transcript": "Turn with me to",
                            "final": False,
                        }
                    )
                )
                await websocket.send(
                    json.dumps(
                        {
                            "type": "transcript",
                            "transcript": "Turn with me to Genesis",
                            "final": False,
                        }
                    )
                )
                await websocket.close(
                    code=1011, reason="Max session duration reached"
                )
                return

            try:
                async for message in websocket:
                    if isinstance(message, str):
                        payload = json.loads(message)
                        if payload.get("type") == "endStream":
                            break
            except ConnectionClosed:
                return
            await websocket.send(
                json.dumps(
                    {
                        "type": "speechComplete",
                        "transcript": (
                            "Turn with me to Genesis chapter one verse eight."
                        ),
                        "turnId": 2,
                    }
                )
            )
            await websocket.close(code=1000)

        server = await serve(handler, "127.0.0.1", 0)
        port = server.sockets[0].getsockname()[1]
        original_url = muse_asr.DEFAULT_WS_URL
        muse_asr.DEFAULT_WS_URL = f"ws://127.0.0.1:{port}/v1/asr/realtime"

        listener, partials, finals, states, errors, statuses = make_listener(
            AlwaysSpeech()
        )
        listener._active = True

        async def feed_audio() -> None:
            for _ in range(20):
                while listener._audio_queue is None:
                    await asyncio.sleep(0.01)
                listener._offer_audio(b"\x00\x00" * 1600)
                await asyncio.sleep(0.02)

        try:
            session = asyncio.create_task(listener._run_session())
            feeder = asyncio.create_task(feed_audio())

            deadline = asyncio.get_running_loop().time() + 8
            while not finals and asyncio.get_running_loop().time() < deadline:
                await asyncio.sleep(0.02)

            listener._active = False
            listener._stop_event.set()
            await asyncio.wait_for(session, timeout=8)
            await asyncio.wait_for(feeder, timeout=5)
        finally:
            muse_asr.DEFAULT_WS_URL = original_url
            server.close()
            await server.wait_closed()

        self.assertEqual(connection_count, 2, "expected one automatic reconnect")
        self.assertEqual(len(handshakes), 2)
        for handshake in handshakes:
            self.assertGreaterEqual(len(handshake["keywords"]), 66)
            self.assertIn("Genesis", handshake["keywords"])
            self.assertEqual(handshake["mode"], "ENDPOINTING")
        self.assertIn("Turn with me to Genesis", partials)
        self.assertEqual(
            finals, ["Turn with me to Genesis chapter one verse eight."]
        )
        self.assertEqual(errors, [])
        self.assertTrue(
            any("session limit reached" in status for status in statuses),
            statuses,
        )
        self.assertTrue(any(state is True for state in states) or states == [])

    async def test_proactive_rotation_reconnects_as_session_limit(self) -> None:
        connection_count = 0

        async def handler(websocket) -> None:
            nonlocal connection_count
            connection_count += 1
            await websocket.recv()
            await websocket.send(
                json.dumps({"sessionId": f"rotate-{connection_count}"})
            )
            if connection_count == 1:
                await websocket.send(
                    json.dumps(
                        {
                            "type": "speechComplete",
                            "transcript": "first turn",
                            "turnId": 1,
                        }
                    )
                )
            async for message in websocket:
                if not isinstance(message, str):
                    continue
                payload = json.loads(message)
                if payload.get("type") == "endStream":
                    break
            await websocket.close(code=1000)

        server = await serve(handler, "127.0.0.1", 0)
        port = server.sockets[0].getsockname()[1]
        original_url = muse_asr.DEFAULT_WS_URL
        original_max = muse_asr.MAX_SESSION_SECONDS
        muse_asr.DEFAULT_WS_URL = f"ws://127.0.0.1:{port}/v1/asr/realtime"
        muse_asr.MAX_SESSION_SECONDS = 0

        listener, _partials, finals, _states, errors, statuses = make_listener(
            AlwaysSpeech()
        )
        listener._active = True
        try:
            session = asyncio.create_task(listener._run_session())
            feeder = asyncio.create_task(_feed(listener, 10))
            deadline = asyncio.get_running_loop().time() + 8
            while (
                connection_count < 2
                and asyncio.get_running_loop().time() < deadline
            ):
                await asyncio.sleep(0.02)

            listener._active = False
            listener._stop_event.set()
            await asyncio.wait_for(session, timeout=8)
            await asyncio.wait_for(feeder, timeout=5)
        finally:
            muse_asr.DEFAULT_WS_URL = original_url
            muse_asr.MAX_SESSION_SECONDS = original_max
            server.close()
            await server.wait_closed()

        self.assertEqual(connection_count, 2, "expected one proactive rotation")
        self.assertEqual(finals, ["first turn"])
        self.assertEqual(errors, [])
        self.assertTrue(
            any("session limit reached" in status for status in statuses),
            statuses,
        )

    async def test_server_error_event_stops_with_friendly_key_message(self) -> None:
        connection_count = 0

        async def handler(websocket) -> None:
            nonlocal connection_count
            connection_count += 1
            await websocket.recv()
            await websocket.send(json.dumps({"sessionId": "bad-key"}))
            await websocket.send(
                json.dumps({"type": "error", "message": "invalid api key"})
            )
            await websocket.close(code=1008, reason="policy violation")

        server = await serve(handler, "127.0.0.1", 0)
        port = server.sockets[0].getsockname()[1]
        original_url = muse_asr.DEFAULT_WS_URL
        muse_asr.DEFAULT_WS_URL = f"ws://127.0.0.1:{port}/v1/asr/realtime"

        listener, _partials, _finals, _states, errors, _statuses = make_listener(
            AlwaysSpeech()
        )
        listener._active = True
        feeder = asyncio.create_task(_feed(listener, 5))
        try:
            await asyncio.wait_for(listener._run_session(), timeout=8)
        finally:
            await asyncio.wait_for(feeder, timeout=5)
            muse_asr.DEFAULT_WS_URL = original_url
            server.close()
            await server.wait_closed()

        self.assertEqual(connection_count, 1, "auth failures must not reconnect")
        self.assertEqual(len(errors), 1)
        self.assertIn("API key", errors[0])


if __name__ == "__main__":
    unittest.main()
