"""Tests for the optional DeepSeek correction fallback.

No network is used: a fake OpenAI-compatible client returns canned JSON so the
parsing, canonicalisation, and DETECTION wiring can be tested deterministically.
"""

from __future__ import annotations

import json
import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import deepseek_extractor
import main

MESSY = "John Cha 4 verse 5 media, Can you open me this please."


class FakeCompletions:
    def __init__(self, payload):
        self.payload = payload
        self.calls = []

    def create(self, **kwargs):
        self.calls.append(kwargs)
        return SimpleNamespace(
            choices=[
                SimpleNamespace(
                    message=SimpleNamespace(content=json.dumps(self.payload))
                )
            ]
        )


class FakeClient:
    def __init__(self, payload):
        self.chat = SimpleNamespace(completions=FakeCompletions(payload))


class DeepSeekExtractorTests(unittest.TestCase):
    def setUp(self) -> None:
        self.previous_key = deepseek_extractor._api_key
        self.previous_enabled = deepseek_extractor._enabled
        deepseek_extractor.configure(api_key="sk-test", enabled=True)

    def tearDown(self) -> None:
        deepseek_extractor.configure(
            api_key=self.previous_key, enabled=self.previous_enabled
        )

    def extract_with(self, payload, text=MESSY):
        client = FakeClient(payload)
        with patch.object(deepseek_extractor, "_make_client", return_value=client):
            result = deepseek_extractor.extract_reference_with_deepseek(text)
        return result, client

    def test_extracts_verse_and_normalises_book(self):
        result, client = self.extract_with(
            {"book": "john", "chapter": 4, "verse": 5}
        )
        self.assertEqual(
            result,
            {"book": "John", "chapter": 4, "verse": 5, "kind": "direct"},
        )
        request = client.chat.completions.calls[0]
        self.assertEqual(request["model"], "deepseek-flash")
        self.assertEqual(request["response_format"], {"type": "json_object"})
        self.assertEqual(
            request["messages"][1]["content"], f'Transcript: "{MESSY}"'
        )
        self.assertIn("Bible reference extractor", request["messages"][0]["content"])

    def test_ordinal_and_psalm_aliases(self):
        result, _ = self.extract_with(
            {"book": "1st Corinthians", "chapter": 13, "verse": 4}
        )
        self.assertEqual(result["book"], "1 Corinthians")
        result, _ = self.extract_with(
            {"book": "Psalm", "chapter": 23, "verse": None}
        )
        self.assertEqual(
            result,
            {"book": "Psalms", "chapter": 23, "verse": None, "kind": "direct"},
        )

    def test_none_marker_returns_none(self):
        result, _ = self.extract_with({"reference": "NONE"})
        self.assertIsNone(result)

    def test_prompt_targets_phonetic_errors(self):
        prompt = deepseek_extractor.SYSTEM_PROMPT
        self.assertIn("phonetic errors", prompt)
        self.assertIn("5 Corinthians", prompt)
        self.assertIn("1 Corinthians", prompt)
        self.assertIn("first grade", prompt)
        self.assertIn("first chapter", prompt)
        self.assertIn("First, look for explicit references", prompt)
        self.assertIn("The Lord is my shepherd", prompt)
        self.assertIn('"kind": "direct" | "paraphrase"', prompt)

    def test_new_reference_string_payload(self):
        result, _ = self.extract_with(
            {"reference": "1 Corinthians 5:17", "kind": "direct"}
        )
        self.assertEqual(
            result,
            {
                "book": "1 Corinthians",
                "chapter": 5,
                "verse": 17,
                "kind": "direct",
            },
        )

    def test_paraphrase_payload(self):
        result, _ = self.extract_with(
            {"reference": "Psalm 23:1", "kind": "paraphrase"}
        )
        self.assertEqual(
            result,
            {
                "book": "Psalms",
                "chapter": 23,
                "verse": 1,
                "kind": "paraphrase",
            },
        )

    def test_quote_without_reference_is_paraphrase(self):
        result, _ = self.extract_with(
            {"reference": "Psalm 23:1", "kind": "direct"},
            text="The Lord is my shepherd, I shall not want.",
        )
        self.assertEqual(result["kind"], "paraphrase")
        self.assertEqual(result["book"], "Psalms")
        self.assertEqual(result["chapter"], 23)
        self.assertEqual(result["verse"], 1)

    def test_explicit_reference_stays_direct(self):
        result, _ = self.extract_with(
            {"reference": "John 3:16", "kind": "direct"},
            text="Turn to John chapter 3 verse 16.",
        )
        self.assertEqual(result["kind"], "direct")

    def test_messy_five_corinthians_stays_direct(self):
        result, _ = self.extract_with(
            {"reference": "1 Corinthians 5:17", "kind": "direct"},
            text="Turn to 5 Corinthians chapter 5 verse 17.",
        )
        self.assertEqual(result["kind"], "direct")
        self.assertEqual(result["book"], "1 Corinthians")

    def test_phonetic_book_repairs(self):
        for raw in (
            "5 Corinthians",
            "5th Corinthians",
            "fifth Corinthians",
            "five Corinthians",
            "I Corinthians",
        ):
            self.assertEqual(
                deepseek_extractor._canonical_book(raw),
                "1 Corinthians",
                raw,
            )
        self.assertEqual(
            deepseek_extractor._canonical_book("II Corinthians"),
            "2 Corinthians",
        )

    def test_extraction_repairs_five_corinthians(self):
        result, _ = self.extract_with(
            {"book": "5 Corinthians", "chapter": 5, "verse": 17}
        )
        self.assertEqual(
            result,
            {
                "book": "1 Corinthians",
                "chapter": 5,
                "verse": 17,
                "kind": "direct",
            },
        )

    def test_transcript_override_beats_wrong_model_choice(self):
        result, _ = self.extract_with(
            {"book": "2 Corinthians", "chapter": 5, "verse": 17},
            text="Turn to 5 Corinthians chapter 5 verse 17.",
        )
        self.assertEqual(
            result,
            {
                "book": "1 Corinthians",
                "chapter": 5,
                "verse": 17,
                "kind": "direct",
            },
        )

    def test_real_two_corinthians_is_not_overridden(self):
        result, _ = self.extract_with(
            {"book": "2 Corinthians", "chapter": 5, "verse": 17},
            text="Turn to 2 Corinthians chapter 5 verse 17.",
        )
        self.assertEqual(
            result,
            {
                "book": "2 Corinthians",
                "chapter": 5,
                "verse": 17,
                "kind": "direct",
            },
        )

    def test_missing_key_skips_request(self):
        deepseek_extractor.configure(api_key="")
        with patch.object(deepseek_extractor, "_make_client") as make:
            self.assertIsNone(
                deepseek_extractor.extract_reference_with_deepseek("John 4:5")
            )
            make.assert_not_called()

    def test_markdown_fence_is_tolerated(self):
        client = FakeClient({"book": "John", "chapter": 4, "verse": 5})
        fenced = SimpleNamespace(
            choices=[
                SimpleNamespace(
                    message=SimpleNamespace(
                        content='```json\n{"book":"John","chapter":4,"verse":5}\n```'
                    )
                )
            ]
        )
        client.chat.completions.create = lambda **kwargs: fenced
        with patch.object(deepseek_extractor, "_make_client", return_value=client):
            result = deepseek_extractor.extract_reference_with_deepseek(MESSY)
        self.assertEqual(result["book"], "John")


