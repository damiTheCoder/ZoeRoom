"""Phonetic normalization for Bible references spoken through ASR.

Deepgram Nova-3 transcribes naturally spoken references in verbose forms such
as ``"the book of Matthew chapter four one to chapter four verse eight"`` or
misheard book names such as ``"leukogenesis"`` (Luke + Genesis).  This module
applies a deterministic set of safe replacements before the scripture parser
runs:

* strips ``"book of"`` / ``"the book of"`` lead-ins
* converts spoken cardinal numbers to digits (up to the hundreds/thousands)
* converts ordinal prefixes before numbered books (First -> 1, etc.)
* normalizes chapter/verse shorthand (``ch``, ``cha``, ``vs``, ``v`` ...)
* collapses redundant repeated chapter phrases to the final ``chapter X verse Y``
* repairs common ASR book-name misrecognitions

The functions are pure and cheap, so they are safe to call on every 80 ms
partial.  ``normalize_text`` is idempotent.
"""

from __future__ import annotations

import re
from typing import Dict, List, Optional, Set, Tuple


def _match_case(source: str, replacement: str) -> str:
    """Give ``replacement`` the same casing style as the matched text."""
    if not replacement:
        return replacement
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


# ---------------------------------------------------------------------------
# Spoken-number conversion
# ---------------------------------------------------------------------------

_NUMBER_UNITS: Dict[str, int] = {
    "one": 1,
    "two": 2,
    "three": 3,
    "four": 4,
    "five": 5,
    "six": 6,
    "seven": 7,
    "eight": 8,
    "nine": 9,
}
_NUMBER_TEENS: Dict[str, int] = {
    "ten": 10,
    "eleven": 11,
    "twelve": 12,
    "thirteen": 13,
    "fourteen": 14,
    "fifteen": 15,
    "sixteen": 16,
    "seventeen": 17,
    "eighteen": 18,
    "nineteen": 19,
}
_NUMBER_TENS: Dict[str, int] = {
    "twenty": 20,
    "thirty": 30,
    "forty": 40,
    "fifty": 50,
    "sixty": 60,
    "seventy": 70,
    "eighty": 80,
    "ninety": 90,
}
_NUMBER_WORDS: Set[str] = (
    set(_NUMBER_UNITS) | set(_NUMBER_TEENS) | set(_NUMBER_TENS)
    | {"hundred", "thousand"}
)
_NUMBER_WORD_RE = re.compile(r"[A-Za-z]+")
_NUMBER_GAP_RE = re.compile(r"[\s\-]*")


def _convert_spoken_numbers(text: str) -> str:
    """Rewrite spoken cardinal number phrases as digits.

    Handles ``one``..``nineteen``, tens, hyphenated/spaced compounds such as
    ``twenty-one`` / ``twenty one`` / ``thirty one``, and hundreds/thousands
    (``one hundred nineteen`` -> ``119``).  Separate cardinals such as
    ``chapter four one`` stay as ``4 1`` instead of being summed.  Single-letter
    ``O`` in ordinary prose is deliberately left untouched.
    """
    matches = list(_NUMBER_WORD_RE.finditer(text))
    if not matches:
        return text

    def gap_ok(position: int) -> bool:
        if position <= 0 or position >= len(matches):
            return False
        gap = text[matches[position - 1].end() : matches[position].start()]
        return bool(_NUMBER_GAP_RE.fullmatch(gap))

    def word_at(position: int) -> Optional[str]:
        if 0 <= position < len(matches):
            return matches[position].group(0).lower()
        return None

    def small_number(position: int) -> Tuple[Optional[int], int]:
        if position >= len(matches) or (position > 0 and not gap_ok(position)):
            return None, position
        word = word_at(position)
        if word in _NUMBER_UNITS:
            return _NUMBER_UNITS[word], position + 1
        if word in _NUMBER_TEENS:
            return _NUMBER_TEENS[word], position + 1
        if word in _NUMBER_TENS:
            value = _NUMBER_TENS[word]
            next_position = position + 1
            if (
                next_position < len(matches)
                and gap_ok(next_position)
                and word_at(next_position) in _NUMBER_UNITS
            ):
                unit = _NUMBER_UNITS[word_at(next_position) or ""]
                if 1 <= unit <= 9:
                    value += unit
                    next_position += 1
            return value, next_position
        return None, position

    def number_value(position: int) -> Tuple[Optional[int], int]:
        value, next_position = small_number(position)
        if value is None:
            return None, position
        if next_position < len(matches) and gap_ok(next_position):
            following = word_at(next_position)
            if following == "hundred":
                value *= 100
                next_position += 1
                if (
                    next_position + 1 < len(matches)
                    and gap_ok(next_position)
                    and word_at(next_position) == "and"
                    and gap_ok(next_position + 1)
                ):
                    next_position += 1
                if next_position < len(matches) and gap_ok(next_position):
                    sub, sub_end = small_number(next_position)
                    if sub is not None:
                        value += sub
                        next_position = sub_end
            elif following == "thousand":
                value *= 1000
                next_position += 1
                if (
                    next_position + 1 < len(matches)
                    and gap_ok(next_position)
                    and word_at(next_position) == "and"
                    and gap_ok(next_position + 1)
                ):
                    next_position += 1
                if next_position < len(matches) and gap_ok(next_position):
                    sub, sub_end = number_value(next_position)
                    if sub is not None:
                        value += sub
                        next_position = sub_end
        return value, next_position

    chunks: List[str] = []
    last_end = 0
    index = 0
    while index < len(matches):
        if word_at(index) not in _NUMBER_WORDS:
            index += 1
            continue
        value, next_index = number_value(index)
        if value is not None and next_index > index:
            chunks.append(text[last_end : matches[index].start()])
            chunks.append(str(value))
            last_end = matches[next_index - 1].end()
            index = next_index
        else:
            index += 1

    if not chunks:
        return text
    chunks.append(text[last_end:])
    return "".join(chunks)


