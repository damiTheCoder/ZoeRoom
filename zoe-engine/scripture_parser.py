"""Deterministic scripture-reference parser for Zoe Engine.

This module contains **no** LLM calls.  It turns a short piece of English
transcript into a single, unambiguous reference of the form::

    {"book": "John", "chapter": 3, "verse_start": 16, "verse_end": 18}

A single verse has ``verse_start == verse_end``.  A chapter-only reference
uses ``verse_start = 1`` and ``verse_end = 999``; the Java backend caps the
end at the real last verse of the chapter.

The parser understands:

* written references: ``John 3:16``, ``John 3.16``, ``John 3 16``
* verse ranges: ``John 3:16-18``, ``John 3:16 to 18``,
  ``John 3:16 through 18``
* chapter-only references: ``Psalm 23``, ``John 3``
* spoken numbers: ``John three sixteen``, ``chapter three verse sixteen``
* spoken separators: ``three colon sixteen``, ``three dot sixteen``,
  ``three point sixteen``
* all 66 canonical book names, common abbreviations and a curated set of
  likely ASR misrecognitions (``jn``, ``first corinthians``, ``revelations``…)

Comma lists (``John 3:16,17``) are still rejected with a warning: they are
ambiguous without a UI for multi-reference selection.

The public API is :func:`extract_reference` plus the metadata-aware
:func:`extract_reference_with_metadata` used by the confidence gate.
"""

from __future__ import annotations

import logging
import re
from dataclasses import dataclass
from typing import Dict, List, Optional, Tuple

LOGGER = logging.getLogger("zoe.scripture")

# ---------------------------------------------------------------------------
# Canonical book names -- these match the King James Version shipped with the
# Zoe Studio test workspace, so the HTTP call resolves cleanly on the Java side.
# ---------------------------------------------------------------------------

CANONICAL_BOOKS: Tuple[str, ...] = (
    "Genesis", "Exodus", "Leviticus", "Numbers", "Deuteronomy", "Joshua",
    "Judges", "Ruth", "1 Samuel", "2 Samuel", "1 Kings", "2 Kings",
    "1 Chronicles", "2 Chronicles", "Ezra", "Nehemiah", "Esther", "Job",
    "Psalms", "Proverbs", "Ecclesiastes", "Song of Solomon", "Isaiah",
    "Jeremiah", "Lamentations", "Ezekiel", "Daniel", "Hosea", "Joel", "Amos",
    "Obadiah", "Jonah", "Micah", "Nahum", "Habakkuk", "Zephaniah", "Haggai",
    "Zechariah", "Malachi", "Matthew", "Mark", "Luke", "John", "Acts",
    "Romans", "1 Corinthians", "2 Corinthians", "Galatians", "Ephesians",
    "Philippians", "Colossians", "1 Thessalonians", "2 Thessalonians",
    "1 Timothy", "2 Timothy", "Titus", "Philemon", "Hebrews", "James",
    "1 Peter", "2 Peter", "1 John", "2 John", "3 John", "Jude", "Revelation",
)

