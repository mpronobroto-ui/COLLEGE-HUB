from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import ipaddress
from functools import lru_cache
import json
import logging
import os
import platform
import secrets
import socket
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal
from urllib.parse import quote_plus, urlparse

import pandas as pd
import psutil
import requests
from dotenv import load_dotenv
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

try:
    from google import genai
except ImportError:  # AI remains optional until configured.
    genai = None

BASE_DIR = Path(__file__).resolve().parent.parent
STATIC_DIR = BASE_DIR / "static"
load_dotenv(BASE_DIR / ".env")
WORKSPACE = Path(os.getenv("JARVIS_PERSISTENT_DIR", str(BASE_DIR / "workspace"))).expanduser().resolve()
WORKSPACE.mkdir(parents=True, exist_ok=True)
DEVICE_DB = WORKSPACE / "companion_devices.json"
AUDIT_DB = WORKSPACE / "activity.jsonl"
IS_RENDER = bool(os.getenv("RENDER"))
SESSION_TTL_SECONDS = 8 * 60 * 60
PAIR_TTL_SECONDS = 5 * 60
COMMAND_TIMEOUT_SECONDS = 90
MAX_UPLOAD_BYTES = 15 * 1024 * 1024

logger = logging.getLogger("jarvis.ai")

# --- Gemini reliability settings -------------------------------------------------
# Google's API sometimes answers "503 UNAVAILABLE - high demand" for a single model.
# JARVIS retries briefly, then falls back to other models so chat keeps working.
# Prefer the lightweight Flash-Lite model for lower first-token latency. The previous
# fallback list included aliases that may route back to the same overloaded backend.
DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite"
DEFAULT_GEMINI_FALLBACKS = "gemini-3.1-flash-lite,gemini-3.8-flash"
GEMINI_REQUEST_TIMEOUT_MS = 8_000          # cap each provider attempt without cutting off normal replies
GEMINI_TOTAL_BUDGET_SECONDS = 25           # bound the three-model fallback chain

app = FastAPI(title="JARVIS AI", version="3.0.1")
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

pair_codes: dict[str, dict[str, Any]] = {}
pair_attempts: dict[str, dict[str, Any]] = {}
active_sockets: dict[str, WebSocket] = {}
pending_commands: dict[str, asyncio.Future] = {}
device_activity: dict[str, float] = {}
login_attempts: dict[str, dict[str, Any]] = {}

ALLOWED_ACTIONS = {
    "open_app", "open_url", "system_info", "type_text", "press_key",
    "mouse_move", "mouse_click", "window_list", "window_focus",
    "window_minimize", "window_restore",
}
ALLOWED_APPS = {"calculator", "notepad", "file_manager"}
ALLOWED_KEYS = {
    "ENTER", "TAB", "ESC", "UP", "DOWN", "LEFT", "RIGHT", "F5",
    "CTRL+L", "CTRL+T", "ALT+TAB",
}


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=8000)


class FileCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    content: str = Field(default="", max_length=1_000_000)


class OpenRequest(BaseModel):
    target: str = Field(min_length=1, max_length=2048)


class LoginRequest(BaseModel):
    password: str = Field(min_length=1, max_length=512)


class PairCompleteRequest(BaseModel):
    pair_code: str = Field(min_length=8, max_length=8)
    device_name: str = Field(default="Windows computer", min_length=1, max_length=80)


class CompanionCommandRequest(BaseModel):
    device_id: str = Field(min_length=1, max_length=80)
    action: str = Field(min_length=1, max_length=40)
    params: dict[str, Any] = Field(default_factory=dict)


class RevokeRequest(BaseModel):
    device_id: str


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def _unb64(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def auth_is_configured() -> bool:
    return len(os.getenv("JARVIS_ADMIN_PASSWORD", "")) >= 12 and len(os.getenv("JARVIS_SECRET_KEY", "")) >= 32


def _secret_key() -> bytes:
    return os.getenv("JARVIS_SECRET_KEY", "").encode("utf-8")


def create_session_token() -> str:
    payload = json.dumps({"sub": "owner", "exp": int(time.time()) + SESSION_TTL_SECONDS}, separators=(",", ":")).encode()
    encoded = _b64(payload)
    signature = hmac.new(_secret_key(), encoded.encode(), hashlib.sha256).digest()
    return encoded + "." + _b64(signature)


def verify_session_token(token: str) -> bool:
    if not auth_is_configured() or "." not in token:
        return False
    encoded, supplied = token.rsplit(".", 1)
    expected = _b64(hmac.new(_secret_key(), encoded.encode(), hashlib.sha256).digest())
    if not hmac.compare_digest(supplied, expected):
        return False
    try:
        payload = json.loads(_unb64(encoded))
        return payload.get("sub") == "owner" and int(payload.get("exp", 0)) > int(time.time())
    except (ValueError, TypeError, json.JSONDecodeError):
        return False


async def require_auth(authorization: str | None = Header(default=None)) -> str:
    if not auth_is_configured():
        raise HTTPException(503, "Authentication is not configured. Set JARVIS_ADMIN_PASSWORD and JARVIS_SECRET_KEY.")
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, "Please sign in to JARVIS.")
    if not verify_session_token(authorization[7:].strip()):
        raise HTTPException(401, "Your JARVIS session expired. Please sign in again.")
    return "owner"


