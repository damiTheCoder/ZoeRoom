"""DeepSeek fallback for messy scripture references.

The deterministic parser in :mod:`scripture_parser` is fast and offline, but
SenseVoice sometimes mangles a spoken reference badly enough that it cannot
resolve ("John Cha four verse five media...").  This module asks DeepSeek to
clean up that transcript and return a structured reference.

The client uses the official OpenAI Python SDK pointed at DeepSeek's
OpenAI-compatible endpoint.  The API key is supplied by the studio at runtime
over the WebSocket bridge, so it never needs to live in the packaged binary.
"""

from __future__ import annotations

import json
import logging
import re
import threading
from typing import Any, Dict, Optional

import config
from scripture_parser import CANONICAL_BOOKS

LOGGER = logging.getLogger("zoe.deepseek")

SYSTEM_PROMPT = (
    "You are a Bible reference extractor for a church presentation app. "
    "Analyze the user's transcript. If they mention a Bible book, chapter, "
    "and verse, return ONLY a JSON object with keys: book, chapter, verse. "
    "If they mention a chapter without a verse, return the chapter and set "
    'verse to null. If there is no Bible reference, return {"reference": '
    '"NONE"}. Do not include any other text.'
)

# Canonical names plus the variants the model is most likely to produce.
_BOOK_LOOKUP: Dict[str, str] = {
    book.lower(): book for book in CANONICAL_BOOKS
}
_BOOK_LOOKUP.update(
    {
        "psalm": "Psalms",
        "song of songs": "Song of Solomon",
        "canticles": "Song of Solomon",
        "revelation of john": "Revelation",
        "the revelation": "Revelation",
        "apocalypse": "Revelation",
    }
)

_ORDINAL_PREFIXES = (
    ("1st ", "1 "),
    ("2nd ", "2 "),
    ("3rd ", "3 "),
    ("first ", "1 "),
    ("second ", "2 "),
    ("third ", "3 "),
)

_lock = threading.Lock()
_api_key: str = config.DEEPSEEK_API_KEY
_enabled: bool = config.USE_LLM_FALLBACK


# ---------------------------------------------------------------------------
# Runtime configuration (pushed from the studio over the WebSocket bridge)
# ---------------------------------------------------------------------------


def configure(
    *, api_key: Optional[str] = None, enabled: Optional[bool] = None
) -> None:
    """Update the runtime DeepSeek settings without restarting the engine."""
    global _api_key, _enabled
    with _lock:
        if api_key is not None:
            _api_key = api_key.strip()
        if enabled is not None:
            _enabled = bool(enabled)


def is_enabled() -> bool:
    with _lock:
        return _enabled


def has_api_key() -> bool:
    with _lock:
        return bool(_api_key)


def is_available() -> bool:
    """True when the fallback is enabled and a key is configured."""
    with _lock:
        return _enabled and bool(_api_key)


def status() -> Dict[str, Any]:
    with _lock:
        return {
            "enabled": _enabled,
            "hasKey": bool(_api_key),
            "model": config.DEEPSEEK_MODEL,
        }


# ---------------------------------------------------------------------------
# Extraction
# ---------------------------------------------------------------------------


def _make_client():
    with _lock:
        api_key = _api_key
    if not api_key:
        return None

    try:
        from openai import OpenAI
    except ImportError:  # pragma: no cover - packaged builds include openai
        LOGGER.error(
            "The openai package is not installed; DeepSeek fallback is off."
        )
        return None

    return OpenAI(
        api_key=api_key,
        base_url=config.DEEPSEEK_BASE_URL,
        timeout=config.DEEPSEEK_TIMEOUT_SECONDS,
        max_retries=0,
    )


def _load_json(content: str) -> Optional[Dict[str, Any]]:
    """Parse the model response, tolerating stray Markdown fences."""
    text = (content or "").strip()
    if not text:
        return None

    fenced = re.search(r"```(?:json)?\s*(.*?)```", text, re.DOTALL)
    if fenced:
        text = fenced.group(1).strip()

    try:
        parsed = json.loads(text)
    except (TypeError, ValueError):
        LOGGER.warning("DeepSeek returned non-JSON content: %r", content[:200])
        return None

    return parsed if isinstance(parsed, dict) else None


def _as_positive_int(value: Any) -> Optional[int]:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value if value > 0 else None
    if isinstance(value, float):
        return int(value) if value.is_integer() and value > 0 else None
    if isinstance(value, str):
        digits = re.sub(r"[^0-9]", "", value)
        return int(digits) if digits and int(digits) > 0 else None
    return None


def _canonical_book(value: Any) -> Optional[str]:
    if not isinstance(value, str):
        return None

    key = " ".join(value.strip().lower().rstrip(".").split())
    if not key:
        return None

    for prefix, replacement in _ORDINAL_PREFIXES:
        if key.startswith(prefix):
            key = replacement + key[len(prefix):]
            break

    if key in _BOOK_LOOKUP:
        return _BOOK_LOOKUP[key]

    # Accept "the gospel of john", "book of romans", etc.
    for name, canonical in _BOOK_LOOKUP.items():
        if key.endswith(f" {name}") or key.endswith(f" of {name}"):
            return canonical

    return None


def extract_reference_with_deepseek(
    transcript_text: str,
) -> Optional[Dict[str, Any]]:
    """Ask DeepSeek to extract a reference from a messy transcript.

    Returns ``{"book": str, "chapter": int, "verse": int | None}`` or ``None``
    when the fallback is disabled, the key is missing, the request fails, or
    the transcript contains no reference.
    """
    text = (transcript_text or "").strip()
    if not text or not is_available():
        return None

    client = _make_client()
    if client is None:
        return None

    try:
        response = client.chat.completions.create(
            model=config.DEEPSEEK_MODEL,
            messages=[
                {"role": "system", "content": SYSTEM_PROMPT},
                {"role": "user", "content": f'Transcript: "{text}"'},
            ],
            response_format={"type": "json_object"},
            temperature=0,
            # The JSON payload is tiny, but reasoning models can consume part
            # of the budget before emitting it. Leave headroom so the closing
            # brace is never truncated.
            max_tokens=200,
        )
        content = response.choices[0].message.content or ""
    except Exception as exc:  # network, auth, rate limits, model errors
        LOGGER.warning("DeepSeek extraction failed: %s", exc)
        return None

    data = _load_json(content)
    if data is None:
        return None

    marker = data.get("reference")
    if isinstance(marker, str) and marker.strip().upper() == "NONE":
        LOGGER.debug("DeepSeek found no reference in %r", text)
        return None

    book = _canonical_book(data.get("book"))
    chapter = _as_positive_int(data.get("chapter"))
    verse = _as_positive_int(data.get("verse"))

    if book is None or chapter is None:
        LOGGER.warning(
            "DeepSeek returned an unusable reference: %r", data
        )
        return None

    return {"book": book, "chapter": chapter, "verse": verse}
