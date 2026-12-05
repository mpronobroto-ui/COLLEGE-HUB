from __future__ import annotations

"""JARVIS Windows companion: outbound-only WebSocket with per-action local approval."""

import asyncio
import contextlib
import json
import os
import platform
import random
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
import webbrowser
from pathlib import Path
from urllib.parse import urlparse

try:
    import psutil
    import websockets
except ImportError:
    print("Missing dependencies. Run: py -m pip install -r requirements.txt")
    raise SystemExit(1)

APP_DIR = Path(os.getenv("APPDATA", str(Path.home()))) / "JARVISCompanion"
CONFIG_PATH = APP_DIR / "config.json"
MAX_MESSAGE_BYTES = 64 * 1024
HEARTBEAT_SECONDS = 25


def normalize_server_url(value: str) -> str:
    value = value.strip().rstrip("/")
    if not value.startswith(("https://", "http://")):
        value = "https://" + value
    parsed = urlparse(value)
    if parsed.scheme not in {"https", "http"} or not parsed.hostname or parsed.username or parsed.password:
        raise ValueError("Enter a valid JARVIS HTTPS address, such as https://your-service.onrender.com")
    if parsed.scheme == "http" and parsed.hostname not in {"127.0.0.1", "localhost"}:
        raise ValueError("Use HTTPS for a public server. HTTP is only allowed for local testing.")
    return value


