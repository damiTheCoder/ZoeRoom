"""Unit tests for the Soniox realtime streaming client.

These tests never touch the microphone or a real network: they use a loopback
WebSocket server. They cover the start-request shape, the Authorization header,
token handling (partials, final segments, ``<end>``), the empty-frame stream
end handshake, error mapping, and reconnection after a dropped session.
"""

from __future__ import annotations

import asyncio
import json
import ssl
import unittest

import soniox_asr
from websockets.asyncio.server import serve


def make_listener():
    partials: list = []
    finals: list = []
    states: list = []
    errors: list = []
    statuses: list = []
    listener = soniox_asr.SonioxListener(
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
        context = soniox_asr._tls_context()

        self.assertEqual(context.verify_mode, ssl.CERT_REQUIRED)
        self.assertTrue(context.check_hostname)
        self.assertGreater(len(context.get_ca_certs()), 50)

    def test_headers_carry_bearer_token(self) -> None:
        listener, *_ = make_listener()
        headers = listener._headers()

        self.assertEqual(headers, {"Authorization": "Bearer test-key"})

    def test_default_url_is_soniox_endpoint(self) -> None:
        listener, *_ = make_listener()
        url = listener._url()

        self.assertIn("stt-rt.soniox.com/transcribe-websocket", url)

    def test_start_request_shape(self) -> None:
        listener, *_ = make_listener()
        config = listener._session_config()

        self.assertEqual(
            config,
            {
                "model": "stt-rt-v6",
                "audio_format": "pcm_s16le",
                "sample_rate": 16000,
                "num_channels": 1,
                "language_hints": ["en"],
                "enable_endpoint_detection": True,
            },
        )

    def test_close_code_classification(self) -> None:
        self.assertEqual(soniox_asr._classify_close(1000, "")[0], "ended")
        self.assertEqual(soniox_asr._classify_close(1013, "slow down")[0], "retry")
        self.assertEqual(soniox_asr._classify_close(1006, "abnormal")[0], "retry")
        with self.assertRaises(soniox_asr.SonioxStreamError):
            soniox_asr._classify_close(1008, "invalid request")

    def test_friendly_error_message(self) -> None:
        self.assertIn(
            "credential",
            soniox_asr._friendly_error_message(
                401, "unauthenticated", "Incorrect API key provided."
            ),
        )
        self.assertIn(
            "usage limit",
            soniox_asr._friendly_error_message(
                402, "organization_balance_exhausted", "Organization balance exhausted."
            ),
        )
        self.assertIn(
            "rate limiting",
            soniox_asr._friendly_error_message(
                429, "limit_exceeded", "Too many requests."
            ),
        )
        self.assertIn(
            "rejected",
            soniox_asr._friendly_error_message(
                400, "model_not_available", "The requested model is not available."
            ),
        )


class TokenHandlingTests(unittest.TestCase):
    def test_non_final_tokens_form_the_current_partial(self) -> None:
        listener, partials, finals, *_ = make_listener()

        listener._consume_tokens(
            [
                {"text": "Turn", "is_final": False},
                {"text": " with", "is_final": False},
                {"text": " me", "is_final": False},
            ]
        )
        listener._consume_tokens(
            [
                {"text": "Turn", "is_final": False},
                {"text": " with", "is_final": False},
                {"text": " me to", "is_final": False},
            ]
        )

        self.assertEqual(partials, ["Turn with me", "Turn with me to"])
        self.assertEqual(finals, [])

    def test_final_tokens_accumulate_until_end(self) -> None:
        listener, partials, finals, *_ = make_listener()

        listener._consume_tokens(
            [
                {"text": "Turn", "is_final": True},
                {"text": " with", "is_final": True},
                {"text": " me", "is_final": True},
            ]
        )
        listener._consume_tokens(
            [
                {"text": " to", "is_final": True},
                {"text": " Genesis", "is_final": False},
            ]
        )
        self.assertEqual(partials[-1], "Turn with me to Genesis")

        listener._consume_tokens(
            [
                {"text": " Genesis", "is_final": True},
                {"text": " chapter", "is_final": True},
                {"text": " one", "is_final": True},
                {"text": " verse", "is_final": True},
                {"text": " eight.", "is_final": True},
                {"text": "<end>", "is_final": True},
            ]
        )

        self.assertEqual(
            finals, ["Turn with me to Genesis chapter one verse eight."]
        )
        self.assertEqual(partials[-1], "")

    def test_end_marker_splits_segments_in_one_response(self) -> None:
        listener, partials, finals, *_ = make_listener()

        listener._consume_tokens(
            [
                {"text": "Genesis", "is_final": True},
                {"text": " one", "is_final": True},
                {"text": "<end>", "is_final": True},
                {"text": "John", "is_final": True},
                {"text": " three", "is_final": True},
                {"text": " sixteen", "is_final": True},
                {"text": "<end>", "is_final": True},
            ]
        )

        self.assertEqual(finals, ["Genesis one", "John three sixteen"])
        self.assertEqual(partials, [])

    def test_ignore_fin_marker(self) -> None:
        listener, partials, finals, *_ = make_listener()

        listener._consume_tokens(
            [
                {"text": "Amen.", "is_final": True},
                {"text": "<fin>", "is_final": True},
            ]
        )
        listener._flush_segment()

        self.assertEqual(finals, ["Amen."])
        self.assertEqual(partials[-1], "")

    def test_auth_error_is_user_facing(self) -> None:
        listener, *_ = make_listener()
        with self.assertRaises(soniox_asr.SonioxStreamError) as caught:
            listener._raise_server_error(
                {
                    "error_code": 401,
                    "error_type": "unauthenticated",
                    "error_message": "Incorrect API key provided.",
                }
            )
        self.assertIn("credential", str(caught.exception))

    def test_transient_error_is_retryable(self) -> None:
        listener, *_ = make_listener()
        with self.assertRaises(soniox_asr._TransientError):
            listener._raise_server_error(
                {
                    "error_code": 429,
                    "error_type": "limit_exceeded",
                    "error_message": "Requests per minute limit exceeded.",
                }
            )


class StreamingTests(unittest.IsolatedAsyncioTestCase):
    async def test_streams_config_and_audio_then_ends(self) -> None:
        first_frames: list = []
        binary_sizes: list = []
        pings: list = []
        connections = 0

        async def handler(websocket) -> None:
            nonlocal connections
            connections += 1
            first = await websocket.recv()
            first_frames.append(
                {
                    "is_text": isinstance(first, str),
                    "payload": json.loads(first) if isinstance(first, str) else first,
                    "auth": websocket.request.headers.get("Authorization"),
                }
            )
            await websocket.send(
                json.dumps(
                    {
                        "tokens": [
                            {"text": "Turn", "is_final": False},
                            {"text": " with", "is_final": False},
                            {"text": " me", "is_final": False},
                        ],
                        "final_audio_proc_ms": 0,
                        "total_audio_proc_ms": 200,
                    }
                )
            )
            await websocket.send(
                json.dumps(
                    {
                        "tokens": [
                            {"text": "Turn", "is_final": True},
                            {"text": " with", "is_final": True},
                            {"text": " me to", "is_final": False},
                            {"text": " Genesis", "is_final": False},
                        ],
                        "final_audio_proc_ms": 200,
                        "total_audio_proc_ms": 400,
                    }
                )
            )
            while True:
                message = await websocket.recv()
                if isinstance(message, (bytes, bytearray)):
                    binary_sizes.append(len(message))
                    continue
                if message == "":
                    break
                payload = json.loads(message)
                if payload.get("type") == "ping":
                    pings.append(payload)
                    await websocket.send(
                        json.dumps({"type": "pong", "id": payload.get("id")})
                    )
                    continue
                self.fail(f"unexpected text frame: {message!r}")
            await websocket.send(
                json.dumps(
                    {
                        "tokens": [
                            {"text": " me to", "is_final": True},
                            {"text": " Genesis", "is_final": True},
                            {"text": " chapter", "is_final": True},
                            {"text": " one", "is_final": True},
                            {"text": " verse", "is_final": True},
                            {"text": " eight.", "is_final": True},
                            {"text": "<end>", "is_final": True},
                        ],
                        "final_audio_proc_ms": 600,
                        "total_audio_proc_ms": 600,
                    }
                )
            )
            await websocket.send(
                json.dumps(
                    {
                        "tokens": [],
                        "final_audio_proc_ms": 600,
                        "total_audio_proc_ms": 600,
                        "finished": True,
                    }
                )
            )
            await websocket.close(code=1000)

        server = await serve(handler, "127.0.0.1", 0)
        port = server.sockets[0].getsockname()[1]
        original_url = soniox_asr.DEFAULT_WS_URL
        soniox_asr.DEFAULT_WS_URL = f"ws://127.0.0.1:{port}/transcribe-websocket"

        listener, partials, finals, _states, errors, _statuses = make_listener()
        listener._active = True

        async def feed_audio() -> None:
            for _ in range(10):
                while listener._audio_queue is None:
                    await asyncio.sleep(0.01)
                listener._offer_audio(b"\x00\x01" * 1600)
                await asyncio.sleep(0.02)

        try:
            session = asyncio.create_task(listener._run_session())
            feeder = asyncio.create_task(feed_audio())
            deadline = asyncio.get_running_loop().time() + 8
            while not partials and asyncio.get_running_loop().time() < deadline:
                await asyncio.sleep(0.02)

            # Let the audio chunks flush before stopping.
            await asyncio.sleep(0.3)
            listener._active = False
            listener._stop_event.set()
            await asyncio.wait_for(session, timeout=8)
            await asyncio.wait_for(feeder, timeout=5)
        finally:
            soniox_asr.DEFAULT_WS_URL = original_url
            server.close()
            await server.wait_closed()

        self.assertEqual(connections, 1)
        self.assertEqual(first_frames[0]["auth"], "Bearer test-key")
        self.assertTrue(first_frames[0]["is_text"])
        self.assertEqual(first_frames[0]["payload"]["model"], "stt-rt-v6")
        self.assertEqual(first_frames[0]["payload"]["audio_format"], "pcm_s16le")
        self.assertEqual(first_frames[0]["payload"]["sample_rate"], 16000)
        self.assertEqual(first_frames[0]["payload"]["num_channels"], 1)
        self.assertEqual(first_frames[0]["payload"]["language_hints"], ["en"])
        self.assertTrue(first_frames[0]["payload"]["enable_endpoint_detection"])
        self.assertNotIn("api_key", first_frames[0]["payload"])
        self.assertGreater(len(binary_sizes), 0)
        self.assertTrue(all(size == 3200 for size in binary_sizes))
        self.assertIn("Turn with me", partials)
        self.assertIn("Turn with me to Genesis", partials)
        self.assertEqual(
            finals,
            [
                "Turn with me to Genesis chapter one verse eight.",
            ],
        )
        self.assertEqual(partials[-1], "")
        self.assertEqual(errors, [])

    async def test_reconnects_after_an_unexpected_close(self) -> None:
        connections = 0
        configs: list = []

        async def handler(websocket) -> None:
            nonlocal connections
            connections += 1
            index = connections
            config = json.loads(await websocket.recv())
            configs.append(config)
            if index == 1:
                await websocket.close(code=1011, reason="relay timeout")
                return
            while True:
                message = await websocket.recv()
                if isinstance(message, (bytes, bytearray)):
                    continue
                if message == "":
                    break
            await websocket.send(
                json.dumps(
                    {
                        "tokens": [
                            {"text": "and", "is_final": True},
                            {"text": " God", "is_final": True},
                            {"text": " said", "is_final": True},
                            {"text": " let", "is_final": True},
                            {"text": " there", "is_final": True},
                            {"text": " be", "is_final": True},
                            {"text": " light", "is_final": True},
                        ],
                        "final_audio_proc_ms": 200,
                        "total_audio_proc_ms": 200,
                    }
                )
            )
            await websocket.send(
                json.dumps(
                    {
                        "tokens": [],
                        "final_audio_proc_ms": 200,
                        "total_audio_proc_ms": 200,
                        "finished": True,
                    }
                )
            )
            await websocket.close(code=1000)

        server = await serve(handler, "127.0.0.1", 0)
        port = server.sockets[0].getsockname()[1]
        original_url = soniox_asr.DEFAULT_WS_URL
        soniox_asr.DEFAULT_WS_URL = f"ws://127.0.0.1:{port}/transcribe-websocket"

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
            soniox_asr.DEFAULT_WS_URL = original_url
            server.close()
            await server.wait_closed()

        self.assertEqual(connections, 2, "expected one automatic reconnect")
        self.assertEqual(len(configs), 2)
        self.assertEqual(configs[1]["model"], "stt-rt-v6")
        self.assertEqual(finals, ["and God said let there be light"])
        self.assertEqual(errors, [])

    async def test_server_error_response_is_reported(self) -> None:
        async def handler(websocket) -> None:
            await websocket.recv()
            await websocket.send(
                json.dumps(
                    {
                        "tokens": [],
                        "error_code": 401,
                        "error_type": "unauthenticated",
                        "error_message": "Incorrect API key provided.",
                    }
                )
            )
            await websocket.close(code=1008)

        server = await serve(handler, "127.0.0.1", 0)
        port = server.sockets[0].getsockname()[1]
        original_url = soniox_asr.DEFAULT_WS_URL
        soniox_asr.DEFAULT_WS_URL = f"ws://127.0.0.1:{port}/transcribe-websocket"

        listener, _partials, _finals, _states, errors, _statuses = make_listener()
        listener._active = True
        try:
            session = asyncio.create_task(listener._run_session())
            deadline = asyncio.get_running_loop().time() + 8
            while not errors and asyncio.get_running_loop().time() < deadline:
                await asyncio.sleep(0.02)
            listener._active = False
            await asyncio.wait_for(session, timeout=8)
        finally:
            soniox_asr.DEFAULT_WS_URL = original_url
            server.close()
            await server.wait_closed()

        self.assertTrue(errors)
        self.assertIn("credential", errors[0])


if __name__ == "__main__":
    unittest.main()