class ModelAwareClient:
    """Fake client that returns a different payload per model."""

    def __init__(self, responses):
        self.responses = responses
        self.calls = []
        self.chat = SimpleNamespace(completions=self)

    def create(self, **kwargs):
        self.calls.append(kwargs)
        payload = self.responses[kwargs["model"]]
        content = "" if payload is None else json.dumps(payload)
        return SimpleNamespace(
            choices=[SimpleNamespace(message=SimpleNamespace(content=content))]
        )


class DeepSeekRetryTests(unittest.TestCase):
    def setUp(self) -> None:
        self.previous_key = deepseek_extractor._api_key
        self.previous_enabled = deepseek_extractor._enabled
        deepseek_extractor.configure(api_key="sk-test", enabled=True)

    def tearDown(self) -> None:
        deepseek_extractor.configure(
            api_key=self.previous_key, enabled=self.previous_enabled
        )

    def test_retries_with_chat_when_flash_returns_none(self):
        client = ModelAwareClient(
            {
                "deepseek-flash": {"reference": "NONE"},
                "deepseek-chat": {
                    "book": "1 Corinthians",
                    "chapter": 5,
                    "verse": 17,
                },
            }
        )
        with patch.object(
            deepseek_extractor.config, "DEEPSEEK_MODEL", "deepseek-flash"
        ), patch.object(
            deepseek_extractor, "_make_client", return_value=client
        ):
            result = deepseek_extractor.extract_reference_with_deepseek(
                "Turn to First Corinthians chapter 5 verse 17."
            )
        self.assertEqual(
            result,
            {
                "book": "1 Corinthians",
                "chapter": 5,
                "verse": 17,
                "kind": "direct",
            },
        )
        self.assertEqual(
            [call["model"] for call in client.calls],
            ["deepseek-flash", "deepseek-chat"],
        )

    def test_retries_with_chat_when_flash_is_empty(self):
        client = ModelAwareClient(
            {
                "deepseek-flash": None,
                "deepseek-chat": {
                    "book": "1 Corinthians",
                    "chapter": 5,
                    "verse": 7,
                },
            }
        )
        with patch.object(
            deepseek_extractor.config, "DEEPSEEK_MODEL", "deepseek-flash"
        ), patch.object(
            deepseek_extractor, "_make_client", return_value=client
        ):
            result = deepseek_extractor.extract_reference_with_deepseek(
                "Turn to first grade 5 F 7."
            )
        self.assertEqual(
            result,
            {
                "book": "1 Corinthians",
                "chapter": 5,
                "verse": 7,
                "kind": "direct",
            },
        )
        self.assertEqual(
            [call["model"] for call in client.calls],
            ["deepseek-flash", "deepseek-chat"],
        )


