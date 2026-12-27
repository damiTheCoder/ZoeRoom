"""Unit tests for the deterministic scripture parser.

Run with either:

    python -m unittest -v test_scripture_parser
    pytest -v test_scripture_parser.py
"""

from __future__ import annotations

import unittest

from scripture_parser import (
    extract_reference,
    extract_reference_with_metadata,
    extract_references,
    format_reference,
)


class ValidReferenceTests(unittest.TestCase):
    CASES = [
        # Written single verses
        ("John 3:16", "John", 3, 16, 16),
        ("john 3:16", "John", 3, 16, 16),
        ("John 3.16", "John", 3, 16, 16),
        ("John 3 16", "John", 3, 16, 16),
        ("John chapter 3 verse 16", "John", 3, 16, 16),
        ("John 3 verse 16", "John", 3, 16, 16),
        ("John chapter three, verse sixteen.", "John", 3, 16, 16),
        ("John, chapter three, verse sixteen", "John", 3, 16, 16),
        # Spoken numbers and separators
        ("John three sixteen", "John", 3, 16, 16),
        ("John chapter three verse sixteen", "John", 3, 16, 16),
        ("John three colon sixteen", "John", 3, 16, 16),
        ("John three dot sixteen", "John", 3, 16, 16),
        ("John three point sixteen", "John", 3, 16, 16),
        ("John twenty three one", "John", 23, 1, 1),
        ("Psalm twenty three one", "Psalms", 23, 1, 1),
        # Verse ranges
        ("John 3:16-18", "John", 3, 16, 18),
        ("John 3:16 - 18", "John", 3, 16, 18),
        ("John 3:16 to 18", "John", 3, 16, 18),
        ("John 3:16 through 18", "John", 3, 16, 18),
        ("John 3.16-18", "John", 3, 16, 18),
        ("John chapter three verse sixteen through eighteen", "John", 3, 16, 18),
        ("Romans 8:28-30", "Romans", 8, 28, 30),
        ("Psalm 119:105-112", "Psalms", 119, 105, 112),
        # Chapter-only references
        ("Psalm 23", "Psalms", 23, 1, 999),
        ("Psalms 23", "Psalms", 23, 1, 999),
        ("John 3", "John", 3, 1, 999),
        ("Romans 8", "Romans", 8, 1, 999),
        ("Genesis 1", "Genesis", 1, 1, 999),
        ("Psalm chapter twenty three", "Psalms", 23, 1, 999),
        # Numbered books and aliases
        ("First Corinthians 13:4", "1 Corinthians", 13, 4, 4),
        ("1 Corinthians 13:4", "1 Corinthians", 13, 4, 4),
        ("I Corinthians 13:4", "1 Corinthians", 13, 4, 4),
        ("one corinthians thirteen four", "1 Corinthians", 13, 4, 4),
        ("1st Corinthians 13:4", "1 Corinthians", 13, 4, 4),
        ("2 Timothy 3:16", "2 Timothy", 3, 16, 16),
        ("second timothy three sixteen", "2 Timothy", 3, 16, 16),
        ("1 John 4:8", "1 John", 4, 8, 8),
        ("first john four eight", "1 John", 4, 8, 8),
        ("Third John 1:2", "3 John", 1, 2, 2),
        ("3 John 1:2", "3 John", 1, 2, 2),
        ("2 Kings 5:14", "2 Kings", 5, 14, 14),
        ("second kings five fourteen", "2 Kings", 5, 14, 14),
        ("1 Peter 5:7", "1 Peter", 5, 7, 7),
        ("2 Thessalonians 3:3", "2 Thessalonians", 3, 3, 3),
        # Abbreviations and misrecognitions
        ("jn 3:16", "John", 3, 16, 16),
        ("Jhn 3:16", "John", 3, 16, 16),
        ("Matt 5:3", "Matthew", 5, 3, 3),
        ("Exod 20:1", "Exodus", 20, 1, 1),
        ("Gen one one", "Genesis", 1, 1, 1),
        ("ps 23 1", "Psalms", 23, 1, 1),
        ("Psalm 23:1", "Psalms", 23, 1, 1),
        ("Psalms 23:1", "Psalms", 23, 1, 1),
        ("Song of Songs 2:1", "Song of Solomon", 2, 1, 1),
        ("Song of Solomon 2:1", "Song of Solomon", 2, 1, 1),
        ("Revelations 21:4", "Revelation", 21, 4, 4),
        ("Revelation 21:4", "Revelation", 21, 4, 4),
        ("philipians four thirteen", "Philippians", 4, 13, 13),
        ("Hebrews 11:1", "Hebrews", 11, 1, 1),
        ("James 1:2", "James", 1, 2, 2),
        ("Jude 1:24", "Jude", 1, 24, 24),
        # Surrounding speech
        ("turn to John 3:16", "John", 3, 16, 16),
        ("please open to Romans 8:28", "Romans", 8, 28, 28),
        ("John 3:16 for God so loved the world", "John", 3, 16, 16),
        ("let's read Nehemiah 8:10 together", "Nehemiah", 8, 10, 10),
        ("Ecclesiastes 3:1", "Ecclesiastes", 3, 1, 1),
        ("Isaiah 53:5", "Isaiah", 53, 5, 5),
        ("read Psalm 23 please", "Psalms", 23, 1, 999),
        ("turn to John 3:16 through 18", "John", 3, 16, 18),
        # Deepgram spoken formats
        ("book of Genesis one verse four", "Genesis", 1, 4, 4),
        (
            "the book of Matthew chapter four one to chapter four verse eight",
            "Matthew",
            4,
            8,
            8,
        ),
        (
            "Matthew chapter four verse one to chapter four verse eight",
            "Matthew",
            4,
            8,
            8,
        ),
        ("John ch 3 vs 16", "John", 3, 16, 16),
        ("John chapter 4 verse 1 to verse 8", "John", 4, 1, 8),
        ("John chapter twenty one verse thirty one", "John", 21, 31, 31),
        (
            "Turn with me to First Corinthians chapter five verse seventeen.",
            "1 Corinthians",
            5,
            17,
            17,
        ),
        # Fuzzy book recovery
        ("leukogenesis one verse four", "Genesis", 1, 4, 4),
        ("mathews chapter five verse three", "Matthew", 5, 3, 3),
        ("genisis one verse four", "Genesis", 1, 4, 4),
    ]

    def test_valid_cases(self):
        for text, book, chapter, start, end in self.CASES:
            with self.subTest(text=text):
                result = extract_reference(text)
                self.assertIsNotNone(result, msg=text)
                self.assertEqual(result["book"], book)
                self.assertEqual(result["chapter"], chapter)
                self.assertEqual(result["verse_start"], start)
                self.assertEqual(result["verse_end"], end)

    def test_large_spoken_numbers(self):
        result = extract_reference(
            "Psalm one hundred nineteen one hundred five"
        )
        self.assertIsNotNone(result)
        self.assertEqual(result["book"], "Psalms")
        self.assertEqual(result["chapter"], 119)
        self.assertEqual(result["verse_start"], 105)
        self.assertEqual(result["verse_end"], 105)

    def test_chapter_only_sentinel(self):
        result = extract_reference("Psalm 23")
        self.assertIsNotNone(result)
        self.assertEqual(result["verse_start"], 1)
        self.assertEqual(result["verse_end"], 999)

    def test_last_reference_wins(self):
        result = extract_reference("John 3:16 and later Romans 8:28")
        self.assertIsNotNone(result)
        self.assertEqual(result["book"], "Romans")
        self.assertEqual(result["chapter"], 8)
        self.assertEqual(result["verse_start"], 28)
        self.assertEqual(result["verse_end"], 28)

    def test_deepgram_screenshot_transcript(self):
        transcript = (
            "So let's open our bible to the book of Matthew chapter four "
            "One to chapter four verse eight. Okay. Let's look now back to "
            "the leukogenesis one verse four."
        )
        references = extract_references(transcript)
        self.assertEqual(
            references,
            [
                {
                    "book": "Matthew",
                    "chapter": 4,
                    "verse_start": 8,
                    "verse_end": 8,
                },
                {
                    "book": "Genesis",
                    "chapter": 1,
                    "verse_start": 4,
                    "verse_end": 4,
                },
            ],
        )
        # Using the sentence slice for each settled turn / partial.
        first_sentence = transcript.split(" Okay.", 1)[0]
        second_sentence = "Let's look now back to the leukogenesis one verse four."
        self.assertEqual(
            extract_reference(first_sentence),
            {
                "book": "Matthew",
                "chapter": 4,
                "verse_start": 8,
                "verse_end": 8,
            },
        )
        second = extract_reference(second_sentence)
        self.assertIsNotNone(second)
        self.assertEqual(second["book"], "Genesis")
        self.assertEqual(second["chapter"], 1)
        self.assertEqual(second["verse_start"], 4)
        self.assertEqual(second["verse_end"], 4)

        # The single-reference API keeps its last-reference-wins contract.
        last = extract_reference(transcript)
        self.assertIsNotNone(last)
        self.assertEqual(last["book"], "Genesis")