def post_json(base_url: str, path: str, payload: dict) -> dict:
    data = json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(base_url + path, data=data,
        headers={"Content-Type": "application/json", "User-Agent": "JARVIS-Companion/3.0"}, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        try:
            detail = json.loads(exc.read().decode("utf-8")).get("detail", "Request failed")
        except Exception:
            detail = "Request failed"
        raise RuntimeError(f"Server returned HTTP {exc.code}: {detail}") from exc


def pair_device() -> None:
    print("\nJARVIS COMPANION PAIRING\n")
    base_url = normalize_server_url(input("JARVIS website URL: "))
    code = input("8-digit one-time pairing code: ").strip()
    if len(code) != 8 or not code.isdigit():
        raise ValueError("The pairing code must contain exactly 8 digits.")
    default_name = platform.node() or "Windows computer"
    device_name = input(f"Name for this computer [{default_name}]: ").strip() or default_name
    result = post_json(base_url, "/api/companion/pair/complete", {"pair_code": code, "device_name": device_name[:80]})
    APP_DIR.mkdir(parents=True, exist_ok=True)
    CONFIG_PATH.write_text(json.dumps({"server_url": base_url, "device_id": result["device_id"],
        "device_token": result["device_token"], "device_name": device_name[:80]}, indent=2), encoding="utf-8")
    try:
        os.chmod(CONFIG_PATH, 0o600)
    except OSError:
        pass
    # Restrict the token directory to the signed-in Windows user where icacls is available.
    if os.name == "nt" and os.getenv("USERNAME"):
        try:
            subprocess.run(["icacls", str(APP_DIR), "/inheritance:r", "/grant:r", f"{os.environ['USERNAME']}:(OI)(CI)F"],
                           check=False, capture_output=True, timeout=10, shell=False)
        except (OSError, subprocess.TimeoutExpired):
            pass
    print("\nPairing complete. The device token is saved in your Windows user profile.")
    print(f"Config file: {CONFIG_PATH}")
    print("Do not share this file or token. Use Revoke in JARVIS if it may have been exposed.\n")


def get_system_info() -> dict:
    root = Path.home().anchor or "/"
    memory = psutil.virtual_memory()
    return {"os": f"{platform.system()} {platform.release()}", "hostname": platform.node(),
        "cpu_percent": psutil.cpu_percent(interval=0.3), "ram_percent": memory.percent,
        "ram_total_gb": round(memory.total / (1024 ** 3), 1), "disk_percent": psutil.disk_usage(root).percent}


SAFE_TEXT_EXTENSIONS = {
    ".txt", ".md", ".csv", ".json", ".py", ".js", ".ts", ".html", ".css",
    ".xml", ".yaml", ".yml", ".toml", ".ini", ".log", ".bat", ".ps1",
    ".java", ".c", ".cpp", ".h", ".sql", ".ipynb", ".rst", ".cfg",
}
BLOCKED_FILE_MARKERS = (
    ".env", "secret", "credential", "password", "token", "private",
    "id_rsa", "id_ed25519", "authorized_keys", "known_hosts",
)
SKIP_DIR_NAMES = {
    "appdata", "windows", "program files", "program files (x86)",
    "$recycle.bin", "system volume information", "node_modules",
    ".git", ".venv", "venv", "__pycache__", ".cache",
}

def allowed_user_roots() -> dict[str, Path]:
    """Only search the owner's common working folders, never the whole drive."""
    home = Path.home()
    candidates = {
        "desktop": [home / "Desktop", Path(os.getenv("OneDrive", str(home / "OneDrive"))) / "Desktop"],
        "documents": [home / "Documents", Path(os.getenv("OneDrive", str(home / "OneDrive"))) / "Documents"],
        "downloads": [home / "Downloads"],
    }
    roots: dict[str, Path] = {}
    for label, options in candidates.items():
        for option in options:
            try:
                resolved = option.resolve()
                if resolved.is_dir():
                    roots[label] = resolved
                    break
            except OSError:
                continue
    return roots

def _is_sensitive_file(path: Path) -> bool:
    name = path.name.casefold()
    parts = [part.casefold() for part in path.parts]
    if any(marker in name for marker in BLOCKED_FILE_MARKERS):
        return True
    if path.suffix.casefold() in {".pem", ".key", ".p12", ".pfx", ".kdbx", ".keystore"}:
        return True
    return any(part in {".ssh", ".gnupg", "credentials", "secrets"} for part in parts)

def _resolve_approved_file(raw_path: str) -> Path:
    if not isinstance(raw_path, str) or not raw_path.strip() or len(raw_path) > 1000:
        raise ValueError("Select a file from the approved file search results.")
    candidate = Path(raw_path).expanduser().resolve(strict=True)
    roots = list(allowed_user_roots().values())
    if not any(candidate != root and root in candidate.parents for root in roots):
        raise ValueError("For privacy, JARVIS can inspect files only inside Desktop, Documents, and Downloads.")
    if not candidate.is_file():
        raise ValueError("The selected path is not a regular file.")
    if _is_sensitive_file(candidate):
        raise ValueError("This looks like a credential or private-key file. JARVIS will not inspect it.")
    return candidate

def search_user_files(query: str, folder: str = "all", search_contents: bool = False) -> dict:
    """Search only common user folders; content search is opt-in and limited to safe text formats."""
    query = str(query or "").strip().casefold()
    if not query or len(query) > 100:
        raise ValueError("Enter a file name or search term between 1 and 100 characters.")
    roots = allowed_user_roots()
    selected = list(roots.items()) if folder == "all" else ([(folder, roots[folder])] if folder in roots else [])
    results: list[dict] = []
    started = time.monotonic()
    directories_seen = 0
    truncated = False
    for label, root in selected:
        for current, dirs, files in os.walk(root, topdown=True, followlinks=False):
            if time.monotonic() - started > 3.0 or len(results) >= 20 or directories_seen >= 700:
                truncated = True
                break
            current_path = Path(current)
            depth = len(current_path.relative_to(root).parts)
            dirs[:] = [d for d in dirs if not d.startswith(".") and d.casefold() not in SKIP_DIR_NAMES and depth < 5]
            directories_seen += 1
            for filename in files:
                candidate = current_path / filename
                if _is_sensitive_file(candidate):
                    continue
                match_type = "filename" if query in filename.casefold() else ""
                snippet = ""
                try:
                    stat = candidate.stat()
                    if not candidate.is_file():
                        continue
                    if not match_type and search_contents and candidate.suffix.casefold() in SAFE_TEXT_EXTENSIONS and stat.st_size <= 500_000:
                        with candidate.open("r", encoding="utf-8", errors="ignore") as handle:
                            content = handle.read(220_000)
                        found_at = content.casefold().find(query)
                        if found_at >= 0:
                            match_type = "contents"
                            snippet = re.sub(r"\s+", " ", content[max(0, found_at - 90):found_at + 180]).strip()
                    if not match_type:
                        continue
                    results.append({
                        "name": filename[:180], "path": str(candidate.resolve()),
                        "folder": label.title(), "size_bytes": stat.st_size,
                        "modified": time.strftime("%Y-%m-%d %H:%M", time.localtime(stat.st_mtime)),
                        "extension": candidate.suffix.lower() or "(no extension)",
                        "match_type": match_type, "snippet": snippet[:300],
                    })
                    if len(results) >= 20:
                        truncated = True
                        break
                except OSError:
                    continue
            if truncated:
                break
        if truncated:
            break
    return {"files": results, "count": len(results), "truncated": truncated,
            "searched_folders": [name.title() for name, _ in selected], "searched_file_contents": bool(search_contents)}

def inspect_user_file(raw_path: str) -> dict:
    path = _resolve_approved_file(raw_path)
    stat = path.stat()
    result = {
        "name": path.name, "path": str(path), "extension": path.suffix.lower() or "(no extension)",
        "size_bytes": stat.st_size, "modified": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(stat.st_mtime)),
        "created": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(stat.st_ctime)),
        "content_preview_available": False,
        "preview": "",
    }
    if path.suffix.lower() in SAFE_TEXT_EXTENSIONS and stat.st_size <= 1_000_000:
        try:
            text = path.read_text(encoding="utf-8", errors="replace")
            result["preview"] = text[:8000]
            result["content_preview_available"] = True
            result["preview_truncated"] = len(text) > 8000
        except (OSError, UnicodeError):
            result["preview"] = "The file metadata is available, but its text preview could not be decoded."
    elif stat.st_size > 1_000_000:
        result["preview"] = "Content preview is disabled for files larger than 1 MB. File metadata is available."
    else:
        result["preview"] = "This file type is not included in the safe text preview list. File metadata is available."
    return result


