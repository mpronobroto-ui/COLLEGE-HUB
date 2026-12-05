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
    sanitize_companion_snapshot,
    parse_ai_plan,
    is_code_request,
    is_explicit_computer_action_request,
    validate_http_url,
    run_local_tool,
    groq_failure_message,
    groq_retry_after_seconds,
    _parse_duration_seconds,
    _trim_conversation_context,
)


class FakeResponse:
    def __init__(self, status_code=200, content="hello from Groq"):
        self.status_code = status_code
        self.text = content if status_code >= 400 else ""
        self._content = content

    def json(self):
        return {"choices": [{"message": {"content": self._content}}]}


class ActionAllowlistTests(unittest.TestCase):
    def test_short_system_info_command_is_routed_to_read_only_pc_status(self):
        result = run_local_tool("system info")
        self.assertEqual(result["type"], "action_suggestion")
        self.assertEqual(result["action"], "system_info")
        self.assertTrue(is_explicit_computer_action_request("system info"))
        self.assertTrue(is_explicit_computer_action_request("show my laptop specs"))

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


class CompanionSnapshotTests(unittest.TestCase):
    def test_snapshot_keeps_only_bounded_file_metadata_and_safe_system_fields(self):
        source = {
            "device_name": "My PC",
            "captured_at": "2026-12-05T10:00:00+00:00",
            "system": {"os": "Windows 11", "cpu_name": "Example CPU", "unknown_secret": "drop me", "disks": [{"mount": "C:\\", "total_gb": 500}]},
            "files": [
                {"name": "notes.txt", "path": "C:\\Users\\Owner\\Documents\\notes.txt", "folder": "Documents", "size_bytes": 10, "modified": "2026-12-05 10:00", "extension": ".txt", "contents": "must not be retained"},
                {"name": "outside.txt", "path": "C:\\Temp\\outside.txt", "folder": "Other", "size_bytes": 4},
            ],
            "searched_folders": ["Documents"],
        }
        result = sanitize_companion_snapshot(source)
        self.assertEqual(result["file_count"], 1)
        self.assertEqual(result["files"][0]["name"], "notes.txt")
        self.assertNotIn("contents", result["files"][0])
        self.assertNotIn("unknown_secret", result["system"])
        self.assertTrue(result["metadata_only"])