class RejectionTests(unittest.TestCase):
    LISTS = [
        "John 3:16,17",
        "John 3:16, 17",
        "John 3:16, 17, 18",
        "John 3:16 and 17",
        "John 3:16 17",
        "Psalm 23:1,2",
        "John 3:16-18,20",
        "John 3,16",
    ]
    MALFORMED_RANGES = [
        "John 3:18-16",
        "John 3:16-",
        "John 3:16-4:2",
        "John 3-5",
        "John 3:16-18-20",
        "John 3:16-999",
    ]
    INVALID = [
        "John 0:0",
        "John 200:1",
        "John 3:999",
        "Genesis 0:1",
        "John 3:0",
    ]
    NOT_REFERENCES = [
        "not a verse",
        "hello everyone",
        "John",
        "let us pray",
        "",
    ]

    def test_lists_are_rejected(self):
        for text in self.LISTS:
            with self.subTest(text=text):
                with self.assertLogs("zoe.scripture", level="WARNING") as logs:
                    self.assertIsNone(extract_reference(text))
                self.assertTrue(
                    any(
                        "list" in message.lower() or "comma" in message.lower()
                        for message in logs.output
                    ),
                    msg=logs.output,
                )

    def test_malformed_ranges_are_rejected(self):
        for text in self.MALFORMED_RANGES:
            with self.subTest(text=text):
                with self.assertLogs("zoe.scripture", level="WARNING"):
                    self.assertIsNone(extract_reference(text))

    def test_invalid_numbers_are_rejected(self):
        for text in self.INVALID:
            with self.subTest(text=text):
                with self.assertLogs("zoe.scripture", level="WARNING"):
                    self.assertIsNone(extract_reference(text))

    def test_non_references_return_none(self):
        for text in self.NOT_REFERENCES:
            with self.subTest(text=text):
                self.assertIsNone(extract_reference(text))