def _pyautogui():
    try:
        import pyautogui
    except Exception as exc:
        raise RuntimeError("Mouse and keyboard support needs its companion packages. Re-run START_COMPANION.bat.") from exc
    pyautogui.FAILSAFE = True  # Move cursor to the top-left corner to abort a PyAutoGUI action.
    pyautogui.PAUSE = 0.12
    return pyautogui


def _get_window(title: str):
    if platform.system() != "Windows":
        raise RuntimeError("Window management is currently supported on Windows only.")
    try:
        import pygetwindow
    except Exception as exc:
        raise RuntimeError("Window management needs the companion dependencies. Re-run START_COMPANION.bat.") from exc
    all_windows = [window for window in pygetwindow.getAllWindows() if window.title]
    exact = [window for window in all_windows if window.title == title]
    matches = exact or [window for window in all_windows if title.casefold() in window.title.casefold()]
    if len(matches) > 1:
        raise RuntimeError("More than one window matches that title. Select the exact title from the window list.")
    return matches[0] if matches else None


def focus_target_app(target_app: str) -> str:
    """Bring a known application window to the foreground after the local approval prompt."""
    if platform.system() != "Windows":
        raise RuntimeError("Target-window focus is currently supported on Windows only.")
    title_tokens = {
        "notepad": ("notepad",),
        "calculator": ("calculator",),
        "browser": ("chrome", "edge", "firefox", "opera", "brave"),
    }
    if target_app not in title_tokens:
        raise RuntimeError("That target application is not in the approved list.")
    try:
        import pygetwindow
    except Exception as exc:
        raise RuntimeError("Window targeting needs PyGetWindow. Re-run START_COMPANION.bat.") from exc
    matches = [window for window in pygetwindow.getAllWindows()
               if window.title and any(token in window.title.lower() for token in title_tokens[target_app])]
    if not matches:
        raise RuntimeError(f"No open {target_app} window was found. Open it first and retry.")
    if len(matches) > 1:
        raise RuntimeError(f"More than one {target_app} window is open. Close extras so the target is unambiguous.")
    target = matches[0]
    if target.isMinimized:
        target.restore()
    target.activate()
    time.sleep(0.25)
    return target.title


