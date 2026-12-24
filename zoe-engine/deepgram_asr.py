"""Deepgram Nova-3 real-time speech-to-text WebSocket client.

The engine streams 16 kHz mono signed-16-bit PCM microphone audio directly to
Deepgram's streaming endpoint (``wss://api.deepgram.com/v1/listen``) while the
operator has Record engaged.  The API key is read from ``DEEPGRAM_API_KEY``
(or a local ``.env`` file for direct testing) and sent in the
``Authorization: Token <key>`` header; it is never logged.

Protocol:

* Audio is sent as binary WebSocket frames containing raw linear16 PCM.
* The query string requests ``model=nova-3``, English, interim results,
  300 ms endpointing, smart formatting, and all 66 Bible books as ``keyterm``
  hints (plus singular ``Psalm``).
* Interim ``Results`` messages update the gray live preview; final
  ``Results`` messages become settled transcript lines.  ``speech_final``
  marks the end of an utterance.
* A small JSON ``{"type":"KeepAlive"}`` frame is sent every few seconds during
  silence so Deepgram does not close an idle stream.
* Stop sends ``{"type":"CloseStream"}``, waits briefly for Deepgram to finish
  and close cleanly, and force-closes the transport on timeout.

Only the speech-to-text hop leaves the machine.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import re
import socket
import ssl
import threading
import time
from pathlib import Path
from typing import Callable, Dict, List, Optional, Tuple
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

import sounddevice as sd
from scripture_parser import CANONICAL_BOOKS
from websockets.asyncio.client import connect
from websockets.exceptions import (
    ConnectionClosed,
    InvalidHandshake,
    InvalidStatus,
)

LOGGER = logging.getLogger("zoe.deepgram")

MODEL = "nova-3"
DEFAULT_WS_URL = (
    os.environ.get("ZOE_ASR_WS_URL", "wss://api.deepgram.com/v1/listen").strip()
    or "wss://api.deepgram.com/v1/listen"
)

_LOCAL_PROXY_HOSTS = {"127.0.0.1", "localhost", "::1"}
_PROXY_ENV_KEYS = (
    "HTTPS_PROXY",
    "https_proxy",
    "HTTP_PROXY",
    "http_proxy",
    "ALL_PROXY",
    "all_proxy",
)


def _drop_unreachable_local_proxy() -> None:
    """Ignore a dead loopback proxy so Deepgram can connect directly.

    Development launchers sometimes leave ``HTTPS_PROXY=127.0.0.1:<port>``
    behind after a local CONNECT proxy exits; websockets then fails every
    attempt with ``[Errno 61] Connect call failed``.  Remote proxies are left
    untouched, and a healthy local proxy keeps being used.
    """
    for key in _PROXY_ENV_KEYS:
        value = (os.environ.get(key) or "").strip()
        if not value:
            continue
        try:
            parsed = urlsplit(value if "://" in value else f"http://{value}")
            host = parsed.hostname
            port = parsed.port or 80
        except ValueError:
            continue
        if host not in _LOCAL_PROXY_HOSTS:
            continue
        try:
            with socket.create_connection((host, port), timeout=0.35):
                pass
        except OSError:
            for proxy_key in _PROXY_ENV_KEYS:
                os.environ.pop(proxy_key, None)
            LOGGER.warning(
                "Ignoring unreachable local proxy %s; connecting directly",
                value,
            )
            return


def _language() -> str:
    parts = [
        part.strip()
        for part in os.environ.get("ZOE_ASR_LANGUAGE", "en").split(",")
        if part.strip()
    ]
    return parts[0] if parts else "en"


LANGUAGE = _language()

# All 66 canonical books, plus the singular "Psalm" spoken form.
KEYTERMS: List[str] = list(CANONICAL_BOOKS)
if "Psalm" not in KEYTERMS:
    KEYTERMS.append("Psalm")

SAMPLE_RATE = 16000
CHANNELS = 1
SAMPLE_WIDTH = 2  # 16-bit PCM
# 40 ms chunks at 16 kHz keep latency low without flooding the socket.
BLOCK_SAMPLES = 640

CONNECT_TIMEOUT_SECONDS = 15
# Stop waits this long for Deepgram to finish after CloseStream before the
# transport is force-closed. A new session is never opened while the previous
# one is still open or closing.
CLOSE_TIMEOUT_SECONDS = 5.0
# Deepgram closes idle streams; send KeepAlive every 4 seconds of silence.
KEEPALIVE_INTERVAL_SECONDS = 4.0
# CoreAudio/PortAudio can briefly return an internal error when a microphone
# is reopened rapidly after Stop; retry the device open a few times.
MIC_OPEN_ATTEMPTS = 4
MIC_RETRY_DELAY_SECONDS = 0.15
STREAM_FLUSH_TIMEOUT_SECONDS = 15
RECONNECT_BASE_DELAY_SECONDS = 0.5
RECONNECT_MAX_DELAY_SECONDS = 8.0
MAX_RECONNECT_ATTEMPTS = 4

# Keep enough captured audio buffered for a reconnect flush (~18 s at 40 ms
# chunks) without accumulating an unbounded backlog.
MAX_BUFFERED_CHUNKS = 450

# ---------------------------------------------------------------------------
# Transcript cleanup
# ---------------------------------------------------------------------------

_SPEAKER_TAG_RE = re.compile(r"<\|speaker:\d+\|>")
_SOUND_TAG_RE = re.compile(r"\[[A-Za-z0-9 _-]{1,32}\]")
_SENTENCE_BOUNDARY_RE = re.compile(r"^(.*[.!?])\s+(.+)$", re.S)
_WORD_RE = re.compile(r"[a-z0-9']+")

_ARTIFACT_SINGLE_WORDS = re.compile(
    r"^(?:mm+|mhm+|uh+|um+|hmm+|ah+|oh+|jesus|"
    r"first|1st|second|2nd|third|3rd)$"
)
_ARTIFACT_VERSE_TAILS = frozenset(
    {
        "first",
        "one",
        "two",
        "three",
        "four",
        "five",
        "six",
        "seven",
        "eight",
        "nine",
        "ten",
        "1st",
        "2nd",
        "3rd",
    }
)


def _is_artifact_tokens(text: str) -> bool:
    """Return True when every token in ``text`` is a known trailing artifact."""
    tokens = _WORD_RE.findall(text.lower())
    if not tokens:
        return False
    index = 0
    while index < len(tokens):
        token = tokens[index]
        if token == "lord" and index + 1 < len(tokens) and tokens[index + 1] == "jesus":
            index += 2
            continue
        if (
            token == "verse"
            and index + 1 < len(tokens)
            and tokens[index + 1] in _ARTIFACT_VERSE_TAILS
        ):
            index += 2
            continue
        if _ARTIFACT_SINGLE_WORDS.match(token):
            index += 1
            continue
        return False
    return True


def is_artifact_text(text: str) -> bool:
    """Return True when all tokens in ``text`` are known trailing artifacts."""
    return _is_artifact_tokens(text)


def strip_trailing_artifacts(text: str) -> str:
    """Collapse whitespace and remove short trailing noise artifacts.

    ASR services can occasionally append short fragments after a clean
    sentence near end-of-speech, for example ``"Mm. 1st."``,
    ``"Mm. Lord Jesus."`` or ``"Verse first."``.  Complete noise-only turns
    become an empty string.
    """
    cleaned = " ".join((text or "").split())
    if not cleaned:
        return ""

    while True:
        match = _SENTENCE_BOUNDARY_RE.match(cleaned)
        if match:
            prefix = match.group(1).strip()
            tail = match.group(2).strip()
            if prefix and _is_artifact_tokens(tail):
                cleaned = prefix
                continue
        if _is_artifact_tokens(cleaned):
            return ""
        break
    return cleaned


def sanitize_transcript(text: str) -> str:
    """Normalize one interim/final transcript string for the engine/UI."""
    cleaned = _SPEAKER_TAG_RE.sub(" ", text or "")
    cleaned = _SOUND_TAG_RE.sub(" ", cleaned)
    return strip_trailing_artifacts(cleaned)


def transcript_word_count(text: str) -> int:
    return len((text or "").split())


# ---------------------------------------------------------------------------
# Credentials
# ---------------------------------------------------------------------------


def _dotenv_api_key() -> str:
    """Read ``DEEPGRAM_API_KEY`` from a nearby local ``.env`` file if present.

    Direct desktop testing can drop the key in ``zoe-engine/.env`` (or the
    working directory's ``.env``) without exporting it globally.  The real
    process environment always wins.
    """
    candidates: List[Path] = []
    seen = set()

    def add(path: Path) -> None:
        try:
            resolved = path.resolve()
        except OSError:
            resolved = path
        key = str(resolved)
        if key not in seen:
            seen.add(key)
            candidates.append(path)

    try:
        cwd = Path.cwd()
        add(cwd / ".env")
        add(cwd / "zoe-engine" / ".env")
        for parent in list(cwd.parents)[:3]:
            add(parent / "zoe-engine" / ".env")
            add(parent / ".env")
    except OSError:
        pass
    try:
        add(Path(__file__).resolve().parent / ".env")
    except OSError:
        pass

    for path in candidates:
        try:
            if not path.is_file():
                continue
            for raw_line in path.read_text(encoding="utf-8").splitlines():
                line = raw_line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                if line.startswith("export "):
                    line = line[7:].strip()
                name, value = line.split("=", 1)
                if name.strip() != "DEEPGRAM_API_KEY":
                    continue
                value = value.strip()
                if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
                    value = value[1:-1]
                value = value.strip()
                if value:
                    return value
        except OSError:
            continue
    return ""


def resolve_api_key() -> str:
    """Return the configured Deepgram API key without logging it."""
    value = (os.environ.get("DEEPGRAM_API_KEY") or "").strip()
    if value:
        return value
    return _dotenv_api_key()


# ---------------------------------------------------------------------------
# Errors
# ---------------------------------------------------------------------------


class DeepgramStreamError(RuntimeError):
    """A user-facing Deepgram streaming failure (bad key, rejected session)."""


class _TransientError(RuntimeError):
    """A provider failure that should reconnect rather than stop recording."""


def _tls_context() -> ssl.SSLContext:
    """Build the TLS context used for the Deepgram WebSocket.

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


def _close_info(exc: ConnectionClosed) -> Tuple[Optional[int], str]:
    frame = exc.rcvd if exc.rcvd is not None else exc.sent
    if frame is None:
        return None, ""
    return int(frame.code), str(frame.reason or "")


def _classify_close(code: Optional[int], reason: str) -> Tuple[str, str]:
    """Map a close code to ``("ended"|"retry", detail)``."""
    detail = (reason or "").strip()

    if code == 1000:
        return "ended", detail
    if code in (1001, 1012, 1013):
        return "retry", detail or "Deepgram closed the connection"
    if code == 1008:
        suffix = f": {detail}" if detail else ""
        raise DeepgramStreamError(
            "Deepgram rejected the live session%s. Check DEEPGRAM_API_KEY "
            "and try again." % suffix
        )
    return "retry", detail or f"connection closed ({code})"


def _friendly_error_message(
    code: Optional[int], error_type: str, message: str
) -> str:
    lowered = f"{error_type or ''} {message or ''}".strip().lower()

    if (
        code == 401
        or "unauthenticated" in lowered
        or "unauthorized" in lowered
        or "api key" in lowered
        or "authentication" in lowered
    ):
        return "Deepgram rejected the transcription credential. Check DEEPGRAM_API_KEY and try again."
    if (
        code == 402
        or "balance" in lowered
        or "budget" in lowered
        or "credit" in lowered
        or "quota" in lowered
    ):
        return (
            "Live transcription is unavailable: the Deepgram account has "
            "reached its usage limit."
        )
    if code == 403 or "permission" in lowered:
        return (
            "Deepgram does not allow live transcription for this key. Check "
            "the key's permissions in the Deepgram dashboard."
        )
    if (
        code == 429
        or "rate limit" in lowered
        or "limit_exceeded" in lowered
        or "concurrent" in lowered
    ):
        return "Deepgram is rate limiting live transcription. Wait a moment and try again."
    if (
        code == 400
        or "model" in lowered
        or "invalid" in lowered
        or "malformed" in lowered
    ):
        detail = message or error_type or "invalid request"
        return f"Deepgram rejected the live session: {detail}"
    return f"Deepgram reported an error: {message or error_type or 'unknown error'}"


def build_listen_url(base_url: str, language: str = LANGUAGE) -> str:
    """Add Deepgram streaming query parameters, including repeated keyterms."""
    parts = urlsplit(base_url)
    managed = {
        "model",
        "language",
        "interim_results",
        "endpointing",
        "smart_format",
        "encoding",
        "sample_rate",
        "channels",
        "keyterm",
    }
    extra = [
        (name, value)
        for name, value in parse_qsl(parts.query, keep_blank_values=True)
        if name not in managed
    ]
    params: List[Tuple[str, str]] = [
        ("model", MODEL),
        ("language", language),
        ("interim_results", "true"),
        ("endpointing", "300"),
        ("smart_format", "true"),
        ("encoding", "linear16"),
        ("sample_rate", str(SAMPLE_RATE)),
        ("channels", str(CHANNELS)),
    ]
    params.extend(("keyterm", term) for term in KEYTERMS)
    params.extend(extra)
    return urlunsplit(
        (parts.scheme, parts.netloc, parts.path, urlencode(params), parts.fragment)
    )


def _audio_duration_text() -> str:
    return f"{SAMPLE_RATE} Hz PCM16 mono"


class DeepgramListener:
    """Stream the microphone to Deepgram and report interim/final transcripts."""

    def __init__(
        self,
        on_partial: Callable[[str], None],
        on_final: Callable[[str], None],
        on_state: Callable[[bool], None],
        on_error: Callable[[str], None],
        on_status: Optional[Callable[[str], None]] = None,
        on_draft: Optional[Callable[[str], None]] = None,
        device: Optional[int] = None,
        quiet: bool = False,
    ) -> None:
        self.on_partial = on_partial
        self.on_final = on_final
        self.on_state = on_state
        self.on_error = on_error
        self.on_status = on_status
        # Interim transcripts drive the gray live preview directly.
        self.on_draft = on_draft
        self.device = device
        self.quiet = quiet

        self._lock = threading.Lock()
        self._stream: Optional[sd.RawInputStream] = None
        self._closing_stream: Optional[sd.RawInputStream] = None
        self._thread: Optional[threading.Thread] = None
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._task: Optional[asyncio.Task] = None
        self._websocket = None
        self._audio_queue: Optional["asyncio.Queue[bytes]"] = None
        self._stop_event: Optional[asyncio.Event] = None
        self._active = False
        self._shutdown = False
        self._connected_once = False
        self.session_start_time = 0.0

    # -- credential ---------------------------------------------------------

    def _current_api_key(self) -> str:
        return resolve_api_key()

    @property
    def configured(self) -> bool:
        return bool(self._current_api_key())

    @property
    def _credential(self) -> str:
        return self._current_api_key()

    @property
    def recording(self) -> bool:
        with self._lock:
            return self._active

    def is_alive(self) -> bool:
        """True while the session worker is still open or closing."""
        with self._lock:
            thread = self._thread
        return thread is not None and thread.is_alive()

    def wait_closed(self, timeout: float) -> bool:
        """Wait for the session worker to fully finish closing.

        A True return means Deepgram closed cleanly (or we force-closed on
        timeout) and the WebSocket / microphone worker has exited.
        """
        deadline = time.monotonic() + max(0.0, timeout)
        with self._lock:
            thread = self._thread
        if thread is None:
            return True
        if thread is threading.current_thread():
            return not thread.is_alive()
        thread.join(timeout=max(0.0, deadline - time.monotonic()))
        return not thread.is_alive()

    def _abort_websocket(self, websocket=None) -> bool:
        """Force-close the active WebSocket transport without a handshake."""
        ws = websocket if websocket is not None else self._websocket
        if ws is None:
            return False
        transport = getattr(ws, "transport", None)
        if transport is not None:
            try:
                transport.abort()
                return True
            except Exception:
                LOGGER.debug(
                    "Could not abort Deepgram WebSocket transport",
                    exc_info=True,
                )
        try:
            asyncio.ensure_future(ws.close(code=1000))
            return True
        except Exception:
            LOGGER.debug("Could not force-close Deepgram WebSocket", exc_info=True)
            return False

    def force_close(self) -> None:
        """Abort a stuck closing session so a new one cannot overlap it."""
        with self._lock:
            loop = self._loop
            task = self._task
            websocket = self._websocket
            stop_event = self._stop_event
            self._active = False
        if loop is not None and not loop.is_closed():
            def _force() -> None:
                if stop_event is not None:
                    stop_event.set()
                if websocket is not None:
                    self._abort_websocket(websocket)
                if task is not None and not task.done():
                    task.cancel()

            try:
                loop.call_soon_threadsafe(_force)
            except RuntimeError:
                LOGGER.debug("Deepgram loop already closed during force_close")
        with self._lock:
            thread = self._thread
        if thread is not None and thread is not threading.current_thread():
            thread.join(timeout=CLOSE_TIMEOUT_SECONDS)
        self._close_stream()

    # -- microphone --------------------------------------------------------

    def _audio_callback(self, indata, frames, time_info, status) -> None:  # noqa: ANN001
        if status:
            LOGGER.warning("Deepgram audio input status: %s", status)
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
            # Stay near real time: drop the oldest audio instead of building
            # an unbounded backlog.
            with contextlib.suppress(asyncio.QueueEmpty):
                queue.get_nowait()
        with contextlib.suppress(asyncio.QueueFull):
            queue.put_nowait(data)

    # -- lifecycle ---------------------------------------------------------

    def start(self) -> bool:
        # A previous Stop may still be waiting for Deepgram to finish closing.
        self._close_stream()
        if self.is_alive():
            if not self.wait_closed(CLOSE_TIMEOUT_SECONDS):
                LOGGER.warning(
                    "Previous Deepgram session still closing after %.1fs; "
                    "force-closing it before starting a new session",
                    CLOSE_TIMEOUT_SECONDS,
                )
                self.force_close()
            if self.is_alive():
                self.on_state(False)
                self.on_error(
                    "Deepgram could not close the previous session. "
                    "Try Record again in a moment."
                )
                return False

        api_key = self._current_api_key()
        with self._lock:
            if self._shutdown or self._active:
                return False
            if not api_key:
                self._active = False
                self.on_state(False)
                self.on_error(
                    "AI transcription is not configured. Set DEEPGRAM_API_KEY "
                    "and restart the app."
                )
                return False
            stream = None
            last_error: Optional[Exception] = None
            for attempt in range(1, MIC_OPEN_ATTEMPTS + 1):
                candidate = None
                try:
                    candidate = sd.RawInputStream(
                        samplerate=SAMPLE_RATE,
                        channels=CHANNELS,
                        dtype="int16",
                        blocksize=BLOCK_SAMPLES,
                        device=self.device,
                        callback=self._audio_callback,
                    )
                    candidate.start()
                except Exception as exc:
                    last_error = exc
                    if candidate is not None:
                        with contextlib.suppress(Exception):
                            candidate.close()
                    if attempt < MIC_OPEN_ATTEMPTS:
                        delay = MIC_RETRY_DELAY_SECONDS * attempt
                        LOGGER.warning(
                            "Could not open microphone (attempt %d/%d): %s; "
                            "retrying in %.2fs",
                            attempt,
                            MIC_OPEN_ATTEMPTS,
                            exc,
                            delay,
                        )
                        time.sleep(delay)
                    continue
                stream = candidate
                last_error = None
                break

            if stream is None:
                LOGGER.error("Could not open the microphone: %s", last_error)
                self.on_state(False)
                self.on_error(
                    f"Could not start the microphone: {last_error}"
                )
                return False

            self._stream = stream
            self._active = True
            self._connected_once = False
            self._websocket = None
            self._task = None
            self._thread = threading.Thread(
                target=self._thread_main, name="zoe-deepgram-stream", daemon=True
            )
            self._thread.start()

        LOGGER.info("Deepgram live stream started (%s)", _audio_duration_text())
        self.on_state(True)
        return True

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

        LOGGER.info("Deepgram live stream stopping")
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
        except asyncio.CancelledError:
            LOGGER.info("Deepgram session cancelled during forced close")
        except Exception:
            LOGGER.exception("Deepgram streaming crashed")
            self._safe_error("Live transcription stopped unexpectedly.")
        finally:
            with self._lock:
                self._active = False
                self._loop = None
                self._task = None
                self._websocket = None
                self._audio_queue = None
                if self._stream is not None and self._closing_stream is None:
                    self._closing_stream = self._stream
                self._stream = None
            self._close_stream()
            self.on_state(False)
            self._safe_draft("")
            self._safe_partial("")
            self._safe_status("")

    def _fatal(self, message: str) -> None:
        """Report a terminal Deepgram failure and release the microphone."""
        self._safe_error(message)
        self.stop()

    async def _run_session(self) -> None:
        self._loop = asyncio.get_running_loop()
        with self._lock:
            self._task = asyncio.current_task()
        self._audio_queue = asyncio.Queue(maxsize=MAX_BUFFERED_CHUNKS)
        self._stop_event = asyncio.Event()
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
            except DeepgramStreamError as exc:
                LOGGER.warning("Deepgram session failed: %s", exc)
                self._fatal(str(exc))
                return
            except _TransientError as exc:
                LOGGER.warning("Deepgram session transient failure: %s", exc)
                outcome, detail = "retry", str(exc)
            except asyncio.CancelledError:
                raise
            except ConnectionClosed as exc:
                try:
                    outcome, detail = _classify_close(*_close_info(exc))
                except DeepgramStreamError as classified:
                    LOGGER.warning("Deepgram session rejected: %s", classified)
                    self._fatal(str(classified))
                    return
            except InvalidStatus as exc:
                status = exc.response.status_code
                LOGGER.warning("Deepgram WebSocket upgrade failed: HTTP %s", status)
                if status == 401:
                    self._fatal(
                        "Deepgram rejected the transcription credential. Check "
                        "DEEPGRAM_API_KEY and try again."
                    )
                    return
                if status == 403:
                    self._fatal(
                        "Deepgram does not allow live transcription for this "
                        "key. Check the key's permissions in the Deepgram "
                        "dashboard."
                    )
                    return
                if status == 402:
                    self._fatal(
                        "Live transcription is unavailable: the Deepgram "
                        "account has reached its usage limit."
                    )
                    return
                if status in (400, 404):
                    self._fatal(
                        "Deepgram rejected the live session (HTTP %s). Check the "
                        "model and audio settings." % status
                    )
                    return
                if status == 429:
                    outcome, detail = "retry", "HTTP 429"
                else:
                    outcome, detail = "retry", f"HTTP {status}"
            except InvalidHandshake as exc:
                LOGGER.warning("Deepgram handshake failed: %s", exc)
                self._fatal(
                    "Could not open the Deepgram live session. Check your "
                    "internet connection and try again."
                )
                return
            except ssl.SSLCertVerificationError as exc:
                LOGGER.warning("Deepgram TLS certificate verification failed: %s", exc)
                self._fatal(
                    "Could not verify the Deepgram TLS certificate. Check the "
                    "Mac's date and time, or any network proxy, and try again."
                )
                return
            except ssl.SSLError as exc:
                LOGGER.warning("Deepgram TLS handshake failed: %s", exc)
                outcome, detail = "retry", f"TLS: {exc}"
            except (OSError, asyncio.TimeoutError) as exc:
                outcome, detail = "retry", str(exc) or exc.__class__.__name__
            except Exception as exc:  # pragma: no cover - defensive
                LOGGER.exception("Deepgram connection crashed")
                outcome, detail = "retry", str(exc) or exc.__class__.__name__

            if outcome == "stopped" or not self._active:
                return

            attempt += 1
            if attempt > MAX_RECONNECT_ATTEMPTS:
                LOGGER.warning(
                    "Giving up after %d Deepgram reconnect attempts: %s",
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
            LOGGER.info(
                "Deepgram reconnect (%s): %s in %.1fs",
                outcome,
                detail or "closed",
                delay,
            )
            self._safe_partial("")
            self._safe_draft("")
            self._safe_status("Deepgram connection lost. Reconnecting…")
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
        return build_listen_url(DEFAULT_WS_URL, LANGUAGE)

    def _headers(self) -> Dict[str, str]:
        return {"Authorization": f"Token {self._credential}"}

    async def _run_connection(self) -> Tuple[str, str]:
        _drop_unreachable_local_proxy()
        url = self._url()
        LOGGER.info("Connecting to Deepgram realtime (model=%s)", MODEL)
        self._safe_status("Connecting to Deepgram…")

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
            self._connected_once = True
            self.session_start_time = time.monotonic()
            with self._lock:
                self._websocket = websocket
            receiver = asyncio.create_task(self._receive(websocket))
            try:
                self._safe_status("")
                LOGGER.info(
                    "Deepgram realtime session ready (model=%s, language=%s)",
                    MODEL,
                    LANGUAGE,
                )
                return await self._send(websocket, receiver)
            finally:
                if not receiver.done():
                    receiver.cancel()
                with contextlib.suppress(Exception, asyncio.CancelledError):
                    await receiver
                with self._lock:
                    if self._websocket is websocket:
                        self._websocket = None

    async def _send(
        self,
        websocket,
        receiver: "asyncio.Task[Tuple[str, str]]",
    ) -> Tuple[str, str]:
        queue = self._audio_queue
        stop_event = self._stop_event
        stopping = stop_event is not None and stop_event.is_set()
        last_outbound = time.monotonic()

        while True:
            if receiver.done():
                return self._receiver_outcome(receiver)
            if not stopping and stop_event is not None and stop_event.is_set():
                stopping = True
            if stopping and (queue is None or queue.empty()):
                break

            now = time.monotonic()
            if (
                not stopping
                and queue is not None
                and queue.empty()
                and now - last_outbound >= KEEPALIVE_INTERVAL_SECONDS
            ):
                try:
                    await websocket.send(json.dumps({"type": "KeepAlive"}))
                except ConnectionClosed:
                    if not receiver.done():
                        with contextlib.suppress(Exception):
                            await asyncio.wait_for(
                                asyncio.shield(receiver),
                                timeout=STREAM_FLUSH_TIMEOUT_SECONDS,
                            )
                    return self._receiver_outcome(receiver)
                last_outbound = time.monotonic()
                continue

            try:
                chunk = await asyncio.wait_for(
                    queue.get() if queue is not None else asyncio.sleep(0.25),
                    timeout=0.25,
                )
            except asyncio.TimeoutError:
                continue
            if not isinstance(chunk, (bytes, bytearray)):
                continue
            try:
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
            last_outbound = time.monotonic()
            if receiver.done():
                return self._receiver_outcome(receiver)

        # CloseStream asks Deepgram to flush final results and close the stream.
        # Wait for the server close before the context manager closes the socket.
        with contextlib.suppress(ConnectionClosed):
            await websocket.send(json.dumps({"type": "CloseStream"}))

        if receiver.done():
            return self._receiver_outcome(receiver)

        try:
            await asyncio.wait_for(
                asyncio.shield(receiver), timeout=CLOSE_TIMEOUT_SECONDS
            )
        except asyncio.TimeoutError:
            LOGGER.warning(
                "Deepgram did not close within %.1fs after CloseStream; "
                "force-closing the WebSocket",
                CLOSE_TIMEOUT_SECONDS,
            )
            self._abort_websocket(websocket)
            receiver.cancel()
            with contextlib.suppress(Exception, asyncio.CancelledError):
                await receiver
            return "ended", "timed out waiting for Deepgram to close"

        return self._receiver_outcome(receiver)

    def _receiver_outcome(
        self, receiver: "asyncio.Task[Tuple[str, str]]"
    ) -> Tuple[str, str]:
        if receiver.cancelled():
            return "retry", "session cancelled"
        exception = receiver.exception()
        if exception is not None:
            if isinstance(exception, (DeepgramStreamError, _TransientError)):
                raise exception
            if isinstance(exception, ConnectionClosed):
                return _classify_close(*_close_info(exception))
            raise exception
        return receiver.result()

    async def _receive(self, websocket) -> Tuple[str, str]:
        try:
            async for raw in websocket:
                if isinstance(raw, (bytes, bytearray)):
                    try:
                        text = bytes(raw).decode("utf-8")
                    except UnicodeDecodeError:
                        LOGGER.debug("Ignoring non-UTF-8 Deepgram frame")
                        continue
                else:
                    text = str(raw)
                try:
                    event = json.loads(text)
                except Exception:
                    LOGGER.debug("Ignoring undecodable Deepgram frame", exc_info=True)
                    continue
                if not isinstance(event, dict):
                    continue
                kind = event.get("type")
                if kind == "Results":
                    self._handle_results(event)
                elif kind == "Error":
                    self._handle_error_event(event)
                elif kind == "Metadata":
                    model_info = event.get("model_info")
                    if isinstance(model_info, dict):
                        LOGGER.debug(
                            "Deepgram metadata: model=%s",
                            model_info.get("name") or model_info.get("version"),
                        )
                elif kind == "UtteranceEnd":
                    self._safe_draft("")
                    LOGGER.debug("Deepgram utterance ended")
                elif kind in ("SpeechStarted", "KeepAlive"):
                    LOGGER.debug("Deepgram event: %s", kind)
                # Other events are informational and intentionally ignored.
        except ConnectionClosed as exc:
            return _classify_close(*_close_info(exc))
        return "ended", ""

    # -- transcript events -------------------------------------------------

    def _handle_results(self, event: dict) -> None:
        channel = event.get("channel")
        transcript = ""
        if isinstance(channel, dict):
            alternatives = channel.get("alternatives")
            if isinstance(alternatives, list) and alternatives:
                first = alternatives[0]
                if isinstance(first, dict):
                    transcript = str(first.get("transcript") or "")
        cleaned = sanitize_transcript(transcript)
        is_final = bool(event.get("is_final"))
        speech_final = bool(event.get("speech_final"))

        if is_final:
            # The final line is appended as settled text by the studio; clear
            # the in-progress preview so it cannot remain underneath.
            self._safe_draft("")
            if cleaned:
                self._safe_final(cleaned)
        else:
            self._safe_draft(cleaned)
            if cleaned:
                self._safe_partial(cleaned)

        if speech_final:
            # End of utterance: make sure no preview survives the boundary.
            self._safe_draft("")
            LOGGER.debug("Deepgram speech_final received")

    def _handle_error_event(self, event: dict) -> None:
        raw_code = event.get("code")
        try:
            code = int(raw_code) if raw_code is not None else None
        except (TypeError, ValueError):
            code = None
        error_type = str(event.get("error_type") or event.get("code") or "")
        message = str(
            event.get("description")
            or event.get("message")
            or error_type
            or ""
        )
        friendly = _friendly_error_message(code, error_type, message)
        lowered = f"{error_type} {message}".lower()
        transient = (
            code in (408, 429, 500, 502, 503, 504)
            or "rate limit" in lowered
            or "timeout" in lowered
            or "temporarily" in lowered
        )
        if transient:
            raise _TransientError(friendly)
        raise DeepgramStreamError(friendly)

    # -- callback guards ---------------------------------------------------

    def _safe_draft(self, text: str) -> None:
        if self.on_draft is None:
            return
        try:
            self.on_draft(text)
        except Exception:  # pragma: no cover - defensive
            LOGGER.exception("Interim transcript callback failed")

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