# Abbreviations keyed by the *base* name (without a numeric prefix).
_BASE_ABBREVIATIONS: Dict[str, List[str]] = {
    "genesis": ["gen"],
    "exodus": ["ex", "exo", "exod"],
    "leviticus": ["lev"],
    "numbers": ["num"],
    "deuteronomy": ["deut", "dt"],
    "joshua": ["josh"],
    "judges": ["judg", "jdg"],
    "ruth": [],
    "samuel": ["sam"],
    "kings": ["kgs", "ki"],
    "chronicles": ["chron", "chr"],
    "ezra": ["ezr"],
    "nehemiah": ["neh"],
    "esther": ["esth"],
    "job": [],
    "psalms": ["ps", "psa", "psalm", "pslm", "salm", "salms", "psm", "pss"],
    "proverbs": ["prov", "pro"],
    "ecclesiastes": ["eccl", "eccles", "ec"],
    "song of solomon": ["song of songs", "song", "canticles", "song solomon"],
    "isaiah": ["isa"],
    "jeremiah": ["jer"],
    "lamentations": ["lam"],
    "ezekiel": ["ezek", "eze"],
    "daniel": ["dan"],
    "hosea": ["hos"],
    "joel": [],
    "amos": [],
    "obadiah": ["obad"],
    "jonah": ["jon"],
    "micah": ["mic"],
    "nahum": ["nah"],
    "habakkuk": ["hab", "habakuk", "habbacuc"],
    "zephaniah": ["zeph"],
    "haggai": ["hag"],
    "zechariah": ["zech", "zecharia"],
    "malachi": ["mal"],
    "matthew": ["matt", "mt", "mat"],
    "mark": ["mk", "marc"],
    "luke": ["lk", "luc"],
    "john": ["jn", "jhn"],
    "acts": ["act", "acts of the apostles"],
    "romans": ["rom"],
    "corinthians": ["cor", "corinth"],
    "galatians": ["gal", "galations"],
    "ephesians": ["eph", "ephesian"],
    "philippians": ["phil", "philipians", "philippian", "philipian"],
    "colossians": ["col", "colosians", "colossian"],
    "thessalonians": ["thess", "thessalonian"],
    "timothy": ["tim"],
    "titus": ["tit"],
    "philemon": ["phlm", "philem", "philemon"],
    "hebrews": ["heb", "hebrew"],
    "james": ["jas"],
    "peter": ["pet"],
    "jude": ["jud"],
    "revelation": ["rev", "revelations", "revelation of john", "apocalypse"],
}

# Extra full-name variants that are not simple abbreviations.
_EXTRA_ALIASES: Dict[str, List[str]] = {
    "Psalms": ["psalm", "the psalms"],
    "Song of Solomon": ["song of songs", "canticles", "song solomon"],
    "Revelation": ["revelations", "revelation of john", "the revelation", "apocalypse"],
    "Acts": ["acts of the apostles"],
    "Ecclesiastes": ["the preacher"],
}

_NUMERIC_PREFIXES = {
    "1": ["1", "first", "one", "i", "1st"],
    "2": ["2", "second", "two", "ii", "2nd"],
    "3": ["3", "third", "three", "iii", "3rd"],
}

_NUMBER_PREFIX_RE = re.compile(r"^([123])\s+(.+)$")


def _alias_tokens(alias: str) -> Tuple[str, ...]:
    """Split an alias into lower-case alphanumeric tokens."""
    return tuple(re.findall(r"[a-z0-9]+", alias.lower()))


def _build_aliases() -> Dict[Tuple[str, ...], str]:
    aliases: Dict[Tuple[str, ...], str] = {}

    def add(alias: str, book: str) -> None:
        key = _alias_tokens(alias)
        if key:
            aliases.setdefault(key, book)

    for book in CANONICAL_BOOKS:
        lower = book.lower()
        add(lower, book)

        match = _NUMBER_PREFIX_RE.match(lower)
        if match:
            number, base = match.group(1), match.group(2)
            bases = [base] + _BASE_ABBREVIATIONS.get(base, [])
            for variant in bases:
                for prefix in _NUMERIC_PREFIXES[number]:
                    add(f"{prefix} {variant}", book)
        else:
            for abbrev in _BASE_ABBREVIATIONS.get(lower, []):
                add(abbrev, book)

        for extra in _EXTRA_ALIASES.get(book, []):
            add(extra, book)

    return aliases


_ALIAS_TO_BOOK: Dict[Tuple[str, ...], str] = _build_aliases()
_ALIASES_BY_LENGTH: List[Tuple[Tuple[str, ...], str]] = sorted(
    _ALIAS_TO_BOOK.items(), key=lambda item: len(item[0]), reverse=True
)


def _levenshtein(left: str, right: str) -> int:
    """Small edit-distance helper used for fuzzy book-name recovery."""
    if left == right:
        return 0
    if not left:
        return len(right)
    if not right:
        return len(left)
    if len(left) > len(right):
        left, right = right, left
    previous = list(range(len(left) + 1))
    for row, right_char in enumerate(right, start=1):
        current = [row]
        for column, left_char in enumerate(left, start=1):
            cost = 0 if left_char == right_char else 1
            current.append(
                min(
                    current[column - 1] + 1,
                    previous[column] + 1,
                    previous[column - 1] + cost,
                )
            )
        previous = current
    return previous[-1]