def audit_event(event: str, *, status: str = "info", detail: str = "") -> None:
    """Append a small audit record. Never write credentials or uploaded file contents."""
    record = {
        "time": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "event": str(event)[:60], "status": str(status)[:30], "detail": str(detail)[:240],
    }
    try:
        if AUDIT_DB.exists() and AUDIT_DB.stat().st_size > 1_000_000:
            lines = AUDIT_DB.read_text(encoding="utf-8", errors="replace").splitlines()[-400:]
            AUDIT_DB.write_text("\n".join(lines) + "\n", encoding="utf-8")
        with AUDIT_DB.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(record, ensure_ascii=False) + "\n")
    except OSError:
        pass


def load_devices() -> dict[str, dict[str, Any]]:
    try:
        raw = json.loads(DEVICE_DB.read_text(encoding="utf-8"))
        return raw if isinstance(raw, dict) else {}
    except (FileNotFoundError, json.JSONDecodeError, OSError):
        return {}


def save_devices(devices: dict[str, dict[str, Any]]) -> None:
    DEVICE_DB.parent.mkdir(parents=True, exist_ok=True)
    temp = DEVICE_DB.with_suffix(".tmp")
    temp.write_text(json.dumps(devices, indent=2), encoding="utf-8")
    temp.replace(DEVICE_DB)


def device_token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def find_device_by_token(token: str) -> tuple[str, dict[str, Any]] | None:
    candidate = device_token_hash(token)
    for device_id, data in load_devices().items():
        if not data.get("revoked") and hmac.compare_digest(str(data.get("token_hash", "")), candidate):
            return device_id, data
    return None


def local_system_info() -> dict[str, Any]:
    root = Path.home().anchor or "/"
    memory = psutil.virtual_memory()
    return {
        "os": f"{platform.system()} {platform.release()}", "machine": platform.machine(),
        "hostname": socket.gethostname(), "cpu_percent": psutil.cpu_percent(interval=0.2),
        "ram_percent": memory.percent, "ram_total_gb": round(memory.total / (1024 ** 3), 1),
        "disk_percent": psutil.disk_usage(root).percent,
    }


def safe_workspace_path(name: str) -> Path:
    candidate = (WORKSPACE / name).resolve()
    if candidate != WORKSPACE and WORKSPACE not in candidate.parents:
        raise HTTPException(400, "That path is outside the JARVIS workspace.")
    return candidate


@lru_cache(maxsize=1)
def get_ai_client():
    key = os.getenv("GEMINI_API_KEY", "").strip()
    if not key or genai is None:
        return None
    try:
        from google.genai import types as genai_types
        http_kwargs: dict[str, Any] = {"timeout": GEMINI_REQUEST_TIMEOUT_MS}
        # The GenAI SDK may retry 5xx responses internally with exponential backoff.
        # That hidden wait defeats JARVIS's own fast model fallback, so request one
        # attempt per model and let generate_with_fallback move to the next model.
        retry_options_type = getattr(genai_types, "HttpRetryOptions", None)
        if retry_options_type is not None:
            http_kwargs["retry_options"] = retry_options_type(attempts=1)
        return genai.Client(
            api_key=key,
            http_options=genai_types.HttpOptions(**http_kwargs),
        )
    except Exception:
        # Compatibility path for older google-genai versions.
        try:
            return genai.Client(api_key=key)
        except Exception:
            logger.exception("Could not initialize the Gemini client")
            return None


def gemini_model_chain() -> list[str]:
    """Primary model first, then backups (comma-separated GEMINI_FALLBACK_MODELS), no duplicates."""
    primary = os.getenv("GEMINI_MODEL_NAME", "").strip() or DEFAULT_GEMINI_MODEL
    raw_fallbacks = os.getenv("GEMINI_FALLBACK_MODELS")
    if raw_fallbacks is None:
        raw_fallbacks = DEFAULT_GEMINI_FALLBACKS
    chain: list[str] = []
    for name in [primary, *raw_fallbacks.split(",")]:
        name = name.strip()
        if name and name not in chain:
            chain.append(name)
    return chain


def gemini_error_status(exc: Exception) -> int | None:
    """HTTP status code carried by a google-genai APIError (None for network/timeout errors)."""
    for attr in ("code", "status_code"):
        value = getattr(exc, attr, None)
        if isinstance(value, int):
            return value
    return None


def is_gemini_key_problem(exc: Exception) -> bool:
    status = gemini_error_status(exc)
    text = str(exc).lower()
    return status in {401, 403} or "api key not valid" in text or "api_key_invalid" in text or "permission_denied" in text


