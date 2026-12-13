"""Qwen3-ASR-Flash-Realtime WebSocket client.

The engine streams 16 kHz mono signed-16-bit PCM microphone audio to Alibaba
Cloud's realtime ASR endpoint while the operator has Record engaged.  The
credential travels as a bearer token in the WebSocket upgrade request, so the
desktop app never needs the provider key: it sends a short-lived HMAC session
token to our Vercel relay, which swaps in ``QWEN_API_KEY``.

Audio is sent as Base64-encoded ``input_audio_buffer.append`` events.  The
server performs voice activity detection and reports partial text with
``conversation.item.input_audio_transcription.text`` (confirmed ``text`` plus a
draft ``stash``) and the settled turn with
``conversation.item.input_audio_transcription.completed``.  This module forwards
partials and settled turns to the engine, which owns the deterministic scripture
parser and the local Bible.

The relay function is capped at 300 seconds, so a session is rotated at a turn
boundary well before that and any unexpected close reconnects with backoff.  A
long service therefore keeps transcribing without operator intervention.

Only the speech-to-text hop leaves the machine.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import itertools
import json
import logging
import os
import re
import ssl
import threading
import time
import uuid
from typing import Callable, Dict, Optional, Tuple

import sounddevice as sd
from websockets.asyncio.client import connect
from websockets.exceptions import (
    ConnectionClosed,
    InvalidHandshake,
    InvalidStatus,
)

from scripture_parser import CANONICAL_BOOKS

LOGGER = logging.getLogger("zoe.qwen")

MODEL = "qwen3-asr-flash-realtime"
_WORKSPACE_ID = os.environ.get("QWEN_WORKSPACE_ID", "").strip()
_DEFAULT_WS_URL = (
    f"wss://{_WORKSPACE_ID}.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime"
    if _WORKSPACE_ID
    else "wss://dashscope.aliyuncs.com/api-ws/v1/realtime"
)
DEFAULT_WS_URL = os.environ.get("ZOE_ASR_WS_URL", _DEFAULT_WS_URL).strip()
LANGUAGE = os.environ.get("ZOE_ASR_LANGUAGE", "en").strip() or "en"

SAMPLE_RATE = 16000
CHANNELS = 1
SAMPLE_WIDTH = 2  # 16-bit PCM
BLOCK_SAMPLES = 1600  # 100 ms frames

# The Vercel relay function is capped at 300 seconds. Rotate at a completed
# turn shortly before that so a long service never loses a sentence mid-flight.
MAX_SESSION_SECONDS = float(os.environ.get("ZOE_ASR_SESSION_SECONDS", "280"))

CONNECT_TIMEOUT_SECONDS = 15
STREAM_FLUSH_TIMEOUT_SECONDS = 15
RECONNECT_BASE_DELAY_SECONDS = 0.5
RECONNECT_MAX_DELAY_SECONDS = 8.0
MAX_RECONNECT_ATTEMPTS = 4

# Keep at most ~3 seconds of audio buffered; a slow or reconnecting link must not
# accumulate a backlog the provider would reject as below-real-time ingress.
MAX_BUFFERED_CHUNKS = 30


def _tls_context() -> ssl.SSLContext:
    """Build the TLS context used for the Qwen WebSocket.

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

# Bible book names bias the recognizer toward scripture vocabulary.  Numbered
# books also contribute their bare name (``1 Corinthians`` -> ``Corinthians``)
# because preachers often drop the ordinal and the benefit is per word.
def _base_book_name(name: str) -> str:
    return re.sub(r"^\d+\s+", "", name)


KEYWORDS = list(
    dict.fromkeys(
        list(CANONICAL_BOOKS) + [_base_book_name(book) for book in CANONICAL_BOOKS]
    )
)

# Qwen accepts free-text context for contextual biasing.  Keep it short: the
# book names are the vocabulary that matters for scripture detection.
CORPUS_TEXT = (
    "Bible scripture references. Book names: " + ", ".join(KEYWORDS) + "."
)

_AUTH_HINTS = (
    "api key",
    "api-key",
    "api_key",
    "apikey",
    "unauthor",
    "authentication",
    "invalid token",
    "access token",
    "permission",
    "credential",
)


class QwenStreamError(RuntimeError):
    """A user-facing Qwen streaming failure (bad key, rejected session)."""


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
    if code == 1013:
        return "retry", "Qwen is rate limiting live transcription"
    if code == 1008:
        suffix = f": {detail}" if detail else ""
        raise QwenStreamError(
            "Qwen rejected the live session%s. The transcription service could "
            "not authenticate; try again shortly." % suffix
        )
    return "retry", detail or f"connection closed ({code})"


