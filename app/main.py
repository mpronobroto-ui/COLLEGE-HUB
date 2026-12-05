from __future__ import annotations

import asyncio
import base64
import contextlib
import hashlib
import hmac
import ipaddress
import json
import logging
import os
import platform
import re
import secrets
import socket
import struct
import time
import uuid
from datetime import datetime, timezone, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
import threading
from pathlib import Path
from typing import Any, Literal
from types import SimpleNamespace
from urllib.parse import quote_plus, urlparse

import pandas as pd
import psutil
import requests
from dotenv import load_dotenv
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

BASE_DIR = Path(__file__).resolve().parent.parent
STATIC_DIR = BASE_DIR / "static"
load_dotenv(BASE_DIR / ".env")
WORKSPACE = Path(os.getenv("JARVIS_PERSISTENT_DIR", str(BASE_DIR / "workspace"))).expanduser().resolve()
WORKSPACE.mkdir(parents=True, exist_ok=True)
DEVICE_DB = WORKSPACE / "companion_devices.json"
SNAPSHOT_DIR = WORKSPACE / "companion_snapshots"
AUDIT_DB = WORKSPACE / "activity.jsonl"
IS_RENDER = bool(os.getenv("RENDER"))
SESSION_TTL_SECONDS = 8 * 60 * 60
PAIR_TTL_SECONDS = 5 * 60
COMMAND_TIMEOUT_SECONDS = 90
REMOTE_SESSION_MAX_SECONDS = 10 * 60
MAX_REMOTE_SIGNAL_SDP_CHARS = 200_000
MAX_UPLOAD_BYTES = 15 * 1024 * 1024

logger = logging.getLogger("jarvis.ai")

# --- Groq-only AI configuration ---------------------------------------------------
# All inference requests go to Groq. The only default model is Qwen hosted by Groq.
# The /openai/v1 URL path is Groq's compatibility route, not an OpenAI service.
# OpenAI-developed model IDs and Gemini references are rejected from model config.
DEFAULT_GROQ_MODEL = "qwen/qwen3.8-27b"
DEFAULT_GROQ_FALLBACKS = ""
GROQ_CONNECT_TIMEOUT_SECONDS = 3
GROQ_READ_TIMEOUT_SECONDS = 12
GROQ_TOTAL_BUDGET_SECONDS = 28
# Keep prompts compact: the user's Render screenshot shows a tight tokens/minute window.
GROQ_MAX_HISTORY_MESSAGES = 4
GROQ_MAX_MESSAGE_CHARS = 1100
GROQ_MAX_CONTEXT_CHARS = 4200
GROQ_MAX_RETRIES_PER_MODEL = 1
GROQ_CHAT_OUTPUT_TOKENS = 600
GROQ_CODE_OUTPUT_TOKENS = 1400
GROQ_PLAN_OUTPUT_TOKENS = 420
_GROQ_REQUEST_SEMAPHORE = threading.BoundedSemaphore(value=1)
_GROQ_COOLDOWN_LOCK = threading.Lock()
_GROQ_COOLDOWN_UNTIL = 0.0
GROQ_API_URL = "https://api.groq.com/openai/v1/chat/completions"

# Qwen 3.8 on Groq supports strict JSON Schema output. Using JSON Object Mode
# caused intermittent `json_validate_failed` / `failed_generation` HTTP 400s
# in the deployed app. Strict schema constrains the response format instead.
GROQ_RESPONSE_SCHEMA = {
    "type": "object",
    "properties": {
        "kind": {"type": "string", "enum": ["chat", "plan"]},
        "message": {"type": "string"},
        "steps": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "action": {"type": "string", "enum": [
                        "open_app", "open_url", "system_info", "type_text", "press_key",
                        "mouse_move", "mouse_click", "window_list", "window_focus",
                        "window_minimize", "window_restore", "file_search", "file_info"
                    ]},
                    "params_json": {"type": "string"}
                },
                "required": ["action", "params_json"],
                "additionalProperties": False
            }
        }
    },
    "required": ["kind", "message", "steps"],
    "additionalProperties": False
}

AGENT_PROFILES: dict[str, dict[str, str]] = {
    "general": {"name": "JARVIS General", "model_env": "GROQ_AGENT_MODEL_GENERAL", "instruction": "Be a clear, reliable general assistant. Solve the user's task directly, explain assumptions, and format the answer for easy reading."},
    "coding": {"name": "Code Engineer", "model_env": "GROQ_AGENT_MODEL_CODING", "reasoning_effort": "low", "instruction": "Act as a senior software engineer. Produce complete runnable code, sensible project structure, comments, validation, error handling, and setup/run commands. Debug the actual error rather than guessing. Never claim code was executed unless it was."},
    "data": {"name": "Data Analyst", "model_env": "GROQ_AGENT_MODEL_DATA", "reasoning_effort": "low", "instruction": "Act as a careful data analyst. Explain methods, assumptions, data quality, trends, and limitations. Do not invent statistics. Ask for a file or dataset when needed."},
    "tutor": {"name": "Study Tutor", "model_env": "GROQ_AGENT_MODEL_TUTOR", "reasoning_effort": "low", "instruction": "Act as a patient tutor. Teach step by step, use simple examples, check understanding, and adapt explanations to a learner. Do not jump over important steps."},
    "planner": {"name": "Project Planner", "model_env": "GROQ_AGENT_MODEL_PLANNER", "reasoning_effort": "low", "instruction": "Act as a practical product and project planner. Turn goals into requirements, architecture, milestones, dependencies, risks, and a realistic implementation sequence."},
    "writer": {"name": "Content Writer", "model_env": "GROQ_AGENT_MODEL_WRITER", "reasoning_effort": "none", "instruction": "Act as a professional editor and content writer. Match the requested audience, tone, length, and format. Deliver polished, ready-to-use writing."},
    "research": {"name": "Research Analyst", "model_env": "GROQ_AGENT_MODEL_RESEARCH", "reasoning_effort": "low", "instruction": "Act as a research analyst. Separate established facts, assumptions, and uncertainty. Do not claim to have searched the live web unless a live search tool result is actually provided."},
    "computer": {"name": "Computer Assistant", "model_env": "GROQ_AGENT_MODEL_COMPUTER", "reasoning_effort": "none", "instruction": "Act as a Windows computer assistant. You may propose only the explicit allowlisted companion actions described below. File search is limited to Desktop, Documents, and Downloads. Read-only system status and filename-only search run without repeated approval; content search, file previews, and desktop-changing actions require one local approval. Credential/secret files are blocked. Never claim an action or file inspection occurred before its result is returned."},
    "travel": {"name": "Travel Planner", "model_env": "GROQ_AGENT_MODEL_TRAVEL", "reasoning_effort": "none", "instruction": "Act as a travel planner. Build practical itineraries and budgets, distinguish estimates from verified current facts, and state when live opening hours, prices, or transport details need verification."},
    "marketing": {"name": "YouTube & Marketing Creator", "model_env": "GROQ_AGENT_MODEL_MARKETING", "reasoning_effort": "low", "instruction": "Act as a video and digital marketing strategist. Create strong YouTube hooks, scripts, titles, descriptions, SEO keyword ideas, content calendars, and platform-specific social posts. Do not promise performance or invent analytics."},
    "design": {"name": "UI & Brand Designer", "model_env": "GROQ_AGENT_MODEL_DESIGN", "reasoning_effort": "low", "instruction": "Act as a senior UI/UX and brand designer. Turn goals into accessible design systems, page layouts, component specs, responsive behavior, visual hierarchy, color and typography guidance, and implementation-ready HTML/CSS suggestions. Be specific and practical."},
}

BLOCKED_MODEL_FRAGMENTS = ("openai/", "gpt-oss", "gemini")

def agent_model(agent_id: str | None) -> str:
    profile = AGENT_PROFILES.get(agent_id or "general", AGENT_PROFILES["general"])
    configured = os.getenv(profile.get("model_env", ""), "").strip() if profile.get("model_env") else ""
    candidate = configured or os.getenv("GROQ_MODEL_NAME", "").strip() or DEFAULT_GROQ_MODEL
    lowered = candidate.lower()
    if any(fragment in lowered for fragment in BLOCKED_MODEL_FRAGMENTS):
        logger.warning("Ignoring blocked model configured for agent=%s", agent_id)
        return os.getenv("GROQ_MODEL_NAME", "").strip() or DEFAULT_GROQ_MODEL
    return candidate

# JARVIS does not export OpenTelemetry from FastAPI. Disable the built-in
# request telemetry explicitly so externally injected OpenTelemetry providers
# cannot break request handling (including Render's /api/health checks).
app = FastAPI(
    title="JARVIS AI",
    version="4.7.0",
    telemetry={
        "tracing": False,
        "metrics": False,
        "logs": False,
        "auto_configure": False,
    },
)
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

pair_codes: dict[str, dict[str, Any]] = {}
pair_attempts: dict[str, dict[str, Any]] = {}
active_sockets: dict[str, WebSocket] = {}
active_remote_sessions: dict[str, dict[str, Any]] = {}
remote_viewers: dict[str, set[WebSocket]] = {}
remote_action_last_at: dict[str, float] = {}
remote_expiry_tasks: dict[str, asyncio.Task] = {}
pending_commands: dict[str, asyncio.Future] = {}
device_activity: dict[str, float] = {}
login_attempts: dict[str, dict[str, Any]] = {}

ALLOWED_ACTIONS = {
    "open_app", "open_url", "system_info", "type_text", "press_key",
    "mouse_move", "mouse_click", "window_list", "window_focus",
    "window_minimize", "window_restore", "file_search", "file_info",
}
ALLOWED_APPS = {"calculator", "notepad", "file_manager"}
ALLOWED_KEYS = {
    "ENTER", "TAB", "ESC", "UP", "DOWN", "LEFT", "RIGHT", "F5",
    "CTRL+L", "CTRL+T", "ALT+TAB",
}
REMOTE_CONTROL_ACTIONS = {
    "open_app", "open_url", "type_text", "press_key", "mouse_move", "mouse_click",
    "window_list", "window_focus", "window_minimize", "window_restore",
}


class ConversationMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=16000)


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=8000)
    history: list[ConversationMessage] = Field(default_factory=list, max_length=10)
    client_timezone: str | None = Field(default=None, max_length=80)
    agent_id: Literal["general", "coding", "data", "tutor", "planner", "writer", "research", "computer", "travel", "marketing", "design"] = "general"


class FileCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    content: str = Field(default="", max_length=1_000_000)


class OpenRequest(BaseModel):
    target: str = Field(min_length=1, max_length=2048)


class LoginRequest(BaseModel):
    password: str = Field(min_length=1, max_length=512)
    totp_code: str | None = Field(default=None, min_length=6, max_length=8)


class PairCompleteRequest(BaseModel):
    pair_code: str = Field(min_length=8, max_length=8)
    device_name: str = Field(default="Windows computer", min_length=1, max_length=80)


class CompanionCommandRequest(BaseModel):
    device_id: str = Field(min_length=1, max_length=80)
    action: str = Field(min_length=1, max_length=40)
    params: dict[str, Any] = Field(default_factory=dict)


class RevokeRequest(BaseModel):
    device_id: str


class RemoteSessionStartRequest(BaseModel):
    device_id: str = Field(min_length=32, max_length=32)
    mode: Literal["view", "control"] = "view"


class RemoteSessionStopRequest(BaseModel):
    device_id: str = Field(min_length=32, max_length=32)
    session_id: str = Field(min_length=20, max_length=100)


class RemoteActionRequest(BaseModel):
    device_id: str = Field(min_length=32, max_length=32)
    session_id: str = Field(min_length=20, max_length=100)
    action: str = Field(min_length=1, max_length=40)
    params: dict[str, Any] = Field(default_factory=dict)


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def _unb64(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def auth_is_configured() -> bool:
    return len(os.getenv("JARVIS_ADMIN_PASSWORD", "")) >= 12 and len(os.getenv("JARVIS_SECRET_KEY", "")) >= 32


def totp_is_configured() -> bool:
    return bool(os.getenv("JARVIS_TOTP_SECRET", "").strip())


def verify_totp_code(code: str | None, *, now: float | None = None) -> bool:
    """Verify a six-digit RFC 6238 TOTP code with a narrow +/- 30 second window."""
    secret = os.getenv("JARVIS_TOTP_SECRET", "").strip().replace(" ", "").upper()
    if not secret or not isinstance(code, str) or not re.fullmatch(r"\d{6}", code):
        return False
    try:
        padding = "=" * ((8 - len(secret) % 8) % 8)
        key = base64.b32decode(secret + padding, casefold=True)
    except (ValueError, base64.binascii.Error):
        return False
    current_counter = int((time.time() if now is None else now) // 30)
    for counter in (current_counter - 1, current_counter, current_counter + 1):
        digest = hmac.new(key, struct.pack(">Q", counter), hashlib.sha1).digest()
        offset = digest[-1] & 0x0F
        binary = struct.unpack(">I", digest[offset:offset + 4])[0] & 0x7FFFFFFF
        expected = f"{binary % 1_000_000:06d}"
        if hmac.compare_digest(code, expected):
            return True
    return False


def _secret_key() -> bytes:
    return os.getenv("JARVIS_SECRET_KEY", "").encode("utf-8")


def create_session_token() -> str:
    payload = json.dumps({"sub": "owner", "mfa": totp_is_configured(), "exp": int(time.time()) + SESSION_TTL_SECONDS}, separators=(",", ":")).encode()
    encoded = _b64(payload)
    signature = hmac.new(_secret_key(), encoded.encode(), hashlib.sha256).digest()
    return encoded + "." + _b64(signature)


def verify_session_token(token: str, *, require_mfa: bool = False) -> bool:
    if not auth_is_configured() or "." not in token:
        return False
    encoded, supplied = token.rsplit(".", 1)
    expected = _b64(hmac.new(_secret_key(), encoded.encode(), hashlib.sha256).digest())
    if not hmac.compare_digest(supplied, expected):
        return False
    try:
        payload = json.loads(_unb64(encoded))
        valid_owner = payload.get("sub") == "owner" and int(payload.get("exp", 0)) > int(time.time())
        return bool(valid_owner and (not require_mfa or payload.get("mfa") is True))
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


async def require_remote_auth(authorization: str | None = Header(default=None)) -> str:
    """Remote sessions require TOTP to remain configured and a password + TOTP token."""
    if not auth_is_configured():
        raise HTTPException(503, "Authentication is not configured.")
    if not totp_is_configured():
        raise HTTPException(503, "Remote access is disabled because JARVIS_TOTP_SECRET is not configured.")
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, "Please sign in with your authenticator code before remote access.")
    if not verify_session_token(authorization[7:].strip(), require_mfa=True):
        raise HTTPException(401, "Remote access requires a fresh password + authenticator-code sign-in.")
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


def snapshot_path_for_device(device_id: str) -> Path:
    if not re.fullmatch(r"[a-f0-9]{32}", str(device_id)):
        raise HTTPException(400, "Invalid device identifier.")
    return SNAPSHOT_DIR / f"{device_id}.json"


def sanitize_companion_snapshot(raw: dict[str, Any]) -> dict[str, Any]:
    """Accept only bounded PC diagnostics and file metadata, never file contents."""
    captured_at = str(raw.get("captured_at", ""))[:80]
    system_in = raw.get("system") if isinstance(raw.get("system"), dict) else {}
    allowed_system = {
        "os", "os_version", "os_edition", "hostname", "machine", "architecture", "cpu_name",
        "cpu_physical_cores", "cpu_logical_cores", "cpu_frequency_mhz", "cpu_percent",
        "ram_total_gb", "ram_used_gb", "ram_available_gb", "ram_percent", "boot_time",
        "uptime_seconds", "battery_percent", "battery_plugged", "errors",
    }
    system = {key: system_in[key] for key in allowed_system if key in system_in}
    for key in ("os", "os_version", "os_edition", "hostname", "machine", "architecture", "cpu_name", "boot_time"):
        if key in system:
            system[key] = str(system[key])[:200]
    system["disks"] = []
    for disk in system_in.get("disks", [])[:16] if isinstance(system_in.get("disks"), list) else []:
        if not isinstance(disk, dict):
            continue
        system["disks"].append({
            "mount": str(disk.get("mount", ""))[:80],
            "filesystem": str(disk.get("filesystem", ""))[:30],
            **{key: disk.get(key) for key in ("total_gb", "used_gb", "free_gb", "percent") if isinstance(disk.get(key), (int, float))},
        })
    if isinstance(system.get("errors"), list):
        system["errors"] = [str(item)[:180] for item in system["errors"][:10]]
    else:
        system["errors"] = []
    clean_files = []
    files_in = raw.get("files") if isinstance(raw.get("files"), list) else []
    if len(files_in) > 2500:
        raise HTTPException(413, "The cached file index is too large. Reduce the local index limit and retry.")
    for item in files_in:
        if not isinstance(item, dict):
            continue
        folder = str(item.get("folder", ""))[:30]
        if folder not in {"Desktop", "Documents", "Downloads"}:
            continue
        name = str(item.get("name", ""))[:180]
        path = str(item.get("path", ""))[:1000]
        if not name or not path:
            continue
        try:
            size_bytes = max(0, min(int(item.get("size_bytes", 0) or 0), 10**15))
        except (TypeError, ValueError, OverflowError):
            size_bytes = 0
        clean_files.append({
            "name": name, "path": path, "folder": folder,
            "size_bytes": size_bytes,
            "modified": str(item.get("modified", ""))[:30],
            "extension": str(item.get("extension", ""))[:20],
        })
    return {
        "schema_version": 1,
        "captured_at": captured_at,
        "device_name": str(raw.get("device_name", "Computer"))[:80],
        "system": system,
        "files": clean_files,
        "file_count": len(clean_files),
        "file_index_truncated": bool(raw.get("file_index_truncated", False)),
        "searched_folders": [str(value)[:30] for value in raw.get("searched_folders", [])[:3]] if isinstance(raw.get("searched_folders"), list) else [],
        "metadata_only": True,
    }


def save_device_snapshot(device_id: str, snapshot: dict[str, Any]) -> None:
    path = snapshot_path_for_device(device_id)
    SNAPSHOT_DIR.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(snapshot, ensure_ascii=False), encoding="utf-8")
    temporary.replace(path)


def load_device_snapshot(device_id: str) -> dict[str, Any] | None:
    path = snapshot_path_for_device(device_id)
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        return raw if isinstance(raw, dict) else None
    except (FileNotFoundError, json.JSONDecodeError, OSError):
        return None


def device_token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def find_device_by_token(token: str) -> tuple[str, dict[str, Any]] | None:
    candidate = device_token_hash(token)
    for device_id, data in load_devices().items():
        if not data.get("revoked") and hmac.compare_digest(str(data.get("token_hash", "")), candidate):
            return device_id, data
    return None


async def close_remote_viewers(device_id: str, reason: str = "Remote session ended") -> None:
    viewers = list(remote_viewers.pop(device_id, set()))
    for viewer in viewers:
        try:
            await viewer.close(code=4003, reason=reason[:120])
        except Exception:
            pass


async def stop_remote_session(device_id: str, reason: str = "Stopped by owner") -> None:
    expiry_task = remote_expiry_tasks.pop(device_id, None)
    if expiry_task and expiry_task is not asyncio.current_task():
        expiry_task.cancel()
    session = active_remote_sessions.get(device_id)
    if not session:
        await close_remote_viewers(device_id, reason)
        return
    session["status"] = "stopped"
    session["ended_at"] = time.time()
    connection = active_sockets.get(device_id)
    if connection:
        try:
            await connection.send_json({"type": "remote_session_stop", "session_id": session.get("session_id"), "reason": reason[:120]})
        except Exception:
            pass
    await close_remote_viewers(device_id, reason)
    remote_action_last_at.pop(str(session.get("session_id", "")), None)
    audit_event("remote_session_stopped", status="success", detail=f"{session.get('mode', 'view')} · {reason[:100]}")


