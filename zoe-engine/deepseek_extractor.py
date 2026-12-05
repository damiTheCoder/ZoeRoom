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
from scripture_parser import CANONICAL_BOOKS, extract_reference

LOGGER = logging.getLogger("zoe.deepseek")

SYSTEM_PROMPT = (
    "You are a Bible reference extractor. First, look for explicit references "
    "(e.g., 'John 3:16'). If none exist, look for famous Bible quotes (e.g., "
    "'The Lord is my shepherd'). The input may contain speech-to-text "
    "phonetic errors (e.g., '5 Corinthians' instead of '1 Corinthians', or "
    "'first grade' instead of 'first chapter'); fix obvious phonetic errors "
    "to the closest valid Bible book. Return JSON: "
    '{"reference": "...", "kind": "direct" | "paraphrase"}.'
)

# Explicit repairs for common ASR/phonetic mistakes. The LLM normally returns
# the corrected book, but these keep the fallback useful if it echoes the raw
# ordinal back to us.
_PHONETIC_BOOK_FIXES: Dict[str, str] = {
    "5 corinthians": "1 Corinthians",
    "5th corinthians": "1 Corinthians",
    "fifth corinthians": "1 Corinthians",
    "five corinthians": "1 Corinthians",
    "i corinthians": "1 Corinthians",
    "ii corinthians": "2 Corinthians",
}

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

    fixed = _PHONETIC_BOOK_FIXES.get(key)
    if fixed:
        return fixed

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


def _phonetic_book_from_transcript(text: str) -> Optional[str]:
    """Repair ordinals that ASR reliably mishears.

    The model can still choose the wrong numbered book even when the prompt
    shows the expected repair, so keep the canonical example deterministic.
    """
    lower = (text or "").lower()
    if re.search(r"\b(?:5|five|fifth|5th)\s+corinthians\b", lower):
        return "1 Corinthians"
    return None


def _request_content(client, model: str, text: str) -> str:
    response = client.chat.completions.create(
        model=model,
        messages=[
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": f'Transcript: "{text}"'},
        ],
        response_format={"type": "json_object"},
        temperature=0,
        # deepseek-flash is a reasoning model: it spends part of the budget on
        # hidden reasoning before emitting the tiny JSON payload. 200 tokens
        # was not enough for longer transcripts, so leave room for both.
        max_tokens=1024,
    )
    return response.choices[0].message.content or ""


def _kind_from_payload(data: Dict[str, Any]) -> str:
    return (
        "paraphrase"
        if str(data.get("kind", "")).strip().lower() == "paraphrase"
        else "direct"
    )


def _fields_from_payload(
    data: Dict[str, Any], transcript_text: str
) -> Optional[Dict[str, Any]]:
    """Accept either the new reference string or the old structured payload."""
    kind = _kind_from_payload(data)
    phonetic_book = _phonetic_book_from_transcript(transcript_text)

    # The model sometimes labels a quoted verse as "direct". If the transcript
    # does not contain an explicit reference or reference vocabulary, treat it
    # as the paraphrase it is.
    if kind == "direct":
        lower = transcript_text.lower()
        explicit = extract_reference(transcript_text) is not None
        reference_vocab = bool(
            re.search(r"\b\d+\b|\bchapter\b|\bverse\b|\bbook of\b", lower)
        )
        if not explicit and not reference_vocab:
            kind = "paraphrase"

    reference = data.get("reference")
    if isinstance(reference, str) and reference.strip():
        parsed = extract_reference(reference)
        if parsed is not None:
            verse_end = int(parsed["verse_end"])
            verse = None if verse_end >= 999 else int(parsed["verse_start"])
            book = str(parsed["book"])
            if phonetic_book:
                book = phonetic_book
            return {
                "book": book,
                "chapter": int(parsed["chapter"]),
                "verse": verse,
                "kind": kind,
            }

    # Backwards-compatible structured form: {"book", "chapter", "verse"}.
    book = _canonical_book(data.get("book"))
    if phonetic_book:
        book = phonetic_book
    chapter = _as_positive_int(data.get("chapter"))
    verse = _as_positive_int(data.get("verse"))
    if book is None or chapter is None:
        return None
    return {"book": book, "chapter": chapter, "verse": verse, "kind": kind}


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

    # deepseek-flash is the requested fast model, but it is a reasoning model
    # and occasionally returns an empty payload or a false NONE. Retry with
    # deepseek-chat (non-reasoning, reliable JSON) before giving up.
    models = [config.DEEPSEEK_MODEL]
    if config.DEEPSEEK_MODEL != "deepseek-chat":
        models.append("deepseek-chat")

    for index, model in enumerate(models):
        is_last = index == len(models) - 1
        try:
            content = _request_content(client, model, text)
        except Exception as exc:  # network, auth, rate limits, model errors
            LOGGER.warning("DeepSeek extraction failed (%s): %s", model, exc)
            continue

        data = _load_json(content)
        if data is None:
            continue

        marker = data.get("reference")
        if isinstance(marker, str) and marker.strip().upper() == "NONE":
            if not is_last:
                LOGGER.debug(
                    "DeepSeek (%s) found no reference; retrying with %s",
                    model,
                    models[index + 1],
                )
                continue
            LOGGER.debug("DeepSeek found no reference in %r", text)
            return None

        fields = _fields_from_payload(data, text)
        if fields is None:
            if not is_last:
                LOGGER.debug(
                    "DeepSeek (%s) returned unusable data %r; retrying with %s",
                    model,
                    data,
                    models[index + 1],
                )
                continue
            LOGGER.warning("DeepSeek returned an unusable reference: %r", data)
            return None

        return fields

    return None
