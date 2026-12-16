"""Soniox real-time speech-to-text WebSocket client.

The engine streams 16 kHz mono signed-16-bit PCM microphone audio to Soniox
(``stt-rt-v6``) while the operator has Record engaged.  The credential travels
as a bearer token in the WebSocket upgrade request, so the desktop app never
needs the provider key: it sends a short-lived HMAC session token to our Vercel
relay (``/api/soniox-proxy``), which swaps in ``SONIOX_API_KEY`` in the
``Authorization`` header.

Protocol (https://soniox.com/docs/api-reference/stt/websocket-api):

* The first client frame is a JSON text message configuring the session
  (``stt-rt-v6``, PCM16 little-endian at 16 kHz mono, English hint, endpoint
  detection on).
* Audio is sent as binary WebSocket frames of raw PCM bytes.
* The server replies with JSON text messages.  Each carries the *new* final
  tokens (``is_final: true``) plus the complete current set of provisional
  tokens (``is_final: false``), which replaces the previous provisional set.
  With endpoint detection on, the end of a finalized segment is marked by a
  final ``<end>`` token.
* An empty text frame ends the stream; the server finalizes everything, sends
  a response with ``finished: true`` and closes.

This module turns token responses into cumulative partial text and settled
turns for the engine, which owns the deterministic scripture parser and the
local Bible.

The relay function is capped at 300 seconds, so a session is rotated at an
endpoint boundary well before that and any unexpected close reconnects with
backoff.  A long service therefore keeps transcribing without operator
intervention.

Only the speech-to-text hop leaves the machine.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import ssl
import threading
import time
from typing import Callable, Dict, List, Optional, Tuple

import sounddevice as sd
from websockets.asyncio.client import connect
from websockets.exceptions import (
    ConnectionClosed,
    InvalidHandshake,
    InvalidStatus,
)

LOGGER = logging.getLogger("zoe.soniox")

MODEL = "stt-rt-v6"
DEFAULT_WS_URL = (
    os.environ.get(
        "ZOE_ASR_WS_URL", "wss://stt-rt.soniox.com/transcribe-websocket"
    ).strip()
    or "wss://stt-rt.soniox.com/transcribe-websocket"
)
_LANGUAGE_HINTS = [
    part.strip()
    for part in os.environ.get("ZOE_ASR_LANGUAGE", "en").split(",")
    if part.strip()
]
LANGUAGE_HINTS = _LANGUAGE_HINTS or ["en"]

SAMPLE_RATE = 16000
CHANNELS = 1
SAMPLE_WIDTH = 2  # 16-bit PCM
BLOCK_SAMPLES = 1600  # 100 ms frames

# The Vercel relay function is capped at 300 seconds. Rotate at an endpoint
# shortly before that so a long service never loses a sentence mid-flight.
MAX_SESSION_SECONDS = float(os.environ.get("ZOE_ASR_SESSION_SECONDS", "280"))

CONNECT_TIMEOUT_SECONDS = 15
STREAM_FLUSH_TIMEOUT_SECONDS = 15
RECONNECT_BASE_DELAY_SECONDS = 0.5
RECONNECT_MAX_DELAY_SECONDS = 8.0
MAX_RECONNECT_ATTEMPTS = 4

# Soniox drops a stream that receives no message for 20 s. With the microphone
# streaming that never happens, but ping while idle between frames just in case.
PING_INTERVAL_SECONDS = 5.0

# Keep at most ~3 seconds of audio buffered; a slow or reconnecting link must not
# accumulate a backlog the provider would reject as below-real-time ingress.
MAX_BUFFERED_CHUNKS = 30

_TOKEN_END = "<end>"
_TOKEN_FIN = "<fin>"


def _tls_context() -> ssl.SSLContext:
    """Build the TLS context used for the Soniox WebSocket.

    A PyInstaller bundle owns its own OpenSSL build, so the compiled-in
    ``OPENSSLDIR`` may point at a path that only existed on the build machine.
    Loading the CA bundle that ships inside the executable keeps certificate
    verification working on a clean install.
    """

    try:
        import certifi  # type: ignore[import-not-found]

        cafile = certifi.where()
        if cafile and os.path.isfile(cafile):
            LOGGER.debug("Using bundled CA bundle at %s", cafile)
            return ssl.create_default_context(cafile=cafile)
    except Exception:  # pragma: no cover - certifi is bundled at build time
        LOGGER.debug("certifi CA bundle unavailable", exc_info=True)

    # Fall back to the interpreter's default trust store. Never disable
    # verification: a failed handshake must be reported, not bypassed.
    return ssl.create_default_context()


class SonioxStreamError(RuntimeError):
    """A user-facing Soniox streaming failure (bad key, rejected session)."""


class _TransientError(RuntimeError):
    """A provider failure that should reconnect rather than stop recording."""


def _close_info(exc: ConnectionClosed) -> Tuple[Optional[int], str]:
    frame = exc.rcvd if exc.rcvd is not None else exc.sent
    if frame is None:
        return None, ""
    return int(frame.code), str(frame.reason or "")


def _classify_close(code: Optional[int], reason: str) -> Tuple[str, str]:
    """Map a close code to ``("ended"|"rotate"|"retry", detail)``."""
    detail = (reason or "").strip()
    lowered = detail.lower()

    if code == 1000:
        return "ended", detail
    if code == 1001:
        return "retry", detail or "Soniox closed the idle connection"
    if code == 1013:
        return "retry", "Soniox is rate limiting live transcription"
    if code == 1008:
        suffix = f": {detail}" if detail else ""
        raise SonioxStreamError(
            "Soniox rejected the live session%s. The transcription service could "
            "not authenticate; try again shortly." % suffix
        )
    return "retry", detail or f"connection closed ({code})"


def _friendly_error_message(
    code: Optional[int], error_type: str, message: str
) -> str:
    lowered = f"{error_type or ''} {message or ''}".strip().lower()

    if code == 401 or "unauthenticated" in lowered or "api key" in lowered:
        return "Soniox rejected the transcription credential. Try again shortly."
    if code == 402 or "balance" in lowered or "budget" in lowered:
        return (
            "Live transcription is unavailable: the Soniox account has reached "
            "its usage limit."
        )
    if code == 403 or "permission" in lowered:
        return (
            "Soniox does not allow live transcription for this key. Check the "
            "key's permissions in the Soniox console."
        )
    if code == 429 or "limit_exceeded" in lowered or "concurrent" in lowered:
        return "Soniox is rate limiting live transcription. Wait a moment and try again."
    if code == 413 or "max_duration" in lowered:
        return "Soniox ended the live session at its limit."
    if (
        code == 400
        or "model" in lowered
        or "start request" in lowered
        or "invalid" in lowered
        or "malformed" in lowered
    ):
        detail = message or error_type or "invalid request"
        return f"Soniox rejected the live session: {detail}"
    return f"Soniox reported an error: {message or error_type or 'unknown error'}"


class SonioxListener:
    """Stream the microphone to Soniox and report partial/settled transcripts."""

    def __init__(
        self,
        on_partial: Callable[[str], None],
        on_final: Callable[[str], None],
        on_state: Callable[[bool], None],
        on_error: Callable[[str], None],
        on_status: Optional[Callable[[str], None]] = None,
        device: Optional[int] = None,
        quiet: bool = False,
    ) -> None:
        self.on_partial = on_partial
        self.on_final = on_final
        self.on_state = on_state
        self.on_error = on_error
        self.on_status = on_status
        self.device = device
        self.quiet = quiet

        # The packaged app passes a short-lived HMAC token; the relay swaps it
        # for the provider key.  Direct key mode is for local development only.
        self._session_token = (
            os.environ.get("ASR_SESSION_TOKEN")
            or os.environ.get("SONIOX_SESSION_TOKEN")
            or ""
        ).strip()
        self._api_key = (
            os.environ.get("SONIOX_API_KEY") or ""
        ).strip()
        self._lock = threading.Lock()
        self._stream: Optional[sd.RawInputStream] = None
        self._closing_stream: Optional[sd.RawInputStream] = None
        self._thread: Optional[threading.Thread] = None
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._audio_queue: Optional["asyncio.Queue[bytes]"] = None
        self._stop_event: Optional[asyncio.Event] = None
        self._rotate_event: Optional[asyncio.Event] = None
        self._active = False
        self._shutdown = False
        self._connected_once = False
        self._session_started = 0.0
        self._last_ping = 0.0
        self._ping_id = 0
        # Current segment state: final tokens accumulate until an <end> / finish,
        # provisional tokens are replaced on every response.
        self._segment_final = ""
        self._last_partial = ""

    # -- API key -----------------------------------------------------------

    def set_api_key(self, api_key: str) -> None:
        key = (api_key or "").strip()
        with self._lock:
            self._api_key = key
            LOGGER.info("Soniox API key %s", "configured" if key else "cleared")

    @property
    def api_key(self) -> str:
        with self._lock:
            return self._api_key or self._session_token

    @property
    def _credential(self) -> str:
        with self._lock:
            return self._api_key or self._session_token

    @property
    def recording(self) -> bool:
        with self._lock:
            return self._active

    # -- microphone --------------------------------------------------------

    def _audio_callback(self, indata, frames, time_info, status) -> None:  # noqa: ANN001
        if status:
            LOGGER.warning("Soniox audio input status: %s", status)
        if self._shutdown:
            return
        loop = self._loop
        if loop is None or not self._active:
            return
        try:
            loop.call_soon_threadsafe(self._offer_audio, bytes(indata))
        except RuntimeError:
            # The session loop already closed; the recording is over.
            pass

    def _close_stream(self) -> None:
        """Close the microphone from the streaming worker, never the callback.

        PortAudio may still be inside the Python callback when a Stop arrives.
        Closing the stream from the control thread in that window can crash the
        interpreter, so the stream is only stopped there and closed here once
        the worker has unwound.
        """

        with self._lock:
            stream = self._closing_stream
            self._closing_stream = None
        if stream is None:
            return
        try:
            stream.close()
        except Exception:
            LOGGER.debug("Could not close the microphone cleanly", exc_info=True)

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
        # A previous Stop may still be releasing its PortAudio handle.
        self._close_stream()
        with self._lock:
            previous = self._thread
        if previous is not None and previous.is_alive():
            # A stopped stream may still be flushing its last turn to Soniox.
            previous.join(timeout=5.0)
            if previous.is_alive():
                self.on_state(False)
                self.on_error(
                    "Soniox is still finishing the previous session. "
                    "Try Record again in a moment."
                )
                return

        with self._lock:
            if self._shutdown or self._active:
                return
            if not (self._api_key or self._session_token):
                self._active = False
                self.on_state(False)
                self.on_error(
                    "AI transcription is not configured. Reinstall the app or "
                    "contact support."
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
                target=self._thread_main, name="zoe-soniox-stream", daemon=True
            )
            self._thread.start()

        LOGGER.info("Soniox live stream started")
        self.on_state(True)

    def stop(self) -> None:
        with self._lock:
            if not self._active:
                return
            self._active = False
            stream, self._stream = self._stream, None
            if stream is not None and self._closing_stream is None:
                self._closing_stream = stream
            loop = self._loop
            stop_event = self._stop_event

        if stream is not None:
            try:
                # Pa_StopStream waits for the callback to return; close happens
                # on the worker thread after the session loop unwinds.
                stream.stop()
            except Exception:
                LOGGER.debug("Could not stop the microphone cleanly", exc_info=True)

        if loop is not None and stop_event is not None:
            with contextlib.suppress(RuntimeError):
                loop.call_soon_threadsafe(stop_event.set)

        LOGGER.info("Soniox live stream stopping")
        self.on_state(False)

    def shutdown(self) -> None:
        with self._lock:
            self._shutdown = True
        self.stop()
        with self._lock:
            thread = self._thread
        if thread is not None and thread is not threading.current_thread():
            thread.join(timeout=20.0)
        self._close_stream()

    # -- worker thread -----------------------------------------------------

    def _thread_main(self) -> None:
        try:
            asyncio.run(self._run_session())
        except Exception:
            LOGGER.exception("Soniox streaming crashed")
            self._safe_error("Live transcription stopped unexpectedly.")
        finally:
            with self._lock:
                self._active = False
                self._loop = None
                self._audio_queue = None
                if self._stream is not None and self._closing_stream is None:
                    self._closing_stream = self._stream
                self._stream = None
            self._close_stream()
            self.on_state(False)
            self._safe_partial("")

    def _fatal(self, message: str) -> None:
        """Report a terminal Soniox failure and release the microphone."""

        self._safe_error(message)
        self.stop()

    async def _run_session(self) -> None:
        self._loop = asyncio.get_running_loop()
        self._audio_queue = asyncio.Queue(maxsize=MAX_BUFFERED_CHUNKS)
        self._stop_event = asyncio.Event()
        self._rotate_event = asyncio.Event()
        if not self._active:
            self._stop_event.set()

        attempt = 0
        while True:
            if not self._active:
                return

            outcome = "retry"
            detail = ""
            try:
                outcome, detail = await self._run_connection()
            except SonioxStreamError as exc:
                LOGGER.warning("Soniox session failed: %s", exc)
                self._fatal(str(exc))
                return
            except _TransientError as exc:
                LOGGER.warning("Soniox session transient failure: %s", exc)
                outcome, detail = "retry", str(exc)
            except asyncio.CancelledError:
                raise
            except ConnectionClosed as exc:
                try:
                    outcome, detail = _classify_close(*_close_info(exc))
                except SonioxStreamError as classified:
                    LOGGER.warning("Soniox session rejected: %s", classified)
                    self._fatal(str(classified))
                    return
            except InvalidStatus as exc:
                status = exc.response.status_code
                LOGGER.warning("Soniox WebSocket upgrade failed: HTTP %s", status)
                if status in (401, 403):
                    self._fatal(
                        "Soniox rejected the transcription credential. Try again "
                        "shortly."
                    )
                    return
                if status == 429:
                    outcome, detail = "retry", "HTTP 429"
                else:
                    outcome, detail = "retry", f"HTTP {status}"
            except InvalidHandshake as exc:
                LOGGER.warning("Soniox handshake failed: %s", exc)
                self._fatal(
                    "Could not open the Soniox live session. Check your internet "
                    "connection and try again."
                )
                return
            except ssl.SSLCertVerificationError as exc:
                LOGGER.warning("Soniox TLS certificate verification failed: %s", exc)
                self._fatal(
                    "Could not verify the Soniox TLS certificate. Check the "
                    "Mac's date and time, or any network proxy, and try again."
                )
                return
            except ssl.SSLError as exc:
                LOGGER.warning("Soniox TLS handshake failed: %s", exc)
                outcome, detail = "retry", f"TLS: {exc}"
            except (OSError, asyncio.TimeoutError) as exc:
                outcome, detail = "retry", str(exc) or exc.__class__.__name__
            except Exception as exc:  # pragma: no cover - defensive
                LOGGER.exception("Soniox connection crashed")
                outcome, detail = "retry", str(exc) or exc.__class__.__name__

            if outcome == "stopped" or not self._active:
                return

            if outcome == "rotate":
                attempt = 0
                delay = 0.1
                status = "Continuing transcription in a new session…"
            else:
                attempt += 1
                if attempt > MAX_RECONNECT_ATTEMPTS:
                    LOGGER.warning(
                        "Giving up after %d Soniox reconnect attempts: %s",
                        attempt - 1,
                        detail,
                    )
                    self._safe_error(
                        "The live transcription connection closed and could "
                        "not be reached again%s. Stop and press Record to retry."
                        % (f" ({detail})" if detail else "")
                    )
                    return
                delay = min(
                    RECONNECT_MAX_DELAY_SECONDS,
                    RECONNECT_BASE_DELAY_SECONDS * (2 ** (attempt - 1)),
                )
                status = "Transcription connection lost. Reconnecting…"

            LOGGER.info(
                "Soniox reconnect (%s): %s in %.1fs", outcome, detail or "closed", delay
            )
            self._safe_partial("")
            self._safe_status(status)
            await self._sleep(delay)
            await self._drain_audio()
            if not self._active:
                return

    async def _sleep(self, seconds: float) -> None:
        stop_event = self._stop_event
        if stop_event is None:
            await asyncio.sleep(seconds)
            return
        with contextlib.suppress(asyncio.TimeoutError):
            await asyncio.wait_for(stop_event.wait(), timeout=seconds)

    async def _drain_audio(self) -> None:
        queue = self._audio_queue
        if queue is None:
            return
        while True:
            try:
                queue.get_nowait()
            except asyncio.QueueEmpty:
                return

    # -- one WebSocket session --------------------------------------------

    def _url(self) -> str:
        return DEFAULT_WS_URL

    def _headers(self) -> Dict[str, str]:
        # Through the relay this is the short-lived HMAC session token; the
        # relay replaces it with the provider key before contacting Soniox.
        return {
            "Authorization": f"Bearer {self._credential}",
        }

    def _session_config(self) -> dict:
        return {
            "model": MODEL,
            "audio_format": "pcm_s16le",
            "sample_rate": SAMPLE_RATE,
            "num_channels": CHANNELS,
            "language_hints": list(LANGUAGE_HINTS),
            "enable_endpoint_detection": True,
        }

    async def _run_connection(self) -> Tuple[str, str]:
        if self._rotate_event is not None:
            self._rotate_event.clear()
        self._segment_final = ""
        self._last_partial = ""
        url = self._url()
        LOGGER.info("Connecting to Soniox realtime")

        async with connect(
            url,
            ssl=_tls_context() if url.startswith("wss://") else None,
            additional_headers=self._headers(),
            open_timeout=CONNECT_TIMEOUT_SECONDS,
            close_timeout=5,
            max_size=8 * 1024 * 1024,
            ping_interval=20,
            ping_timeout=20,
        ) as websocket:
            receiver = asyncio.create_task(self._receive(websocket))
            # The start request must be the first message and a text frame.
            await websocket.send(json.dumps(self._session_config()))
            self._connected_once = True
            self._session_started = time.monotonic()
            self._last_ping = self._session_started
            LOGGER.info("Soniox realtime session ready")
            self._safe_status("")
            try:
                return await self._send(websocket, receiver)
            finally:
                if not receiver.done():
                    receiver.cancel()
                with contextlib.suppress(Exception):
                    await receiver

    async def _maybe_ping(self, websocket) -> None:
        now = time.monotonic()
        if now - self._last_ping < PING_INTERVAL_SECONDS:
            return
        self._last_ping = now
        self._ping_id += 1
        with contextlib.suppress(ConnectionClosed):
            await websocket.send(
                json.dumps({"type": "ping", "id": self._ping_id})
            )

    async def _send(
        self, websocket, receiver: "asyncio.Task[Tuple[str, str]]"
    ) -> Tuple[str, str]:
        queue = self._audio_queue
        stop_event = self._stop_event
        rotate_event = self._rotate_event
        stopping = stop_event is not None and stop_event.is_set()
        rotating = False

        while True:
            if receiver.done():
                return self._receiver_outcome(receiver)
            if rotate_event is not None and rotate_event.is_set():
                rotating = True
                break
            if not stopping and stop_event is not None and stop_event.is_set():
                stopping = True
            if stopping and (queue is None or queue.empty()):
                break
            try:
                chunk = await asyncio.wait_for(
                    queue.get() if queue is not None else asyncio.sleep(0.25),
                    timeout=0.25,
                )
            except asyncio.TimeoutError:
                await self._maybe_ping(websocket)
                continue
            if not isinstance(chunk, (bytes, bytearray)):
                continue
            try:
                # Raw PCM16 goes out as a binary WebSocket frame.
                await websocket.send(bytes(chunk))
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
            if receiver.done():
                return self._receiver_outcome(receiver)

        # An empty text frame ends the stream so Soniox finalizes the tail.
        with contextlib.suppress(ConnectionClosed):
            await websocket.send("")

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
            return "ended", "timed out waiting for Soniox"

        outcome = self._receiver_outcome(receiver)
        if rotating and outcome[0] == "ended":
            # A proactive rotation finishes the old session normally; treat it
            # as a rollover, not a lost connection.
            return "rotate", "session rotated"
        return outcome

    def _receiver_outcome(
        self, receiver: "asyncio.Task[Tuple[str, str]]"
    ) -> Tuple[str, str]:
        if receiver.cancelled():
            return "retry", "session cancelled"
        exception = receiver.exception()
        if exception is not None:
            if isinstance(exception, (SonioxStreamError, _TransientError)):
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
                if event.get("type") == "pong":
                    continue
                if (
                    event.get("error_code") is not None
                    or event.get("error_type")
                    or event.get("error_message")
                ):
                    self._raise_server_error(event)
                tokens = event.get("tokens")
                if isinstance(tokens, list):
                    self._consume_tokens(tokens)
                if event.get("finished"):
                    self._flush_segment()
                    return "ended", ""
        except ConnectionClosed as exc:
            return _classify_close(*_close_info(exc))
        return "ended", ""

    # -- server events -----------------------------------------------------

    def _consume_tokens(self, tokens: List[object]) -> bool:
        non_final_parts: List[str] = []
        ended_any = False
        for token in tokens:
            if not isinstance(token, dict):
                continue
            text = token.get("text")
            if not isinstance(text, str) or not text:
                continue
            if text == _TOKEN_FIN:
                continue
            if text == _TOKEN_END:
                # End of a finalized segment: flush everything accumulated so
                # far as one settled turn, then start the next segment.
                self._flush_segment()
                ended_any = True
                continue
            if token.get("is_final"):
                self._segment_final += text
            else:
                non_final_parts.append(text)

        # Final tokens are sent once and accumulate for the segment; provisional
        # tokens are the complete current tail and replace the previous set.
        partial = (self._segment_final + "".join(non_final_parts)).strip()
        self._emit_partial(partial)
        if ended_any:
            self._maybe_rotate()
        return ended_any

    def _emit_partial(self, text: str) -> None:
        if text == self._last_partial:
            return
        self._last_partial = text
        self._safe_partial(text)

    def _flush_segment(self) -> None:
        text = self._segment_final.strip()
        self._segment_final = ""
        self._emit_partial("")
        if text:
            self._safe_final(text)

    def _raise_server_error(self, event: dict) -> None:
        raw_code = event.get("error_code")
        try:
            code = int(raw_code) if raw_code is not None else None
        except (TypeError, ValueError):
            code = None
        error_type = str(event.get("error_type") or "")
        message = str(event.get("error_message") or error_type or "")
        friendly = _friendly_error_message(code, error_type, message)
        transient = (
            code in (408, 429, 500, 503)
            or error_type
            in {
                "request_timeout",
                "limit_exceeded",
                "max_concurrent_connections_reached",
                "service_unavailable",
                "internal_error",
            }
            or "rate limit" in message.lower()
        )
        if transient:
            raise _TransientError(friendly)
        raise SonioxStreamError(friendly)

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