def perform_action(action: str, params: dict) -> tuple[bool, str, dict]:
    """Perform a single fixed, locally-approved action. No shell or arbitrary code execution."""
    if action == "open_app":
        app_name = params.get("app")
        if app_name == "calculator":
            command = ["calc.exe"] if platform.system() == "Windows" else (["open", "-a", "Calculator"] if platform.system() == "Darwin" else ["gnome-calculator"])
            subprocess.Popen(command, shell=False)
            return True, "Calculator launch requested.", {}
        if app_name == "notepad":
            command = ["notepad.exe"] if platform.system() == "Windows" else (["open", "-a", "TextEdit"] if platform.system() == "Darwin" else ["gedit"])
            subprocess.Popen(command, shell=False)
            return True, "Text editor launch requested.", {}
        if app_name == "file_manager":
            if platform.system() == "Windows":
                os.startfile(str(Path.home()))
            elif platform.system() == "Darwin":
                subprocess.Popen(["open", str(Path.home())], shell=False)
            else:
                subprocess.Popen(["xdg-open", str(Path.home())], shell=False)
            return True, "File manager opened at your home folder.", {}
        return False, "That application is not in the approved list.", {}

    if action == "open_url":
        target = str(params.get("url", "")).strip()
        parsed = urlparse(target)
        host = (parsed.hostname or "").lower()
        if parsed.scheme not in {"http", "https"} or not host or parsed.username or parsed.password or any(ch.isspace() for ch in target):
            return False, "The website address was rejected. Only valid HTTP/HTTPS URLs are allowed.", {}
        if host in {"localhost", "localhost.localdomain"} or host.endswith((".local", ".internal")):
            return False, "Local network URLs are not allowed.", {}
        opened = webbrowser.open(target, new=2)
        return bool(opened), "Website opening requested in your default browser." if opened else "The browser did not confirm the request.", {}

    if action == "system_info":
        return True, "System information collected from this computer.", get_system_info()

    if action == "type_text":
        text = params.get("text", "")
        if not isinstance(text, str) or not text or len(text) > 300 or not text.isascii() or "\n" in text or "\r" in text:
            return False, "Text must be 1–300 single-line ASCII characters in this version.", {}
        target_app = str(params.get("target_app", ""))
        target_title = focus_target_app(target_app)
        _pyautogui().write(text, interval=0.01)
        return True, f"Typed {len(text)} character(s) into {target_title}.", {"target_window": target_title}

    if action == "press_key":
        key = str(params.get("key", "")).upper().replace(" ", "")
        allowed = {"ENTER", "TAB", "ESC", "UP", "DOWN", "LEFT", "RIGHT", "F5", "CTRL+L", "CTRL+T", "ALT+TAB"}
        if key not in allowed:
            return False, "That key is not in the safe allowlist.", {}
        target_app = str(params.get("target_app", ""))
        target_title = ""
        if key != "ALT+TAB":
            target_title = focus_target_app(target_app)
        gui = _pyautogui()
        aliases = {"ENTER": "enter", "TAB": "tab", "ESC": "esc", "UP": "up", "DOWN": "down", "LEFT": "left", "RIGHT": "right", "F5": "f5"}
        if key in aliases:
            gui.press(aliases[key])
        else:
            keys = ["ctrl", "l"] if key == "CTRL+L" else (["ctrl", "t"] if key == "CTRL+T" else ["alt", "tab"])
            gui.hotkey(*keys)
        return True, f"Sent the approved {key} key action" + (f" to {target_title}." if target_title else "."), {"target_window": target_title} if target_title else {}

    if action in {"mouse_move", "mouse_click"}:
        gui = _pyautogui()
        x, y = int(params["x"]), int(params["y"])
        width, height = gui.size()
        if x >= width or y >= height:
            return False, f"Coordinates are outside this screen ({width}×{height}).", {"screen_width": width, "screen_height": height}
        if action == "mouse_move":
            gui.moveTo(x, y, duration=0.18)
            return True, f"Pointer moved to ({x}, {y}).", {"screen_width": width, "screen_height": height}
        gui.click(x=x, y=y, clicks=1, button="left")
        return True, f"One left-click was sent at ({x}, {y}).", {"screen_width": width, "screen_height": height}

    if action == "window_list":
        if platform.system() != "Windows":
            return False, "Window listing is currently supported on Windows only.", {}
        try:
            import pygetwindow
            titles = list(dict.fromkeys(window.title for window in pygetwindow.getAllWindows() if window.title.strip()))[:40]
            return True, f"Found {len(titles)} visible window title(s).", {"windows": titles}
        except Exception as exc:
            return False, f"Could not list windows: {type(exc).__name__}.", {}

    if action in {"window_focus", "window_minimize", "window_restore"}:
        title = str(params.get("title", ""))
        window = _get_window(title)
        if window is None:
            return False, "That exact window title was not found. Refresh the window list and try again.", {}
        try:
            if action == "window_focus":
                window.activate()
                return True, f"Focused window: {title}", {}
            if action == "window_minimize":
                window.minimize()
                return True, f"Minimized window: {title}", {}
            window.restore()
            window.activate()
            return True, f"Restored window: {title}", {}
        except Exception as exc:
            return False, f"Window action failed: {type(exc).__name__}.", {}

    if action == "file_search":
        data = search_user_files(str(params.get("query", "")), str(params.get("folder", "all")), bool(params.get("search_contents", False)))
        return True, f"Found {data['count']} matching file(s) in approved folders.", data

    if action == "file_info":
        data = inspect_user_file(str(params.get("path", "")))
        return True, f"Read file information for {data['name']}.", data

    return False, "Unknown action. Nothing was executed.", {}