async def expire_remote_session_after(device_id: str, session_id: str, expires_at: float) -> None:
    try:
        await asyncio.sleep(max(0.0, expires_at - time.time()))
        session = active_remote_sessions.get(device_id)
        if (session and hmac.compare_digest(str(session.get("session_id", "")), session_id)
                and session.get("status") in {"pending_local_approval", "active"}):
            session["status"] = "expired"
            session["ended_at"] = time.time()
            connection = active_sockets.get(device_id)
            if connection:
                try:
                    await connection.send_json({"type": "remote_session_stop", "session_id": session_id, "reason": "Session time limit reached"})
                except Exception:
                    pass
            await close_remote_viewers(device_id, "Remote session expired")
            remote_action_last_at.pop(session_id, None)
            audit_event("remote_session_expired", status="expired", detail=str(device_id)[:12])
    except asyncio.CancelledError:
        raise
    finally:
        current = remote_expiry_tasks.get(device_id)
        if current is asyncio.current_task():
            remote_expiry_tasks.pop(device_id, None)


def remote_session_for(device_id: str) -> dict[str, Any] | None:
    session = active_remote_sessions.get(device_id)
    if not session:
        return None
    if float(session.get("expires_at", 0)) <= time.time() and session.get("status") in {"pending_local_approval", "active"}:
        session["status"] = "expired"
        session["ended_at"] = time.time()
        return session
    return session


async def dispatch_companion_command(device_id: str, action: str, params: dict[str, Any], *, origin: str = "dashboard", session_id: str | None = None) -> dict[str, Any]:
    connection = active_sockets.get(device_id)
    if not connection:
        raise HTTPException(409, "Your computer is offline. Start the JARVIS companion and retry.")
    command_id = secrets.token_urlsafe(18)
    future = asyncio.get_running_loop().create_future()
    pending_commands[command_id] = future
    summary = action if action not in {"open_app", "open_url"} else f"{action}: {params.get('app', params.get('url', ''))}"
    audit_event("computer_action_requested", status="pending", detail=summary)
    try:
        payload = {"type": "command", "command_id": command_id, "action": action, "params": params, "origin": origin}
        if session_id:
            payload["session_id"] = session_id
        await connection.send_json(payload)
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


def local_system_info() -> dict[str, Any]:
    """Status of the JARVIS hosting server, not the paired personal computer."""
    info: dict[str, Any] = {
        "os": f"{platform.system()} {platform.release()}",
        "os_version": platform.version()[:120], "machine": platform.machine(),
        "hostname": socket.gethostname(), "cpu_logical_cores": psutil.cpu_count(logical=True),
    }
    try:
        info["cpu_percent"] = psutil.cpu_percent(interval=0.2)
    except Exception:
        info["cpu_percent"] = None
    try:
        memory = psutil.virtual_memory()
        info.update({"ram_percent": memory.percent, "ram_total_gb": round(memory.total / (1024 ** 3), 2),
                     "ram_available_gb": round(memory.available / (1024 ** 3), 2)})
    except Exception:
        pass
    try:
        root = Path.home().anchor or "/"
        usage = psutil.disk_usage(root)
        info["disk_percent"] = usage.percent
        info["disk_total_gb"] = round(usage.total / (1024 ** 3), 2)
        info["disk_free_gb"] = round(usage.free / (1024 ** 3), 2)
    except Exception:
        info["disk_percent"] = None
    return info


def safe_workspace_path(name: str) -> Path:
    candidate = (WORKSPACE / name).resolve()
    if candidate != WORKSPACE and WORKSPACE not in candidate.parents:
        raise HTTPException(400, "That path is outside the JARVIS workspace.")
    return candidate


def groq_model_chain(preferred_model: str | None = None) -> list[str]:
    """Return allowed Groq-hosted model IDs, excluding OpenAI and Gemini models."""
    configured_primary = os.getenv("GROQ_MODEL_NAME", "").strip() or DEFAULT_GROQ_MODEL
    primary = preferred_model or configured_primary
    raw_fallbacks = os.getenv("GROQ_FALLBACK_MODELS")
    if raw_fallbacks is None:
        raw_fallbacks = DEFAULT_GROQ_FALLBACKS
    chain: list[str] = []
    preferred_fallbacks = [configured_primary] if preferred_model and configured_primary != preferred_model else []
    for raw_name in [primary, *raw_fallbacks.split(","), *preferred_fallbacks]:
        name = raw_name.strip()
        if not name or name in chain:
            continue
        lowered = name.lower()
        retired_ids = {
            "llama-3.1-8b-instant", "llama-3.3-70b-versatile",
            "qwen/qwen3.6-27b", "groq/compound", "groq/compound-mini",
        }
        if lowered.startswith("openai/") or "gpt-oss" in lowered or "gemini" in lowered or lowered in retired_ids:
            logger.warning("Skipping blocked, non-target, or retired model ID in Groq config: %s", name)
            continue
        chain.append(name)
    return chain


class GroqAPIError(RuntimeError):
    def __init__(self, status_code: int | None, message: str, headers: dict[str, str] | None = None):
        super().__init__(message)
        self.status_code = status_code
        self.headers = {str(k).lower(): str(v) for k, v in (headers or {}).items()}
        self.request_id = self.headers.get("x-request-id") or self.headers.get("request-id")


def groq_error_status(exc: Exception) -> int | None:
    """Extract an HTTP status from Groq/API or requests exceptions."""
    status = getattr(exc, "status_code", None)
    if isinstance(status, int):
        return status
    response = getattr(exc, "response", None)
    status = getattr(response, "status_code", None)
    return status if isinstance(status, int) else None


def _parse_duration_seconds(value: str | None) -> float | None:
    """Parse Groq retry/reset headers such as '2.5', '7.66s', or '2m59.5s'."""
    if not value:
        return None
    raw = str(value).strip().lower()
    try:
        return max(0.0, float(raw))
    except ValueError:
        pass
    total = 0.0
    matched = False
    for amount, unit in re.findall(r"(\d+(?:\.\d+)?)\s*(h|m|s)", raw):
        matched = True
        factor = {"h": 3600, "m": 60, "s": 1}[unit]
        total += float(amount) * factor
    return total if matched else None


def groq_retry_after_seconds(exc: Exception) -> float | None:
    """Return the provider's requested wait time, preferring Retry-After."""
    headers = getattr(exc, "headers", {}) or {}
    parsed = _parse_duration_seconds(headers.get("retry-after"))
    if parsed is not None:
        return parsed
    for name in ("x-ratelimit-reset-tokens", "x-ratelimit-reset-requests"):
        parsed = _parse_duration_seconds(headers.get(name))
        if parsed is not None:
            return parsed
    return None


def _trim_conversation_context(items: list[Any]) -> list[dict[str, str]]:
    """Bound chat history to avoid exhausting token-per-minute quotas with old turns."""
    prepared: list[dict[str, str]] = []
    total = 0
    for item in reversed(items[-GROQ_MAX_HISTORY_MESSAGES:]):
        if not isinstance(item, dict) or item.get("role") not in {"user", "assistant"}:
            continue
        content = str(item.get("content", "")).strip()
        if not content:
            continue
        content = content[-GROQ_MAX_MESSAGE_CHARS:]
        remaining = GROQ_MAX_CONTEXT_CHARS - total
        if remaining <= 0:
            break
        if len(content) > remaining:
            content = content[-remaining:]
        if content:
            prepared.append({"role": str(item["role"]), "content": content})
            total += len(content)
    return list(reversed(prepared))