def _phonetic_key(value: str) -> str:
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


# All 66 canonical books and their common aliases feed the fuzzy index.
_FUZZY_ALIASES: List[Tuple[Tuple[str, ...], str, str, str]] = []
for _alias, _book in _ALIAS_TO_BOOK.items():
    _joined = "".join(_alias)
    if not _joined.isalpha() or len(_joined) < 4:
        continue
    _FUZZY_ALIASES.append(
        (_alias, _joined, _phonetic_key(_joined), _book)
    )
_FUZZY_ALIASES.sort(key=lambda item: len(item[1]), reverse=True)

_SINGLE_WORD_ALIASES: List[str] = sorted(
    {
        alias[0]
        for alias in _ALIAS_TO_BOOK
        if len(alias) == 1 and alias[0].isalpha() and len(alias[0]) >= 4
    },
    key=len,
    reverse=True,
)

def _reference_number_follows(tokens: List["_Token"], index: int) -> bool:
    """True when a candidate book token is followed by reference numbers."""
    limit = min(len(tokens), index + 8)
    for probe in range(index, limit):
        token = tokens[probe]
        if token.kind == "num":
            return True
        if token.kind in ("sep", "dot", "range", "list"):
            continue
        if token.kind == "word":
            if token.norm in _NUMBER_WORDS:
                return True
            if (
                token.norm in _FILLERS
                or token.norm in _SEPARATOR_WORDS
                or token.norm in _RANGE_WORDS
                or token.norm in _LIST_WORDS
                or token.norm in _CHAPTER_WORDS
                or token.norm in _VERSE_WORDS
            ):
                continue
            return False
        return False
    return False


def _expand_fuzzy_composite_tokens(tokens: List["_Token"]) -> List["_Token"]:
    """Split run-together book names such as ``leukogenesis`` into parts.

    ``leukogenesis`` ends with the exact alias ``genesis``; splitting it into
    ``leuko`` + ``genesis`` lets the parser recover Genesis 1:4 even when the
    leading phonetic fragment is not a valid book on its own.
    """
    expanded: List[_Token] = []
    for token in tokens:
        if token.kind != "word" or len(token.norm) < 6 or token.norm.isdigit():
            expanded.append(token)
            continue
        suffix = next(
            (
                alias
                for alias in _SINGLE_WORD_ALIASES
                if len(token.norm) > len(alias) + 1
                and token.norm.endswith(alias)
            ),
            None,
        )
        if suffix is None:
            expanded.append(token)
            continue
        prefix = token.norm[: -len(suffix)]
        expanded.append(
            _Token(token.text, prefix, token.start, token.end, "word")
        )
        expanded.append(
            _Token(token.text, suffix, token.start, token.end, "word")
        )
    return expanded


def _collapse_repeated_chapters(tokens: List["_Token"]) -> List["_Token"]:
    """Keep the final chapter phrase in ``chapter X ... to chapter Y ...``.

    The operation works on the token stream and keeps the surviving tokens'
    original character spans, so metadata offsets still map back to the
    transcript for confidence gating.
    """
    markers = [
        index
        for index, token in enumerate(tokens)
        if token.kind == "word" and token.norm in _CHAPTER_WORDS
    ]
    if len(markers) < 2:
        return tokens

    remove = set()
    previous_marker: Optional[int] = None
    for marker in markers:
        if previous_marker is not None:
            between = tokens[previous_marker + 1 : marker]
            has_number = any(
                token.kind == "num"
                or (token.kind == "word" and token.norm in _NUMBER_WORDS)
                for token in between
            )
            all_glue = all(
                token.kind in ("num", "sep", "dot", "range", "list")
                or (
                    token.kind == "word"
                    and (
                        token.norm in _NUMBER_WORDS
                        or token.norm in _FILLERS
                        or token.norm in _SEPARATOR_WORDS
                        or token.norm in _RANGE_WORDS
                        or token.norm in _LIST_WORDS
                        or token.norm in _CHAPTER_WORDS
                        or token.norm in _VERSE_WORDS
                    )
                )
                for token in between
            )
            if between and has_number and all_glue:
                remove.update(range(previous_marker, marker))
        previous_marker = marker

    if not remove:
        return tokens
    return [
        token for index, token in enumerate(tokens) if index not in remove
    ]