def action_summary(action: str, params: dict) -> str:
    if action == "open_app":
        return f"Open {params.get('app', 'application')} on this computer"
    if action == "open_url":
        return f"Open website: {params.get('url', '')}"
    if action == "system_info":
        return "Read basic CPU, memory, disk and OS information"
    if action == "type_text":
        text = str(params.get("text", ""))
        return f"Focus the Notepad window and type {len(text)} character(s): {text[:100]!r}"
    if action == "press_key":
        if params.get("key") == "ALT+TAB":
            return "Use the global Alt+Tab shortcut to switch to the next window"
        target = params.get("target_app", "the selected application")
        return f"Press {params.get('key', '')} in {target}"
    if action == "mouse_move":
        return f"Move pointer to screen coordinate ({params.get('x')}, {params.get('y')})"
    if action == "mouse_click":
        return f"Send ONE left-click at screen coordinate ({params.get('x')}, {params.get('y')})"
    if action == "window_list":
        return "List the titles of currently visible windows"
    if action == "window_focus":
        return f"Focus window: {params.get('title', '')}"
    if action == "window_minimize":
        return f"Minimize window: {params.get('title', '')}"
    if action == "window_restore":
        return f"Restore window: {params.get('title', '')}"
    if action == "file_search":
        return f"Search {('filenames and safe text contents' if params.get('search_contents') else 'filenames')} for {params.get('query', '')!r} in {params.get('folder', 'all')} (Desktop, Documents, Downloads only)"
    if action == "file_info":
        return f"Read approved metadata and safe text preview for: {params.get('path', '')}"
    return "Unknown action"


async def send_application_heartbeats(ws) -> None:
    while True:
        await asyncio.sleep(HEARTBEAT_SECONDS)
        await ws.send(json.dumps({"type": "heartbeat"}))