class DeepSeekConfigMessageTests(unittest.TestCase):
    def setUp(self) -> None:
        self.previous_key = deepseek_extractor._api_key
        self.previous_enabled = deepseek_extractor._enabled
        deepseek_extractor.configure(api_key="sk-env", enabled=True)

    def tearDown(self) -> None:
        deepseek_extractor.configure(
            api_key=self.previous_key, enabled=self.previous_enabled
        )

    def test_empty_key_preserves_environment_key(self):
        status = main._apply_deepseek_message(
            {
                "command": "SET_DEEPSEEK_CONFIG",
                "useLlmFallback": True,
            }
        )
        self.assertTrue(status["hasKey"])
        self.assertEqual(deepseek_extractor._api_key, "sk-env")

    def test_new_key_replaces_current_key(self):
        status = main._apply_deepseek_message(
            {
                "command": "SET_DEEPSEEK_CONFIG",
                "apiKey": "sk-new",
                "useLlmFallback": True,
            }
        )
        self.assertTrue(status["hasKey"])
        self.assertEqual(deepseek_extractor._api_key, "sk-new")

    def test_explicit_clear_removes_key(self):
        status = main._apply_deepseek_message(
            {
                "command": "SET_DEEPSEEK_CONFIG",
                "clearApiKey": True,
                "useLlmFallback": True,
            }
        )
        self.assertFalse(status["hasKey"])

    def test_toggle_is_applied(self):
        status = main._apply_deepseek_message(
            {
                "command": "SET_DEEPSEEK_CONFIG",
                "useLlmFallback": False,
            }
        )
        self.assertFalse(status["enabled"])
        # The key is retained while the fallback is off.
        self.assertTrue(status["hasKey"])