def generate_with_fallback(client, contents, config=None):
    """Try distinct fast models with one short request each and a bounded total budget."""
    deadline = time.monotonic() + GEMINI_TOTAL_BUDGET_SECONDS
    last_exc: Exception | None = None
    models = gemini_model_chain()

    for index, model in enumerate(models, start=1):
        remaining = deadline - time.monotonic()
        if remaining <= 0.25:
            logger.warning("Gemini fallback budget exhausted before model=%s", model)
            break

        attempt_started = time.monotonic()
        try:
            kwargs: dict[str, Any] = {"model": model, "contents": contents}
            if config is not None:
                kwargs["config"] = config
            response = client.models.generate_content(**kwargs)
            elapsed_ms = int((time.monotonic() - attempt_started) * 1000)
            logger.info("Gemini response succeeded (model=%s, elapsed_ms=%d)", model, elapsed_ms)
            if last_exc is not None:
                logger.warning("Gemini answered using model=%s after an earlier model failure", model)
            return response
        except Exception as exc:
            last_exc = exc
            if is_gemini_key_problem(exc):
                raise
            status = gemini_error_status(exc)
            elapsed_ms = int((time.monotonic() - attempt_started) * 1000)
            safe_text = str(exc).replace(
                os.getenv("GEMINI_API_KEY", "__NO_KEY__"), "[REDACTED_API_KEY]"
            )[:300]
            logger.warning(
                "Gemini call failed (model=%s, model_index=%d/%d, elapsed_ms=%d, status=%s): %s",
                model, index, len(models), elapsed_ms, status, safe_text,
            )
            # For transient errors, the next model is the recovery attempt. Do not
            # wait and retry the same overloaded model before trying a different one.
            continue

    if last_exc is not None:
        raise last_exc
    raise TimeoutError("Gemini fallback time budget expired before a model could be called")


def gemini_failure_message(exc: Exception) -> str:
    """Plain-language explanation for the chat window (never includes the key)."""
    status = gemini_error_status(exc)
    if is_gemini_key_problem(exc):
        return ("Gemini rejected the API key. Create a fresh key in Google AI Studio, paste it into "
                "GEMINI_API_KEY in Render > Environment (no spaces or quotes), then redeploy.")
    if status == 404:
        return "Gemini could not find that model name. Check GEMINI_MODEL_NAME in Render > Environment."
    if status == 429:
        return "Gemini's rate limit or free quota was reached. Wait a minute and try again."
    return ("Google's Gemini service is temporarily unavailable or overloaded. JARVIS tried its "
            "fast backup models but none responded. Please try again shortly.")


def validate_http_url(value: str) -> str:
    target = value.strip()
    if not target.startswith(("https://", "http://")):
        target = "https://" + target
    parsed = urlparse(target)
    if parsed.scheme not in {"https", "http"} or not parsed.hostname or parsed.username or parsed.password:
        raise HTTPException(400, "Only valid HTTP/HTTPS website URLs are allowed.")
    if any(ch.isspace() for ch in target):
        raise HTTPException(400, "The website address cannot contain spaces.")
    hostname = parsed.hostname.lower().rstrip(".")
    if hostname in {"localhost", "localhost.localdomain"} or hostname.endswith((".local", ".internal")):
        raise HTTPException(400, "Local network and localhost addresses are not allowed.")
    try:
        ip = ipaddress.ip_address(hostname)
        if not ip.is_global:
            raise HTTPException(400, "Private or local IP addresses are not allowed.")
    except ValueError:
        pass
    return target


def normalize_action(action: str, params: dict[str, Any]) -> tuple[str, dict[str, Any]]:
    """Validate every AI-proposed or UI-requested companion action against a strict allowlist."""
    if action not in ALLOWED_ACTIONS:
        raise HTTPException(400, "That computer action is not supported.")
    if action == "open_app":
        app_name = str(params.get("app", ""))
        if app_name not in ALLOWED_APPS:
            raise HTTPException(400, "That application is not in the approved list.")
        return action, {"app": app_name}
    if action == "open_url":
        return action, {"url": validate_http_url(str(params.get("url", "")))}
    if action == "type_text":
        text = params.get("text", "")
        if not isinstance(text, str) or not text or len(text) > 300 or not text.isascii() or any(ord(ch) < 32 and ch not in "\t" for ch in text):
            raise HTTPException(400, "Text entry must be 1–300 single-line ASCII characters in this version.")
        if "\n" in text or "\r" in text:
            raise HTTPException(400, "Multi-line text entry is not enabled in this version.")
        target_app = str(params.get("target_app", ""))
        if target_app != "notepad":
            raise HTTPException(400, "Text entry is currently restricted to a Notepad window.")
        return action, {"text": text, "target_app": target_app}
    if action == "press_key":
        key = str(params.get("key", "")).upper().replace(" ", "")
        if key not in ALLOWED_KEYS:
            raise HTTPException(400, "That key or shortcut is not in the safe key allowlist.")
        target_app = str(params.get("target_app", ""))
        if key != "ALT+TAB" and target_app not in {"notepad", "calculator", "browser"}:
            raise HTTPException(400, "Choose an approved target window for this key action.")
        return action, {"key": key, "target_app": target_app}
    if action in {"mouse_move", "mouse_click"}:
        try:
            x, y = int(params.get("x")), int(params.get("y"))
        except (TypeError, ValueError):
            raise HTTPException(400, "Mouse coordinates must be whole numbers.")
        if not (0 <= x <= 10000 and 0 <= y <= 10000):
            raise HTTPException(400, "Mouse coordinates are outside the allowed range.")
        return action, {"x": x, "y": y}
    if action == "window_focus":
        title = params.get("title", "")
        if not isinstance(title, str) or not title.strip() or len(title) > 120:
            raise HTTPException(400, "Enter a window title up to 120 characters.")
        return action, {"title": title.strip()}
    if action in {"window_list", "window_minimize", "window_restore", "system_info"}:
        clean: dict[str, Any] = {}
        if action in {"window_minimize", "window_restore"}:
            title = params.get("title", "")
            if not isinstance(title, str) or not title.strip() or len(title) > 120:
                raise HTTPException(400, "Choose a window title first.")
            clean["title"] = title.strip()
        return action, clean
    return action, {}


