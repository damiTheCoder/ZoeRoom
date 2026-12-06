"""Phonetic normalization for Bible references spoken through ASR.

SenseVoice and the streaming Zipformer sometimes clip the same words
differently ("chapter" -> "cha", "verse" -> "vers", "Corinthians" -> "cor").
This module applies a small, deterministic set of replacements before the
scripture parser runs.  It is intentionally conservative: every pattern is
word-bounded so ordinary words such as "which" or "Christ" are untouched.

The functions are pure and cheap, so they are safe to call on every 80 ms
partial.  ``normalize_text`` is idempotent.
"""

from __future__ import annotations

import re
from typing import List, Tuple


def _match_case(source: str, replacement: str) -> str:
    """Give ``replacement`` the same casing style as the matched text."""
    if source.isupper():
        return replacement.upper()
    if source.istitle():
        return replacement.title()
    return replacement


def _replace(
    pattern: str, replacement: str, text: str, flags: int = re.IGNORECASE
) -> str:
    compiled = re.compile(pattern, flags)
    return compiled.sub(
        lambda match: _match_case(match.group(0), replacement), text
    )


# Ordered from most specific to least specific.  The first entry recovers the
# common ASR error where "Second Corinthians" is heard as "five Corinthians";
# 2 Corinthians 5:17 is also a real verse, unlike the nonexistent 1 Cor 5:17.
_RULES: List[Tuple[str, str]] = [
    (r"\b(?:5|five)\s+cor(?:inthians)?\b", "2 corinthians"),
    (r"\b(?:1st|first)\s+cor(?:inthians)?\b", "1 corinthians"),
    (r"\b(?:2nd|second)\s+cor(?:inthians)?\b", "2 corinthians"),
    (r"\b(?:3rd|third)\s+cor(?:inthians)?\b", "3 corinthians"),
    (r"\bcor(?:inthians)?\b", "corinthians"),
    (r"\bcha\b|\bch\b", "chapter"),
    (r"\bchap\b|\bchapt\b", "chapter"),
    (r"\bvers\b|\bvrs\b", "verse"),
]


def normalize_text(text: str) -> str:
    """Apply the phonetic reference dictionary to ``text``.

    The replacements are word-bounded and case-aware, so streaming uppercase
    text stays uppercase and ordinary sermon words are left alone.
    """
    normalized = text or ""
    for pattern, replacement in _RULES:
        normalized = _replace(pattern, replacement, normalized)
    return normalized


def replacement_count() -> int:
    """Expose the dictionary size for diagnostics and tests."""
    return len(_RULES)
