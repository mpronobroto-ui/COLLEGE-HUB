import json
import unittest
from types import SimpleNamespace
from unittest.mock import patch
from fastapi import HTTPException

from app.main import normalize_action, validate_http_url, parse_ai_plan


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

    def test_ai_plan_is_validated_and_keeps_order(self):
        class FakeModels:
            def generate_content(self, **kwargs):
                return SimpleNamespace(text=json.dumps({
                    "kind": "plan", "message": "Open Notepad and type a demo greeting.",
                    "steps": [
                        {"action": "open_app", "params": {"app": "notepad"}},
                        {"action": "type_text", "params": {"text": "Hello from JARVIS", "target_app": "notepad"}},
                    ],
                }))
        fake_client = SimpleNamespace(models=FakeModels())
        with patch("app.main.get_ai_client", return_value=fake_client):
            result = parse_ai_plan("Open Notepad and type a demo greeting")
        self.assertEqual(result["kind"], "plan")
        self.assertEqual([step["action"] for step in result["steps"]], ["open_app", "type_text"])

    def test_ai_plan_cannot_smuggle_shell_commands(self):
        class FakeModels:
            def generate_content(self, **kwargs):
                return SimpleNamespace(text=json.dumps({
                    "kind": "plan", "message": "Run a command.",
                    "steps": [{"action": "execute_shell", "params": {"cmd": "whoami"}}],
                }))
        fake_client = SimpleNamespace(models=FakeModels())
        with patch("app.main.get_ai_client", return_value=fake_client):
            result = parse_ai_plan("Run something")
        self.assertEqual(result["kind"], "chat")
        self.assertIn("safe action plan", result["message"])


class FakeGeminiError(Exception):
    """Mimics google.genai.errors.APIError, which carries an HTTP status in .code."""
    def __init__(self, code, message="error"):
        super().__init__(f"{code} {message}")
        self.code = code


class GeminiFallbackTests(unittest.TestCase):
    def setUp(self):
        env = {"GEMINI_MODEL_NAME": "gemini-3.8-flash", "GEMINI_FALLBACK_MODELS": "gemini-3.7-flash,gemini-2.5-flash"}
        patcher = patch.dict("os.environ", env)
        patcher.start()
        self.addCleanup(patcher.stop)
        sleeper = patch("app.main.time.sleep", return_value=None)
        sleeper.start()
        self.addCleanup(sleeper.stop)

    def make_client(self, behaviour):
        calls = []
        class FakeModels:
            def generate_content(self, **kwargs):
                calls.append(kwargs["model"])
                return behaviour(kwargs["model"])
        return SimpleNamespace(models=FakeModels()), calls

    def test_overloaded_primary_model_falls_back(self):
        from app.main import generate_with_fallback
        def behaviour(model):
            if model == "gemini-3.8-flash":
                raise FakeGeminiError(503, "UNAVAILABLE high demand")
            return SimpleNamespace(text="ok from " + model)
        client, calls = self.make_client(behaviour)
        result = generate_with_fallback(client, "hi")
        self.assertEqual(result.text, "ok from gemini-3.7-flash")
        self.assertEqual(calls, ["gemini-3.8-flash", "gemini-3.8-flash", "gemini-3.7-flash"])

    def test_temporary_error_recovers_on_retry_of_same_model(self):
        from app.main import generate_with_fallback
        state = {"n": 0}
        def behaviour(model):
            state["n"] += 1
            if state["n"] == 1:
                raise FakeGeminiError(503)
            return SimpleNamespace(text="ok")
        client, calls = self.make_client(behaviour)
        self.assertEqual(generate_with_fallback(client, "hi").text, "ok")
        self.assertEqual(calls, ["gemini-3.8-flash", "gemini-3.8-flash"])

    def test_bad_api_key_stops_immediately(self):
        from app.main import generate_with_fallback
        client, calls = self.make_client(lambda model: (_ for _ in ()).throw(FakeGeminiError(403, "PERMISSION_DENIED")))
        with self.assertRaises(FakeGeminiError):
            generate_with_fallback(client, "hi")
        self.assertEqual(calls, ["gemini-3.8-flash"])

    def test_chat_shows_friendly_message_when_every_model_is_overloaded(self):
        client, _ = self.make_client(lambda model: (_ for _ in ()).throw(FakeGeminiError(503)))
        with patch("app.main.get_ai_client", return_value=client):
            result = parse_ai_plan("hello")
        self.assertEqual(result["kind"], "chat")
        self.assertIn("overloaded", result["message"])

    def test_chat_reports_bad_key_clearly(self):
        client, _ = self.make_client(lambda model: (_ for _ in ()).throw(FakeGeminiError(401)))
        with patch("app.main.get_ai_client", return_value=client):
            result = parse_ai_plan("hello")
        self.assertIn("API key", result["message"])


if __name__ == "__main__":
    unittest.main()