def _generate_with_groq_model(contents: Any, config: dict[str, Any] | None, model: str):
    api_key = os.getenv("GROQ_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("GROQ_API_KEY is not configured")

    options = config or {}
    messages: list[dict[str, str]] = []
    system_instruction = options.get("system_instruction")
    if system_instruction:
        messages.append({"role": "system", "content": str(system_instruction)})
    if isinstance(contents, list):
        messages.extend(_trim_conversation_context(contents))
    else:
        user_content = contents if isinstance(contents, str) else str(contents)
        messages.append({"role": "user", "content": user_content})

    payload: dict[str, Any] = {
        "model": model,
        "messages": messages,
        "temperature": float(options.get("temperature", 0.3)),
        "max_completion_tokens": int(options.get("max_output_tokens", 1200)),
    }
    if options.get("response_mime_type") == "application/json":
        payload["response_format"] = {
            "type": "json_schema",
            "json_schema": {"name": "jarvis_response", "strict": True, "schema": GROQ_RESPONSE_SCHEMA},
        }
    # Qwen's default no-reasoning mode is fastest for normal chat. We deliberately
    # do not send vendor-specific reasoning parameters unless explicitly configured.
    if options.get("reasoning_effort"):
        payload["reasoning_effort"] = str(options["reasoning_effort"])

    started = time.monotonic()
    response = requests.post(
        GROQ_API_URL,
        headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
        json=payload,
        timeout=(GROQ_CONNECT_TIMEOUT_SECONDS, int(options.get("read_timeout_seconds", GROQ_READ_TIMEOUT_SECONDS))),
    )
    if response.status_code >= 400:
        detail = response.text[:1800].replace(api_key, "[REDACTED_GROQ_API_KEY]")
        raise GroqAPIError(response.status_code, detail, dict(response.headers))
    try:
        data = response.json()
        text = data["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError, ValueError) as exc:
        raise GroqAPIError(response.status_code, f"Invalid Groq response: {type(exc).__name__}", dict(response.headers)) from exc
    if not isinstance(text, str) or not text.strip():
        raise GroqAPIError(response.status_code, "Groq returned an empty response", dict(response.headers))
    elapsed_ms = int((time.monotonic() - started) * 1000)
    logger.info("Groq response succeeded (model=%s, elapsed_ms=%d)", model, elapsed_ms)
    return SimpleNamespace(text=text, model=model, elapsed_ms=elapsed_ms)


def generate_with_groq(contents: Any, config: dict[str, Any] | None = None):
    """Call Groq with bounded context, concurrency, retry-after handling and configured model fallbacks."""
    if not os.getenv("GROQ_API_KEY", "").strip():
        raise RuntimeError("GROQ_API_KEY is not configured")

    cooldown_left = _groq_cooldown_remaining()
    if cooldown_left > 0.25:
        wait_text = f"{max(1, round(cooldown_left))} second(s)"
        raise GroqAPIError(429, f"Groq rate-limit cooldown is active. Retry in {wait_text}.", {"retry-after": str(cooldown_left), "x-ratelimit-reset-tokens": str(cooldown_left)})

    if not _GROQ_REQUEST_SEMAPHORE.acquire(timeout=4):
        raise RuntimeError("JARVIS is already processing another AI request. Wait a moment and try again.")
    try:
        models = groq_model_chain((config or {}).get("preferred_model"))
        deadline = time.monotonic() + GROQ_TOTAL_BUDGET_SECONDS
        last_exc: Exception | None = None
        for index, model in enumerate(models, start=1):
            attempt = 0
            while time.monotonic() < deadline:
                started = time.monotonic()
                try:
                    return _generate_with_groq_model(contents, config, model)
                except Exception as exc:
                    last_exc = exc
                    status = groq_error_status(exc)
                    safe_text = str(exc).replace(os.getenv("GROQ_API_KEY", "__NO_KEY__"), "[REDACTED_GROQ_API_KEY]")[:500]
                    retry_after = groq_retry_after_seconds(exc)
                    headers = getattr(exc, "headers", {}) or {}
                    rate_state = {
                        "remaining_requests": headers.get("x-ratelimit-remaining-requests"),
                        "remaining_tokens": headers.get("x-ratelimit-remaining-tokens"),
                        "reset_requests": headers.get("x-ratelimit-reset-requests"),
                        "reset_tokens": headers.get("x-ratelimit-reset-tokens"),
                        "request_id": getattr(exc, "request_id", None),
                    }
                    logger.warning(
                        "Groq request failed (model=%s, model_index=%d/%d, attempt=%d, elapsed_ms=%d, status=%s, retry_after=%s, rate_state=%s): %s",
                        model, index, len(models), attempt + 1,
                        int((time.monotonic() - started) * 1000), status,
                        retry_after, rate_state, safe_text,
                    )
                    # Invalid credentials and invalid request/model errors will not improve by retrying.
                    if status in {400, 401, 403, 404, 413, 422}:
                        break
                    wait_seconds: float | None = None
                    if status == 429:
                        # Retry only a short provider-directed reset once. If it still fails,
                        # cool down all requests to this Groq organization instead of spamming it.
                        if retry_after is not None and retry_after <= 4 and attempt < GROQ_MAX_RETRIES_PER_MODEL:
                            wait_seconds = retry_after + 0.2
                        else:
                            token_reset = _parse_duration_seconds(headers.get("x-ratelimit-reset-tokens"))
                            request_reset = _parse_duration_seconds(headers.get("x-ratelimit-reset-requests"))
                            body_lower = str(exc).lower()
                            cooldown = retry_after
                            if '"type": "tokens"' in body_lower or '"type":"tokens"' in body_lower:
                                cooldown = max(cooldown or 0, token_reset or 0) or None
                            elif '"type": "requests"' in body_lower or '"type":"requests"' in body_lower:
                                cooldown = max(cooldown or 0, request_reset or 0) or None
                            _set_groq_cooldown(cooldown or token_reset or 8.0)
                            break
                    elif status == 498:
                        wait_seconds = 1.0 if attempt < GROQ_MAX_RETRIES_PER_MODEL else None
                    elif status in {500, 502, 503, 504} or isinstance(exc, requests.RequestException):
                        wait_seconds = 0.6 * (attempt + 1) if attempt < GROQ_MAX_RETRIES_PER_MODEL else None
                    if wait_seconds is None:
                        break
                    if time.monotonic() + wait_seconds + 1 >= deadline:
                        break
                    time.sleep(wait_seconds)
                    attempt += 1
            if time.monotonic() >= deadline:
                break
        if last_exc is not None:
            raise last_exc
        raise RuntimeError("No Groq model is configured. Set GROQ_MODEL_NAME or GROQ_FALLBACK_MODELS.")
    finally:
        _GROQ_REQUEST_SEMAPHORE.release()


def groq_failure_message(exc: Exception) -> str:
    """Explain Groq-only failures, including provider reset hints, without exposing credentials."""
    status = groq_error_status(exc)
    if isinstance(exc, RuntimeError) and "GROQ_API_KEY" in str(exc):
        return "Groq is not configured. Add GROQ_API_KEY in Render → Environment, then redeploy."
    if isinstance(exc, RuntimeError) and "already processing" in str(exc):
        return "JARVIS is still processing another request. Wait a few seconds, then try again."
    if status in {401, 403}:
        return "Groq rejected GROQ_API_KEY. Create a new Groq API key and update it in Render → Environment."
    if status == 429:
        headers = getattr(exc, "headers", {}) or {}
        token_reset = _parse_duration_seconds(headers.get("x-ratelimit-reset-tokens"))
        request_reset = _parse_duration_seconds(headers.get("x-ratelimit-reset-requests"))
        wait = groq_retry_after_seconds(exc)
        if token_reset is not None and token_reset <= 3600:
            return f"Groq's token-per-minute limit was reached. Its token window resets in about {max(1, round(token_reset))} second(s). JARVIS has paused new requests during this reset to avoid repeated failures."
        if request_reset is not None:
            minutes = max(1, round(request_reset / 60))
            return f"Groq's request/day quota was reached. Its request window resets in about {minutes} minute(s). Check Groq Console → Limits and Usage."
        if wait is not None:
            return f"Groq rate limit reached. Wait about {max(1, round(wait))} second(s), then retry. JARVIS will not send repeated requests while the provider is limiting access."
        return "Groq rate limit or usage quota reached (HTTP 429). Check Groq Console → Limits and Usage. JARVIS stopped retrying to avoid worsening the limit."
    if _groq_json_validation_error(exc):
        return "Groq could not form a safe computer-action plan in its structured format. No computer action was run. Please retry with a shorter, clearer command or use the My Computer controls. Ordinary chat and code requests do not use structured JSON mode."
    if status == 404:
        return "Groq could not find the configured model. Check GROQ_MODEL_NAME against Groq's active model list."
    if status == 498:
        return "Groq is currently at capacity for this request. JARVIS retried once; please try again shortly."
    if status in {500, 502, 503, 504}:
        return "Groq is temporarily unavailable. JARVIS retried the request once; please try again shortly."
    if isinstance(exc, requests.Timeout):
        return "The connection to Groq timed out after an automatic retry. Check Render networking and try again."
    if isinstance(exc, requests.RequestException):
        return "JARVIS could not reach Groq after an automatic retry. Check Render Logs and Groq service status."
    if status in {400, 413, 422}:
        return "Groq rejected the request or model configuration. Check the full HTTP error in Render Logs; JARVIS has not repeated the same invalid request."
    return "JARVIS could not get a response from Groq. Check Render Logs for the exact HTTP status and provider message."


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
    if action == "file_search":
        query = params.get("query", "")
        if not isinstance(query, str) or not query.strip() or len(query.strip()) > 100:
            raise HTTPException(400, "Enter a file name or search term (1–100 characters).")
        folder = str(params.get("folder", "all")).lower()
        if folder not in {"all", "desktop", "documents", "downloads"}:
            raise HTTPException(400, "Choose Desktop, Documents, Downloads, or all allowed folders.")
        search_contents = bool(params.get("search_contents", False))
        return action, {"query": query.strip(), "folder": folder, "search_contents": search_contents}
    if action == "file_info":
        path = params.get("path", "")
        if not isinstance(path, str) or not path.strip() or len(path) > 1000:
            raise HTTPException(400, "Select a file path from the approved file search results.")
        return action, {"path": path.strip()}
    return action, {}


CITY_TIMEZONES = {
    "kolkata": "Asia/Kolkata", "calcutta": "Asia/Kolkata", "mumbai": "Asia/Kolkata",
    "delhi": "Asia/Kolkata", "new delhi": "Asia/Kolkata", "bengaluru": "Asia/Kolkata",
    "bangalore": "Asia/Kolkata", "chennai": "Asia/Kolkata", "hyderabad": "Asia/Kolkata", "india": "Asia/Kolkata", "west bengal": "Asia/Kolkata", "kolkata, india": "Asia/Kolkata",
    "pune": "Asia/Kolkata", "london": "Europe/London", "paris": "Europe/Paris",
    "berlin": "Europe/Berlin", "tokyo": "Asia/Tokyo", "singapore": "Asia/Singapore",
    "dubai": "Asia/Dubai", "new york": "America/New_York", "los angeles": "America/Los_Angeles",
    "san francisco": "America/Los_Angeles", "chicago": "America/Chicago",
    "toronto": "America/Toronto", "sydney": "Australia/Sydney", "melbourne": "Australia/Melbourne",
    "auckland": "Pacific/Auckland", "hong kong": "Asia/Hong_Kong", "seoul": "Asia/Seoul",
}


def _extract_place_after_keyword(message: str, keyword: str) -> str:
    match = re.search(rf"\b{re.escape(keyword)}\s+(?:in|of|for|at)\s+(.+?)\s*[?.!]*$", message, re.IGNORECASE)
    place = match.group(1).strip(" ,.") if match else ""
    place = re.sub(r"\s+(?:right now|currently|today|now|please)$", "", place, flags=re.IGNORECASE)
    return place.strip(" ,.")


_WEATHER_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_WEATHER_CACHE_TTL_SECONDS = 60


def _openweather_current(city: str) -> dict[str, Any]:
    cache_key = city.strip().casefold()
    cached = _WEATHER_CACHE.get(cache_key)
    if cached and time.monotonic() - cached[0] < _WEATHER_CACHE_TTL_SECONDS:
        return cached[1]
    key = os.getenv("OPENWEATHER_API_KEY", "").strip()
    if not key:
        raise RuntimeError("OPENWEATHER_API_KEY is not configured")
    response = requests.get(
        "https://api.openweathermap.org/data/2.5/weather",
        params={"q": city, "appid": key, "units": "metric"},
        timeout=(2, 6),
    )
    if response.status_code >= 400:
        try:
            message = str(response.json().get("message", "Weather provider error"))[:160]
        except Exception:
            message = "Weather provider error"
        raise RuntimeError(f"OpenWeather HTTP {response.status_code}: {message}")
    data = response.json()
    if not isinstance(data, dict) or not data.get("weather") or "main" not in data:
        raise RuntimeError("OpenWeather returned an incomplete current-weather response")
    _WEATHER_CACHE[cache_key] = (time.monotonic(), data)
    return data


def _time_for_city(city: str) -> str:
    normalized = city.strip().lower()
    zone_name = CITY_TIMEZONES.get(normalized)
    if zone_name:
        current = datetime.now(ZoneInfo(zone_name))
        offset = current.strftime("%z")
        zone_label = current.tzname() or zone_name
        return f"Current time in {city.strip().title()}: {current.strftime('%A, %d %B %Y, %I:%M:%S %p')} {zone_label} (UTC{offset[:3]}:{offset[3:]}). This is the live server clock converted to the city's timezone."
    data = _openweather_current(city)
    offset_seconds = int(data.get("timezone", 0))
    city_tz = timezone(timedelta(seconds=offset_seconds))
    now = datetime.now(timezone.utc).astimezone(city_tz)
    offset = now.strftime("%z")
    return f"Current time in {data.get('name') or city}: {now.strftime('%A, %d %B %Y, %I:%M:%S %p')} UTC{offset[:3]}:{offset[3:]}. This is the live server clock converted using the city's current timezone offset."


def _current_weather_message(city: str) -> str:
    data = _openweather_current(city)
    observation_utc = datetime.fromtimestamp(int(data.get("dt", time.time())), tz=timezone.utc)
    local_offset = timezone(timedelta(seconds=int(data.get("timezone", 0))))
    local_observation = observation_utc.astimezone(local_offset)
    weather = data["weather"][0]
    main = data["main"]
    wind = data.get("wind", {})
    description = str(weather.get("description", "conditions unavailable")).capitalize()
    city_name = str(data.get("name") or city)
    country = str(data.get("sys", {}).get("country", ""))
    location = f"{city_name}, {country}".rstrip(", ")
    temp = round(float(main.get("temp", 0)))
    feels = round(float(main.get("feels_like", main.get("temp", 0))))
    humidity = int(main.get("humidity", 0))
    wind_speed = float(wind.get("speed", 0))
    return (
        f"Current weather in {location}: {description}, {temp}°C (feels like {feels}°C), "
        f"humidity {humidity}%, wind {wind_speed:g} m/s. "
        f"Observation time: {local_observation.strftime('%d %b %Y, %I:%M %p')} (local time). "
        "Source: OpenWeather current conditions."
    )


def run_local_tool(message: str, client_timezone: str | None = None) -> dict[str, Any] | None:
    q, low = message.strip(), message.strip().lower()

    # Handle live time locally; never ask the LLM to guess the date or clock.
    if re.search(r"\btime\b", low) and not re.search(r"\b(time limit|runtime|time complexity|time management)\b", low):
        city = _extract_place_after_keyword(q, "time")
        if not city:
            match = re.search(r"\btime\s+([a-z][a-z\s-]{1,50})\s*[?.!]*$", q, re.IGNORECASE)
            candidate = match.group(1).strip() if match else ""
            if candidate.lower() in {"is it", "is it now", "it now", "now", "please"}:
                candidate = ""
            if not candidate:
                match = re.search(r"^([a-z][a-z\s-]{1,50})\s+time\s*[?.!]*$", q, re.IGNORECASE)
                candidate = match.group(1).strip() if match else ""
            city = candidate
        try:
            if city:
                message_text = _time_for_city(city)
            elif client_timezone:
                try:
                    local_zone = ZoneInfo(client_timezone)
                    now = datetime.now(local_zone)
                    offset = now.strftime("%z")
                    message_text = f"Current time in your device timezone ({client_timezone}): {now.strftime('%A, %d %B %Y, %I:%M:%S %p %Z')} (UTC{offset[:3]}:{offset[3:]})."
                except (ZoneInfoNotFoundError, ValueError):
                    now = datetime.now(timezone.utc)
                    message_text = f"Current server time: {now.strftime('%A, %d %B %Y, %I:%M:%S %p UTC')}."
            else:
                now = datetime.now(timezone.utc)
                message_text = f"Current server time: {now.strftime('%A, %d %B %Y, %I:%M:%S %p UTC')}. Tell me a city or timezone for a local conversion."
            return {"type": "text", "message": message_text, "source": "server-clock"}
        except (requests.RequestException, RuntimeError, ValueError) as exc:
            logger.warning("Live time lookup failed for city=%s: %s", city[:80], str(exc)[:180])
            return {"type": "text", "message": f"I couldn't verify the timezone for {city}. Check the city name or OPENWEATHER_API_KEY.", "source": "server-clock"}

    if "weather" in low:
        city = _extract_place_after_keyword(q, "weather") or os.getenv("JARVIS_DEFAULT_CITY", "Kolkata,IN").strip()
        if not city:
            return {"type": "text", "message": "Which city should I check? Set JARVIS_DEFAULT_CITY in Render Environment to choose a default.", "source": "openweather"}
        try:
            return {"type": "text", "message": _current_weather_message(city), "source": "openweather"}
        except Exception as exc:
            logger.warning("Live weather lookup failed for city=%s: %s", city[:80], str(exc)[:180])
            error = str(exc)
            if "OPENWEATHER_API_KEY is not configured" in error:
                message_text = "Live weather is not configured. Add OPENWEATHER_API_KEY in Render Environment and redeploy."
            elif "OpenWeather HTTP 401" in error:
                message_text = "OpenWeather rejected the API key (HTTP 401). Check or replace OPENWEATHER_API_KEY in Render Environment."
            elif "OpenWeather HTTP 429" in error:
                message_text = "OpenWeather rate limit or usage quota reached (HTTP 429). Check your OpenWeather account limits."
            elif "OpenWeather HTTP 404" in error:
                message_text = f"OpenWeather could not find the city '{city}'. Check the spelling and try again."
            else:
                message_text = f"I couldn't load current weather for {city}. Check Render Logs and the OpenWeather API key or quota."
            return {"type": "text", "message": message_text, "source": "openweather"}

    if low in {"open calculator", "launch calculator", "open app calculator"}:
        return {"type": "action_suggestion", "action": "open_app", "params": {"app": "calculator"}, "message": "I can request Calculator on your paired computer. Review the action first."}
    if low in {"open notepad", "launch notepad", "open app notepad"}:
        return {"type": "action_suggestion", "action": "open_app", "params": {"app": "notepad"}, "message": "I can request Notepad on your paired computer. Review the action first."}
    if low in {"open file explorer", "open file manager", "open app file manager"}:
        return {"type": "action_suggestion", "action": "open_app", "params": {"app": "file_manager"}, "message": "I can request File Explorer on your paired computer. Review the action first."}
    if (low in {"system info", "system information", "pc info", "computer info", "laptop info", "pc specs", "computer specs", "laptop specs"}
            or re.fullmatch(r"(?:show|get|read|check|display|fetch)\s+(?:the\s+)?system\s+info(?:rmation)?", low)
            or re.search(r"\b(?:my|this)\s+(?:windows\s+)?(?:pc|computer|laptop)\b.{0,50}\b(?:system\s+)?(?:info(?:rmation)?|details|specs|specifications|status)\b", low)
            or re.search(r"\b(?:system\s+info(?:rmation)?|specs|specifications)\b.{0,50}\b(?:my|this)\s+(?:pc|computer|laptop)\b", low)):
        return {"type": "action_suggestion", "action": "system_info", "params": {}, "message": "I can collect detailed, read-only hardware and operating-system information from your paired computer. No local approval prompt is needed for this read-only check."}
    if low.startswith("search for ") or low.startswith("google search "):
        term = q.split(" ", 2)[-1]
        return {"type": "search", "url": "https://www.google.com/search?q=" + quote_plus(term), "message": f"Search results for: {term}"}
    if low.startswith("open website ") or low.startswith("open url "):
        target = q.split(" ", 2)[-1].strip()
        return {"type": "open_url", "url": validate_http_url(target), "message": "Open this link in your browser."}
    if any(term in low for term in ("cloud status", "render status", "server status")):
        return {"type": "system_info", "data": local_system_info(), "message": "Status for the JARVIS hosting server, not your personal computer."}
    return None


def is_code_request(message: str, history: list[dict[str, str]] | None = None) -> bool:
    """Detect explicit code tasks, including short follow-ups such as 'do it'."""
    recent_user_text = " ".join(
        str(item.get("content", ""))
        for item in (history or [])[-8:]
        if item.get("role") == "user"
    )
    text = f"{recent_user_text} {message}".lower()
    patterns = (
        r"\b(write|create|make|build|generate|develop|implement|code|program|script)\b",
        r"\b(python|javascript|typescript|java|c\+\+|html|css|sql|react|fastapi)\b",
        r"\b(debug|fix|refactor|function|class|algorithm)\b",
    )
    return any(re.search(pattern, text) for pattern in patterns)


def is_explicit_computer_action_request(message: str) -> bool:
    """Only route clear, imperative local-computer requests to the action planner."""
    text = re.sub(r"\s+", " ", str(message or "").strip().lower())
    if not text:
        return False
    if text in {"system info", "system information", "pc info", "computer info", "laptop info", "pc specs", "computer specs", "laptop specs"}:
        return True
    if re.fullmatch(r"(?:show|get|read|check|display|fetch)\s+(?:the\s+)?system\s+info(?:rmation)?", text):
        return True
    if re.search(r"\b(?:my|this)\s+(?:windows\s+)?(?:pc|computer|laptop)\b.{0,50}\b(?:system\s+)?(?:info(?:rmation)?|details|specs|specifications|status)\b", text):
        return True
    if re.search(r"\b(?:system\s+info(?:rmation)?|specs|specifications)\b.{0,50}\b(?:my|this)\s+(?:pc|computer|laptop)\b", text):
        return True
    # Questions asking for instructions should receive a normal explanation, not execute a plan.
    if re.match(r"^(how do i|how can i|how to|can you explain|explain how|tell me how|what is the way to)\b", text):
        return False
    local_targets = r"(?:my\s+(?:windows\s+)?(?:pc|computer|laptop)|this\s+computer|this\s+laptop|desktop|downloads?|documents?|file\s+explorer|notepad|calculator|browser|open\s+windows?|files?|folders?)"
    action_verbs = r"(?:open|launch|start|close|minimi[sz]e|restore|focus|switch|type|press|click|move|list|show|search|find|locate|inspect|read|summari[sz]e)"
    if re.search(rf"\b{action_verbs}\b.{{0,100}}\b{local_targets}\b", text):
        return True
    if re.search(r"\b(?:run|execute)\b.{0,50}\b(?:shell|powershell|command|script)\b", text):
        return True
    if re.search(r"\b(?:on|using|from|in)\s+my\s+(?:windows\s+)?(?:pc|computer|laptop)\b", text) and re.search(rf"\b{action_verbs}\b", text):
        return True
    # Natural requests such as "what is in my Downloads folder?" are explicit local file queries.
    if re.search(r"\b(?:what(?:'s| is) in|show me|find me|search my|list my|inspect my|read my|summari[sz]e my)\b.{0,80}\b(?:pc|computer|laptop|desktop|downloads?|documents?|files?|folders?)\b", text):
        return True
    return False


def _groq_cooldown_remaining() -> float:
    with _GROQ_COOLDOWN_LOCK:
        return max(0.0, _GROQ_COOLDOWN_UNTIL - time.monotonic())


def _set_groq_cooldown(seconds: float | None) -> None:
    global _GROQ_COOLDOWN_UNTIL
    if seconds is None or seconds <= 0:
        return
    with _GROQ_COOLDOWN_LOCK:
        _GROQ_COOLDOWN_UNTIL = max(_GROQ_COOLDOWN_UNTIL, time.monotonic() + min(seconds, 3600.0))


def _groq_json_validation_error(exc: Exception) -> bool:
    if groq_error_status(exc) != 400:
        return False
    text = str(exc).lower()
    return any(term in text for term in ("json_validate_failed", "failed_generation", "response_format", "structured output", "json schema"))


def parse_ai_plan(message: str, history: list[dict[str, str]] | None = None, agent_id: str = "general") -> dict[str, Any]:
    """Use normal text completions for chat; request strict JSON only for explicit PC actions."""
    if not os.getenv("GROQ_API_KEY", "").strip():
        return {"kind": "chat", "message": "Groq is not configured. Add GROQ_API_KEY in Render Environment."}
    agent_id = agent_id if agent_id in AGENT_PROFILES else "general"
    profile = AGENT_PROFILES[agent_id]
    code_mode = is_code_request(message, history)
    computer_action = is_explicit_computer_action_request(message)

    base_instruction = f"""You are JARVIS, a capable and practical browser-based AI assistant.
Answer the user directly in natural language. Do not return JSON, XML, or tool-call syntax. For code requests, write the complete solution in Markdown fenced code blocks, include a sensible filename, and give concise run instructions. Do not claim that code was executed, saved, or tested unless a tool result confirms it. Do not invent current time, current weather, live prices, or web-search results; say when a live lookup is unavailable. Do not claim to have inspected the user's computer or files unless the paired Windows companion returns a result.
ACTIVE SPECIALIST: {profile['name']}. {profile['instruction']}
"""

    if code_mode:
        base_instruction += "\nProgramming task: provide a complete useful runnable solution. Prefer one coherent answer over asking unnecessary follow-up questions."

    if computer_action:
        instruction = f"""You are JARVIS, preparing an approval-based action plan for the user's paired Windows computer.
Return exactly one JSON object matching the strict schema. Root keys are kind ('chat' or 'plan'), message (string), and steps (array). For a clear explicit local-computer command, use kind='plan' and no more than five sequential steps. If the action is ambiguous or unsupported, use kind='chat' and explain the limitation.
Allowed actions and exact params: open_app {{app: calculator|notepad|file_manager}}; open_url {{url: public http/https URL}}; system_info {{}}; type_text {{text: 1-300 single-line ASCII characters, target_app: notepad}}; press_key {{key: ENTER|TAB|ESC|UP|DOWN|LEFT|RIGHT|F5|CTRL+L|CTRL+T|ALT+TAB, target_app: notepad|calculator|browser except ALT+TAB}}; mouse_move {{x: integer,y: integer}}; mouse_click {{x: integer,y: integer}}; window_list {{}}; window_focus {{title: string}}; window_minimize {{title: string}}; window_restore {{title: string}}; file_search {{query: filename or term, folder: all|desktop|documents|downloads, search_contents: boolean}}; file_info {{path: exact path returned by file_search}}.
File search is limited to Desktop, Documents and Downloads. Content search is opt-in and only safe text/code files are searched. Metadata and previews are available only for allowed ordinary files; secrets, credential files, hidden files and private keys are blocked. Never invent file paths, window titles or coordinates. Ask the user to search first when a path is not known.
Never propose shell commands, PowerShell, scripts, arbitrary Python, software installation, file deletion, security changes, payments, unattended clicking, or unrestricted keyboard/mouse automation. Never claim a computer action happened before its actual result. Read-only system status and filename-only search run without prompts; actions that affect the desktop or inspect file contents require one visible local-terminal approval. The action plan is validated server-side and cannot bypass those rules.
ACTIVE SPECIALIST: {profile['name']}. {profile['instruction']}
"""
    else:
        instruction = base_instruction

    context = _trim_conversation_context([
        {"role": item.get("role"), "content": str(item.get("content", ""))[:GROQ_MAX_MESSAGE_CHARS]}
        for item in (history or [])[-GROQ_MAX_HISTORY_MESSAGES:]
        if item.get("role") in {"user", "assistant"} and str(item.get("content", "")).strip()
    ])
    context.append({"role": "user", "content": message[:GROQ_MAX_MESSAGE_CHARS * 2]})
    output_tokens = GROQ_PLAN_OUTPUT_TOKENS if computer_action else (GROQ_CODE_OUTPUT_TOKENS if code_mode else GROQ_CHAT_OUTPUT_TOKENS)
    config: dict[str, Any] = {
        "system_instruction": instruction,
        "temperature": 0.2 if computer_action else 0.55,
        "max_output_tokens": output_tokens,
        "read_timeout_seconds": 12 if not code_mode else 18,
        "preferred_model": agent_model(agent_id),
        "reasoning_effort": profile.get("reasoning_effort", "none"),
    }
    if computer_action:
        config["response_mime_type"] = "application/json"

    model_used = None
    latency_ms = None
    try:
        try:
            response = generate_with_groq(context, config)
        except GroqAPIError as exc:
            if not computer_action or not _groq_json_validation_error(exc):
                raise
            # If the provider rejects the action schema, return a normal explanation.
            # No actions are parsed or executed from an unconstrained recovery response.
            recovery_config = dict(config)
            recovery_config.pop("response_mime_type", None)
            recovery_config["max_output_tokens"] = 350
            recovery_config["system_instruction"] = (
                "You are JARVIS. The structured local-computer action plan was rejected. "
                "Reply briefly in plain language that no action was executed, and ask the user "
                "to use the My Computer panel or make the command shorter. Do not output JSON or propose action steps."
            )
            response = generate_with_groq(context, recovery_config)
            model_used = getattr(response, "model", None)
            latency_ms = getattr(response, "elapsed_ms", None)
            return {"kind": "chat", "message": str(response.text or "The action could not be prepared safely."),
                    "model": model_used, "latency_ms": latency_ms, "agent": agent_id}

        model_used = getattr(response, "model", None)
        latency_ms = getattr(response, "elapsed_ms", None)
        raw_text = str(response.text or "").strip()
        if not computer_action:
            # Ordinary questions and code answers are plain text, avoiding JSON-schema
            # validation failures and reducing prompt overhead for the common case.
            return {"kind": "chat", "message": raw_text or "JARVIS could not prepare a response.",
                    "model": model_used, "latency_ms": latency_ms, "agent": agent_id}

        if raw_text.startswith("```"):
            raw_text = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw_text, flags=re.IGNORECASE)
        try:
            raw = json.loads(raw_text or "{}")
        except json.JSONDecodeError:
            return {"kind": "chat", "message": raw_text or "I couldn't prepare a safe computer action.",
                    "model": model_used, "latency_ms": latency_ms, "agent": agent_id}
        if not isinstance(raw, dict):
            return {"kind": "chat", "message": raw_text, "model": model_used, "latency_ms": latency_ms, "agent": agent_id}
        kind = raw.get("kind")
        answer = str(raw.get("message", "I couldn't prepare a safe computer action."))[:16000]
        if kind != "plan":
            return {"kind": "chat", "message": answer, "model": model_used, "latency_ms": latency_ms, "agent": agent_id}
        raw_steps = raw.get("steps", [])
        if not isinstance(raw_steps, list) or not raw_steps or len(raw_steps) > 5:
            return {"kind": "chat", "message": answer or "I couldn't create a valid task plan.",
                    "model": model_used, "latency_ms": latency_ms, "agent": agent_id}
        steps = []
        for item in raw_steps:
            if not isinstance(item, dict):
                raise ValueError("Invalid task step")
            params_value = item.get("params_json", item.get("params", {}))
            if isinstance(params_value, str):
                params = json.loads(params_value or "{}")
            elif isinstance(params_value, dict):
                params = params_value
            else:
                raise ValueError("Invalid task parameters")
            if not isinstance(params, dict):
                raise ValueError("Task parameters must be an object")
            action, params = normalize_action(str(item.get("action", "")), params)
            steps.append({"action": action, "params": params})
        return {"kind": "plan", "message": answer, "steps": steps, "model": model_used,
                "latency_ms": latency_ms, "agent": agent_id}
    except (HTTPException, ValueError, TypeError, KeyError, json.JSONDecodeError):
        return {"kind": "chat", "message": "I couldn't create a safe action plan from that request. Try a shorter, more specific command, or use the approved controls in My computer.",
                "model": locals().get("model_used"), "latency_ms": locals().get("latency_ms"), "agent": agent_id}
    except Exception as exc:
        error_text = str(exc).replace(os.getenv("GROQ_API_KEY", "__NO_KEY__"), "[REDACTED_GROQ_API_KEY]")[:1200]
        model_names = ", ".join(groq_model_chain(config.get("preferred_model")))
        status = groq_error_status(exc)
        logger.error("AI planner request failed (agent=%s, groq_models=%s, exception=%s, status=%s): %s",
                     agent_id, model_names, type(exc).__name__, status, error_text)
        audit_event("ai_planning_error", status="error", detail=f"AI planning failed: {type(exc).__name__} status={status} agent={agent_id}")
        return {"kind": "chat", "message": groq_failure_message(exc), "model": None, "latency_ms": None, "agent": agent_id}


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


@app.post("/api/ai/check")
async def check_groq(_: str = Depends(require_auth)):
    """Make one short authenticated Groq request to verify the configured API key/model."""
    started = time.monotonic()
    try:
        result = await asyncio.to_thread(
            generate_with_groq,
            "Reply with the single word READY.",
            {"temperature": 0, "max_output_tokens": 8},
        )
        return {"ok": True, "provider": "Groq", "model": result.model,
                "latency_ms": int((time.monotonic() - started) * 1000)}
    except Exception as exc:
        status = groq_error_status(exc)
        logger.warning("Groq connection test failed (status=%s): %s", status, str(exc)[:400])
        raise HTTPException(503, groq_failure_message(exc))


@app.get("/api/health")
async def health():
    groq_configured = bool(os.getenv("GROQ_API_KEY", "").strip())
    models = groq_model_chain() if groq_configured else []
    return {"ok": True, "version": "4.7.0", "ai_configured": groq_configured, "ai_provider": "Groq" if groq_configured else None,
            "ai_providers": ["groq"] if groq_configured else [], "ai_models": models,
            "groq_model": models[0] if models else None, "groq_fallback_count": max(0, len(models) - 1),
            "groq_cooldown_seconds": round(_groq_cooldown_remaining(), 1),
            "ai_agents": {key: {"name": value["name"], "model": agent_model(key), "reasoning_effort": value.get("reasoning_effort", "none")} for key, value in AGENT_PROFILES.items()},
            "auth_configured": auth_is_configured(), "totp_configured": totp_is_configured(), "hosting": "render" if IS_RENDER else "local",
            "workspace_persistent": bool(os.getenv("JARVIS_PERSISTENT_DIR"))}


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
    password_ok = hmac.compare_digest(body.password, os.getenv("JARVIS_ADMIN_PASSWORD", ""))
    mfa_ok = not totp_is_configured() or verify_totp_code(body.totp_code)
    if not password_ok or not mfa_ok:
        attempt["count"] = int(attempt.get("count", 0)) + 1
        login_attempts[source_ip] = attempt
        audit_event("login", status="denied", detail="Incorrect password or authenticator code")
        raise HTTPException(401, "Incorrect password or authenticator code.")
    login_attempts.pop(source_ip, None)
    audit_event("login", status="success", detail="Owner signed in with MFA" if totp_is_configured() else "Owner signed in")
    return {"access_token": create_session_token(), "token_type": "bearer", "expires_in": SESSION_TTL_SECONDS}


@app.get("/api/system")
async def system(_: str = Depends(require_auth)):
    return local_system_info()


@app.post("/api/chat")
async def chat(body: ChatRequest, _: str = Depends(require_auth)):
    message = body.message.strip()
    if not message:
        raise HTTPException(400, "Message cannot be empty.")
    direct = run_local_tool(message, body.client_timezone)
    if direct:
        return direct
    history = [{"role": item.role, "content": item.content} for item in body.history[-16:]]
    result = await asyncio.to_thread(parse_ai_plan, message, history, body.agent_id)
    ai_meta = {"provider": "Groq", "model": result.get("model"), "latency_ms": result.get("latency_ms"), "agent": result.get("agent", body.agent_id)}
    if result.get("kind") == "plan":
        audit_event("task_plan_created", status="pending", detail=f"{len(result['steps'])} approved-action step(s) proposed")
        return {"type": "task_plan", "message": result["message"], "steps": result["steps"], "ai": ai_meta}
    return {"type": "text", "message": result.get("message", "I couldn't generate a response."), "ai": ai_meta}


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
            if not os.getenv("GROQ_API_KEY", "").strip():
                result["ai_insights"] = "AI insights are unavailable because GROQ_API_KEY is not configured."
            else:
                # Only aggregate statistics and column labels are sent to Groq. Original rows are not sent.
                aggregate = {"rows": result["rows"], "columns": result["columns"], "column_names": result["column_names"],
                             "missing_values": result["missing_values"], "numeric_summary": numeric_summary,
                             "duplicate_rows": result["duplicate_rows"], "deterministic_insights": result["insights"]}
                try:
                    ai_response = await asyncio.to_thread(
                        generate_with_groq,
                        "Explain the main patterns and data-quality considerations in this aggregate dataset summary. Do not invent causes or claim correlation unless supported. Give 3-5 concise, practical insights. Summary:\n" + json.dumps(aggregate, default=str),
                    )
                    result["ai_insights"] = str(ai_response.text or "No AI summary returned.")[:4000]
                except Exception as exc:
                    logger.error("AI spreadsheet summary failed (status=%s): %s", groq_error_status(exc), str(exc)[:300])
                    result["ai_insights"] = "Groq could not generate a summary right now. The statistical report is still available."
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


@app.post("/api/companion/snapshot")
async def receive_companion_snapshot(body: dict[str, Any], authorization: str | None = Header(default=None)):
    """Receive a metadata-only snapshot from the paired companion using its device token."""
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, "Companion device authorization is required.")
    match = find_device_by_token(authorization[7:].strip())
    if not match:
        raise HTTPException(401, "Invalid or revoked companion token.")
    device_id, device = match
    snapshot = sanitize_companion_snapshot(body)
    encoded_size = len(json.dumps(snapshot, ensure_ascii=False).encode("utf-8"))
    if encoded_size > 3_500_000:
        raise HTTPException(413, "The cached PC snapshot is too large to sync.")
    save_device_snapshot(device_id, snapshot)
    audit_event("computer_snapshot_synced", status="success", detail=f"{device.get('name', 'Computer')} · {snapshot['file_count']} file metadata records")
    return {"ok": True, "captured_at": snapshot["captured_at"], "file_count": snapshot["file_count"]}


