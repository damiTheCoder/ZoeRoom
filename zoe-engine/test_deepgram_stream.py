"""Unit and loopback integration tests for the Deepgram Nova-3 client.

These tests never touch a real microphone or the network: a fake
``sounddevice.RawInputStream`` feeds PCM into the listener and a local
WebSocket server stands in for Deepgram.  They cover the URL query parameters
(including all 66 book keyterms plus singular ``Psalm``), the
``Authorization: Token`` header, interim/final/speech_final mapping, KeepAlive
frames, binary PCM streaming, ``CloseStream`` and force-close timeout, error
mapping, microphone-open retries, automatic reconnection, and serialized
rapid Stop → Record cycles.
"""

from __future__ import annotations

import asyncio
import json
import os
import socket
import tempfile
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from websockets.asyncio.server import serve
from websockets.exceptions import ConnectionClosed

import deepgram_asr
from scripture_parser import CANONICAL_BOOKS


TEST_KEY = "test-deepgram-key"


class FakeInputStream:
    """Stand-in for ``sd.RawInputStream`` that captures the audio callback."""

    def __init__(self, **kwargs) -> None:
        self.kwargs = kwargs
        self.callback = kwargs.get("callback")
        self.started = False
        self.stopped = False
        self.closed = False
        self.closed_on = threading.Event()

    def start(self) -> None:
        self.started = True

    def stop(self) -> None:
        self.stopped = True

    def close(self) -> None:
        self.closed = True
        self.closed_on.set()

    def feed(self, data: bytes) -> None:
        if self.started and not self.stopped and self.callback is not None:
            self.callback(data, len(data) // 2, None, None)


def make_listener(**overrides):
    drafts: list = []
    partials: list = []
    finals: list = []
    states: list = []
    errors: list = []
    statuses: list = []
    listener = deepgram_asr.DeepgramListener(
        on_partial=partials.append,
        on_final=finals.append,
        on_state=states.append,
        on_error=errors.append,
        on_status=statuses.append,
        on_draft=drafts.append,
        **overrides,
    )
    captured = SimpleNamespace(
        drafts=drafts,
        partials=partials,
        finals=finals,
        states=states,
        errors=errors,
        statuses=statuses,
    )
    return listener, captured


def wait_until(predicate, timeout: float = 3.0, interval: float = 0.01) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(interval)
    return bool(predicate())


class LoopbackDeepgramServer:
    """Local WebSocket server that mimics Deepgram's streaming endpoint."""

    def __init__(self, handler, request_handler=None) -> None:
        self.handler = handler
        self.request_handler = request_handler
        self.handshakes: list = []
        self.connections: list = []
        self.active = 0
        self.max_active = 0
        self._lock = threading.Lock()
        self._loop = asyncio.new_event_loop()
        self._started = threading.Event()
        self._stop_event = None
        self._server = None
        self.port = 0
        self.thread = threading.Thread(target=self._run, daemon=True)

    @property
    def ws_url(self) -> str:
        return f"ws://127.0.0.1:{self.port}/v1/listen"

    def start(self) -> "LoopbackDeepgramServer":
        self.thread.start()
        if not self._started.wait(3.0):
            raise RuntimeError("loopback server did not start")
        return self

    def stop(self) -> None:
        if self._stop_event is not None:
            try:
                self._loop.call_soon_threadsafe(self._stop_event.set)
            except RuntimeError:
                pass
        if self.thread.is_alive():
            self.thread.join(timeout=3.0)
        if not self._loop.is_closed():
            self._loop.call_soon_threadsafe(self._loop.close)

    def _run(self) -> None:
        asyncio.set_event_loop(self._loop)
        try:
            self._loop.run_until_complete(self._serve())
        except Exception:
            # Keep teardown deterministic if the loop closes mid-test.
            pass

    async def _process_request(self, connection, request):
        with self._lock:
            self.handshakes.append(
                {
                    "path": request.path,
                    "authorization": request.headers.get("Authorization"),
                    "headers": {k: v for k, v in request.headers.items()},
                }
            )
        if self.request_handler is not None:
            return self.request_handler(connection, request)
        return None

    async def _serve(self) -> None:
        self._stop_event = asyncio.Event()
        self._server = await serve(
            self._wrap_handler,
            "127.0.0.1",
            0,
            process_request=self._process_request,
            ping_interval=None,
        )
        self.port = self._server.sockets[0].getsockname()[1]
        self._started.set()
        await self._stop_event.wait()
        self._server.close()
        await self._server.wait_closed()

    async def _wrap_handler(self, websocket) -> None:
        with self._lock:
            index = len(self.connections)
            record = {
                "index": index,
                "frames": [],
                "audio": [],
                "messages": [],
                "closed": False,
            }
            self.connections.append(record)
            self.active += 1
            self.max_active = max(self.max_active, self.active)
        try:
            await self.handler(self, websocket, record)
        except ConnectionClosed:
            pass
        finally:
            with self._lock:
                self.active -= 1
                record["closed"] = True


class DeepgramProtocolUnitTests(unittest.TestCase):
    def setUp(self) -> None:
        self.env_patcher = patch.dict(
            os.environ, {"DEEPGRAM_API_KEY": TEST_KEY}, clear=False
        )
        self.env_patcher.start()

    def tearDown(self) -> None:
        self.env_patcher.stop()

    def test_listen_url_query_parameters_and_keyterms(self):
        url = deepgram_asr.build_listen_url(
            "wss://api.deepgram.com/v1/listen"
        )
        parts = urlsplit(url)
        self.assertEqual(parts.scheme, "wss")
        self.assertEqual(parts.netloc, "api.deepgram.com")
        self.assertEqual(parts.path, "/v1/listen")
        query = parse_qs(parts.query)
        self.assertEqual(query["model"], ["nova-3"])
        self.assertEqual(query["language"], ["en"])
        self.assertEqual(query["interim_results"], ["true"])
        self.assertEqual(query["endpointing"], ["300"])
        self.assertEqual(query["smart_format"], ["true"])
        self.assertEqual(query["encoding"], ["linear16"])
        self.assertEqual(query["sample_rate"], ["16000"])
        self.assertEqual(query["channels"], ["1"])
        self.assertEqual(len(query["keyterm"]), 67)
        for book in CANONICAL_BOOKS:
            self.assertIn(book, query["keyterm"])
        self.assertIn("Psalm", query["keyterm"])

    def test_listen_url_preserves_extra_and_replaces_managed_params(self):
        url = deepgram_asr.build_listen_url(
            "wss://example.test/v1/listen?model=old&language=fr"
            "&endpointing=10&custom_flag=yes"
        )
        query = parse_qs(urlsplit(url).query)
        self.assertEqual(query["model"], ["nova-3"])
        self.assertEqual(query["language"], ["en"])
        self.assertEqual(query["endpointing"], ["300"])
        self.assertEqual(query["custom_flag"], ["yes"])
        self.assertNotIn("old", query["model"])

    def test_keyterms_cover_all_books_and_singular_psalm(self):
        self.assertEqual(len(CANONICAL_BOOKS), 66)
        self.assertEqual(len(deepgram_asr.KEYTERMS), 67)
        for book in CANONICAL_BOOKS:
            self.assertIn(book, deepgram_asr.KEYTERMS)
        self.assertIn("Psalm", deepgram_asr.KEYTERMS)

    def test_authorization_header_uses_token_scheme(self):
        listener, _ = make_listener()
        self.assertEqual(
            listener._headers(), {"Authorization": f"Token {TEST_KEY}"}
        )
        self.assertEqual(listener._credential, TEST_KEY)

    def test_api_key_env_takes_precedence_over_local_dotenv(self):
        with tempfile.TemporaryDirectory() as directory:
            env_path = Path(directory) / ".env"
            env_path.write_text('DEEPGRAM_API_KEY="from-file"\n')
            original_cwd = os.getcwd()
            os.chdir(directory)
            try:
                with patch.dict(
                    os.environ, {"DEEPGRAM_API_KEY": "from-env"}
                ):
                    self.assertEqual(
                        deepgram_asr.resolve_api_key(), "from-env"
                    )
                with patch.dict(os.environ, {}, clear=False):
                    os.environ.pop("DEEPGRAM_API_KEY", None)
                    self.assertEqual(deepgram_asr.resolve_api_key(), "from-file")
            finally:
                os.chdir(original_cwd)

    def test_close_code_classification(self):
        self.assertEqual(deepgram_asr._classify_close(1000, ""), ("ended", ""))
        self.assertEqual(
            deepgram_asr._classify_close(1013, "slow down")[0], "retry"
        )
        self.assertEqual(
            deepgram_asr._classify_close(1006, "abnormal")[0], "retry"
        )
        with self.assertRaises(deepgram_asr.DeepgramStreamError):
            deepgram_asr._classify_close(1008, "invalid request")

    def test_friendly_error_messages(self):
        auth = deepgram_asr._friendly_error_message(
            401, "UNAUTHORIZED", "Invalid credentials"
        )
        self.assertIn("DEEPGRAM_API_KEY", auth)
        credit = deepgram_asr._friendly_error_message(
            402, "", "Insufficient balance"
        )
        self.assertIn("usage limit", credit)
        permission = deepgram_asr._friendly_error_message(
            403, "", "Permission denied"
        )
        self.assertIn("dashboard", permission)
        rate = deepgram_asr._friendly_error_message(
            429, "LIMIT", "Rate limit exceeded"
        )
        self.assertIn("rate limiting", rate)
        invalid = deepgram_asr._friendly_error_message(
            400, "INVALID", "bad model"
        )
        self.assertIn("rejected the live session", invalid)
        other = deepgram_asr._friendly_error_message(500, "ERR", "boom")
        self.assertIn("boom", other)

    def test_transcript_cleanup_helpers(self):
        self.assertTrue(deepgram_asr.is_artifact_text("Mm. 1st."))
        self.assertTrue(deepgram_asr.is_artifact_text("Verse first."))
        self.assertEqual(
            deepgram_asr.sanitize_transcript(
                "<|speaker:0|> Turn with me to Genesis. Mm."
            ),
            "Turn with me to Genesis.",
        )
        self.assertEqual(
            deepgram_asr.sanitize_transcript("Good morning [noise] church."),
            "Good morning church.",
        )
        self.assertEqual(deepgram_asr.sanitize_transcript("Mm. Lord Jesus."), "")
        self.assertEqual(
            deepgram_asr.transcript_word_count("one two three"), 3
        )

    def test_handle_results_maps_interim_final_and_speech_final(self):
        listener, captured = make_listener()

        listener._handle_results(
            {
                "type": "Results",
                "is_final": False,
                "speech_final": False,
                "channel": {
                    "alternatives": [
                        {"transcript": "Turn with me to Genesis chapter"}
                    ]
                },
            }
        )
        self.assertEqual(captured.drafts[-1], "Turn with me to Genesis chapter")
        self.assertEqual(
            captured.partials[-1], "Turn with me to Genesis chapter"
        )
        self.assertEqual(captured.finals, [])

        listener._handle_results(
            {
                "type": "Results",
                "is_final": True,
                "speech_final": True,
                "channel": {
                    "alternatives": [
                        {
                            "transcript": (
                                "Turn with me to Genesis chapter one "
                                "verse one."
                            )
                        }
                    ]
                },
            }
        )
        self.assertEqual(captured.finals[-1], "Turn with me to Genesis chapter one verse one.")
        self.assertEqual(captured.drafts[-1], "")
        self.assertEqual(len(captured.partials), 1)

        listener._handle_results(
            {
                "type": "Results",
                "is_final": False,
                "speech_final": True,
                "channel": {
                    "alternatives": [{"transcript": "and then"}]
                },
            }
        )
        self.assertEqual(captured.drafts[-1], "")

    def test_error_events_map_auth_and_transient_failures(self):
        listener, _ = make_listener()
        with self.assertRaises(deepgram_asr.DeepgramStreamError) as ctx:
            listener._handle_error_event(
                {
                    "type": "Error",
                    "code": 401,
                    "error_type": "UNAUTHORIZED",
                    "description": "Invalid credentials",
                }
            )
        self.assertIn("DEEPGRAM_API_KEY", str(ctx.exception))

        with self.assertRaises(deepgram_asr._TransientError):
            listener._handle_error_event(
                {
                    "type": "Error",
                    "code": 429,
                    "error_type": "RATE_LIMIT",
                    "description": "Too many requests",
                }
            )

    def test_missing_api_key_fails_fast_with_helpful_error(self):
        listener, captured = make_listener()
        with patch.dict(os.environ, {"DEEPGRAM_API_KEY": ""}), patch.object(
            deepgram_asr, "_dotenv_api_key", return_value=""
        ), patch.object(deepgram_asr, "sd") as fake_sd:
            started = listener.start()
        self.assertFalse(started)
        self.assertFalse(listener.is_alive())
        self.assertTrue(captured.errors)
        self.assertIn("DEEPGRAM_API_KEY", captured.errors[-1])
        fake_sd.RawInputStream.assert_not_called()

    def test_unreachable_local_proxy_is_ignored(self):
        probe = socket.socket()
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
        probe.close()
        proxy = f"http://127.0.0.1:{port}"
        env = {
            "HTTPS_PROXY": proxy,
            "https_proxy": proxy,
            "HTTP_PROXY": proxy,
            "http_proxy": proxy,
        }
        with patch.dict(os.environ, env, clear=False):
            deepgram_asr._drop_unreachable_local_proxy()
            for key in env:
                self.assertNotIn(key, os.environ)

    def test_healthy_local_proxy_is_kept(self):
        server = socket.socket()
        server.bind(("127.0.0.1", 0))
        server.listen(1)
        try:
            port = server.getsockname()[1]
            proxy = f"http://127.0.0.1:{port}"
            with patch.dict(os.environ, {"HTTPS_PROXY": proxy}, clear=False):
                deepgram_asr._drop_unreachable_local_proxy()
                self.assertEqual(os.environ.get("HTTPS_PROXY"), proxy)
        finally:
            server.close()


class DeepgramLoopbackTests(unittest.TestCase):
    def setUp(self) -> None:
        self.env_patcher = patch.dict(
            os.environ, {"DEEPGRAM_API_KEY": TEST_KEY}, clear=False
        )
        self.env_patcher.start()
        self.fake_streams: list = []
        self._streams_patch = patch.object(
            deepgram_asr.sd, "RawInputStream", self._make_stream
        )
        self._streams_patch.start()

    def tearDown(self) -> None:
        self._streams_patch.stop()
        self.env_patcher.stop()

    def _make_stream(self, **kwargs):
        stream = FakeInputStream(**kwargs)
        self.fake_streams.append(stream)
        return stream

    def test_streams_pcm_and_maps_deepgram_results_and_keepalive(self):
        async def handler(server, websocket, record):
            async for frame in websocket:
                record["frames"].append(frame)
                if isinstance(frame, (bytes, bytearray)):
                    record["audio"].append(bytes(frame))
                    if len(record["audio"]) == 1:
                        await websocket.send(
                            json.dumps(
                                {
                                    "type": "Results",
                                    "is_final": False,
                                    "speech_final": False,
                                    "channel": {
                                        "alternatives": [
                                            {
                                                "transcript": (
                                                    "Turn with me to First "
                                                    "Corinthians"
                                                )
                                            }
                                        ]
                                    },
                                }
                            )
                        )
                        await websocket.send(
                            json.dumps(
                                {
                                    "type": "Results",
                                    "is_final": True,
                                    "speech_final": True,
                                    "channel": {
                                        "alternatives": [
                                            {
                                                "transcript": (
                                                    "Turn with me to First "
                                                    "Corinthians chapter five "
                                                    "verse seventeen."
                                                )
                                            }
                                        ]
                                    },
                                }
                            )
                        )
                else:
                    message = json.loads(frame)
                    record["messages"].append(message)
                    if message.get("type") == "CloseStream":
                        await websocket.close(code=1000, reason="done")
                        return

        server = LoopbackDeepgramServer(handler).start()
        listener, captured = make_listener()
        listener._url = lambda: deepgram_asr.build_listen_url(server.ws_url)
        try:
            with patch.object(
                deepgram_asr, "KEEPALIVE_INTERVAL_SECONDS", 0.12
            ):
                self.assertTrue(listener.start())
                self.assertTrue(
                    wait_until(lambda: len(server.connections) == 1)
                )
                self.assertEqual(server.max_active, 1)
                handshake = server.handshakes[0]
                query = parse_qs(urlsplit(handshake["path"]).query)
                self.assertEqual(query["model"], ["nova-3"])
                self.assertEqual(query["endpointing"], ["300"])
                self.assertEqual(len(query["keyterm"]), 67)
                self.assertEqual(
                    handshake["authorization"], f"Token {TEST_KEY}"
                )

                payload = b"\x01\x00" * 640
                self.fake_streams[-1].feed(payload)
                self.assertTrue(
                    wait_until(
                        lambda: server.connections
                        and len(server.connections[0]["audio"]) == 1
                    )
                )
                self.assertEqual(server.connections[0]["audio"][0], payload)
                self.assertTrue(
                    wait_until(lambda: len(captured.finals) == 1)
                )
                self.assertEqual(
                    captured.finals[0],
                    "Turn with me to First Corinthians chapter five verse seventeen.",
                )
                self.assertEqual(
                    captured.partials[0], "Turn with me to First Corinthians"
                )
                self.assertEqual(captured.drafts[-1], "")

                # Silence after the audio drains should produce KeepAlive.
                self.assertTrue(
                    wait_until(
                        lambda: any(
                            message.get("type") == "KeepAlive"
                            for message in server.connections[0]["messages"]
                        ),
                        timeout=2.0,
                    )
                )

                listener.stop()
                self.assertTrue(listener.wait_closed(2.0))
        finally:
            listener.shutdown()
            server.stop()
        self.assertFalse(listener.is_alive())
        self.assertTrue(captured.states and captured.states[0] is True)
        self.assertIs(captured.states[-1], False)
        self.assertEqual(captured.errors, [])

    def test_stop_sends_close_stream_and_force_closes_on_timeout(self):
        async def handler(server, websocket, record):
            async for frame in websocket:
                record["frames"].append(frame)
                if isinstance(frame, (bytes, bytearray)):
                    continue
                message = json.loads(frame)
                record["messages"].append(message)
                if message.get("type") == "CloseStream":
                    # Refuse to close so the client hits its stop timeout.
                    await asyncio.sleep(0.5)

        server = LoopbackDeepgramServer(handler).start()
        listener, captured = make_listener()
        listener._url = lambda: deepgram_asr.build_listen_url(server.ws_url)
        try:
            with patch.object(deepgram_asr, "CLOSE_TIMEOUT_SECONDS", 0.15):
                self.assertTrue(listener.start())
                self.assertTrue(
                    wait_until(lambda: len(server.connections) == 1)
                )
                self.fake_streams[-1].feed(b"\x02\x00" * 640)
                self.assertTrue(
                    wait_until(
                        lambda: server.connections[0]["frames"]
                    )
                )
                started = time.monotonic()
                listener.stop()
                self.assertTrue(listener.wait_closed(2.0))
                elapsed = time.monotonic() - started
                self.assertGreaterEqual(elapsed, 0.12)
                messages = server.connections[0]["messages"]
                self.assertIn({"type": "CloseStream"}, messages)
                self.assertTrue(captured.states and captured.states[0] is True)
                self.assertIs(captured.states[-1], False)
        finally:
            listener.shutdown()
            server.stop()

    def test_unexpected_close_reconnects_and_continues(self):
        async def handler(server, websocket, record):
            async for frame in websocket:
                record["frames"].append(frame)
                if isinstance(frame, (bytes, bytearray)):
                    record["audio"].append(bytes(frame))
                    if record["index"] == 0:
                        await websocket.close(
                            code=1011, reason="temporary failure"
                        )
                        return
                    await websocket.send(
                        json.dumps(
                            {
                                "type": "Results",
                                "is_final": True,
                                "speech_final": True,
                                "channel": {
                                    "alternatives": [
                                        {
                                            "transcript": (
                                                "Turn with me to Genesis "
                                                "chapter one verse one."
                                            )
                                        }
                                    ]
                                },
                            }
                        )
                    )
                else:
                    message = json.loads(frame)
                    record["messages"].append(message)
                    if message.get("type") == "CloseStream":
                        await websocket.close(code=1000, reason="done")
                        return

        server = LoopbackDeepgramServer(handler).start()
        listener, captured = make_listener()
        listener._url = lambda: deepgram_asr.build_listen_url(server.ws_url)
        try:
            with patch.object(
                deepgram_asr, "RECONNECT_BASE_DELAY_SECONDS", 0.05
            ):
                self.assertTrue(listener.start())
                self.assertTrue(
                    wait_until(lambda: len(server.connections) == 1)
                )
                self.fake_streams[-1].feed(b"\x03\x00" * 640)
                self.assertTrue(
                    wait_until(
                        lambda: len(server.connections) == 2
                        and server.connections[0]["closed"],
                        timeout=3.0,
                    )
                )
                self.fake_streams[-1].feed(b"\x04\x00" * 640)
                self.assertTrue(wait_until(lambda: len(captured.finals) == 1))
                self.assertEqual(
                    captured.finals[0],
                    "Turn with me to Genesis chapter one verse one.",
                )
                self.assertEqual(captured.errors, [])
                listener.stop()
                self.assertTrue(listener.wait_closed(2.0))
        finally:
            listener.shutdown()
            server.stop()
        self.assertEqual(server.max_active, 1)

    def test_http_401_fails_without_retrying_and_reports_key(self):
        def reject(connection, request):
            return connection.respond(401, "Unauthorized")

        async def handler(server, websocket, record):
            pass

        server = LoopbackDeepgramServer(
            handler, request_handler=reject
        ).start()
        listener, captured = make_listener()
        listener._url = lambda: deepgram_asr.build_listen_url(server.ws_url)
        try:
            self.assertTrue(listener.start())
            self.assertTrue(wait_until(lambda: captured.errors))
            self.assertTrue(listener.wait_closed(2.0))
        finally:
            listener.shutdown()
            server.stop()
        self.assertEqual(len(server.handshakes), 1)
        self.assertIn("DEEPGRAM_API_KEY", captured.errors[0])

    def test_microphone_open_retries_then_succeeds(self):
        attempts = []

        def flaky_stream(**kwargs):
            attempts.append(kwargs)
            if len(attempts) < 3:
                raise RuntimeError("device busy")
            stream = FakeInputStream(**kwargs)
            self.fake_streams.append(stream)
            return stream

        async def handler(server, websocket, record):
            async for frame in websocket:
                record["frames"].append(frame)
                if not isinstance(frame, (bytes, bytearray)):
                    message = json.loads(frame)
                    if message.get("type") == "CloseStream":
                        await websocket.close(code=1000, reason="done")
                        return

        server = LoopbackDeepgramServer(handler).start()
        listener, captured = make_listener()
        listener._url = lambda: deepgram_asr.build_listen_url(server.ws_url)
        try:
            with patch.object(
                deepgram_asr.sd, "RawInputStream", flaky_stream
            ), patch.object(deepgram_asr, "MIC_RETRY_DELAY_SECONDS", 0.01):
                self.assertTrue(listener.start())
            self.assertEqual(len(attempts), 3)
            self.assertTrue(
                wait_until(lambda: len(server.connections) == 1)
            )
            listener.stop()
            self.assertTrue(listener.wait_closed(2.0))
        finally:
            listener.shutdown()
            server.stop()
        self.assertEqual(captured.errors, [])
        self.assertIs(captured.states[-1], False)

    def test_controller_rapid_stop_record_cycles_with_real_listener(self):
        async def handler(server, websocket, record):
            async for frame in websocket:
                record["frames"].append(frame)
                if isinstance(frame, (bytes, bytearray)):
                    continue
                message = json.loads(frame)
                record["messages"].append(message)
                if message.get("type") == "CloseStream":
                    await websocket.close(code=1000, reason="done")
                    return

        server = LoopbackDeepgramServer(handler).start()
        listener, captured = make_listener()
        listener._url = lambda: deepgram_asr.build_listen_url(server.ws_url)
        controller = main_controller(
            listener, captured.statuses, close_wait_seconds=1.0
        )
        controller.start()
        try:
            controller.request_start()
            self.assertTrue(
                wait_until(
                    lambda: controller.state == "open"
                    and len(server.connections) == 1
                    and server.active == 1,
                    timeout=3.0,
                )
            )
            for cycle in range(5):
                controller.request_stop()
                controller.request_start()
                expected = cycle + 2
                self.assertTrue(
                    wait_until(
                        lambda expected=expected: controller.state == "open"
                        and len(server.connections) >= expected
                        and server.active == 1,
                        timeout=3.0,
                    ),
                    f"cycle {cycle} did not reopen cleanly",
                )
                self.assertEqual(server.max_active, 1)
            controller.request_stop()
            self.assertTrue(
                wait_until(
                    lambda: controller.state == "idle"
                    and not listener.is_alive()
                    and server.active == 0,
                    timeout=3.0,
                )
            )
        finally:
            controller.shutdown()
            listener.shutdown()
            server.stop()
        self.assertEqual(server.max_active, 1)
        self.assertEqual(captured.errors, [])
        for status in captured.statuses:
            self.assertNotIn("finishing previous", status.lower())


class StubListener:
    """Controllable listener used to verify lifecycle serialization."""

    def __init__(self, close_delay: float = 0.05, auto_close: bool = True):
        self.lock = threading.Lock()
        self.alive = False
        self.close_delay = close_delay
        self.auto_close = auto_close
        self.start_calls = 0
        self.stop_calls = 0
        self.force_close_calls = 0
        self.overlap = False
        self._timers: list = []

    def start(self) -> bool:
        with self.lock:
            if self.alive:
                self.overlap = True
            self.alive = True
            self.start_calls += 1
        return True

    def stop(self) -> None:
        with self.lock:
            self.stop_calls += 1
            if not self.alive:
                return
            if not self.auto_close:
                return
            if self.close_delay <= 0:
                self.alive = False
                return
        timer = threading.Timer(self.close_delay, self._finish)
        timer.daemon = True
        with self.lock:
            self._timers.append(timer)
        timer.start()

    def _finish(self) -> None:
        with self.lock:
            self.alive = False

    def is_alive(self) -> bool:
        with self.lock:
            return self.alive

    def wait_closed(self, timeout: float) -> bool:
        return wait_until(lambda: not self.is_alive(), timeout=timeout)

    def force_close(self) -> None:
        with self.lock:
            self.force_close_calls += 1
        self._finish()


class DeepgramLifecycleTests(unittest.TestCase):
    def test_rapid_stop_record_cycles_never_overlap(self):
        listener = StubListener(close_delay=0.04)
        statuses: list = []
        controller = main_controller(listener, statuses)
        controller.start()
        try:
            for _ in range(5):
                before = listener.start_calls
                controller.request_start()
                self.assertTrue(
                    wait_until(
                        lambda: listener.start_calls >= before + 1
                        and controller.state == "open"
                    ),
                    "controller did not open",
                )
                controller.request_stop()
                controller.request_start()
                self.assertTrue(
                    wait_until(
                        lambda: listener.start_calls >= before + 2
                        and controller.state == "open"
                    ),
                    "controller did not reopen after rapid Stop -> Record",
                )
                self.assertFalse(listener.overlap)
                self.assertEqual(controller.state, "open")
            controller.request_stop()
            self.assertTrue(wait_until(lambda: controller.state == "idle"))
        finally:
            controller.shutdown()
        self.assertEqual(listener.force_close_calls, 0)
        self.assertFalse(listener.overlap)
        for status in statuses:
            self.assertNotIn("finishing previous", status.lower())

    def test_stuck_closing_session_is_force_closed_before_restart(self):
        listener = StubListener(auto_close=False)
        controller = main_controller(
            listener, [], close_wait_seconds=0.12
        )
        controller.start()
        try:
            controller.request_start()
            self.assertTrue(
                wait_until(lambda: controller.state == "open")
            )
            controller.request_stop()
            self.assertTrue(
                wait_until(lambda: controller.state == "closing")
            )
            self.assertTrue(listener.is_alive())
            controller.request_start()
            self.assertTrue(
                wait_until(lambda: listener.force_close_calls == 1)
            )
            self.assertTrue(
                wait_until(
                    lambda: controller.state == "open"
                    and listener.start_calls == 2
                )
            )
            self.assertEqual(listener.force_close_calls, 1)
            self.assertFalse(listener.overlap)
            listener.auto_close = True
            controller.request_stop()
            self.assertTrue(wait_until(lambda: controller.state == "idle"))
        finally:
            controller.shutdown()


def main_controller(listener, statuses, close_wait_seconds: float = 1.0):
    # Imported lazily so test collection can run before main is imported.
    import main

    return main.DeepgramSessionController(
        listener,
        on_status=statuses.append,
        close_wait_seconds=close_wait_seconds,
    )


if __name__ == "__main__":
    unittest.main()
