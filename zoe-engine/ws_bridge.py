"""Thread-safe WebSocket bridge for the Zoe Engine.

The packaged engine is a console process.  The React studio connects to this
bridge on ``127.0.0.1:17893`` to receive transcript and detection events and to
send microphone commands.  Messages are newline-free JSON objects.

Outbound message types
----------------------
``TRANSCRIPT_LIVE``    cumulative partial text (gray preview, replaced in place)
``TRANSCRIPT_SETTLED`` settled turn text (white transcript, appended)
``DETECTION``          parsed scripture reference with confidence
``AI_STATE``           microphone streaming state
``RECORDING_STARTED``  the Deepgram realtime stream is active
``ASR_STATUS``         transient operator status (reconnecting)
``ASR_ERROR``          the live stream stopped with a user-facing error

Inbound commands
----------------
``{"command": "START_RECORDING"}``  (START_LISTENING is an alias)
``{"command": "STOP_RECORDING"}``   (STOP_LISTENING is an alias)
``{"command": "SET_BIBLE_CONFIG", "translationId": "..."}``
``{"command": "GET_BIBLE_CONFIG"}``
``{"command": "SIMULATE_TRANSCRIPT", "text": "..."}``
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import threading
from typing import Callable, Optional, Set

from websockets.asyncio.server import ServerConnection, serve

LOGGER = logging.getLogger("zoe.ws")

DEFAULT_PORT = int(os.environ.get("ZOE_WS_PORT", "17893"))


class WebSocketBridge:
    """Runs an asyncio WebSocket server on a daemon thread."""

    def __init__(self, port: int = DEFAULT_PORT) -> None:
        self.port = port
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._thread: Optional[threading.Thread] = None
        self._clients: Set[ServerConnection] = set()
        self._ready = threading.Event()
        self._stopped = threading.Event()
        self._stop_event: Optional[asyncio.Event] = None
        self._listening = False
        self._on_command: Optional[Callable[[str], None]] = None
        self._on_message: Optional[Callable[[dict], None]] = None
        self._snapshot_provider: Optional[Callable[[], object]] = None

    # -- public API ---------------------------------------------------------

    def set_snapshot_provider(
        self, provider: Optional[Callable[[], object]]
    ) -> None:
        """Register snapshots sent to each newly connected studio client.

        The provider may return one payload dict or a list of payload dicts.
        Existing clients receive live updates from the engine as usual.
        """
        self._snapshot_provider = provider

    def start(
        self,
        on_command: Optional[Callable[[str], None]] = None,
        on_message: Optional[Callable[[dict], None]] = None,
    ) -> None:
        """Start the server once.  Safe to call more than once.

        ``on_command`` receives the upper-cased command string, while
        ``on_message`` receives the full decoded JSON object so callers can
        read command arguments (for example a Bible translation id).
        """
        self._on_command = on_command
        self._on_message = on_message
        if self._thread and self._thread.is_alive():
            return
        self._thread = threading.Thread(
            target=self._run, name="zoe-ws-bridge", daemon=True
        )
        self._thread.start()
        # Waiting keeps startup logs ordered, but never blocks forever.
        self._ready.wait(timeout=3.0)

    def stop(self) -> None:
        self._stopped.set()
        loop = self._loop
        stop_event = self._stop_event
        if loop is not None:
            if stop_event is not None:
                loop.call_soon_threadsafe(stop_event.set)
            else:
                loop.call_soon_threadsafe(loop.stop)
        if self._thread and self._thread is not threading.current_thread():
            self._thread.join(timeout=2.0)

    def set_listening(self, listening: bool) -> None:
        """Broadcast the microphone state and remember it for new clients."""
        if self._listening == listening:
            return
        self._listening = listening
        LOGGER.info("Broadcasting AI_STATE listening=%s", listening)
        self.broadcast({"type": "AI_STATE", "listening": listening})

    def broadcast(self, payload: dict) -> None:
        """Send a JSON payload to every connected client (thread-safe)."""
        self._send_to_all(payload)

    # -- internals ----------------------------------------------------------

    def _send_to_all(self, payload: dict) -> None:
        loop = self._loop
        if loop is None or not loop.is_running():
            return
        try:
            asyncio.run_coroutine_threadsafe(self._broadcast(payload), loop)
        except RuntimeError:
            LOGGER.debug("WebSocket loop is closed; dropping %s", payload)

    async def _broadcast(self, payload: dict) -> None:
        if not self._clients:
            return
        data = json.dumps(payload, separators=(",", ":"))
        for client in list(self._clients):
            try:
                await client.send(data)
            except Exception:
                self._clients.discard(client)

    async def _handler(self, websocket: ServerConnection) -> None:
        self._clients.add(websocket)
        LOGGER.info("React client connected (%d total)", len(self._clients))
        try:
            # Keep a freshly connected UI in sync with the current AI state.
            await websocket.send(
                json.dumps(
                    {"type": "AI_STATE", "listening": self._listening},
                    separators=(",", ":"),
                )
            )
            provider = self._snapshot_provider
            if provider is not None:
                try:
                    snapshot = provider()
                except Exception:
                    LOGGER.exception("WebSocket snapshot provider failed")
                    snapshot = None
                if isinstance(snapshot, dict):
                    payloads = [snapshot]
                elif isinstance(snapshot, (list, tuple)):
                    payloads = [item for item in snapshot if isinstance(item, dict)]
                else:
                    payloads = []
                for payload in payloads:
                    await websocket.send(
                        json.dumps(payload, separators=(",", ":"))
                    )
            async for raw in websocket:
                self._handle_raw(raw)
        except Exception:
            LOGGER.debug("WebSocket client ended", exc_info=True)
        finally:
            self._clients.discard(websocket)
            LOGGER.info("React client disconnected (%d left)", len(self._clients))

    def _handle_raw(self, raw: object) -> None:
        try:
            message = json.loads(str(raw))
        except (TypeError, ValueError):
            LOGGER.warning("Ignoring non-JSON WebSocket message: %r", raw)
            return

        command = str(message.get("command", "")).strip().upper()
        if not command:
            LOGGER.debug("Ignoring WebSocket message without a command: %r", message)
            return

        LOGGER.info("WebSocket command: %s", command)
        handler = self._on_command
        if handler is None:
            LOGGER.warning("No command handler registered")
        else:
            try:
                handler(command)
            except Exception:
                LOGGER.exception("WebSocket command handler failed")

        on_message = self._on_message
        if on_message is not None:
            try:
                on_message(message)
            except Exception:
                LOGGER.exception("WebSocket message handler failed")

    def _run(self) -> None:
        loop = asyncio.new_event_loop()
        self._loop = loop
        asyncio.set_event_loop(loop)
        try:
            loop.run_until_complete(self._serve())
        finally:
            self._ready.set()
            try:
                loop.run_until_complete(loop.shutdown_asyncgens())
            except Exception:
                LOGGER.debug("Async generator shutdown failed", exc_info=True)
            loop.close()
            self._loop = None

    async def _serve(self) -> None:
        self._stop_event = asyncio.Event()
        while not self._stopped.is_set():
            try:
                async with serve(
                    self._handler,
                    "127.0.0.1",
                    self.port,
                    ping_interval=20,
                    ping_timeout=20,
                ):
                    LOGGER.info(
                        "WebSocket bridge listening on ws://127.0.0.1:%d",
                        self.port,
                    )
                    self._ready.set()
                    await self._stop_event.wait()
                    break
            except OSError as exc:
                LOGGER.error(
                    "Could not bind WebSocket port %d (%s); retrying in 2s",
                    self.port,
                    exc,
                )
                self._ready.set()
                await asyncio.sleep(2.0)


bridge = WebSocketBridge()