# ---------------------------------------------------------------------------
# Ordinal book prefixes
# ---------------------------------------------------------------------------

_ORDINAL_BOOK_BASES = (
    "samuel|sam|kings|kgs|ki|chronicles|chron|chr|corinthians|cor|"
    "thessalonians|thess|timothy|tim|peter|pet|john|jn|jhn"
)
_ORDINAL_PREFIX_RE = re.compile(
    rf"\b(first|1st|second|2nd|third|3rd)\b(?=\s+(?:book\s+of\s+)?"
    rf"(?:{_ORDINAL_BOOK_BASES})\b)",
    re.IGNORECASE,
)
_ORDINAL_VALUES = {
    "first": "1",
    "1st": "1",
    "second": "2",
    "2nd": "2",
    "third": "3",
    "3rd": "3",
}


def _expand_ordinal_prefixes(text: str) -> str:
    def replace(match: re.Match[str]) -> str:
        return _ORDINAL_VALUES[match.group(1).lower()]

    return _ORDINAL_PREFIX_RE.sub(replace, text)


# ---------------------------------------------------------------------------
# Redundant repeated chapter range phrases
# ---------------------------------------------------------------------------

# "chapter four one to chapter four verse eight" (after number conversion)
# is redundant: the final "chapter 4 verse 8" is the actual reference.
_REPEATED_CHAPTER_RANGE_RE = re.compile(
    r"\b(?:chapter|ch)\s+\d+\s*[:.]?\s*"
    r"(?:(?:verse|vs|v)\s*)?\d+\s*"
    r"(?:to|through|thru|until|till|-|–|—)\s*"
    r"((?:chapter|ch)\s+\d+\s*[:.]?\s*"
    r"(?:(?:verse|vs|v)\s*)?\d+)\b",
    re.IGNORECASE,
)


def _collapse_repeated_chapter_ranges(text: str) -> str:
    previous = None
    current = text
    while previous != current:
        previous = current
        current = _REPEATED_CHAPTER_RANGE_RE.sub(r"\1", current)
    return current


# Ordered from most specific to least specific.  The first entry recovers the
# common ASR error where "Second Corinthians" is heard as "five Corinthians";
# 2 Corinthians 5:17 is also a real verse, unlike the nonexistent 1 Cor 5:17.
_RULES: List[Tuple[str, str]] = [
    (r"\b(?:the\s+)?book\s+of\s+", ""),
    # Deepgram can run "Luke" + "Genesis" together as one token.
    (r"\bleukogenesis\b", "luke genesis"),
    (r"\b(?:5|five)\s+cor(?:inthians)?\b", "2 corinthians"),
    (r"\b(?:1st|first)\s+cor(?:inthians)?\b", "1 corinthians"),
    (r"\b(?:2nd|second)\s+cor(?:inthians)?\b", "2 corinthians"),
    (r"\b(?:3rd|third)\s+cor(?:inthians)?\b", "3 corinthians"),
    (r"\bcor(?:inthians)?\b", "corinthians"),
    (r"\bcha\b|\bch\b|\bchap\b|\bchapt\b|\bchs\b", "chapter"),
    (r"\bvers\b|\bvrs\b|\bvs\b|\bv\b", "verse"),
]


def normalize_text(text: str) -> str:
    """Apply the phonetic reference dictionary to ``text``.

    The replacements are word-bounded and case-aware, so streaming uppercase
    text stays uppercase and ordinary sermon words are left alone.  Spoken
    numbers are converted to digits so the parser and UI share one canonical
    reference format.
    """
    normalized = text or ""
    for pattern, replacement in _RULES:
        normalized = _replace(pattern, replacement, normalized)
    normalized = _expand_ordinal_prefixes(normalized)
    normalized = _convert_spoken_numbers(normalized)
    normalized = _collapse_repeated_chapter_ranges(normalized)
    return normalized


# ---------------------------------------------------------------------------
# Phonetic book-name dictionary (all 66 books + aliases)
# ---------------------------------------------------------------------------


def phonetic_key(value: str) -> str:
    """Return a coarse consonant skeleton for a book name or token."""
    letters = re.sub(r"[^a-z]", "", (value or "").lower())
    if not letters:
        return ""
    letters = (
        letters.replace("ph", "f")
        .replace("ck", "k")
        .replace("qu", "k")
        .replace("x", "ks")
        .replace("c", "k")
        .replace("q", "k")
        .replace("z", "s")
        .replace("v", "f")
    )
    key = letters[0]
    for character in letters[1:]:
        if character in "aeiouyhw":
            continue
        if character != key[-1]:
            key += character
    return key


_PHONETIC_BOOKS: Optional[Dict[str, Set[str]]] = None


def phonetic_book_dictionary() -> Dict[str, Set[str]]:
    """Map phonetic keys for every canonical book and common alias."""
    global _PHONETIC_BOOKS
    if _PHONETIC_BOOKS is None:
        from scripture_parser import _ALIAS_TO_BOOK

        index: Dict[str, Set[str]] = {}
        for alias, book in _ALIAS_TO_BOOK.items():
            key = " ".join(phonetic_key(token) for token in alias)
            if key.strip():
                index.setdefault(key, set()).add(book)
        _PHONETIC_BOOKS = index
    return _PHONETIC_BOOKS


def replacement_count() -> int:
    """Expose the dictionary size for diagnostics and tests."""
    return len(_RULES)