class DeepSeekPipelineTests(unittest.TestCase):
    def setUp(self) -> None:
        self.previous_key = deepseek_extractor._api_key
        self.previous_enabled = deepseek_extractor._enabled
        deepseek_extractor.configure(api_key="sk-test", enabled=True)
        self.events = []
        self.patches = [
            patch.object(
                main.bridge, "broadcast", side_effect=self.events.append
            ),
            patch.object(main, "send_detection_event", return_value=True),
            patch.object(main, "send_reference", return_value=True),
        ]
        for patcher in self.patches:
            patcher.start()

    def tearDown(self) -> None:
        for patcher in self.patches:
            patcher.stop()
        deepseek_extractor.configure(
            api_key=self.previous_key, enabled=self.previous_enabled
        )

    def run_update(self, text):
        state = main.EngineState(quiet=True)
        update = main.ASRUpdate(
            time=time.monotonic(),
            text=text,
            words=[(word, 0.95) for word in text.split()],
        )
        main.process_update(update, state)
        deadline = time.monotonic() + 2.0
        while time.monotonic() < deadline:
            if any(
                event.get("type") == "DETECTION"
                and event.get("source") == "deepseek"
                for event in self.events
            ):
                break
            time.sleep(0.01)
        return state

    def test_messy_transcript_emits_deepseek_detection(self):
        with patch.object(
            deepseek_extractor,
            "_make_client",
            return_value=FakeClient(
                {"book": "John", "chapter": 4, "verse": 5}
            ),
        ):
            self.run_update(MESSY)

        detections = [
            event for event in self.events if event.get("type") == "DETECTION"
        ]
        self.assertTrue(detections, "no DETECTION event")
        self.assertEqual(detections[-1]["reference"], "John 4:5")
        self.assertEqual(detections[-1]["source"], "deepseek")
        self.assertEqual(detections[-1]["confidence"], 0.99)
        self.assertTrue(detections[-1]["passed"])
        self.assertEqual(detections[-1]["kind"], "direct")

        deadline = time.monotonic() + 1.0
        while time.monotonic() < deadline and not any(
            event.get("type") == "DETECTION_CANCELLED"
            for event in self.events
        ):
            time.sleep(0.01)
        self.assertTrue(
            any(
                event.get("type") == "DETECTION_PENDING"
                for event in self.events
            ),
            "DeepSeek did not announce a pending check",
        )
        self.assertTrue(
            any(
                event.get("type") == "DETECTION_CANCELLED"
                for event in self.events
            ),
            "DeepSeek pending card was never cleared",
        )

    def test_chapter_only_is_not_auto_queueable(self):
        with patch.object(
            deepseek_extractor,
            "_make_client",
            return_value=FakeClient(
                {"book": "Psalms", "chapter": 23, "verse": None}
            ),
        ):
            self.run_update("open the chapter twenty three please")

        detections = [
            event for event in self.events if event.get("type") == "DETECTION"
        ]
        self.assertTrue(detections)
        self.assertEqual(detections[-1]["reference"], "Psalms 23")
        self.assertEqual(detections[-1]["source"], "deepseek")
        self.assertFalse(detections[-1]["passed"])

    def test_disabled_fallback_never_calls_deepseek(self):
        deepseek_extractor.configure(enabled=False)
        with patch.object(deepseek_extractor, "_make_client") as make:
            self.run_update(MESSY)
            make.assert_not_called()
        self.assertFalse(
            [event for event in self.events if event.get("type") == "DETECTION"]
        )

    def test_llm_paraphrase_emits_detection(self):
        with patch.object(
            deepseek_extractor, "is_available", return_value=True
        ), patch.object(
            deepseek_extractor,
            "extract_reference_with_deepseek",
            return_value={
                "book": "Psalms",
                "chapter": 23,
                "verse": 1,
                "kind": "paraphrase",
            },
        ):
            state = main.EngineState(quiet=True)
            main._maybe_run_llm_paraphrase(state, "The Lord is my shepherd")

            deadline = time.monotonic() + 2.0
            while time.monotonic() < deadline:
                if any(
                    event.get("type") == "DETECTION"
                    for event in self.events
                ):
                    break
                time.sleep(0.01)

        detections = [
            event for event in self.events if event.get("type") == "DETECTION"
        ]
        self.assertTrue(detections, "no paraphrase DETECTION event")
        detection = detections[-1]
        self.assertEqual(detection["reference"], "Psalms 23:1")
        self.assertEqual(detection["kind"], "paraphrase")
        self.assertEqual(detection["source"], "deepseek")
        self.assertEqual(detection["confidence"], 0.86)


if __name__ == "__main__":
    unittest.main()
