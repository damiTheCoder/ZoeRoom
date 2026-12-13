"""Unit tests for the Qwen realtime streaming client.

These tests never touch the microphone or a real network: they use a loopback
WebSocket server. They cover the session.update shape, partial/final handling,
the session.finish handshake, and reconnection after a dropped session.
"""

from __future__ import annotations

import asyncio
import json
import ssl
import unittest

import qwen_asr
from websockets.asyncio.server import serve


def make_listener():
    partials: list = []
    finals: list = []
    states: list = []
    errors: list = []
    statuses: list = []
    listener = qwen_asr.QwenListener(
        on_partial=partials.append,
        on_final=finals.append,
        on_state=states.append,
        on_error=errors.append,
        on_status=statuses.append,
    )
    listener.set_api_key("test-key")
    return listener, partials, finals, states, errors, statuses


class SessionConfigTests(unittest.TestCase):
    def test_tls_context_verifies_certificates(self):
        context = qwen_asr._tls_context()

        self.assertEqual(context.verify_mode, ssl.CERT_REQUIRED)
        self.assertTrue(context.check_hostname)
        self.assertGreater(len(context.get_ca_certs()), 50)

    def test_headers_carry_bearer_token_and_realtime_beta(self) -> None:
        listener, *_ = make_listener()
        headers = listener._headers()

        self.assertEqual(headers["Authorization"], "Bearer test-key")
        self.assertEqual(headers["OpenAI-Beta"], "realtime=v1")

    def test_url_requests_the_realtime_model(self) -> None:
        listener, *_ = make_listener()
        url = listener._url()

        self.assertIn("model=qwen3-asr-flash-realtime", url)
        self.assertEqual(url.count("model="), 1)

    def test_session_update_shape(self) -> None:
        listener, *_ = make_listener()
        event = listener._session_update()
        session = event["session"]

        self.assertEqual(event["type"], "session.update")
        self.assertTrue(event["event_id"])
        self.assertEqual(session["input_audio_format"], "pcm")
        self.assertEqual(session["sample_rate"], 16000)
        self.assertEqual(session["input_audio_transcription"]["language"], "en")
        self.assertIn(
            "Genesis", session["input_audio_transcription"]["corpus"]["text"]
        )
        self.assertEqual(session["turn_detection"]["type"], "server_vad")
        self.assertEqual(session["turn_detection"]["threshold"], 0.2)
        self.assertEqual(session["turn_detection"]["silence_duration_ms"], 800)

    def test_close_code_classification(self) -> None:
        self.assertEqual(qwen_asr._classify_close(1000, "")[0], "ended")
        self.assertEqual(qwen_asr._classify_close(1013, "slow down")[0], "retry")
        self.assertEqual(qwen_asr._classify_close(1006, "abnormal")[0], "retry")
        with self.assertRaises(qwen_asr.QwenStreamError):
            qwen_asr._classify_close(1008, "invalid request")

    def test_friendly_error_message(self) -> None:
        self.assertIn(
            "credential",
            qwen_asr._friendly_error_message("invalid api key"),
        )
        self.assertIn(
            "rate limiting",
            qwen_asr._friendly_error_message("rate limit exceeded"),
        )


class EventHandlingTests(unittest.TestCase):
    def test_text_and_stash_form_the_current_partial(self) -> None:
        listener, partials, finals, *_ = make_listener()

        listener._handle_event(
            {
                "type": "conversation.item.input_audio_transcription.text",
                "text": "",
                "stash": "Turn with me to",
            }
        )
        listener._handle_event(
            {
                "type": "conversation.item.input_audio_transcription.text",
                "text": "Turn with me to ",
                "stash": "Genesis",
            }
        )

        self.assertEqual(partials, ["Turn with me to", "Turn with me to Genesis"])
        self.assertEqual(finals, [])

    def test_completed_settles_and_clears_partial(self) -> None:
        listener, partials, finals, *_ = make_listener()

        listener._handle_event(
            {
                "type": "conversation.item.input_audio_transcription.text",
                "text": "Turn with me to Genesis",
                "stash": "",
            }
        )
        listener._handle_event(
            {
                "type": "conversation.item.input_audio_transcription.completed",
                "transcript": "Turn with me to Genesis chapter one verse eight.",
            }
        )

        self.assertEqual(partials, ["Turn with me to Genesis", ""])
        self.assertEqual(
            finals, ["Turn with me to Genesis chapter one verse eight."]
        )

    def test_speech_start_clears_previous_partial(self) -> None:
        listener, partials, finals, *_ = make_listener()
        listener._handle_event(
            {
                "type": "conversation.item.input_audio_transcription.text",
                "text": "old words",
                "stash": "",
            }
        )
        listener._handle_event(
            {"type": "input_audio_buffer.speech_started", "item_id": "item_1"}
        )
        self.assertEqual(partials, ["old words", ""])
        self.assertEqual(finals, [])

    def test_flat_provider_error_is_user_facing(self) -> None:
        listener, *_ = make_listener()
        with self.assertRaises(qwen_asr.QwenStreamError) as caught:
            listener._handle_event(
                {
                    "code": "AccessDenied.Unpurchased",
                    "message": "Access to model denied. Please make sure you are eligible.",
                }
            )
        self.assertIn("not enabled", str(caught.exception))

    def test_session_update_errors_are_user_facing(self) -> None:
        listener, _partials, _finals, _states, errors, _statuses = make_listener()
        with self.assertRaises(qwen_asr.QwenStreamError) as caught:
            listener._handle_event(
                {
                    "type": "error",
                    "error": {"message": "invalid api key", "code": "invalid_api_key"},
                }
            )
        self.assertIn("credential", str(caught.exception))
        self.assertEqual(errors, [])