def run_local_tool(message: str) -> dict[str, Any] | None:
    q, low = message.strip(), message.strip().lower()
    if low in {"open calculator", "launch calculator", "open app calculator"}:
        return {"type": "action_suggestion", "action": "open_app", "params": {"app": "calculator"}, "message": "I can request Calculator on your paired computer. Review the action first."}
    if low in {"open notepad", "launch notepad", "open app notepad"}:
        return {"type": "action_suggestion", "action": "open_app", "params": {"app": "notepad"}, "message": "I can request Notepad on your paired computer. Review the action first."}
    if low in {"open file explorer", "open file manager", "open app file manager"}:
        return {"type": "action_suggestion", "action": "open_app", "params": {"app": "file_manager"}, "message": "I can request File Explorer on your paired computer. Review the action first."}
    if any(term in low for term in ("my pc status", "my computer status", "my computer system info", "my pc system info")):
        return {"type": "action_suggestion", "action": "system_info", "params": {}, "message": "I can request basic status information from your paired computer."}
    if low.startswith("search for ") or low.startswith("google search "):
        term = q.split(" ", 2)[-1]
        return {"type": "search", "url": "https://www.google.com/search?q=" + quote_plus(term), "message": f"Search results for: {term}"}
    if low.startswith("open website ") or low.startswith("open url "):
        target = q.split(" ", 2)[-1].strip()
        return {"type": "open_url", "url": validate_http_url(target), "message": "Open this link in your browser."}
    if any(term in low for term in ("cloud status", "render status", "server status")):
        return {"type": "system_info", "data": local_system_info(), "message": "Status for the JARVIS hosting server, not your personal computer."}
    if "weather in " in low or "weather of " in low:
        city = q[low.find("weather") + 8:].strip()
        key = os.getenv("OPENWEATHER_API_KEY", "").strip()
        if not key:
            return {"type": "text", "message": "Add OPENWEATHER_API_KEY in your hosting environment to enable live weather."}
        try:
            response = requests.get("https://api.openweathermap.org/data/2.5/weather", params={"q": city, "appid": key, "units": "metric"}, timeout=12)
            response.raise_for_status()
            data = response.json()
            return {"type": "text", "message": f"Weather in {city}: {data['weather'][0]['description']}, {data['main']['temp']}°C."}
        except requests.RequestException:
            return {"type": "text", "message": "Weather lookup failed. Check the city name or weather API configuration."}
    return None