# ---------------------------------------------------------------------------
# Spoken-number vocabulary
# ---------------------------------------------------------------------------

_UNITS: Dict[str, int] = {
    "zero": 0, "oh": 0, "o": 0,
    "one": 1, "two": 2, "three": 3, "four": 4, "five": 5,
    "six": 6, "seven": 7, "eight": 8, "nine": 9,
}
_TEENS: Dict[str, int] = {
    "ten": 10, "eleven": 11, "twelve": 12, "thirteen": 13,
    "fourteen": 14, "fifteen": 15, "sixteen": 16, "seventeen": 17,
    "eighteen": 18, "nineteen": 19,
}
_TENS: Dict[str, int] = {
    "twenty": 20, "thirty": 30, "forty": 40, "fifty": 50,
    "sixty": 60, "seventy": 70, "eighty": 80, "ninety": 90,
}
_NUMBER_WORDS = set(_UNITS) | set(_TEENS) | set(_TENS) | {"hundred", "thousand"}

_CHAPTER_WORDS = {
    "chapter", "chapters", "ch", "cha", "chap", "chapt", "chs",
}
_VERSE_WORDS = {
    "verse", "verses", "vs", "v", "vv", "vers", "vrs",
}
_FILLERS = {
    "chapter", "chapters", "verse", "verses", "vs", "v", "vv",
    "ch", "cha", "chap", "chapt", "chs", "vers", "vrs",
    "book", "the", "of", "please",
    "turn", "turning", "go", "going", "open", "opening", "read", "reading",
    "let", "lets", "let's", "us", "at", "now", "and", "a", "an", "to",
    "look", "looking", "find", "finding", "says", "say", "said",
}
# "to" is deliberately *not* in the filler set for range detection below;
# it is removed here only when it is not between two numbers.  The item
# builder handles that distinction.

_SEPARATOR_WORDS = {"colon", "dot", "point"}
_RANGE_WORDS = {"to", "through", "thru", "until", "till", "dash", "hyphen"}
_LIST_WORDS = {"and", "plus", "also"}

_FUZZY_SKIP_WORDS = _FILLERS | _SEPARATOR_WORDS | _RANGE_WORDS | _LIST_WORDS | {
    "with", "me", "my", "our", "we", "us", "is", "are", "was", "were",
    "be", "been", "being", "so", "okay", "ok", "oh", "o", "dot", "colon",
    "point", "bible", "scripture", "scriptures", "verse", "verses",
    "chapter", "chapters", "back", "later", "then", "this", "that", "these",
    "those", "it", "its", "as", "if", "not", "no", "yes", "will", "can",
}

# ---------------------------------------------------------------------------
# Tokenizer
# ---------------------------------------------------------------------------

_TOKEN_RE = re.compile(r"\d+[A-Za-z]*|[A-Za-z]+(?:'[A-Za-z]+)?|[:.,\-]")


@dataclass(frozen=True)
class _Token:
    text: str
    norm: str
    start: int
    end: int
    kind: str  # word | num | sep | dot | list | range