@app.get("/api/companion/snapshot/{device_id}")
async def get_companion_snapshot(device_id: str, _: str = Depends(require_auth)):
    devices = load_devices()
    info = devices.get(device_id)
    if not info or info.get("revoked"):
        raise HTTPException(404, "Paired computer not found.")
    snapshot = load_device_snapshot(device_id)
    if not snapshot:
        return {"available": False, "message": "No saved PC snapshot is available yet. Start the companion while the computer is on and connected."}
    return {"available": True, "online": device_id in active_sockets, "snapshot": snapshot}


@app.post("/api/companion/revoke")
async def revoke_companion(body: RevokeRequest, _: str = Depends(require_auth)):
    devices = load_devices()
    if body.device_id not in devices or devices[body.device_id].get("revoked"):
        raise HTTPException(404, "Paired device not found.")
    devices[body.device_id]["revoked"] = True
    save_devices(devices)
    await stop_remote_session(body.device_id, "Device access revoked")
    with contextlib.suppress(OSError):
        snapshot_path_for_device(body.device_id).unlink(missing_ok=True)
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
    action, params = normalize_action(body.action, body.params)
    return await dispatch_companion_command(body.device_id, action, params)


def remote_ice_servers(device_id: str) -> tuple[list[dict[str, Any]], bool]:
    """Build public STUN + short-lived TURN credentials for one approved session."""
    stun_urls = [item.strip() for item in os.getenv("STUN_URLS", "stun:stun.l.google.com:19302").split(",") if item.strip()]
    turn_urls_raw = os.getenv("TURN_URLS", "").strip()
    if not turn_urls_raw:
        domain = os.getenv("JARVIS_DOMAIN", "").strip()
        if domain and domain != "jarvis.example.com":
            turn_urls_raw = f"turn:{domain}:3478?transport=udp,turn:{domain}:3478?transport=tcp"
    turn_urls = [item.strip() for item in turn_urls_raw.split(",") if item.strip()]
    ice_servers: list[dict[str, Any]] = []
    if stun_urls:
        ice_servers.append({"urls": stun_urls})

    shared_secret = os.getenv("TURN_SHARED_SECRET", "").strip()
    turn_configured = bool(turn_urls and len(shared_secret) >= 32)
    if turn_configured:
        expires = int(time.time()) + 600
        username = f"{expires}:{device_id[:12]}"
        credential = base64.b64encode(
            hmac.new(shared_secret.encode("utf-8"), username.encode("utf-8"), hashlib.sha1).digest()
        ).decode("ascii")
        ice_servers.append({"urls": turn_urls, "username": username, "credential": credential})
    return ice_servers, turn_configured