def parse_ai_plan(message: str) -> dict[str, Any]:
    client = get_ai_client()
    if client is None:
        return {"kind": "chat", "message": "Gemini is not configured. Add GEMINI_API_KEY in Render Environment to enable AI planning and chat."}
    instruction = """You are JARVIS, a browser-based AI assistant with a local companion. Return only a valid JSON object with exactly these keys: kind ('chat' or 'plan'), message (string), steps (array). If the request is a normal question, use kind='chat', answer in message, and steps=[]. If the user asks for computer tasks, use kind='plan', explain the plan briefly in message, and return at most 5 sequential steps. Every step is an object with action and params. ALLOWED actions and parameters only: open_app {app: calculator|notepad|file_manager}; open_url {url: public http/https URL}; system_info {}; type_text {text: 1-300 single-line ASCII characters, target_app: notepad}; press_key {key: ENTER|TAB|ESC|UP|DOWN|LEFT|RIGHT|F5|CTRL+L|CTRL+T|ALT+TAB, target_app: notepad|calculator|browser (except ALT+TAB)}; mouse_move {x: integer,y: integer}; mouse_click {x: integer,y: integer}; window_list {}; window_focus {title: string}; window_minimize {title: string}; window_restore {title: string}. Never propose shell commands, scripts, arbitrary file access, deleting data, sending messages, purchases, account changes, payments, security setting changes, or actions outside this list. Never claim tasks have happened. Each step is presented for user approval separately in the browser and must receive a second approval in the companion terminal. For multi-step tasks, order the steps logically. If the user asks for unsupported or sensitive activity, explain that you cannot automate it and return kind='chat'. Never invent window titles or mouse coordinates; ask the user or explain what information is needed. For text entry, only propose type_text when the requested exact text is clear."""
    try:
        response = generate_with_fallback(
            client,
            message,
            {"response_mime_type": "application/json", "system_instruction": instruction, "temperature": 0.2, "max_output_tokens": 900},
        )
        try:
            raw = json.loads(response.text or "{}")
        except json.JSONDecodeError:
            # The model answered but not as clean JSON (for example a truncated reply): show it as chat text.
            return {"kind": "chat", "message": str(response.text or "JARVIS could not prepare a response.")[:4000]}
        kind = raw.get("kind")
        answer = str(raw.get("message", "JARVIS could not prepare a response."))[:4000]
        if kind != "plan":
            return {"kind": "chat", "message": answer}
        raw_steps = raw.get("steps", [])
        if not isinstance(raw_steps, list) or not raw_steps or len(raw_steps) > 5:
            return {"kind": "chat", "message": answer or "I couldn't create a valid task plan."}
        steps = []
        for item in raw_steps:
            if not isinstance(item, dict):
                raise ValueError("Invalid task step")
            action, params = normalize_action(str(item.get("action", "")), item.get("params", {}) if isinstance(item.get("params"), dict) else {})
            steps.append({"action": action, "params": params})
        return {"kind": "plan", "message": answer, "steps": steps}
    except (HTTPException, ValueError, TypeError, KeyError):
        return {"kind": "chat", "message": "I couldn't create a safe action plan from that request. Try making the task more specific, or use the approved controls in My computer."}
    except Exception as exc:
        # Log the actionable provider error without exposing the configured API key.
        error_text = str(exc).replace(os.getenv("GEMINI_API_KEY", "__NO_KEY__"), "[REDACTED_API_KEY]")
        error_text = error_text[:1200]
        model_names = ", ".join(gemini_model_chain())
        logger.error(
            "Gemini planner request failed after retries (models=%s, exception=%s, status=%s): %s",
            model_names,
            type(exc).__name__,
            gemini_error_status(exc),
            error_text,
        )
        audit_event(
            "ai_planning_error",
            status="error",
            detail=f"Gemini planner failed: {type(exc).__name__} status={gemini_error_status(exc)} (models={model_names})",
        )
        return {"kind": "chat", "message": gemini_failure_message(exc)}


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(self), geolocation=()"
    response.headers["Content-Security-Policy"] = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'"
    if request.url.scheme == "https" or request.headers.get("x-forwarded-proto") == "https":
        response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    return response


@app.get("/", response_class=HTMLResponse)
async def home():
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/api/health")
async def health():
    return {"ok": True, "ai_configured": bool(os.getenv("GEMINI_API_KEY")), "ai_models": gemini_model_chain(), "auth_configured": auth_is_configured(),
            "hosting": "render" if IS_RENDER else "local", "workspace_persistent": bool(os.getenv("JARVIS_PERSISTENT_DIR"))}


@app.post("/api/login")
async def login(body: LoginRequest, request: Request):
    if not auth_is_configured():
        raise HTTPException(503, "Set JARVIS_ADMIN_PASSWORD (at least 12 characters) and JARVIS_SECRET_KEY (at least 32 characters) in the environment first.")
    source_ip = request.client.host if request.client else "unknown"
    now = time.time()
    attempt = login_attempts.get(source_ip, {})
    if attempt.get("until", 0) < now:
        attempt = {"count": 0, "until": now + 600}
    if int(attempt.get("count", 0)) >= 8:
        login_attempts[source_ip] = attempt
        raise HTTPException(429, "Too many sign-in attempts. Try again in ten minutes.")
    if not hmac.compare_digest(body.password, os.getenv("JARVIS_ADMIN_PASSWORD", "")):
        attempt["count"] = int(attempt.get("count", 0)) + 1
        login_attempts[source_ip] = attempt
        audit_event("login", status="denied", detail="Incorrect password")
        raise HTTPException(401, "Incorrect password.")
    login_attempts.pop(source_ip, None)
    audit_event("login", status="success", detail="Owner signed in")
    return {"access_token": create_session_token(), "token_type": "bearer", "expires_in": SESSION_TTL_SECONDS}


@app.get("/api/system")
async def system(_: str = Depends(require_auth)):
    return local_system_info()


@app.post("/api/chat")
async def chat(body: ChatRequest, _: str = Depends(require_auth)):
    message = body.message.strip()
    if not message:
        raise HTTPException(400, "Message cannot be empty.")
    direct = run_local_tool(message)
    if direct:
        return direct
    result = await asyncio.to_thread(parse_ai_plan, message)
    if result.get("kind") == "plan":
        audit_event("task_plan_created", status="pending", detail=f"{len(result['steps'])} approved-action step(s) proposed")
        return {"type": "task_plan", "message": result["message"], "steps": result["steps"]}
    return {"type": "text", "message": result.get("message", "I couldn't generate a response.")}


@app.get("/api/audit")
async def get_audit(_: str = Depends(require_auth)):
    events = []
    try:
        if AUDIT_DB.exists():
            for line in AUDIT_DB.read_text(encoding="utf-8", errors="replace").splitlines()[-60:]:
                try:
                    events.append(json.loads(line))
                except json.JSONDecodeError:
                    continue
    except OSError:
        pass
    return {"events": list(reversed(events))}