def _tokenize(text: str) -> List[_Token]:
    # Treat en/em dashes as plain hyphens so ranges survive ASR punctuation.
    text = text.replace("–", "-").replace("—", "-")
    tokens: List[_Token] = []
    for match in _TOKEN_RE.finditer(text):
        raw = match.group(0)
        start, end = match.span()
        if raw.isdigit():
            tokens.append(_Token(raw, raw, start, end, "num"))
        elif raw == ":":
            tokens.append(_Token(raw, raw, start, end, "sep"))
        elif raw == ".":
            tokens.append(_Token(raw, raw, start, end, "dot"))
        elif raw == ",":
            tokens.append(_Token(raw, raw, start, end, "list"))
        elif raw == "-":
            # A hyphen between letters is a word joiner (song-of-solomon);
            # a hyphen next to digits is a range (3-16, or 3 - 16).
            before = text[start - 1] if start > 0 else ""
            after = text[end] if end < len(text) else ""
            if before.isdigit() or after.isdigit():
                tokens.append(_Token(raw, raw, start, end, "range"))
            else:
                # Look past any spaces around the hyphen.
                left = start - 1
                while left >= 0 and text[left].isspace():
                    left -= 1
                right = end
                while right < len(text) and text[right].isspace():
                    right += 1
                if (
                    left >= 0
                    and right < len(text)
                    and text[left].isdigit()
                    and text[right].isdigit()
                ):
                    tokens.append(_Token(raw, raw, start, end, "range"))
            # otherwise drop it from the token stream
        else:
            tokens.append(_Token(raw, raw.lower(), start, end, "word"))
    return tokens


# ---------------------------------------------------------------------------
# Book matching
# ---------------------------------------------------------------------------


def _match_book_exact(
    tokens: List[_Token], index: int
) -> Optional[Tuple[str, int]]:
    for alias, book in _ALIASES_BY_LENGTH:
        length = len(alias)
        if index + length > len(tokens):
            continue
        matched = True
        for offset in range(length):
            token = tokens[index + offset]
            if token.kind not in ("word", "num") or token.norm != alias[offset]:
                matched = False
                break
        if matched:
            return book, index + length
    return None


def _match_book(tokens: List[_Token], index: int) -> Optional[Tuple[str, int]]:
    exact = _match_book_exact(tokens, index)
    if exact is not None:
        return exact

    # Fuzzy phonetic/Levenshtein matching for a small window of words, but
    # only when the candidate is actually followed by a reference number.
    best: Optional[Tuple[int, int, str, int]] = None
    for length in (1, 2, 3):
        end = index + length
        if end > len(tokens):
            break
        window = tokens[index:end]
        if any(token.kind not in ("word", "num") for token in window):
            continue
        first_norm = window[0].norm
        if first_norm in _FUZZY_SKIP_WORDS or first_norm in _FILLERS:
            continue
        candidate = "".join(token.norm for token in window)
        if not candidate or candidate.isdigit():
            continue
        if not _reference_number_follows(tokens, end):
            continue
        candidate_phonetic = _phonetic_key(candidate)
        for alias, joined, alias_phonetic, book in _FUZZY_ALIASES:
            if len(alias) != length or candidate == joined:
                continue
            longest = max(len(candidate), len(joined))
            if longest < 4:
                continue
            distance = _levenshtein(candidate, joined)
            threshold = 2 if longest >= 7 else 1
            phonetic_match = (
                candidate_phonetic == alias_phonetic
                and abs(len(candidate) - len(joined)) <= 2
            )
            if distance > threshold:
                if not (phonetic_match and longest >= 5 and distance <= 2):
                    continue
            score = (distance, -len(joined))
            if best is None or score < (best[0], best[1]):
                best = (distance, -len(joined), book, end)
        if best is not None:
            return best[2], best[3]
    return None


# ---------------------------------------------------------------------------
# Spoken numbers
# ---------------------------------------------------------------------------


def _small_number(tokens: List[_Token], index: int) -> Tuple[Optional[int], int]:
    if index >= len(tokens):
        return None, index
    word = tokens[index].norm
    if word in _UNITS:
        return _UNITS[word], index + 1
    if word in _TEENS:
        return _TEENS[word], index + 1
    if word in _TENS:
        value = _TENS[word]
        next_index = index + 1
        if next_index < len(tokens) and tokens[next_index].norm in _UNITS:
            unit = _UNITS[tokens[next_index].norm]
            if 1 <= unit <= 9:
                value += unit
                next_index += 1
        return value, next_index
    return None, index