class StreamingTests(unittest.IsolatedAsyncioTestCase):
    async def test_streams_audio_and_finishes_the_session(self) -> None:
        events: list = []
        headers: list = []
        connections = 0

        async def handler(websocket) -> None:
            nonlocal connections
            connections += 1
            headers.append(websocket.request.headers)
            update = json.loads(await websocket.recv())
            events.append(update)
            await websocket.send(
                json.dumps(
                    {
                        "type": "session.created",
                        "session": {"id": "sess_1", "model": qwen_asr.MODEL},
                    }
                )
            )
            await websocket.send(
                json.dumps({"type": "session.updated", "session": {"id": "sess_1"}})
            )
            await websocket.send(
                json.dumps(
                    {
                        "type": "input_audio_buffer.speech_started",
                        "item_id": "item_1",
                    }
                )
            )
            await websocket.send(
                json.dumps(
                    {
                        "type": "conversation.item.input_audio_transcription.text",
                        "text": "Turn with me to",
                        "stash": " Genesis",
                    }
                )
            )

            async for message in websocket:
                payload = json.loads(message)
                if payload.get("type") == "session.finish":
                    break
            await websocket.send(
                json.dumps(
                    {
                        "type": (
                            "conversation.item.input_audio_transcription.completed"
                        ),
                        "transcript": "Turn with me to Genesis chapter one verse eight.",
                    }
                )
            )
            await websocket.send(json.dumps({"type": "session.finished"}))
            await websocket.close(code=1000)

        server = await serve(handler, "127.0.0.1", 0)
        port = server.sockets[0].getsockname()[1]
        original_url = qwen_asr.DEFAULT_WS_URL
        qwen_asr.DEFAULT_WS_URL = f"ws://127.0.0.1:{port}/api-ws/v1/realtime"

        listener, partials, finals, _states, errors, _statuses = make_listener()
        listener._active = True

        async def feed_audio() -> None:
            for _ in range(10):
                while listener._audio_queue is None:
                    await asyncio.sleep(0.01)
                listener._offer_audio(b"\x00\x00" * 800)
                await asyncio.sleep(0.02)

        try:
            session = asyncio.create_task(listener._run_session())
            feeder = asyncio.create_task(feed_audio())
            deadline = asyncio.get_running_loop().time() + 8
            while not partials and asyncio.get_running_loop().time() < deadline:
                await asyncio.sleep(0.02)

            listener._active = False
            listener._stop_event.set()
            await asyncio.wait_for(session, timeout=8)
            await asyncio.wait_for(feeder, timeout=5)
        finally:
            qwen_asr.DEFAULT_WS_URL = original_url
            server.close()
            await server.wait_closed()

        self.assertEqual(connections, 1)
        self.assertEqual(headers[0].get("Authorization"), "Bearer test-key")
        self.assertEqual(headers[0].get("OpenAI-Beta"), "realtime=v1")
        self.assertEqual(events[0]["type"], "session.update")
        self.assertIn("Turn with me to Genesis", partials)
        self.assertEqual(
            finals, ["Turn with me to Genesis chapter one verse eight."]
        )
        self.assertEqual(errors, [])

    async def test_reconnects_after_an_unexpected_close(self) -> None:
        connections = 0

        async def handler(websocket) -> None:
            nonlocal connections
            connections += 1
            index = connections
            await websocket.recv()
            await websocket.send(
                json.dumps({"type": "session.created", "session": {"id": "s"}})
            )
            await websocket.send(
                json.dumps({"type": "session.updated", "session": {"id": "s"}})
            )
            if index == 1:
                await websocket.close(code=1011, reason="relay timeout")
                return
            async for message in websocket:
                if json.loads(message).get("type") == "session.finish":
                    break
            await websocket.send(
                json.dumps(
                    {
                        "type": (
                            "conversation.item.input_audio_transcription.completed"
                        ),
                        "transcript": "and God said let there be light",
                    }
                )
            )
            await websocket.send(json.dumps({"type": "session.finished"}))
            await websocket.close(code=1000)

        server = await serve(handler, "127.0.0.1", 0)
        port = server.sockets[0].getsockname()[1]
        original_url = qwen_asr.DEFAULT_WS_URL
        qwen_asr.DEFAULT_WS_URL = f"ws://127.0.0.1:{port}/api-ws/v1/realtime"

        listener, _partials, finals, _states, errors, _statuses = make_listener()
        listener._active = True
        try:
            session = asyncio.create_task(listener._run_session())
            deadline = asyncio.get_running_loop().time() + 8
            while connections < 2 and asyncio.get_running_loop().time() < deadline:
                await asyncio.sleep(0.02)
            listener._active = False
            listener._stop_event.set()
            await asyncio.wait_for(session, timeout=8)
        finally:
            qwen_asr.DEFAULT_WS_URL = original_url
            server.close()
            await server.wait_closed()

        self.assertEqual(connections, 2, "expected one automatic reconnect")
        self.assertEqual(finals, ["and God said let there be light"])
        self.assertEqual(errors, [])


if __name__ == "__main__":
    unittest.main()