@app.get("/api/files")
async def list_files(_: str = Depends(require_auth)):
    items = []
    for path in sorted(WORKSPACE.iterdir()):
        if path.is_file() and path.name not in {DEVICE_DB.name, AUDIT_DB.name} and path.suffix != ".tmp":
            items.append({"name": path.name, "size": path.stat().st_size})
    return {"files": items}


@app.post("/api/files")
async def create_file(body: FileCreateRequest, _: str = Depends(require_auth)):
    if Path(body.name).name != body.name or body.name.startswith("."):
        raise HTTPException(400, "Use a simple filename without folders or hidden-file prefixes.")
    path = safe_workspace_path(body.name)
    if path.exists():
        raise HTTPException(409, "A file with that name already exists.")
    path.write_text(body.content, encoding="utf-8")
    audit_event("workspace_file_created", status="success", detail=path.name)
    return {"ok": True, "name": path.name}


@app.get("/api/files/{name}")
async def read_file(name: str, _: str = Depends(require_auth)):
    path = safe_workspace_path(name)
    if not path.is_file() or path.name in {DEVICE_DB.name, AUDIT_DB.name}:
        raise HTTPException(404, "File not found in JARVIS workspace.")
    if path.stat().st_size > 1_000_000:
        raise HTTPException(413, "File is too large to preview in the browser.")
    try:
        return {"name": path.name, "content": path.read_text(encoding="utf-8")}
    except UnicodeDecodeError:
        raise HTTPException(415, "This file is not a UTF-8 text file.")


def _safe_scalar(value: Any) -> Any:
    if pd.isna(value):
        return None
    if hasattr(value, "item"):
        try:
            value = value.item()
        except Exception:
            pass
    if isinstance(value, (pd.Timestamp, datetime)):
        return value.isoformat()
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    return str(value)


def build_charts(frame: pd.DataFrame) -> list[dict[str, Any]]:
    charts: list[dict[str, Any]] = []
    numeric = frame.select_dtypes(include="number")
    for column in list(numeric.columns)[:3]:
        series = numeric[column].dropna()
        if series.empty:
            continue
        unique_count = int(series.nunique())
        bins = min(8, max(2, unique_count))
        try:
            categories = pd.cut(series, bins=bins, duplicates="drop")
            counts = categories.value_counts(sort=False)
            charts.append({"title": f"Distribution: {str(column)}", "labels": [str(v) for v in counts.index], "values": [int(v) for v in counts.values]})
        except (ValueError, TypeError):
            continue
    if not charts:
        for column in list(frame.select_dtypes(exclude="number").columns)[:2]:
            counts = frame[column].astype(str).value_counts().head(8)
            charts.append({"title": f"Most common: {str(column)}", "labels": [str(v)[:40] for v in counts.index], "values": [int(v) for v in counts.values]})
    return charts


def build_insights(frame: pd.DataFrame) -> list[str]:
    insights: list[str] = []
    rows, cols = frame.shape
    if rows == 0:
        return ["The uploaded sheet contains no data rows."]
    missing = frame.isna().sum()
    missing_columns = [(str(col), int(n)) for col, n in missing.items() if int(n) > 0]
    if missing_columns:
        col, count = max(missing_columns, key=lambda item: item[1])
        insights.append(f"'{col}' has the most missing values ({count}, {count / rows:.1%} of rows). Review it before analysis.")
    else:
        insights.append("No missing values were detected in the analyzed sheet.")
    duplicate_count = int(frame.duplicated().sum())
    insights.append(f"{duplicate_count} duplicate row(s) were detected." if duplicate_count else "No fully duplicated rows were detected.")
    numeric = frame.select_dtypes(include="number")
    if len(numeric.columns):
        usable = numeric.dropna(how="all")
        if len(usable.columns):
            strongest = usable.std(numeric_only=True).sort_values(ascending=False)
            if len(strongest):
                insights.append(f"'{str(strongest.index[0])}' has the greatest numeric spread (standard deviation {strongest.iloc[0]:.3g}).")
        if len(numeric.columns) >= 2:
            corr = numeric.corr(min_periods=3)
            pairs = []
            for left_index, left_name in enumerate(corr.columns):
                for right_name in list(corr.columns)[left_index + 1:]:
                    value = corr.loc[left_name, right_name]
                    if pd.notna(value):
                        pairs.append((abs(float(value)), str(left_name), str(right_name), float(value)))
            if pairs:
                _, left_name, right_name, coefficient = max(pairs)
                insights.append(f"'{left_name}' and '{right_name}' have the strongest measured linear association (r={coefficient:.2f}); correlation does not establish causation.")
        for column in list(numeric.columns)[:3]:
            series = numeric[column].dropna()
            if len(series) >= 4:
                q1, q3 = series.quantile([0.25, 0.75])
                iqr = q3 - q1
                outliers = int(((series < q1 - 1.5 * iqr) | (series > q3 + 1.5 * iqr)).sum()) if iqr else 0
                if outliers:
                    insights.append(f"'{str(column)}' has {outliers} potential outlier(s) using the 1.5×IQR rule. Check context before removing them.")
    else:
        insights.append("No numeric columns were found, so numeric statistics and distributions are limited.")
    if cols > 30:
        insights.append("This is a wide dataset; consider selecting only the columns relevant to your question.")
    return insights[:8]