def _number_value(tokens: List[_Token], index: int) -> Tuple[Optional[int], int]:
    """Consume one maximal spoken number phrase, e.g. 'one hundred nineteen'."""
    if index >= len(tokens):
        return None, index

    word = tokens[index].norm
    if word == "hundred":
        value, next_index = 100, index + 1
    elif word == "thousand":
        value, next_index = 1000, index + 1
    else:
        value, next_index = _small_number(tokens, index)
        if value is None:
            return None, index
        if next_index < len(tokens) and tokens[next_index].norm == "hundred":
            value *= 100
            next_index += 1
            if next_index < len(tokens) and tokens[next_index].norm == "and":
                next_index += 1
            sub, sub_index = _small_number(tokens, next_index)
            if sub is not None:
                value += sub
                next_index = sub_index
        elif next_index < len(tokens) and tokens[next_index].norm == "thousand":
            value *= 1000
            next_index += 1
            if next_index < len(tokens) and tokens[next_index].norm == "and":
                next_index += 1
            sub, sub_index = _number_value(tokens, next_index)
            if sub is not None:
                value += sub
                next_index = sub_index

    return value, next_index


# ---------------------------------------------------------------------------
# Reference parsing
# ---------------------------------------------------------------------------


@dataclass
class _Item:
    kind: str  # num | sep | dot | range | list
    value: object
    token_start: int
    token_end: int  # exclusive


def _build_items(tokens: List[_Token], start: int) -> List[_Item]:
    items: List[_Item] = []
    index = start
    while index < len(tokens):
        token = tokens[index]

        if token.kind == "word":
            number, next_index = _number_value(tokens, index)
            if number is not None:
                items.append(_Item("num", number, index, next_index))
                index = next_index
                continue

            if token.norm in _SEPARATOR_WORDS:
                items.append(_Item("sep", ":", index, index + 1))
                index += 1
                continue

            if token.norm in _RANGE_WORDS:
                items.append(_Item("range", token.norm, index, index + 1))
                index += 1
                continue

            if token.norm in _LIST_WORDS:
                # "chapter three and verse sixteen" is a spoken connector,
                # not a comma list.  Look past it for chapter/verse.
                look = index + 1
                while look < len(tokens) and tokens[look].norm == "the":
                    look += 1
                if look < len(tokens) and tokens[look].norm in (
                    "chapter", "chapters", "verse", "verses",
                ):
                    index += 1
                    continue
                # "and" only makes a list when a number follows it.  In
                # "John 3:16 and later Romans 8:28" it is just a sentence
                # connector, so the reference ends here.
                next_is_number = False
                if look < len(tokens):
                    if tokens[look].kind == "num":
                        next_is_number = True
                    elif tokens[look].kind == "word":
                        probe, _ = _number_value(tokens, look)
                        next_is_number = probe is not None
                if not next_is_number:
                    break
                items.append(_Item("list", token.norm, index, index + 1))
                index += 1
                continue

            if token.norm in _FILLERS:
                # "to" is only a filler when it is not acting as a range.
                if token.norm == "to":
                    prev_is_number = bool(items and items[-1].kind == "num")
                    next_is_number = False
                    if index + 1 < len(tokens):
                        probe, _ = _number_value(tokens, index + 1)
                        next_is_number = probe is not None
                    if prev_is_number and next_is_number:
                        items.append(_Item("range", "to", index, index + 1))
                        index += 1
                        continue
                index += 1
                continue

            # A real word that is not part of the reference ends the phrase.
            break

        if token.kind == "num":
            items.append(_Item("num", int(token.norm), index, index + 1))
        elif token.kind == "sep":
            items.append(_Item("sep", ":", index, index + 1))
        elif token.kind == "dot":
            items.append(_Item("dot", ".", index, index + 1))
        elif token.kind == "list":
            # A comma after the chapter ("chapter three, verse sixteen") is a
            # spoken pause, not a list.  A comma followed by another number
            # ("3:16,17") is a real list and is kept.
            look = index + 1
            while look < len(tokens) and tokens[look].norm == "the":
                look += 1
            if look < len(tokens) and tokens[look].norm in (
                "chapter", "chapters", "verse", "verses",
            ):
                index += 1
                continue
            items.append(_Item("list", ",", index, index + 1))
        elif token.kind == "range":
            items.append(_Item("range", "-", index, index + 1))
        index += 1
    return items