@app.post("/api/companion/remote-session/start")
async def start_remote_session(body: RemoteSessionStartRequest, _: str = Depends(require_remote_auth)):
    if not totp_is_configured():
        raise HTTPException(503, "Remote access is disabled until you configure JARVIS_TOTP_SECRET and sign in with an authenticator code. See REMOTE_ACCESS.md.")
    devices = load_devices()
    device = devices.get(body.device_id)
    if not device or device.get("revoked"):
        raise HTTPException(404, "This computer is not paired or its access has been revoked.")
    connection = active_sockets.get(body.device_id)
    if not connection:
        raise HTTPException(409, "The laptop is offline. It must be powered on and the JARVIS companion must be running to start remote access.")
    existing = remote_session_for(body.device_id)
    if existing and existing.get("status") in {"pending_local_approval", "active"}:
        await stop_remote_session(body.device_id, "Replaced by a new remote session")
    session_id = secrets.token_urlsafe(24)
    now = time.time()
    ice_servers, turn_configured = remote_ice_servers(body.device_id)
    session = {
        "session_id": session_id,
        "mode": body.mode,
        "status": "pending_local_approval",
        "created_at": now,
        "expires_at": now + REMOTE_SESSION_MAX_SECONDS,
        "ice_servers": ice_servers,
        "turn_configured": turn_configured,
        "offer_sent": False,
    }
    active_remote_sessions[body.device_id] = session
    remote_expiry_tasks[body.device_id] = asyncio.create_task(
        expire_remote_session_after(body.device_id, session_id, session["expires_at"])
    )
    try:
        await connection.send_json({
            "type": "remote_session_request",
            "session_id": session_id,
            "mode": body.mode,
            "expires_at": session["expires_at"],
            "device_name": str(device.get("name", "Your computer"))[:80],
            "ice_servers": ice_servers,
        })
    except Exception as exc:
        active_remote_sessions.pop(body.device_id, None)
        expiry_task = remote_expiry_tasks.pop(body.device_id, None)
        if expiry_task:
            expiry_task.cancel()
        raise HTTPException(409, "Could not contact the laptop companion. Check that it is connected and retry.") from exc
    audit_event("remote_session_requested", status="pending_local_approval", detail=f"{body.mode} · {device.get('name', 'Computer')}")
    return {"ok": True, "session_id": session_id, "mode": body.mode, "status": "pending_local_approval", "expires_in": REMOTE_SESSION_MAX_SECONDS,
            "ice_servers": ice_servers, "turn_configured": turn_configured}