def _friendly_error_message(message: str) -> str:
    lowered = message.lower()
    if (
        "unpurchased" in lowered
        or "accessdenied" in lowered
        or "access to model denied" in lowered
    ):
        return (
            "Live transcription is not enabled for this Qwen account. Activate "
            "qwen3-asr-flash-realtime in Alibaba Cloud Model Studio, then try "
            "again."
        )
    if any(hint in lowered for hint in _AUTH_HINTS):
        return "Qwen rejected the transcription credential. Try again shortly."
    if "rate limit" in lowered or "quota" in lowered or "too many" in lowered:
        return "Qwen is rate limiting live transcription. Wait a moment and try again."
    if "session" in lowered and "limit" in lowered:
        return "Qwen ended the live session at its limit."
    return f"Qwen reported an error: {message}"


class QwenListener:
    """Stream the microphone to Qwen and report partial/settled transcripts."""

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
            or os.environ.get("QWEN_SESSION_TOKEN")
            or ""
        ).strip()
        self._api_key = (
            os.environ.get("QWEN_API_KEY")
            or os.environ.get("DASHSCOPE_API_KEY")
            or ""
        ).strip()
        self._event_counter = itertools.count(1)
        self._ready_event: Optional[asyncio.Event] = None
        self._session_error: Optional[str] = None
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

    # -- API key -----------------------------------------------------------

    def set_api_key(self, api_key: str) -> None:
        key = (api_key or "").strip()
        with self._lock:
            self._api_key = key
            LOGGER.info("Qwen API key %s", "configured" if key else "cleared")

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
            LOGGER.warning("Qwen audio input status: %s", status)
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
            # A stopped stream may still be flushing its last turn to Qwen.
            previous.join(timeout=5.0)
            if previous.is_alive():
                self.on_state(False)
                self.on_error(
                    "Qwen is still finishing the previous session. "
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
                target=self._thread_main, name="zoe-qwen-stream", daemon=True
            )
            self._thread.start()

        LOGGER.info("Qwen live stream started")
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

        LOGGER.info("Qwen live stream stopping")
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
            LOGGER.exception("Qwen streaming crashed")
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
        """Report a terminal Qwen failure and release the microphone."""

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
            except QwenStreamError as exc:
                LOGGER.warning("Qwen session failed: %s", exc)
                self._fatal(str(exc))
                return
            except asyncio.CancelledError:
                raise
            except ConnectionClosed as exc:
                try:
                    outcome, detail = _classify_close(*_close_info(exc))
                except QwenStreamError as classified:
                    LOGGER.warning("Qwen session rejected: %s", classified)
                    self._fatal(str(classified))
                    return
            except InvalidStatus as exc:
                status = exc.response.status_code
                LOGGER.warning("Qwen WebSocket upgrade failed: HTTP %s", status)
                if status in (401, 403):
                    self._fatal(
                        "Qwen rejected the transcription credential. Try again "
                        "shortly."
                    )
                    return
                outcome, detail = "retry", f"HTTP {status}"
            except InvalidHandshake as exc:
                LOGGER.warning("Qwen handshake failed: %s", exc)
                self._fatal(
                    "Could not open the Qwen live session. Check your internet "
                    "connection and try again."
                )
                return
            except ssl.SSLCertVerificationError as exc:
                LOGGER.warning("Qwen TLS certificate verification failed: %s", exc)
                self._fatal(
                    "Could not verify the Qwen TLS certificate. Check the "
                    "Mac's date and time, or any network proxy, and try again."
                )
                return
            except ssl.SSLError as exc:
                LOGGER.warning("Qwen TLS handshake failed: %s", exc)
                outcome, detail = "retry", f"TLS: {exc}"
            except (OSError, asyncio.TimeoutError) as exc:
                outcome, detail = "retry", str(exc) or exc.__class__.__name__
            except Exception as exc:  # pragma: no cover - defensive
                LOGGER.exception("Qwen connection crashed")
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
                        "Giving up after %d Qwen reconnect attempts: %s",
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
                "Qwen reconnect (%s): %s in %.1fs", outcome, detail or "closed", delay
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

    def _event_id(self) -> str:
        return f"event_{next(self._event_counter)}_{int(time.time() * 1000)}"

    def _url(self) -> str:
        url = DEFAULT_WS_URL
        if "model=" not in url:
            separator = "&" if "?" in url else "?"
            url = f"{url}{separator}model={MODEL}"
        return url

    def _headers(self) -> Dict[str, str]:
        # Through the relay this is the short-lived HMAC session token; the
        # relay replaces it with the provider key before contacting DashScope.
        return {
            "Authorization": f"Bearer {self._credential}",
            "OpenAI-Beta": "realtime=v1",
        }

    def _session_update(self) -> dict:
        return {
            "event_id": self._event_id(),
            "type": "session.update",
            "session": {
                "input_audio_format": "pcm",
                "sample_rate": SAMPLE_RATE,
                "input_audio_transcription": {
                    "language": LANGUAGE,
                    "corpus": {"text": CORPUS_TEXT},
                },
                "turn_detection": {
                    "type": "server_vad",
                    "threshold": 0.2,
                    "silence_duration_ms": 800,
                },
            },
        }

    async def _run_connection(self) -> Tuple[str, str]:
        if self._rotate_event is not None:
            self._rotate_event.clear()
        self._ready_event = asyncio.Event()
        self._session_error = None
        url = self._url()
        LOGGER.info("Connecting to Qwen realtime")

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
            await websocket.send(json.dumps(self._session_update()))
            try:
                await asyncio.wait_for(
                    self._ready_event.wait(), timeout=CONNECT_TIMEOUT_SECONDS
                )
            except asyncio.TimeoutError as exc:
                receiver.cancel()
                with contextlib.suppress(Exception):
                    await receiver
                raise QwenStreamError(
                    "Qwen did not acknowledge the live session. Check your "
                    "internet connection and try again."
                ) from exc

            if self._session_error:
                receiver.cancel()
                with contextlib.suppress(Exception):
                    await receiver
                raise QwenStreamError(self._session_error)
            if receiver.done():
                return self._receiver_outcome(receiver)

            self._connected_once = True
            self._session_started = time.monotonic()
            LOGGER.info("Qwen realtime session ready")
            self._safe_status("")

            try:
                return await self._send(websocket, receiver)
            finally:
                if not receiver.done():
                    receiver.cancel()
                with contextlib.suppress(Exception):
                    await receiver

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
                continue
            if not isinstance(chunk, (bytes, bytearray)):
                continue
            event = {
                "event_id": self._event_id(),
                "type": "input_audio_buffer.append",
                "audio": base64.b64encode(bytes(chunk)).decode("ascii"),
            }
            try:
                await websocket.send(json.dumps(event))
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
            await websocket.send(
                json.dumps(
                    {"event_id": self._event_id(), "type": "session.finish"}
                )
            )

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
            return "ended", "timed out waiting for Qwen"

        outcome = self._receiver_outcome(receiver)
        if rotating and outcome[0] == "ended":
            # A proactive rotation finishes the old session normally; treat it
            # as a rollover, not a lost connection.
            return "rotate", "session rotated"
        return outcome

    def _receiver_outcome(self, receiver: "asyncio.Task[Tuple[str, str]]") -> Tuple[str, str]:
        if receiver.cancelled():
            return "retry", "session cancelled"
        exception = receiver.exception()
        if exception is not None:
            if isinstance(exception, QwenStreamError):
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
                if event.get("type") == "session.finished":
                    return "ended", ""
                self._handle_event(event)
        except ConnectionClosed as exc:
            return _classify_close(*_close_info(exc))
        return "ended", ""

    # -- server events -----------------------------------------------------

    def _handle_event(self, event: dict) -> None:
        kind = event.get("type")

        if kind == "session.created":
            return

        if kind == "session.updated":
            if self._ready_event is not None:
                self._ready_event.set()
            return

        if kind == "conversation.item.input_audio_transcription.text":
            # ``text`` is the confirmed prefix, ``stash`` the draft suffix.
            text = f"{event.get('text') or ''}{event.get('stash') or ''}"
            if text.strip():
                self._safe_partial(text)
            return

        if kind == "conversation.item.input_audio_transcription.completed":
            text = str(event.get("transcript") or "")
            self._safe_partial("")
            if text.strip():
                self._safe_final(text)
            self._maybe_rotate()
            return

        if kind == "input_audio_buffer.speech_started":
            # A new turn starts; drop the previous turn's interim text.
            self._safe_partial("")
            return

        if kind == "conversation.item.input_audio_transcription.failed":
            error = event.get("error") or {}
            message = str(
                error.get("message") or "Qwen could not transcribe this turn."
            )
            raise QwenStreamError(_friendly_error_message(message))

        # DashScope sometimes reports failures as a flat
        # {"code": "...", "message": "..."} object with no ``type``.
        if kind is None and ("code" in event or "message" in event):
            code = str(event.get("code") or "")
            detail = str(event.get("message") or "")
            message = f"{code}: {detail}".strip(": ") or "Qwen reported an error."
            friendly = _friendly_error_message(message)
            if self._ready_event is not None and not self._ready_event.is_set():
                self._session_error = friendly
                self._ready_event.set()
                return
            raise QwenStreamError(friendly)

        if kind == "error":
            error = event.get("error") or {}
            message = str(
                error.get("message")
                or event.get("message")
                or "Qwen reported an error."
            )
            friendly = _friendly_error_message(message)
            if self._ready_event is not None and not self._ready_event.is_set():
                # The session never became usable; surface it from the connect
                # path rather than as an unexpected receiver failure.
                self._session_error = friendly
                self._ready_event.set()
                return
            raise QwenStreamError(friendly)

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