def _reject(kind: str, raw: str, detail: str = "") -> Dict[str, object]:
    return {
        "_rejected": True,
        "kind": kind,
        "raw": raw,
        "_detail": detail,
    }


_REJECTION_MESSAGES = {
    "list": "Rejected comma/list reference: %r",
    "invalid": "Rejected invalid reference: %r (%s)",
}


def _log_rejection(result: Dict[str, object]) -> None:
    kind = str(result.get("kind", ""))
    raw = result.get("raw", "")
    message = _REJECTION_MESSAGES.get(kind, "Rejected reference: %r")
    if kind == "invalid":
        LOGGER.warning(message, raw, result.get("_detail", ""))
    else:
        LOGGER.warning(message, raw)


def _parse_after(
    text: str, tokens: List[_Token], book: str, book_start: int, book_end: int
) -> Optional[Dict[str, object]]:
    items = _build_items(tokens, book_end)
    number_positions = [i for i, item in enumerate(items) if item.kind == "num"]
    if not number_positions:
        # A book name with no number at all is not a reference attempt.
        return None

    first = number_positions[0]
    first_item = items[first]
    raw_start = tokens[book_start].start

    def token_end(item: _Item) -> int:
        return tokens[item.token_end - 1].end

    def raw_through(item: _Item) -> str:
        return text[raw_start:token_end(item)].strip()

    def build_ranges(*extra_items: _Item) -> List[Tuple[int, int]]:
        ranges: List[Tuple[int, int]] = [
            (tokens[i].start, tokens[i].end)
            for i in range(book_start, book_end)
        ]
        for item in (first_item, *extra_items):
            ranges.extend(
                (tokens[i].start, tokens[i].end)
                for i in range(item.token_start, item.token_end)
            )
        return ranges

    # A single number is a chapter-only reference.  The Java backend fetches
    # every verse in the chapter and caps the sentinel end at the real end.
    if len(number_positions) == 1:
        chapter = int(first_item.value)
        raw_end = token_end(first_item)
        raw = raw_through(first_item)
        if not (1 <= chapter <= 150):
            return _reject("invalid", raw, f"chapter {chapter} out of range")
        return {
            "book": book,
            "chapter": chapter,
            "verse_start": 1,
            "verse_end": 999,
            "raw": raw,
            "_start": raw_start,
            "_end": raw_end,
            "_ranges": build_ranges(),
        }

    second = number_positions[1]
    second_item = items[second]
    between = items[first + 1:second]

    if any(item.kind == "list" for item in between):
        return _reject("list", raw_through(second_item))

    if any(item.kind == "range" for item in between):
        return _reject(
            "invalid",
            raw_through(second_item),
            "chapter ranges are not supported",
        )

    chapter = int(first_item.value)
    verse_start = int(second_item.value)
    verse_end = verse_start
    last_item = second_item

    following = items[second + 1:]
    if following and following[0].kind == "range":
        if len(number_positions) < 3:
            return _reject(
                "invalid", raw_through(following[0]), "range is missing an end verse"
            )

        third = number_positions[2]
        third_item = items[third]
        between_end = items[second + 1:third]
        if any(item.kind == "list" for item in between_end):
            return _reject("list", raw_through(third_item))
        if any(item.kind != "range" for item in between_end):
            return _reject(
                "invalid", raw_through(third_item), "invalid verse range"
            )

        verse_end = int(third_item.value)
        last_item = third_item
        trailing = items[third + 1:]
    else:
        trailing = following

    # Any further number means a list or a malformed second range.  Trailing
    # punctuation (".", ",") is harmless and is ignored.
    if any(item.kind == "num" for item in trailing):
        last_number = number_positions[-1]
        raw = raw_through(items[last_number])
        if any(item.kind == "list" for item in trailing):
            return _reject("list", raw)
        if any(item.kind == "range" for item in trailing):
            return _reject("invalid", raw, "unexpected text after the reference")
        return _reject("list", raw)

    raw = raw_through(last_item)
    raw_end = token_end(last_item)

    if not (1 <= chapter <= 150):
        return _reject("invalid", raw, f"chapter {chapter} out of range")
    if not (1 <= verse_start <= 176):
        return _reject("invalid", raw, f"verse {verse_start} out of range")
    if not (1 <= verse_end <= 176):
        return _reject("invalid", raw, f"verse {verse_end} out of range")
    if verse_end < verse_start:
        return _reject(
            "invalid",
            raw,
            f"verse range end {verse_end} is before start {verse_start}",
        )

    return {
        "book": book,
        "chapter": chapter,
        "verse_start": verse_start,
        "verse_end": verse_end,
        "raw": raw,
        "_start": raw_start,
        "_end": raw_end,
        "_ranges": build_ranges(second_item, *(
            (last_item,) if last_item is not second_item else ()
        )),
    }


