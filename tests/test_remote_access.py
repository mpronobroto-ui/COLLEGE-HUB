import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.main import REMOTE_CONTROL_ACTIONS, active_remote_sessions, app, login_attempts, remote_session_for, remote_ice_servers, verify_totp_code, create_session_token, verify_session_token


class RemoteAccessSafetyTests(unittest.TestCase):
    def tearDown(self):
        active_remote_sessions.clear()

    def test_remote_session_token_requires_mfa_claim(self):
        with patch.dict("os.environ", {"JARVIS_ADMIN_PASSWORD": "long-test-password-12345", "JARVIS_SECRET_KEY": "s" * 48}, clear=True):
            token = create_session_token()
            self.assertTrue(verify_session_token(token))
            self.assertFalse(verify_session_token(token, require_mfa=True))
        with patch.dict("os.environ", {"JARVIS_ADMIN_PASSWORD": "long-test-password-12345", "JARVIS_SECRET_KEY": "s" * 48, "JARVIS_TOTP_SECRET": "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"}, clear=True):
            token = create_session_token()
            self.assertTrue(verify_session_token(token, require_mfa=True))

    def test_totp_matches_rfc6238_sha1_vector(self):
        # RFC 6238 test key for SHA-1; 59 seconds maps to the six-digit value 287082.
        with patch.dict("os.environ", {"JARVIS_TOTP_SECRET": "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"}):
            self.assertTrue(verify_totp_code("287082", now=59))
            self.assertFalse(verify_totp_code("000000", now=59))

    def test_remote_control_allowlist_excludes_shell_and_file_access(self):
        self.assertIn("mouse_click", REMOTE_CONTROL_ACTIONS)
        self.assertIn("press_key", REMOTE_CONTROL_ACTIONS)
        self.assertNotIn("execute_shell", REMOTE_CONTROL_ACTIONS)
        self.assertNotIn("file_info", REMOTE_CONTROL_ACTIONS)
        self.assertNotIn("file_search", REMOTE_CONTROL_ACTIONS)

    def test_expired_remote_session_is_not_active(self):
        active_remote_sessions["a" * 32] = {
            "session_id": "session-token-long-enough-for-test",
            "status": "active",
            "mode": "control",
            "expires_at": 99,
        }
        with patch("app.main.time.time", return_value=100):
            session = remote_session_for("a" * 32)
        self.assertEqual(session["status"], "expired")

    def test_remote_sessions_require_totp_configuration_even_after_password_login(self):
        env = {
            "JARVIS_ADMIN_PASSWORD": "long-test-password-12345",
            "JARVIS_SECRET_KEY": "x" * 48,
        }
        with patch.dict("os.environ", env, clear=True):
            with TestClient(app) as client:
                login = client.post("/api/login", json={"password": env["JARVIS_ADMIN_PASSWORD"]})
                self.assertEqual(login.status_code, 200)
                token = login.json()["access_token"]
                response = client.post(
                    "/api/companion/remote-session/start",
                    headers={"Authorization": f"Bearer {token}"},
                    json={"device_id": "a" * 32, "mode": "view"},
                )
                self.assertEqual(response.status_code, 503)
                self.assertIn("JARVIS_TOTP_SECRET", response.json()["detail"])
        login_attempts.clear()

    def test_session_with_time_remaining_stays_active(self):
        active_remote_sessions["b" * 32] = {
            "session_id": "session-token-long-enough-for-test",
            "status": "active",
            "mode": "view",
            "expires_at": 120,
        }
        with patch("app.main.time.time", return_value=100):
            session = remote_session_for("b" * 32)
        self.assertEqual(session["status"], "active")


    def test_turn_credentials_are_short_lived_and_use_shared_secret(self):
        import base64
        import hashlib
        import hmac
        with patch.dict("os.environ", {
            "STUN_URLS": "stun:stun.example.net:3478",
            "TURN_URLS": "turn:turn.example.net:3478?transport=udp",
            "TURN_SHARED_SECRET": "t" * 48,
        }, clear=True), patch("app.main.time.time", return_value=1000):
            servers, configured = remote_ice_servers("a" * 32)
        self.assertTrue(configured)
        self.assertEqual(servers[0]["urls"], ["stun:stun.example.net:3478"])
        username = servers[1]["username"]
        self.assertEqual(username, "1600:aaaaaaaaaaaa")
        expected = base64.b64encode(hmac.new(("t" * 48).encode(), username.encode(), hashlib.sha1).digest()).decode()
        self.assertEqual(servers[1]["credential"], expected)

    def test_turn_credentials_are_not_created_without_long_secret(self):
        with patch.dict("os.environ", {
            "TURN_URLS": "turn:turn.example.net:3478",
            "TURN_SHARED_SECRET": "too-short",
            "STUN_URLS": "stun:stun.example.net:3478",
        }, clear=True):
            servers, configured = remote_ice_servers("b" * 32)
        self.assertFalse(configured)
        self.assertEqual(len(servers), 1)


if __name__ == "__main__":
    unittest.main()