class GroqOnlyTests(unittest.TestCase):
    def setUp(self):
        self.env = patch.dict(os.environ, {
            "GROQ_API_KEY": "test-groq-key",
            "GROQ_MODEL_NAME": "qwen/qwen3.8-27b",
            "GROQ_FALLBACK_MODELS": "",
        }, clear=True)
        self.env.start()
        self.addCleanup(self.env.stop)
        import app.main as app_main
        app_main._GROQ_COOLDOWN_UNTIL = 0.0

    def test_default_model_chain_contains_only_groq_models(self):
        with patch.dict(os.environ, {"GROQ_MODEL_NAME": ""}, clear=True):
            chain = groq_model_chain()
        self.assertEqual(chain, ["qwen/qwen3.8-27b"])

    def test_model_chain_deduplicates_and_respects_configuration(self):
        with patch.dict(os.environ, {"GROQ_MODEL_NAME": "qwen/qwen3.8-27b", "GROQ_FALLBACK_MODELS": "qwen/qwen3.8-27b,minimaxai/minimax-m2.7,openai/gpt-oss-20b,gemini-3.5-flash"}):
            self.assertEqual(groq_model_chain(), ["qwen/qwen3.8-27b", "minimaxai/minimax-m2.7"])

    def test_api_call_uses_groq_chat_completions_and_strict_json_schema(self):
        response_json = json.dumps({"kind": "chat", "message": "Hello", "steps": []})
        with patch("app.main.requests.post", return_value=FakeResponse(content=response_json)) as post:
            result = _generate_with_groq_model("hi", {"response_mime_type": "application/json"}, "qwen/qwen3.8-27b")
        self.assertEqual(result.text, response_json)
        self.assertEqual(result.model, "qwen/qwen3.8-27b")
        self.assertEqual(post.call_args.args[0], "https://api.groq.com/openai/v1/chat/completions")
        response_format = post.call_args.kwargs["json"]["response_format"]
        self.assertEqual(response_format["type"], "json_schema")
        self.assertTrue(response_format["json_schema"]["strict"])
        self.assertEqual(response_format["json_schema"]["schema"]["required"], ["kind", "message", "steps"])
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
        with patch.dict(os.environ, {"GROQ_FALLBACK_MODELS": "minimaxai/minimax-m2.7"}):
            success = SimpleNamespace(text="backup worked", model="minimaxai/minimax-m2.7", elapsed_ms=5)
            with patch("app.main._generate_with_groq_model", side_effect=[GroqAPIError(404, "unknown model"), success]) as call:
                result = generate_with_groq("hello")
        self.assertEqual(result.text, "backup worked")
        self.assertEqual([c.args[2] for c in call.call_args_list], ["qwen/qwen3.8-27b", "minimaxai/minimax-m2.7"])

    def test_transient_groq_503_is_retried_once(self):
        success = SimpleNamespace(text="recovered", model="qwen/qwen3.8-27b", elapsed_ms=12)
        with patch("app.main._generate_with_groq_model", side_effect=[GroqAPIError(503, "busy"), success]) as call:
            with patch("app.main.time.sleep") as sleep:
                result = generate_with_groq("hello")
        self.assertEqual(result.text, "recovered")
        self.assertEqual(call.call_count, 2)
        sleep.assert_called_once()

    def test_429_with_long_reset_is_not_retried_repeatedly(self):
        exc = GroqAPIError(429, "daily limit", {"x-ratelimit-reset-requests": "1h"})
        with patch("app.main._generate_with_groq_model", side_effect=exc) as call:
            with self.assertRaises(GroqAPIError):
                generate_with_groq("hello")
        self.assertEqual(call.call_count, 1)

    def test_token_reset_activates_shared_cooldown(self):
        exc = GroqAPIError(429, '{"type":"tokens","code":"rate_limit_exceeded"}', {"x-ratelimit-reset-tokens": "55s"})
        with patch("app.main._generate_with_groq_model", side_effect=exc) as call:
            with self.assertRaises(GroqAPIError):
                generate_with_groq("hello")
            with self.assertRaises(GroqAPIError):
                generate_with_groq("another message")
        self.assertEqual(call.call_count, 1)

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

    def test_only_explicit_pc_actions_use_json_schema(self):
        self.assertTrue(is_explicit_computer_action_request("Open Notepad on my laptop"))
        self.assertTrue(is_explicit_computer_action_request("Find my report in Downloads"))
        self.assertTrue(is_explicit_computer_action_request("Search my computer for project notes"))
        self.assertFalse(is_explicit_computer_action_request("How do I open Notepad?"))
        self.assertFalse(is_explicit_computer_action_request("Write a Python program"))

    def test_normal_chat_uses_plain_text_without_response_schema(self):
        response = SimpleNamespace(text="Hello! How can I help?", model="qwen/qwen3.8-27b", elapsed_ms=30)
        with patch("app.main.generate_with_groq", return_value=response) as call:
            result = parse_ai_plan("hi")
        self.assertEqual(result["message"], "Hello! How can I help?")
        self.assertNotIn("response_mime_type", call.call_args.args[1])
        self.assertLessEqual(call.call_args.args[1]["max_output_tokens"], 600)

    def test_code_requests_include_short_followups(self):
        history = [{"role": "user", "content": "Write a Python program to print even numbers."}]
        self.assertTrue(is_code_request("do it", history))
        self.assertTrue(is_code_request("Build a JavaScript calculator"))
        self.assertFalse(is_code_request("What is the weather today?"))

    def test_code_mode_requests_complete_markdown_code(self):
        answer = "Here is the program:\n```python filename=even_numbers.py\nfor n in range(2, 11, 2):\n    print(n)\n```"
        response = SimpleNamespace(text=answer, model="qwen/qwen3.8-27b", elapsed_ms=123)
        with patch("app.main.generate_with_groq", return_value=response) as call:
            result = parse_ai_plan("do it", [{"role": "user", "content": "Write a Python program for even numbers"}])
        self.assertEqual(result["kind"], "chat")
        self.assertIn("```python filename=even_numbers.py", result["message"])
        options = call.call_args.args[1]
        self.assertEqual(options["max_output_tokens"], 1400)
        self.assertNotIn("response_mime_type", options)
        self.assertIn("complete useful runnable solution", options["system_instruction"])

    def test_specialist_agents_use_role_prompts_and_reasoning_settings(self):
        from app.main import AGENT_PROFILES, agent_model
        self.assertIn("marketing", AGENT_PROFILES)
        self.assertIn("design", AGENT_PROFILES)
        self.assertEqual(agent_model("coding"), "qwen/qwen3.8-27b")
        response = SimpleNamespace(text=json.dumps({"kind": "chat", "message": "Done", "steps": []}), model="qwen/qwen3.8-27b", elapsed_ms=5)
        with patch("app.main.generate_with_groq", return_value=response) as call:
            result = parse_ai_plan("Build a Python script", agent_id="coding")
        self.assertEqual(result["agent"], "coding")
        self.assertEqual(call.call_args.args[1]["reasoning_effort"], "low")
        self.assertIn("senior software engineer", call.call_args.args[1]["system_instruction"])

    def test_json_validation_400_falls_back_once_to_plain_chat(self):
        bad_json_mode = GroqAPIError(400, "json_validate_failed failed_generation: cannot generate JSON")
        plain = SimpleNamespace(text="Here is the answer in plain text.", model="qwen/qwen3.8-27b", elapsed_ms=7)
        with patch("app.main.generate_with_groq", side_effect=[bad_json_mode, plain]) as call:
            result = parse_ai_plan("Open Notepad on my laptop")
        self.assertEqual(result["kind"], "chat")
        self.assertEqual(result["message"], "Here is the answer in plain text.")
        self.assertEqual(call.call_count, 2)
        self.assertEqual(call.call_args_list[0].args[1]["response_mime_type"], "application/json")
        self.assertNotIn("response_mime_type", call.call_args_list[1].args[1])

    def test_file_search_action_can_opt_into_safe_content_search(self):
        action, params = normalize_action("file_search", {"query": "project", "folder": "documents", "search_contents": True})
        self.assertEqual(action, "file_search")
        self.assertEqual(params, {"query": "project", "folder": "documents", "search_contents": True})

    def test_provider_error_is_reported_without_key_disclosure(self):
        with patch("app.main.generate_with_groq", side_effect=GroqAPIError(429, "quota reached")):
            result = parse_ai_plan("hello")
        self.assertIn("rate limit", result["message"].lower())
        self.assertNotIn("test-groq-key", result["message"])

    def test_context_is_bounded_for_token_rate_limits(self):
        items = [{"role": "user", "content": "x" * 6000} for _ in range(16)]
        trimmed = _trim_conversation_context(items)
        self.assertLessEqual(len(trimmed), 8)
        self.assertLessEqual(sum(len(item["content"]) for item in trimmed), 12000)
        self.assertTrue(all(len(item["content"]) <= 2400 for item in trimmed))

    def test_retry_after_headers_are_parsed(self):
        exc = GroqAPIError(429, "rate limit", {"Retry-After": "2.5", "x-ratelimit-reset-tokens": "7.66s"})
        self.assertEqual(groq_retry_after_seconds(exc), 2.5)
        self.assertEqual(_parse_duration_seconds("2m59.5s"), 179.5)

    def test_long_quota_reset_is_explained(self):
        exc = GroqAPIError(429, "quota", {"x-ratelimit-reset-requests": "1h"})
        message = groq_failure_message(exc)
        self.assertIn("quota", message.lower())
        self.assertIn("60 minute", message.lower())

    def test_live_kolkata_time_is_handled_without_groq(self):
        result = run_local_tool("time of Kolkata")
        self.assertEqual(result["source"], "server-clock")
        self.assertIn("Current time in Kolkata", result["message"])
        self.assertIn("UTC+05:30", result["message"])
        self.assertNotIn("2024", result["message"])

    def test_unspecified_time_uses_browser_timezone(self):
        result = run_local_tool("what time is it now?", "Asia/Kolkata")
        self.assertEqual(result["source"], "server-clock")
        self.assertIn("Asia/Kolkata", result["message"])
        self.assertIn("UTC+05:30", result["message"])

    def test_live_weather_query_uses_openweather_tool_not_groq(self):
        fake = {
            "dt": 1796400000, "timezone": 19800, "name": "Kolkata",
            "sys": {"country": "IN"}, "weather": [{"description": "light rain"}],
            "main": {"temp": 26.2, "feels_like": 29.0, "humidity": 80},
            "wind": {"speed": 2.1},
        }
        class FakeWeatherResponse:
            status_code = 200
            def json(self): return fake
        with patch.dict(os.environ, {"OPENWEATHER_API_KEY": "test-weather-key"}):
            with patch("app.main.requests.get", return_value=FakeWeatherResponse()):
                result = run_local_tool("weather in Kolkata")
        self.assertEqual(result["source"], "openweather")
        self.assertIn("Current weather in Kolkata, IN", result["message"])
        self.assertIn("26°C", result["message"])

    def test_no_api_key_produces_configuration_message(self):
        with patch.dict(os.environ, {}, clear=True):
            result = parse_ai_plan("hello")
        self.assertIn("GROQ_API_KEY", result["message"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