class MetadataTests(unittest.TestCase):
    def test_span_points_at_single_reference(self):
        text = "turn with me to John 3:16 please"
        metadata = extract_reference_with_metadata(text)
        self.assertIsNotNone(metadata)
        start = int(metadata["_start"])
        end = int(metadata["_end"])
        self.assertEqual(text[start:end], "John 3:16")

    def test_span_points_at_range(self):
        text = "turn with me to John 3:16-18 please"
        metadata = extract_reference_with_metadata(text)
        self.assertIsNotNone(metadata)
        start = int(metadata["_start"])
        end = int(metadata["_end"])
        self.assertEqual(text[start:end], "John 3:16-18")

    def test_semantic_ranges_exclude_connectors(self):
        text = "John chapter three, verse sixteen through eighteen"
        metadata = extract_reference_with_metadata(text)
        self.assertIsNotNone(metadata)
        covered = [text[start:end] for start, end in metadata["_ranges"]]
        self.assertEqual(covered, ["John", "three", "sixteen", "eighteen"])

    def test_raw_preserves_original_text(self):
        metadata = extract_reference_with_metadata(
            "Read FIRST CORINTHIANS 13.4 now"
        )
        self.assertIsNotNone(metadata)
        self.assertEqual(metadata["raw"], "FIRST CORINTHIANS 13.4")

    def test_format_single(self):
        result = extract_reference("ps 23 1")
        self.assertIsNotNone(result)
        self.assertEqual(format_reference(result), "Psalms 23:1")

    def test_format_range(self):
        result = extract_reference("John 3:16-18")
        self.assertIsNotNone(result)
        self.assertEqual(format_reference(result), "John 3:16-18")

    def test_format_chapter(self):
        result = extract_reference("Psalm 23")
        self.assertIsNotNone(result)
        self.assertEqual(format_reference(result), "Psalms 23")

    def test_result_has_exact_public_keys(self):
        result = extract_reference("John 3:16")
        self.assertEqual(
            set(result),
            {"book", "chapter", "verse_start", "verse_end"},
        )


if __name__ == "__main__":
    unittest.main(verbosity=2)