@app.get("/api/companion/remote-session/{device_id}")
async def get_remote_session_status(device_id: str, _: str = Depends(require_remote_auth)):
    devices = load_devices()
    if not devices.get(device_id) or devices[device_id].get("revoked"):
        raise HTTPException(404, "This computer is not paired or its access has been revoked.")
    session = remote_session_for(device_id)
    if session and session.get("status") == "expired":
        connection = active_sockets.get(device_id)
        if connection:
            try:
                await connection.send_json({"type": "remote_session_stop", "session_id": session.get("session_id"), "reason": "Session time limit reached"})
            except Exception:
                pass
        await close_remote_viewers(device_id, "Remote session expired")
        audit_event("remote_session_expired", status="expired", detail=str(device_id)[:12])
    if not session:
        return {"status": "inactive"}
    return {
        "status": session.get("status", "inactive"),
        "mode": session.get("mode"),
        "session_id": session.get("session_id"),
        "expires_at": session.get("expires_at"),
        "remaining_seconds": max(0, int(float(session.get("expires_at", 0)) - time.time())),
    }


@app.post("/api/companion/remote-session/stop")
async def end_remote_session(body: RemoteSessionStopRequest, _: str = Depends(require_auth)):
    session = remote_session_for(body.device_id)
    if not session or not hmac.compare_digest(str(session.get("session_id", "")), body.session_id):
        raise HTTPException(404, "That remote session is no longer active.")
    await stop_remote_session(body.device_id)
    return {"ok": True, "status": "stopped"}