@app.post("/api/analyze")
async def analyze_file(
    file: UploadFile = File(...),
    include_ai_insights: bool = Form(False),
    _: str = Depends(require_auth),
):
    suffix = Path(file.filename or "").suffix.lower()
    if suffix not in {".csv", ".xlsx", ".xls"}:
        raise HTTPException(415, "Upload a CSV or Excel file (.csv, .xlsx, .xls).")
    raw = await file.read()
    if len(raw) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "Maximum upload size is 15 MB.")
    import io
    try:
        frame = pd.read_csv(io.BytesIO(raw)) if suffix == ".csv" else pd.read_excel(io.BytesIO(raw))
        numeric = frame.select_dtypes(include="number")
        desc = numeric.describe().round(3)
        numeric_summary = {
            str(column): {str(key): _safe_scalar(value) for key, value in desc[column].items()}
            for column in desc.columns
        }
        preview_frame = frame.head(10).astype(object)
        preview = [{str(k): _safe_scalar(v) for k, v in row.items()} for row in preview_frame.to_dict(orient="records")]
        result = {
            "filename": Path(file.filename or "uploaded-file").name[:160],
            "rows": int(frame.shape[0]), "columns": int(frame.shape[1]),
            "column_names": [str(column)[:120] for column in frame.columns],
            "missing_values": {str(key): int(value) for key, value in frame.isna().sum().items()},
            "numeric_summary": numeric_summary, "preview": preview,
            "duplicate_rows": int(frame.duplicated().sum()),
            "insights": build_insights(frame), "charts": build_charts(frame),
        }
        if include_ai_insights:
            client = get_ai_client()
            if client is None:
                result["ai_insights"] = "AI insights are unavailable because GEMINI_API_KEY is not configured."
            else:
                # Only aggregate statistics and column labels are sent to Gemini. Original rows are not sent.
                aggregate = {"rows": result["rows"], "columns": result["columns"], "column_names": result["column_names"],
                             "missing_values": result["missing_values"], "numeric_summary": numeric_summary,
                             "duplicate_rows": result["duplicate_rows"], "deterministic_insights": result["insights"]}
                try:
                    ai_response = await asyncio.to_thread(
                        generate_with_fallback,
                        client,
                        "Explain the main patterns and data-quality considerations in this aggregate dataset summary. Do not invent causes or claim correlation unless supported. Give 3-5 concise, practical insights. Summary:\n" + json.dumps(aggregate, default=str),
                    )
                    result["ai_insights"] = str(ai_response.text or "No AI summary returned.")[:4000]
                except Exception as exc:
                    logger.error("Gemini spreadsheet summary failed (status=%s): %s", gemini_error_status(exc), str(exc)[:300])
                    result["ai_insights"] = "Gemini could not generate a summary right now. The statistical report is still available."
        audit_event("spreadsheet_analyzed", status="success", detail=f"{result['filename']} · {result['rows']} rows · {result['columns']} columns")
        return result
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(400, f"Could not analyze this file: {type(exc).__name__}. Check that the file is a valid CSV or Excel workbook.")


@app.post("/api/open")
async def open_target(body: OpenRequest, _: str = Depends(require_auth)):
    target = validate_http_url(body.target)
    return {"ok": True, "url": target, "message": "Open this link in your browser."}


@app.post("/api/companion/pair/start")
async def start_pairing(_: str = Depends(require_auth)):
    for _attempt in range(10):
        code = f"{secrets.randbelow(100_000_000):08d}"
        if code not in pair_codes:
            break
    pair_codes[code] = {"expires": time.time() + PAIR_TTL_SECONDS}
    audit_event("pairing_code_created", status="pending", detail="One-time code generated")
    return {"pair_code": code, "expires_in": PAIR_TTL_SECONDS, "instructions": "Enter this one-time code in the Windows companion running on your computer."}


@app.post("/api/companion/pair/complete")
async def complete_pairing(body: PairCompleteRequest, request: Request):
    now = time.time()
    source_ip = request.client.host if request.client else "unknown"
    attempts = pair_attempts.get(source_ip, {})
    if attempts.get("until", 0) < now:
        attempts = {"count": 0, "until": now + 600}
    attempts["count"] = int(attempts.get("count", 0)) + 1
    pair_attempts[source_ip] = attempts
    if attempts["count"] > 20:
        raise HTTPException(429, "Too many pairing attempts. Try again later.")
    pending = pair_codes.get(body.pair_code)
    if not pending or pending.get("expires", 0) < now:
        pair_codes.pop(body.pair_code, None)
        audit_event("device_pairing", status="denied", detail="Invalid or expired pairing code")
        raise HTTPException(400, "Pairing code is invalid or expired. Generate a new code in the JARVIS website.")
    pair_codes.pop(body.pair_code, None)
    device_id, companion_token = uuid.uuid4().hex, secrets.token_urlsafe(40)
    devices = load_devices()
    safe_name = " ".join(body.device_name.split())[:80] or "Windows computer"
    devices[device_id] = {"name": safe_name, "token_hash": device_token_hash(companion_token), "created_at": int(now), "revoked": False}
    save_devices(devices)
    audit_event("device_paired", status="success", detail=safe_name)
    return {"device_id": device_id, "device_token": companion_token, "message": "Paired. Save this token locally; it will not be shown again."}


