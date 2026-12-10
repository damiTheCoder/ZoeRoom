"""Meta Muse Voice Transcribe realtime WebSocket client.

The engine streams 16 kHz mono signed-16-bit PCM microphone audio to
``wss://api.meta.ai/v1/asr/realtime``.  A local Silero VAD gate runs on every
microphone chunk first, so only detected speech turns are uploaded.

Muse has no client-side turn commit: ``endStream`` ends the whole session, and
the server closes a stream that stops sending audio.  Each detected speech turn
therefore gets its own short WebSocket session.  Silence costs nothing and never
leaves the machine.

Muse reports ``transcript`` events whose partials are cumulative: each event
replaces the previous partial for the current turn.  ``speechComplete`` carries
the settled text for a turn.  This module forwards partials and settled turns to
the engine, which owns the deterministic scripture parser and the local Bible.

A single turn is rotated before Muse's 60 minute cap and any unexpected close
reconnects with backoff.  Only the speech-to-text hop leaves the machine.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import re
import socket
import threading
import time
import uuid
from collections import deque
from typing import Callable, Deque, Optional, Tuple
from urllib.parse import urlparse

import sounddevice as sd
from websockets.asyncio.client import connect
from websockets.exceptions import (
    ConnectionClosed,
    InvalidHandshake,
    InvalidStatus,
)

from local_vad import BYTES_PER_SECOND, GateResult, LocalVad, SpeechGate
from scripture_parser import CANONICAL_BOOKS

LOGGER = logging.getLogger("zoe.muse")

DEFAULT_WS_URL = os.environ.get(
    "ZOE_MUSE_WS_URL", "wss://api.meta.ai/v1/asr/realtime"
).strip()
MODEL = os.environ.get("ZOE_MUSE_MODEL", "muse-voice-transcribe-1.0").strip()
LANGUAGE = os.environ.get("ZOE_MUSE_LANGUAGE", "English").strip()

_VALID_MODES = {"ENDPOINTING", "PUSH_TO_TALK", "DIARIZATION"}
MODE = os.environ.get("ZOE_MUSE_MODE", "ENDPOINTING").strip().upper()
if MODE not in _VALID_MODES:
    MODE = "ENDPOINTING"

PARTIAL_MODE = "CUMULATIVE"
AUDIO_ENCODING = "PCM_16KHZ"
SAMPLE_RATE = 16000
CHANNELS = 1
SAMPLE_WIDTH = 2  # 16-bit PCM
BLOCK_SAMPLES = 800  # 50 ms frames (150 ms gate resolution)

# Muse closes a realtime session after 60 minutes. Rotate a little early so the
# reconnect lands on a turn boundary instead of mid-sentence.
MAX_SESSION_SECONDS = float(os.environ.get("ZOE_MUSE_SESSION_SECONDS", "3300"))

CONNECT_TIMEOUT_SECONDS = 15
STREAM_FLUSH_TIMEOUT_SECONDS = 15
RECONNECT_BASE_DELAY_SECONDS = 0.5
RECONNECT_MAX_DELAY_SECONDS = 8.0
MAX_RECONNECT_ATTEMPTS = 4

# Keep at most ~3 seconds of microphone audio in the capture queue; a slow VAD or
# reconnect must not accumulate a backlog the caller cannot drain.
MAX_BUFFERED_CHUNKS = 60

# Muse rejects streams that run more than about five seconds ahead of processing.
# Stay just under that when catching up after a slow handshake.
MAX_AUDIO_LEAD_SECONDS = 4.0

# Keep 10 seconds of local audio for context and diagnostics.  Only the most
# recent 1.5 seconds are uploaded when speech is confirmed.
ROLLING_BUFFER_SECONDS = 10.0
ROLLING_BUFFER_CHUNKS = int(ROLLING_BUFFER_SECONDS * SAMPLE_RATE / BLOCK_SAMPLES)

# Reuse a pre-connected TCP socket for the next Muse upgrade.  TLS and the
# WebSocket handshake still happen at speech onset.
PREWARM_SECONDS = float(os.environ.get("ZOE_MUSE_PREWARM_SECONDS", "10"))
PREWARM_ENABLED = os.environ.get("ZOE_MUSE_PREWARM", "1").strip().lower() not in {
    "0",
    "false",
    "no",
    "off",
}

# A turn queue can grow while a session is connecting or briefly stalled.  Cap it
# at 30 seconds and drop the oldest audio so the stream stays near real time.
MAX_TURN_BUFFERED_CHUNKS = 600

# The Bible book names bias Muse toward scripture vocabulary.  Numbered books
# also contribute their bare name (``1 Corinthians`` -> ``Corinthians``) because
# preachers often drop the ordinal and the biasing benefit is per word.
def _base_book_name(name: str) -> str:
    return re.sub(r"^\d+\s+", "", name)


KEYWORDS = list(
    dict.fromkeys(
        list(CANONICAL_BOOKS) + [_base_book_name(book) for book in CANONICAL_BOOKS]
    )
)

_AUTH_HINTS = (
    "api key",
    "api_key",
    "unauthor",
    "authentication",
    "invalid token",
    "access token",
    "permission",
    "credential",
)


class MuseStreamError(RuntimeError):
    """A user-facing Muse streaming failure (bad key, rejected session)."""


class _TcpPrewarm:
    """A pre-connected TCP socket for the next Muse WebSocket upgrade."""

    def __init__(self, url: str, enabled: bool = True) -> None:
        parsed = urlparse(url)
        self.host = parsed.hostname or ""
        self.port = parsed.port or (443 if parsed.scheme == "wss" else 80)
        self.enabled = bool(enabled and parsed.scheme == "wss" and self.host)
        self._socket: Optional[socket.socket] = None
        self._created = 0.0
        self._lock = asyncio.Lock()

    async def ensure(self) -> None:
        if not self.enabled:
            return
        async with self._lock:
            if self._socket is not None:
                if time.monotonic() - self._created < PREWARM_SECONDS:
                    return
                self.close()
            loop = asyncio.get_running_loop()
            try:
                infos = await loop.getaddrinfo(
                    self.host, self.port, type=socket.SOCK_STREAM
                )
            except OSError:
                return
            if not infos:
                return
            for family, sock_type, proto, _canon, address in infos[:4]:
                sock = socket.socket(family, sock_type, proto)
                sock.setblocking(False)
                try:
                    await loop.sock_connect(sock, address)
                except asyncio.CancelledError:
                    sock.close()
                    raise
                except OSError:
                    sock.close()
                    continue
                self._socket = sock
                self._created = time.monotonic()
                return

    def take(self) -> Optional[socket.socket]:
        if not self.enabled or self._socket is None:
            return None
        if time.monotonic() - self._created >= PREWARM_SECONDS:
            self.close()
            return None
        sock, self._socket = self._socket, None
        self._created = 0.0
        return sock

    def close(self) -> None:
        sock, self._socket = self._socket, None
        self._created = 0.0
        if sock is not None:
            with contextlib.suppress(OSError):
                sock.close()


class _Turn:
    """One VAD-delimited speech turn and its not-yet-sent audio."""

    def __init__(self, number: int) -> None:
        self.number = number
        self.queue: "asyncio.Queue[Optional[bytes]]" = asyncio.Queue()
        self.ended = False
        self.started_at = time.monotonic()
        self.sent_chunks = 0

    def put(self, chunk: Optional[bytes]) -> None:
        if chunk is None:
            self.queue.put_nowait(None)
            return
        if self.queue.qsize() >= MAX_TURN_BUFFERED_CHUNKS:
            # Keep up with real time rather than building an unbounded backlog.
            with contextlib.suppress(asyncio.QueueEmpty):
                self.queue.get_nowait()
        self.queue.put_nowait(bytes(chunk))

    def end(self) -> None:
        if self.ended:
            return
        self.ended = True
        self.put(None)


def _close_info(exc: ConnectionClosed) -> Tuple[Optional[int], str]:
    frame = exc.rcvd if exc.rcvd is not None else exc.sent
    if frame is None:
        return None, ""
    return int(frame.code), str(frame.reason or "")


def _classify_close(code: Optional[int], reason: str) -> Tuple[str, str]:
    """Map a close code to ``("stopped"|"ended"|"rotate"|"retry", detail)``."""
    detail = (reason or "").strip()
    lowered = detail.lower()

    if code == 1000:
        return "ended", detail
    if code == 1011 and (
        "max session duration" in lowered or "session duration" in lowered
    ):
        return "rotate", detail or "Max session duration reached"
    if code == 1013:
        return "retry", "Muse is rate limiting live transcription"
    if code == 1008:
        suffix = f": {detail}" if detail else ""
        raise MuseStreamError(
            "Muse rejected the live session%s. Check the API key in Settings "
            "and try again." % suffix
        )
    return "retry", detail or f"connection closed ({code})"


def _friendly_error_message(message: str) -> str:
    lowered = message.lower()
    if any(hint in lowered for hint in _AUTH_HINTS):
        return "Muse rejected the API key. Add a valid key in Settings."
    if "rate limit" in lowered or "quota" in lowered or "too many" in lowered:
        return "Muse is rate limiting live transcription. Wait a moment and try again."
    if "session duration" in lowered:
        return "Muse ended the live session at its 60 minute limit."
    return f"Muse reported an error: {message}"


class MuseListener:
    """Stream the microphone to Muse and report partial/settled transcripts."""

    def __init__(
        self,
        on_partial: Callable[[str], None],
        on_final: Callable[[str], None],
        on_state: Callable[[bool], None],
        on_error: Callable[[str], None],
        on_status: Optional[Callable[[str], None]] = None,
        device: Optional[int] = None,
        quiet: bool = False,
        vad: Optional[object] = None,
    ) -> None:
        self.on_partial = on_partial
        self.on_final = on_final
        self.on_state = on_state
        self.on_error = on_error
        self.on_status = on_status
        self.device = device
        self.quiet = quiet
        self._vad_override = vad
        self._gate: Optional[SpeechGate] = None
        self._turns: Optional["asyncio.Queue[_Turn]"] = None
        self._current_turn: Optional["_Turn"] = None
        self._turn_number = 0
        self._rolling_audio: Optional[Deque[bytes]] = None
        self._prewarm: Optional[_TcpPrewarm] = None

        self._api_key = (
            os.environ.get("META_MODEL_API_KEY")
            or os.environ.get("MODEL_API_KEY")
            or ""
        ).strip()
        self._lock = threading.Lock()
        self._stream: Optional[sd.RawInputStream] = None
        self._thread: Optional[threading.Thread] = None
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._audio_queue: Optional["asyncio.Queue[bytes]"] = None
        self._stop_event: Optional[asyncio.Event] = None
        self._rotate_event: Optional[asyncio.Event] = None
        self._active = False
        self._shutdown = False
        self._connected_once = False
        self._session_started = 0.0

    # -- API key -----------------------------------------------------------

    def set_api_key(self, api_key: str) -> None:
        key = (api_key or "").strip()
        with self._lock:
            self._api_key = key
            LOGGER.info("Muse API key %s", "configured" if key else "cleared")

    @property
    def api_key(self) -> str:
        with self._lock:
            return self._api_key

    @property
    def recording(self) -> bool:
        with self._lock:
            return self._active

    # -- microphone --------------------------------------------------------

    def _audio_callback(self, indata, frames, time_info, status) -> None:  # noqa: ANN001
        if status:
            LOGGER.warning("Muse audio input status: %s", status)
        loop = self._loop
        if loop is None or not self._active:
            return
        try:
            loop.call_soon_threadsafe(self._offer_audio, bytes(indata))
        except RuntimeError:
            # The session loop already closed; the recording is over.
            pass

    def _offer_audio(self, data: bytes) -> None:
        queue = self._audio_queue
        if queue is None or not data:
            return
        if queue.qsize() >= MAX_BUFFERED_CHUNKS:
            # Stay real time: drop the oldest audio instead of building backlog.
            with contextlib.suppress(asyncio.QueueEmpty):
                queue.get_nowait()
        with contextlib.suppress(asyncio.QueueFull):
            queue.put_nowait(data)

    # -- lifecycle ---------------------------------------------------------

    def start(self) -> None:
        with self._lock:
            previous = self._thread
        if previous is not None and previous.is_alive():
            # A stopped stream may still be flushing its last turn to Muse.
            previous.join(timeout=5.0)
            if previous.is_alive():
                self.on_state(False)
                self.on_error(
                    "Muse is still finishing the previous session. "
                    "Try Record again in a moment."
                )
                return

        with self._lock:
            if self._shutdown or self._active:
                return
            if not self._api_key:
                self._active = False
                self.on_state(False)
                self.on_error(
                    "Muse requires an API key. Please add it in Settings."
                )
                return
            try:
                stream = sd.RawInputStream(
                    samplerate=SAMPLE_RATE,
                    channels=CHANNELS,
                    dtype="int16",
                    blocksize=BLOCK_SAMPLES,
                    device=self.device,
                    callback=self._audio_callback,
                )
                stream.start()
            except Exception as exc:
                LOGGER.exception("Could not open the microphone")
                self.on_state(False)
                self.on_error(f"Could not start the microphone: {exc}")
                return

            self._stream = stream
            self._active = True
            self._connected_once = False
            self._thread = threading.Thread(
                target=self._thread_main, name="zoe-muse-stream", daemon=True
            )
            self._thread.start()

        LOGGER.info("Muse live stream started")
        self.on_state(True)

    def stop(self) -> None:
        with self._lock:
            if not self._active:
                return
            self._active = False
            stream, self._stream = self._stream, None
            loop = self._loop
            stop_event = self._stop_event

        if stream is not None:
            try:
                stream.stop()
                stream.close()
            except Exception:
                LOGGER.debug("Could not close the microphone cleanly", exc_info=True)

        if loop is not None and stop_event is not None:
            with contextlib.suppress(RuntimeError):
                loop.call_soon_threadsafe(stop_event.set)

        LOGGER.info("Muse live stream stopping")
        self.on_state(False)

    def shutdown(self) -> None:
        with self._lock:
            self._shutdown = True
        self.stop()
        with self._lock:
            thread = self._thread
        if thread is not None and thread is not threading.current_thread():
            thread.join(timeout=20.0)

    # -- worker thread -----------------------------------------------------

    def _thread_main(self) -> None:
        try:
            asyncio.run(self._run_session())
        except Exception:
            LOGGER.exception("Muse streaming crashed")
            self._safe_error("Muse live transcription stopped unexpectedly.")
        finally:
            with self._lock:
                self._active = False
                self._loop = None
                self._audio_queue = None
            self.on_state(False)
            self._safe_partial("")

    async def _run_session(self) -> None:
        self._loop = asyncio.get_running_loop()
        self._audio_queue = asyncio.Queue(maxsize=MAX_BUFFERED_CHUNKS)
        self._stop_event = asyncio.Event()
        self._rotate_event = asyncio.Event()
        self._turns = asyncio.Queue()
        self._current_turn = None
        self._turn_number = 0
        self._rolling_audio = deque(maxlen=ROLLING_BUFFER_CHUNKS)
        self._prewarm = _TcpPrewarm(DEFAULT_WS_URL, PREWARM_ENABLED)

        vad = self._vad_override or LocalVad()
        self._gate = SpeechGate(vad)
        if not self._active:
            self._stop_event.set()

        pump = asyncio.create_task(self._audio_pump())
        prewarm_task = asyncio.create_task(self._prewarm_loop())
        try:
            while True:
                turn: Optional[_Turn] = None
                if self._turns is not None and not self._turns.empty():
                    turn = self._turns.get_nowait()
                else:
                    try:
                        turn = await asyncio.wait_for(
                            self._turns.get(), timeout=0.2
                        )
                    except asyncio.TimeoutError:
                        turn = None

                if turn is None:
                    if not self._active and self._current_turn is None:
                        break
                    continue

                await self._run_turn(turn)
                if (
                    not self._active
                    and self._current_turn is None
                    and (self._turns is None or self._turns.empty())
                ):
                    break
        finally:
            pump.cancel()
            prewarm_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await pump
            with contextlib.suppress(asyncio.CancelledError):
                await prewarm_task
            if self._prewarm is not None:
                self._prewarm.close()
            if self._gate is not None:
                LOGGER.info("Local VAD summary: %s", self._gate.summary())
            self._safe_status("")

    async def _audio_pump(self) -> None:
        """Run the VAD on every microphone chunk and emit speech turns."""

        queue = self._audio_queue
        if queue is None:
            return

        while self._active:
            try:
                chunk = await asyncio.wait_for(queue.get(), timeout=0.1)
            except asyncio.TimeoutError:
                continue
            if chunk is None:
                break

            if self._rolling_audio is not None:
                self._rolling_audio.append(chunk)

            result: GateResult = self._gate.feed(chunk)  # type: ignore[union-attr]
            if result.start:
                self._turn_number += 1
                turn = _Turn(self._turn_number)
                self._current_turn = turn
                if self._turns is not None:
                    self._turns.put_nowait(turn)
                LOGGER.info(
                    "VAD gate open after %.0f ms confirmation (p=%.2f); "
                    "streaming turn %d with %.1f s local history",
                    self._gate.confirm_ms if self._gate is not None else 0.0,
                    result.probability,
                    turn.number,
                    (
                        len(self._rolling_audio)
                        * BLOCK_SAMPLES
                        / float(SAMPLE_RATE)
                        if self._rolling_audio is not None
                        else 0.0
                    ),
                )

            turn = self._current_turn
            if turn is not None:
                for item in result.chunks:
                    turn.put(item)

            if result.end and turn is not None:
                turn.end()
                self._current_turn = None
                LOGGER.info(
                    "VAD gate closed after %.0f ms silence; turn %d buffered %.1f s",
                    result.chunk_ms,
                    turn.number,
                    (
                        time.monotonic() - turn.started_at
                    ),
                )

        # Stop: flush the in-flight turn instead of abandoning it.
        turn = self._current_turn
        if turn is not None:
            turn.end()
            self._current_turn = None

    async def _prewarm_loop(self) -> None:
        """Keep a raw TCP socket ready while waiting for the next turn."""

        if self._prewarm is None or not self._prewarm.enabled:
            return
        while self._active:
            idle = (
                self._current_turn is None
                and (self._turns is None or self._turns.empty())
            )
            if idle:
                try:
                    await self._prewarm.ensure()
                except Exception:  # pragma: no cover - network dependent
                    LOGGER.debug("Muse pre-warm failed", exc_info=True)
            await asyncio.sleep(1.0)

    def _fatal(self, message: str) -> None:
        """Report a terminal Muse failure and release the microphone."""

        self._safe_error(message)
        self.stop()

    async def _run_turn(self, turn: _Turn) -> None:
        """Stream one speech turn, reconnecting if Muse drops the session."""

        attempt = 0
        while True:
            if not self._active and turn.ended and turn.queue.empty():
                return

            outcome = "retry"
            detail = ""
            try:
                outcome, detail = await self._run_connection(turn)
            except MuseStreamError as exc:
                LOGGER.warning("Muse session failed: %s", exc)
                self._fatal(str(exc))
                return
            except asyncio.CancelledError:
                raise
            except ConnectionClosed as exc:
                try:
                    outcome, detail = _classify_close(*_close_info(exc))
                except MuseStreamError as classified:
                    LOGGER.warning("Muse session rejected: %s", classified)
                    self._fatal(str(classified))
                    return
            except InvalidStatus as exc:
                status = exc.response.status_code
                LOGGER.warning("Muse WebSocket upgrade failed: HTTP %s", status)
                if status in (401, 403):
                    self._fatal(
                        "Muse rejected the API key. Add a valid key in Settings."
                    )
                    return
                outcome, detail = "retry", f"HTTP {status}"
            except InvalidHandshake as exc:
                LOGGER.warning("Muse handshake failed: %s", exc)
                self._fatal(
                    "Could not open the Muse live session. Check your internet "
                    "connection and try again."
                )
                return
            except (OSError, asyncio.TimeoutError) as exc:
                outcome, detail = "retry", str(exc) or exc.__class__.__name__
            except Exception as exc:  # pragma: no cover - defensive
                LOGGER.exception("Muse connection crashed")
                outcome, detail = "retry", str(exc) or exc.__class__.__name__

            if outcome == "stopped":
                return
            if turn.ended and outcome in {"ended", "rotate"}:
                LOGGER.info(
                    "Muse settled turn %d (%.1f s audio)",
                    turn.number,
                    time.monotonic() - turn.started_at,
                )
                self._safe_partial("")
                return
            if not self._active and turn.ended and turn.queue.empty():
                return

            if outcome == "rotate":
                attempt = 0
                delay = 0.1
                status = "Muse session limit reached. Continuing in a new session…"
            else:
                attempt += 1
                if attempt > MAX_RECONNECT_ATTEMPTS:
                    LOGGER.warning(
                        "Giving up after %d Muse reconnect attempts: %s",
                        attempt - 1,
                        detail,
                    )
                    self._safe_error(
                        "Muse closed the live connection and could not be "
                        "reached again%s. Stop and press Record to retry."
                        % (f" ({detail})" if detail else "")
                    )
                    return
                delay = min(
                    RECONNECT_MAX_DELAY_SECONDS,
                    RECONNECT_BASE_DELAY_SECONDS * (2 ** (attempt - 1)),
                )
                status = "Muse connection lost. Reconnecting…"

            LOGGER.info(
                "Muse reconnect (%s): %s in %.1fs", outcome, detail or "closed", delay
            )
            self._safe_partial("")
            self._safe_status(status)
            await self._sleep(delay)
            if not self._active and turn.ended and turn.queue.empty():
                return

    async def _sleep(self, seconds: float) -> None:
        stop_event = self._stop_event
        if stop_event is None:
            await asyncio.sleep(seconds)
            return
        with contextlib.suppress(asyncio.TimeoutError):
            await asyncio.wait_for(stop_event.wait(), timeout=seconds)

    # -- one WebSocket session --------------------------------------------

    def _handshake(self) -> dict:
        payload = {
            "authorization": {"accessToken": f"Bearer {self.api_key}"},
            "audioEncoding": AUDIO_ENCODING,
            "model": MODEL,
            "mode": MODE,
            "partialMode": PARTIAL_MODE,
            "keywords": KEYWORDS,
        }
        if LANGUAGE:
            payload["languageBias"] = [LANGUAGE]
        return payload

    async def _run_connection(self, turn: _Turn) -> Tuple[str, str]:
        if self._rotate_event is not None:
            self._rotate_event.clear()
        session_id = f"zoe-{uuid.uuid4()}"
        separator = "&" if "?" in DEFAULT_WS_URL else "?"
        url = f"{DEFAULT_WS_URL}{separator}sessionId={session_id}"
        LOGGER.info("Connecting to Muse realtime (%s mode)", MODE)

        prewarmed = self._prewarm.take() if self._prewarm is not None else None
        connect_kwargs = {}
        if prewarmed is not None:
            # Reuse the TCP connection opened during silence; websockets still
            # performs TLS and the HTTP upgrade here, at speech onset.
            connect_kwargs["sock"] = prewarmed

        async with connect(
            url,
            open_timeout=CONNECT_TIMEOUT_SECONDS,
            close_timeout=5,
            max_size=8 * 1024 * 1024,
            ping_interval=20,
            ping_timeout=20,
            **connect_kwargs,
        ) as websocket:
            await websocket.send(json.dumps(self._handshake()))
            try:
                raw_ack = await asyncio.wait_for(
                    websocket.recv(), timeout=CONNECT_TIMEOUT_SECONDS
                )
            except asyncio.TimeoutError as exc:
                raise MuseStreamError(
                    "Muse did not acknowledge the live session. Check your "
                    "internet connection and try again."
                ) from exc

            acknowledgement = {}
            if isinstance(raw_ack, str):
                try:
                    acknowledgement = json.loads(raw_ack)
                except ValueError:
                    acknowledgement = {}
            if not isinstance(acknowledgement, dict) or not acknowledgement.get(
                "sessionId"
            ):
                message = ""
                if isinstance(acknowledgement, dict):
                    message = str(acknowledgement.get("message") or "").strip()
                raise MuseStreamError(
                    "Muse rejected the live session%s."
                    % (f": {message}" if message else "")
                )

            self._connected_once = True
            self._session_started = time.monotonic()
            LOGGER.info(
                "Muse realtime session ready: %s", acknowledgement.get("sessionId")
            )
            self._safe_status("")

            receiver = asyncio.create_task(self._receive(websocket))
            try:
                return await self._send(websocket, receiver, turn)
            finally:
                if not receiver.done():
                    receiver.cancel()
                with contextlib.suppress(Exception):
                    await receiver

    async def _send(
        self,
        websocket,
        receiver: "asyncio.Task[Tuple[str, str]]",
        turn: _Turn,
    ) -> Tuple[str, str]:
        rotate_event = self._rotate_event
        rotating = False
        send_started = time.monotonic()
        sent_audio_ms = 0.0

        while True:
            if receiver.done():
                return self._receiver_outcome(receiver)
            if rotate_event is not None and rotate_event.is_set():
                rotating = True
                break
            if turn.ended and turn.queue.empty():
                break
            try:
                chunk = await asyncio.wait_for(turn.queue.get(), timeout=0.25)
            except asyncio.TimeoutError:
                if not self._active and turn.ended and turn.queue.empty():
                    break
                continue
            if chunk is None:
                continue
            if not isinstance(chunk, (bytes, bytearray)):
                continue

            chunk_ms = len(chunk) / float(BYTES_PER_SECOND) * 1000.0
            ahead = (sent_audio_ms + chunk_ms) / 1000.0 - (
                time.monotonic() - send_started
            )
            if ahead > MAX_AUDIO_LEAD_SECONDS:
                await asyncio.sleep(ahead - MAX_AUDIO_LEAD_SECONDS)

            try:
                await websocket.send(bytes(chunk))
                turn.sent_chunks += 1
                sent_audio_ms += chunk_ms
            except ConnectionClosed:
                # The server closed while we were sending. Let the receiver
                # deliver the final events and the close reason.
                if not receiver.done():
                    with contextlib.suppress(Exception):
                        await asyncio.wait_for(
                            asyncio.shield(receiver),
                            timeout=STREAM_FLUSH_TIMEOUT_SECONDS,
                        )
                return self._receiver_outcome(receiver)

        with contextlib.suppress(ConnectionClosed):
            await websocket.send(json.dumps({"type": "endStream"}))

        if receiver.done():
            return self._receiver_outcome(receiver)

        try:
            await asyncio.wait_for(
                asyncio.shield(receiver), timeout=STREAM_FLUSH_TIMEOUT_SECONDS
            )
        except asyncio.TimeoutError:
            receiver.cancel()
            with contextlib.suppress(Exception):
                await receiver
            return "ended", "timed out waiting for Muse"

        outcome = self._receiver_outcome(receiver)
        if rotating and outcome[0] == "ended":
            # A proactive rotation ends the old session with a normal close;
            # treat it as a session-limit rollover, not a lost connection.
            return "rotate", "Muse session limit reached"
        return outcome

    def _receiver_outcome(self, receiver: "asyncio.Task[Tuple[str, str]]") -> Tuple[str, str]:
        if receiver.cancelled():
            return "retry", "session cancelled"
        exception = receiver.exception()
        if exception is not None:
            if isinstance(exception, MuseStreamError):
                raise exception
            if isinstance(exception, ConnectionClosed):
                return _classify_close(*_close_info(exception))
            raise exception
        return receiver.result()

    async def _receive(self, websocket) -> Tuple[str, str]:
        try:
            async for raw in websocket:
                if isinstance(raw, (bytes, bytearray)):
                    continue
                try:
                    event = json.loads(raw)
                except (TypeError, ValueError):
                    continue
                if not isinstance(event, dict):
                    continue
                self._handle_event(event)
        except ConnectionClosed as exc:
            return _classify_close(*_close_info(exc))
        return "ended", ""

    # -- server events -----------------------------------------------------

    def _handle_event(self, event: dict) -> None:
        kind = event.get("type")

        if kind == "transcript":
            text = str(event.get("transcript") or "")
            final = bool(event.get("final"))
            if text.strip():
                # CUMULATIVE: each event replaces the interim text.
                self._safe_partial(text)
                if final and MODE == "PUSH_TO_TALK":
                    self._safe_final(text)
                    self._safe_partial("")
            return

        if kind == "speechStart":
            # A new turn starts; drop the previous turn's interim text.
            self._safe_partial("")
            return

        if kind == "speechComplete":
            text = str(event.get("transcript") or "")
            self._safe_partial("")
            if text.strip():
                self._safe_final(text)
            self._maybe_rotate()
            return

        if kind == "error":
            message = str(event.get("message") or "Muse reported an error.")
            if "max session duration" in message.lower():
                self._request_rotate()
                return
            raise MuseStreamError(_friendly_error_message(message))

        # speechEnd, speaker, audioProgress and unknown events are ignored.
        if kind == "speechEnd":
            return

    def _maybe_rotate(self) -> None:
        if time.monotonic() - self._session_started >= MAX_SESSION_SECONDS:
            self._request_rotate()

    def _request_rotate(self) -> None:
        rotate_event = self._rotate_event
        if rotate_event is not None:
            rotate_event.set()

    # -- callback guards ---------------------------------------------------

    def _safe_partial(self, text: str) -> None:
        try:
            self.on_partial(text)
        except Exception:  # pragma: no cover - defensive
            LOGGER.exception("Partial transcript callback failed")

    def _safe_final(self, text: str) -> None:
        try:
            self.on_final(text)
        except Exception:  # pragma: no cover - defensive
            LOGGER.exception("Settled transcript callback failed")

    def _safe_error(self, message: str) -> None:
        try:
            self.on_error(message)
        except Exception:  # pragma: no cover - defensive
            LOGGER.exception("Error callback failed")

    def _safe_status(self, message: str) -> None:
        if self.on_status is None:
            return
        try:
            self.on_status(message)
        except Exception:  # pragma: no cover - defensive
            LOGGER.exception("Status callback failed")
