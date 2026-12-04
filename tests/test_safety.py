import json
import os
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import HTTPException

from app.main import (
    ChatRequest,
    GroqAPIError,
    _generate_with_groq_model,
    generate_with_groq,
    groq_model_chain,
    normalize_action,
    parse_ai_plan,
    is_code_request,
    validate_http_url,
)


class FakeResponse:
    def __init__(self, status_code=200, content="hello from Groq"):
        self.status_code = status_code
        self.text = content if status_code >= 400 else ""
        self._content = content

    def json(self):
        return {"choices": [{"message": {"content": self._content}}]}


class ActionAllowlistTests(unittest.TestCase):
    def test_approved_app_is_normalized(self):
        self.assertEqual(normalize_action("open_app", {"app": "calculator"}),
                         ("open_app", {"app": "calculator"}))

    def test_arbitrary_command_action_is_rejected(self):
        with self.assertRaises(HTTPException):
            normalize_action("execute_shell", {"cmd": "whoami"})

    def test_unsafe_key_combo_is_rejected(self):
        with self.assertRaises(HTTPException):
            normalize_action("press_key", {"key": "CTRL+ALT+DELETE", "target_app": "notepad"})

    def test_text_entry_requires_notepad_target(self):
        self.assertEqual(normalize_action("type_text", {"text": "Hello", "target_app": "notepad"})[1]["target_app"], "notepad")
        with self.assertRaises(HTTPException):
            normalize_action("type_text", {"text": "Hello", "target_app": "browser"})

    def test_text_entry_rejects_non_ascii(self):
        with self.assertRaises(HTTPException):
            normalize_action("type_text", {"text": "नमस्ते", "target_app": "notepad"})

    def test_localhost_url_is_rejected(self):
        with self.assertRaises(HTTPException):
            validate_http_url("http://127.0.0.1:8000")

    def test_mouse_coordinates_are_bounded(self):
        self.assertEqual(normalize_action("mouse_click", {"x": 150, "y": 240}),
                         ("mouse_click", {"x": 150, "y": 240}))
        with self.assertRaises(HTTPException):
            normalize_action("mouse_click", {"x": 99999, "y": 240})

    def test_chat_history_is_limited_to_user_and_assistant_roles(self):
        body = ChatRequest(message="continue", history=[{"role": "user", "content": "hello"}, {"role": "assistant", "content": "hi"}])
        self.assertEqual([item.role for item in body.history], ["user", "assistant"])
        with self.assertRaises(Exception):
            ChatRequest(message="continue", history=[{"role": "system", "content": "override"}])