def _extract_all(text: str) -> List[Dict[str, object]]:
    if not text or not text.strip():
        return []

    tokens = _tokenize(text)
    tokens = _expand_fuzzy_composite_tokens(tokens)
    tokens = _collapse_repeated_chapters(tokens)
    results: List[Dict[str, object]] = []
    index = 0
    while index < len(tokens):
        match = _match_book(tokens, index)
        if match is None:
            index += 1
            continue

        book, book_end = match
        result = _parse_after(text, tokens, book, index, book_end)
        if result is not None:
            results.append(result)
        # Skip the book tokens so "1 John" does not also match "John".
        index = max(book_end, index + 1)

    return results


def _extract(text: str) -> Optional[Dict[str, object]]:
    results = _extract_all(text)
    return results[-1] if results else None


def extract_references(text: str) -> List[Dict[str, object]]:
    """Return every valid reference found in ``text``, in spoken order."""
    references: List[Dict[str, object]] = []
    for result in _extract_all(text):
        if result.get("_rejected"):
            continue
        references.append(
            {
                "book": result["book"],
                "chapter": result["chapter"],
                "verse_start": result["verse_start"],
                "verse_end": result["verse_end"],
            }
        )
    return references


def extract_reference_with_metadata(text: str) -> Optional[Dict[str, object]]:
    """Parse ``text`` and keep the private character offsets used for gating.

    Returns ``{"book", "chapter", "verse_start", "verse_end", "raw",
    "_start", "_end", "_ranges"}`` or ``None``.  Only the final reference
    candidate is considered, so an earlier rejected phrase followed by a valid
    reference still succeeds.
    """
    result = _extract(text)
    if result is None:
        return None
    if result.get("_rejected"):
        _log_rejection(result)
        return None
    return result


def extract_reference(text: str) -> Optional[Dict[str, object]]:
    """Return ``{"book", "chapter", "verse_start", "verse_end"}`` or ``None``.

    A chapter-only reference has ``verse_start == 1`` and ``verse_end == 999``.
    Rejections are logged at WARNING level.  The function never raises for
    ordinary malformed input.
    """
    result = _extract(text)
    if result is None:
        return None
    if result.get("_rejected"):
        _log_rejection(result)
        return None
    return {
        "book": result["book"],
        "chapter": result["chapter"],
        "verse_start": result["verse_start"],
        "verse_end": result["verse_end"],
    }


def format_reference(reference: Dict[str, object]) -> str:
    """Format a parsed reference for the Zoe Studio endpoint.

    ``John 3:16``, ``John 3:16-18`` or ``Psalm 23`` (chapter-only).
    """
    book = reference["book"]
    chapter = int(reference["chapter"])
    start = int(reference.get("verse_start", reference.get("verse", 1)))
    end = int(reference.get("verse_end", start))
    if end >= 999:
        return f"{book} {chapter}"
    if start == end:
        return f"{book} {chapter}:{start}"
    return f"{book} {chapter}:{start}-{end}"
