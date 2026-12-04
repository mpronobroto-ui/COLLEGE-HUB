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


if __name__ == "__main__":
    unittest.main()
