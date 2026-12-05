from __future__ import annotations

import base64
import secrets

secret = base64.b32encode(secrets.token_bytes(20)).decode("ascii").rstrip("=")
print("JARVIS_TOTP_SECRET=" + secret)
print("Add this line to the private server .env file, then restart JARVIS.")
print("In your authenticator app, add an account using this key (time-based, 6 digits, 30 seconds).")
print("Store the key securely. Anyone with it can generate your second factor.")