async def companion_loop(config: dict) -> None:
    base_url = normalize_server_url(config["server_url"])
    websocket_url = ("wss://" if base_url.startswith("https://") else "ws://") + base_url.split("://", 1)[1] + "/ws/companion"
    print(f"JARVIS companion: {config.get('device_name', platform.node())}")
    print("The connection is outbound-only. Each approved action needs confirmation here.")
    print("Mouse/keyboard actions are limited to the visible desktop and a small key allowlist.")
    print("Move the pointer to any corner of the primary monitor to trigger the PyAutoGUI failsafe during a mouse/keyboard operation.")
    print("Press Ctrl+C to disconnect.\n")
    retry_delay = 3
    while True:
        try:
            async with websockets.connect(websocket_url, ping_interval=20, ping_timeout=20, max_size=MAX_MESSAGE_BYTES, close_timeout=5) as ws:
                await ws.send(json.dumps({"type": "auth", "token": config["device_token"]}))
                first = json.loads(await asyncio.wait_for(ws.recv(), timeout=15))
                if first.get("type") != "connected":
                    raise RuntimeError("Server did not confirm the companion connection.")
                retry_delay = 3
                print("[ONLINE] JARVIS is connected to this computer.\n")
                heartbeat_task = asyncio.create_task(send_application_heartbeats(ws))
                try:
                    async for raw in ws:
                        if len(raw.encode("utf-8")) > MAX_MESSAGE_BYTES:
                            continue
                        try:
                            message = json.loads(raw)
                        except json.JSONDecodeError:
                            continue
                        if not isinstance(message, dict) or message.get("type") != "command":
                            continue
                        command_id = str(message.get("command_id", ""))[:100]
                        action = str(message.get("action", ""))
                        params = message.get("params", {}) if isinstance(message.get("params"), dict) else {}
                        summary = action_summary(action, params)
                        print("\n" + "=" * 64)
                        print("JARVIS REQUEST — REVIEW BEFORE APPROVING")
                        print(summary)
                        print("This request can affect the currently focused app or visible desktop.")
                        decision = (await asyncio.to_thread(input, "Approve this single action on this computer? [y/N]: ")).strip().lower()
                        if decision not in {"y", "yes"}:
                            ok, result_text, data = False, "Declined locally. No action was performed.", {}
                        else:
                            try:
                                ok, result_text, data = perform_action(action, params)
                            except Exception as exc:
                                ok, result_text, data = False, f"Task failed safely: {type(exc).__name__}.", {}
                        await ws.send(json.dumps({"type": "result", "command_id": command_id,
                                                  "ok": ok, "message": result_text, "data": data}, ensure_ascii=False))
                        print(("[DONE] " if ok else "[NOT DONE] ") + result_text + "\n")
                finally:
                    heartbeat_task.cancel()
                    with contextlib.suppress(asyncio.CancelledError):
                        await heartbeat_task
        except KeyboardInterrupt:
            raise
        except websockets.exceptions.ConnectionClosed as exc:
            if exc.code in {4401, 4001}:
                print("[PAIRING LOST] This token is invalid or revoked. Run PAIR_COMPANION.bat to pair again.")
                return
            print(f"[OFFLINE] WebSocket closed ({exc.code}). Reconnecting…")
        except Exception as exc:
            print(f"[OFFLINE] {type(exc).__name__}: {exc}")
        delay = min(retry_delay + random.uniform(0, 1.5), 60)
        print(f"Retrying in about {delay:.0f} seconds…")
        await asyncio.sleep(delay)
        retry_delay = min(retry_delay * 2, 60)


def main() -> None:
    if len(sys.argv) > 1 and sys.argv[1] in {"--pair", "pair"}:
        pair_device()
        return
    if not CONFIG_PATH.is_file():
        print("This computer is not paired yet. Run PAIR_COMPANION.bat first.")
        raise SystemExit(1)
    try:
        config = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        print("The companion configuration could not be read. Pair this computer again.")
        raise SystemExit(1)
    if not config.get("server_url") or not config.get("device_token"):
        print("Companion configuration is incomplete. Pair this computer again.")
        raise SystemExit(1)
    try:
        asyncio.run(companion_loop(config))
    except KeyboardInterrupt:
        print("\nJARVIS companion disconnected.")


if __name__ == "__main__":
    main()