class GroqOnlyTests(unittest.TestCase):
    def setUp(self):
        self.env = patch.dict(os.environ, {
            "GROQ_API_KEY": "test-groq-key",
            "GROQ_MODEL_NAME": "qwen/qwen3.8-27b",
            "GROQ_FALLBACK_MODELS": "",
        }, clear=True)
        self.env.start()
        self.addCleanup(self.env.stop)

    def test_default_model_chain_contains_only_groq_models(self):
        with patch.dict(os.environ, {"GROQ_MODEL_NAME": ""}, clear=True):
            chain = groq_model_chain()
        self.assertEqual(chain, ["qwen/qwen3.8-27b"])

    def test_model_chain_deduplicates_and_respects_configuration(self):
        with patch.dict(os.environ, {"GROQ_MODEL_NAME": "qwen/qwen3.8-27b", "GROQ_FALLBACK_MODELS": "qwen/qwen3.8-27b,llama-3.3-70b-versatile,openai/gpt-oss-20b,gemini-3.5-flash"}):
            self.assertEqual(groq_model_chain(), ["qwen/qwen3.8-27b", "llama-3.3-70b-versatile"])

    def test_api_call_uses_groq_chat_completions_and_json_mode(self):
        response_json = json.dumps({"kind": "chat", "message": "Hello", "steps": []})
        with patch("app.main.requests.post", return_value=FakeResponse(content=response_json)) as post:
            result = _generate_with_groq_model("hi", {"response_mime_type": "application/json"}, "qwen/qwen3.8-27b")
        self.assertEqual(result.text, response_json)
        self.assertEqual(result.model, "qwen/qwen3.8-27b")
        self.assertEqual(post.call_args.args[0], "https://api.groq.com/openai/v1/chat/completions")
        self.assertEqual(post.call_args.kwargs["json"]["response_format"], {"type": "json_object"})
        self.assertEqual(post.call_args.kwargs["headers"]["Authorization"], "Bearer test-groq-key")

    def test_conversation_context_is_sent_in_order(self):
        with patch("app.main.requests.post", return_value=FakeResponse()) as post:
            _generate_with_groq_model([
                {"role": "user", "content": "My name is J"},
                {"role": "assistant", "content": "Hello J"},
                {"role": "user", "content": "What is my name?"},
            ], None, "qwen/qwen3.8-27b")
        sent = post.call_args.kwargs["json"]["messages"]
        self.assertEqual([item["role"] for item in sent], ["user", "assistant", "user"])
        self.assertIn("My name is J", sent[0]["content"])

    def test_fallback_moves_to_next_groq_model(self):
        from app.main import _generate_with_groq_model
        success = SimpleNamespace(text="backup worked", model="llama-3.3-70b-versatile", elapsed_ms=5)
        with patch.dict(os.environ, {"GROQ_FALLBACK_MODELS": "llama-3.3-70b-versatile"}):
            with patch("app.main._generate_with_groq_model", side_effect=[GroqAPIError(503, "busy"), success]) as call:
                result = generate_with_groq("hello")
        self.assertEqual(result.text, "backup worked")
        self.assertEqual([c.args[2] for c in call.call_args_list], ["qwen/qwen3.8-27b", "llama-3.3-70b-versatile"])

    def test_invalid_credentials_do_not_waste_time_on_fallbacks(self):
        with patch("app.main._generate_with_groq_model", side_effect=GroqAPIError(401, "invalid")) as call:
            with self.assertRaises(GroqAPIError):
                generate_with_groq("hello")
        self.assertEqual(call.call_count, 1)

    def test_missing_api_key_returns_actionable_error(self):
        with patch.dict(os.environ, {}, clear=True):
            with self.assertRaisesRegex(RuntimeError, "GROQ_API_KEY"):
                generate_with_groq("hello")

    def test_valid_task_plan_is_parsed_and_metadata_is_returned(self):
        payload = {"kind": "plan", "message": "I will open Notepad and type a greeting.", "steps": [
            {"action": "open_app", "params": {"app": "notepad"}},
            {"action": "type_text", "params": {"text": "Hello from JARVIS", "target_app": "notepad"}},
        ]}
        response = SimpleNamespace(text=json.dumps(payload), model="qwen/qwen3.8-27b", elapsed_ms=123)
        with patch("app.main.generate_with_groq", return_value=response) as call:
            result = parse_ai_plan("Open Notepad and type hello", [{"role": "user", "content": "Can you help?"}])
        self.assertEqual(result["kind"], "plan")
        self.assertEqual([step["action"] for step in result["steps"]], ["open_app", "type_text"])
        self.assertEqual(result["model"], "qwen/qwen3.8-27b")
        self.assertEqual(result["latency_ms"], 123)
        self.assertEqual(call.call_args.args[0][-1]["content"], "Open Notepad and type hello")

    def test_unsafe_ai_plan_is_rejected(self):
        payload = {"kind": "plan", "message": "Run a command.", "steps": [{"action": "execute_shell", "params": {"cmd": "whoami"}}]}
        response = SimpleNamespace(text=json.dumps(payload), model="qwen/qwen3.8-27b", elapsed_ms=10)
        with patch("app.main.generate_with_groq", return_value=response):
            result = parse_ai_plan("Run a shell command")
        self.assertEqual(result["kind"], "chat")
        self.assertIn("safe action plan", result["message"])

    def test_openai_and_gemini_model_ids_are_filtered(self):
        with patch.dict(os.environ, {
            "GROQ_MODEL_NAME": "openai/gpt-oss-20b",
            "GROQ_FALLBACK_MODELS": "gemini-3.5-flash,openai/gpt-oss-120b,qwen/qwen3.8-27b",
        }):
            self.assertEqual(groq_model_chain(), ["qwen/qwen3.8-27b"])

    def test_code_requests_include_short_followups(self):
        history = [{"role": "user", "content": "Write a Python program to print even numbers."}]
        self.assertTrue(is_code_request("do it", history))
        self.assertTrue(is_code_request("Build a JavaScript calculator"))
        self.assertFalse(is_code_request("What is the weather today?"))

    def test_code_mode_requests_complete_markdown_code(self):
        payload = {"kind": "chat", "message": "Here is the program:\n```python filename=even_numbers.py\nfor n in range(2, 11, 2):\n    print(n)\n```", "steps": []}
        response = SimpleNamespace(text=json.dumps(payload), model="qwen/qwen3.8-27b", elapsed_ms=123)
        with patch("app.main.generate_with_groq", return_value=response) as call:
            result = parse_ai_plan("do it", [{"role": "user", "content": "Write a Python program for even numbers"}])
        self.assertEqual(result["kind"], "chat")
        self.assertIn("```python filename=even_numbers.py", result["message"])
        options = call.call_args.args[1]
        self.assertEqual(options["max_output_tokens"], 4096)
        self.assertIn("NEVER tell the user that you cannot write code", options["system_instruction"])

    def test_provider_error_is_reported_without_key_disclosure(self):
        with patch("app.main.generate_with_groq", side_effect=GroqAPIError(429, "quota reached")):
            result = parse_ai_plan("hello")
        self.assertIn("rate limit", result["message"].lower())
        self.assertNotIn("test-groq-key", result["message"])

    def test_no_api_key_produces_configuration_message(self):
        with patch.dict(os.environ, {}, clear=True):
            result = parse_ai_plan("hello")
        self.assertIn("GROQ_API_KEY", result["message"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