@app.get("/api/companion/devices")
async def companion_devices(_: str = Depends(require_auth)):
    devices = load_devices()
    rows = []
    for device_id, info in devices.items():
        if info.get("revoked"):
            continue
        rows.append({"device_id": device_id, "name": info.get("name", "Computer"), "online": device_id in active_sockets,
                     "last_seen": device_activity.get(device_id), "revoked": False, "created_at": info.get("created_at")})
    return {"devices": rows}


@app.post("/api/companion/revoke")
async def revoke_companion(body: RevokeRequest, _: str = Depends(require_auth)):
    devices = load_devices()
    if body.device_id not in devices or devices[body.device_id].get("revoked"):
        raise HTTPException(404, "Paired device not found.")
    devices[body.device_id]["revoked"] = True
    save_devices(devices)
    connection = active_sockets.pop(body.device_id, None)
    if connection:
        try:
            await connection.close(code=4001, reason="Device pairing revoked")
        except Exception:
            pass
    audit_event("device_revoked", status="success", detail=str(devices[body.device_id].get("name", "Computer")))
    return {"ok": True, "message": "Device access revoked. Pair it again to reconnect."}


@app.post("/api/companion/command")
async def send_companion_command(body: CompanionCommandRequest, _: str = Depends(require_auth)):
    devices = load_devices()
    info = devices.get(body.device_id)
    if not info or info.get("revoked"):
        raise HTTPException(404, "This computer is not paired. Pair it again from the companion panel.")
    connection = active_sockets.get(body.device_id)
    if not connection:
        raise HTTPException(409, "Your computer is offline. Start the Windows companion and retry.")
    action, params = normalize_action(body.action, body.params)
    command_id = secrets.token_urlsafe(18)
    future = asyncio.get_running_loop().create_future()
    pending_commands[command_id] = future
    summary = action if action not in {"open_app", "open_url"} else f"{action}: {params.get('app', params.get('url', ''))}"
    audit_event("computer_action_requested", status="pending", detail=summary)
    try:
        await connection.send_json({"type": "command", "command_id": command_id, "action": action, "params": params})
        result = await asyncio.wait_for(future, timeout=COMMAND_TIMEOUT_SECONDS)
        audit_event("computer_action_result", status="success" if result.get("ok") else "declined_or_failed", detail=summary)
        return result
    except asyncio.TimeoutError:
        audit_event("computer_action_result", status="timeout", detail=summary)
        raise HTTPException(504, "No result received. The companion may have declined the task or timed out.")
    except (WebSocketDisconnect, RuntimeError):
        audit_event("computer_action_result", status="disconnected", detail=summary)
        raise HTTPException(409, "The computer disconnected before completing the task.")
    finally:
        pending_commands.pop(command_id, None)


@app.websocket("/ws/companion")
async def companion_socket(websocket: WebSocket):
    await websocket.accept()
    device_id: str | None = None
    try:
        try:
            auth_message = await asyncio.wait_for(websocket.receive_json(), timeout=10)
        except asyncio.TimeoutError:
            await websocket.close(code=4401, reason="Authentication timeout")
            return
        if not isinstance(auth_message, dict) or auth_message.get("type") != "auth":
            await websocket.close(code=4401, reason="Authentication required")
            return
        match = find_device_by_token(str(auth_message.get("token", "")))
        if not match:
            await websocket.close(code=4401, reason="Invalid or revoked device token")
            return
        device_id, device = match
        previous = active_sockets.get(device_id)
        if previous and previous is not websocket:
            try:
                await previous.close(code=4002, reason="Newer companion connection opened")
            except Exception:
                pass
        active_sockets[device_id] = websocket
        device_activity[device_id] = time.time()
        audit_event("companion_connected", status="online", detail=str(device.get("name", "Computer")))
        await websocket.send_json({"type": "connected", "device_id": device_id})
        while True:
            message = await websocket.receive_json()
            if not isinstance(message, dict):
                continue
            device_activity[device_id] = time.time()
            if message.get("type") == "result":
                command_id = str(message.get("command_id", ""))
                future = pending_commands.get(command_id)
                if future and not future.done():
                    future.set_result({"ok": bool(message.get("ok")), "message": str(message.get("message", "No details returned."))[:1000],
                                       "data": message.get("data") if isinstance(message.get("data"), dict) else {}})
            elif message.get("type") == "heartbeat":
                await websocket.send_json({"type": "heartbeat_ack"})
    except WebSocketDisconnect:
        pass
    except Exception:
        try:
            await websocket.close(code=1011, reason="Companion connection error")
        except Exception:
            pass
    finally:
        if device_id and active_sockets.get(device_id) is websocket:
            active_sockets.pop(device_id, None)
            device_activity[device_id] = time.time()
            audit_event("companion_disconnected", status="offline", detail=device_id[:12])