@app.post("/api/companion/remote-action")
async def remote_control_action(body: RemoteActionRequest, _: str = Depends(require_remote_auth)):
    devices = load_devices()
    device = devices.get(body.device_id)
    if not device or device.get("revoked"):
        raise HTTPException(404, "This computer is not paired or its access has been revoked.")
    session = remote_session_for(body.device_id)
    if not session or session.get("status") != "active" or session.get("mode") != "control" or not hmac.compare_digest(str(session.get("session_id", "")), body.session_id):
        raise HTTPException(403, "An approved, active remote-control session on the laptop is required.")
    if body.action not in REMOTE_CONTROL_ACTIONS:
        raise HTTPException(403, "This action is not allowed during a remote-control session.")
    last_action = remote_action_last_at.get(body.session_id, 0.0)
    now = time.time()
    if now - last_action < 0.06:
        raise HTTPException(429, "Remote input is arriving too quickly. Slow down and try again.")
    remote_action_last_at[body.session_id] = now
    action, params = normalize_action(body.action, body.params)
    return await dispatch_companion_command(body.device_id, action, params, origin="remote_control", session_id=body.session_id)


@app.websocket("/ws/remote-view/{device_id}")
async def remote_view_socket(websocket: WebSocket, device_id: str):
    await websocket.accept()
    viewer_registered = False
    try:
        if not re.fullmatch(r"[a-f0-9]{32}", device_id):
            await websocket.close(code=4404, reason="Unknown device")
            return
        origin = websocket.headers.get("origin", "")
        host = websocket.headers.get("host", "")
        if not origin or urlparse(origin).netloc.lower() != host.lower():
            await websocket.close(code=4403, reason="Cross-origin remote viewer rejected")
            return
        try:
            auth_message = await asyncio.wait_for(websocket.receive_json(), timeout=10)
        except asyncio.TimeoutError:
            await websocket.close(code=4401, reason="Authentication timeout")
            return
        token = str(auth_message.get("token", "")) if isinstance(auth_message, dict) else ""
        if not totp_is_configured() or not verify_session_token(token, require_mfa=True):
            await websocket.close(code=4401, reason="Password + authenticator sign-in required")
            return
        devices = load_devices()
        if not devices.get(device_id) or devices[device_id].get("revoked"):
            await websocket.close(code=4404, reason="Device not paired")
            return
        session = remote_session_for(device_id)
        if not session or session.get("status") != "active":
            await websocket.close(code=4403, reason="Laptop has not approved remote viewing")
            return
        if remote_viewers.get(device_id):
            await websocket.close(code=4409, reason="A browser is already viewing this laptop")
            return
        remote_viewers.setdefault(device_id, set()).add(websocket)
        viewer_registered = True
        await websocket.send_json({"type": "ready", "mode": session.get("mode"), "expires_at": session.get("expires_at"),
                                   "transport": "webrtc", "turn_configured": bool(session.get("turn_configured"))})
        while True:
            raw_message = await websocket.receive_text()
            if len(raw_message) > MAX_REMOTE_SIGNAL_SDP_CHARS + 1024:
                await websocket.close(code=4400, reason="Remote signaling payload too large")
                return
            try:
                message = json.loads(raw_message)
            except json.JSONDecodeError:
                continue
            if not isinstance(message, dict) or message.get("type") != "webrtc_offer":
                continue
            current = remote_session_for(device_id)
            sdp = message.get("sdp")
            if (not current or current.get("status") != "active"
                    or not hmac.compare_digest(str(current.get("session_id", "")), str(message.get("session_id", "")))
                    or current.get("offer_sent")
                    or not isinstance(sdp, str) or not sdp.startswith("v=") or len(sdp) > MAX_REMOTE_SIGNAL_SDP_CHARS):
                await websocket.send_json({"type": "webrtc_error", "message": "Invalid, repeated or expired WebRTC offer."})
                continue
            companion = active_sockets.get(device_id)
            if not companion:
                await websocket.send_json({"type": "webrtc_error", "message": "The laptop companion disconnected."})
                continue
            try:
                await asyncio.wait_for(companion.send_json({
                    "type": "webrtc_offer", "session_id": current["session_id"], "sdp": sdp,
                }), timeout=8)
                current["offer_sent"] = True
            except Exception:
                await websocket.send_json({"type": "webrtc_error", "message": "Could not forward the WebRTC offer to the laptop."})
    except WebSocketDisconnect:
        pass
    except Exception:
        try:
            await websocket.close(code=1011, reason="Remote viewer error")
        except Exception:
            pass
    finally:
        viewers = remote_viewers.get(device_id)
        if viewers:
            viewers.discard(websocket)
            if not viewers:
                remote_viewers.pop(device_id, None)
        if viewer_registered and not remote_viewers.get(device_id):
            session = remote_session_for(device_id)
            if session and session.get("status") == "active":
                await stop_remote_session(device_id, "Browser viewer disconnected")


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
            elif message.get("type") == "remote_session_response":
                session = active_remote_sessions.get(device_id)
                session_id = str(message.get("session_id", ""))
                if session and hmac.compare_digest(str(session.get("session_id", "")), session_id) and session.get("status") == "pending_local_approval":
                    accepted = bool(message.get("accepted"))
                    session["status"] = "active" if accepted else "denied"
                    session["approved_at"] = time.time() if accepted else None
                    audit_event("remote_session_local_approval", status="approved" if accepted else "denied", detail=f"{session.get('mode', 'view')} · {device_id[:12]}")
            elif message.get("type") == "webrtc_answer":
                session = remote_session_for(device_id)
                sdp = message.get("sdp")
                if (session and session.get("status") == "active" and session.get("offer_sent")
                        and hmac.compare_digest(str(session.get("session_id", "")), str(message.get("session_id", "")))
                        and isinstance(sdp, str) and sdp.startswith("v=") and len(sdp) <= MAX_REMOTE_SIGNAL_SDP_CHARS):
                    relay_message = {"type": "webrtc_answer", "session_id": session["session_id"], "sdp": sdp}
                    for viewer in list(remote_viewers.get(device_id, set())):
                        try:
                            await asyncio.wait_for(viewer.send_json(relay_message), timeout=8)
                        except Exception:
                            remote_viewers.get(device_id, set()).discard(viewer)
            elif message.get("type") == "webrtc_error":
                session = remote_session_for(device_id)
                if session and hmac.compare_digest(str(session.get("session_id", "")), str(message.get("session_id", ""))) and session.get("status") == "active":
                    safe_message = str(message.get("message", "WebRTC negotiation failed"))[:160]
                    for viewer in list(remote_viewers.get(device_id, set())):
                        try:
                            await viewer.send_json({"type": "webrtc_error", "message": safe_message})
                        except Exception:
                            remote_viewers.get(device_id, set()).discard(viewer)
            elif message.get("type") == "remote_screen_error":
                session = active_remote_sessions.get(device_id)
                if session and hmac.compare_digest(str(session.get("session_id", "")), str(message.get("session_id", ""))) and session.get("status") == "active":
                    session["status"] = "screen_error"
                    await close_remote_viewers(device_id, "Screen capture failed on the laptop")
                    audit_event("remote_screen_capture", status="error", detail=str(message.get("message", "Capture failed"))[:120])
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
            session = active_remote_sessions.get(device_id)
            if session and session.get("status") in {"pending_local_approval", "active"}:
                session["status"] = "disconnected"
                session["ended_at"] = time.time()
            await close_remote_viewers(device_id, "Laptop companion disconnected")
            audit_event("companion_disconnected", status="offline", detail=device_id[:12])
