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
from datetime import datetime, timezone
from urllib.parse import urlparse

try:
    import psutil
    import websockets
except ImportError:
    print("Missing dependencies. Run: py -m pip install -r requirements.txt")
    raise SystemExit(1)

APP_DIR = Path(os.getenv("APPDATA", str(Path.home()))) / "JARVISCompanion"
CONFIG_PATH = APP_DIR / "config.json"
MAX_MESSAGE_BYTES = 2_000_000
HEARTBEAT_SECONDS = 25
SNAPSHOT_REFRESH_SECONDS = 900
MAX_CACHED_FILES = 2500
SNAPSHOT_PATH = APP_DIR / "last_snapshot.json"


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


def post_json(base_url: str, path: str, payload: dict, extra_headers: dict | None = None) -> dict:
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    headers = {"Content-Type": "application/json", "User-Agent": "JARVIS-Companion/4.7.0"}
    headers.update(extra_headers or {})
    request = urllib.request.Request(base_url + path, data=data, headers=headers, method="POST")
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


def _cpu_name() -> str:
    """Read the CPU model from the normal Windows registry; no admin rights or shell."""
    if platform.system() == "Windows":
        try:
            import winreg
            key_path = r"HARDWARE\DESCRIPTION\System\CentralProcessor\0"
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, key_path) as key:
                value, _ = winreg.QueryValueEx(key, "ProcessorNameString")
                return str(value).strip()[:180]
        except (ImportError, OSError):
            pass
    return (platform.processor() or "Not reported by operating system")[:180]


def get_system_info() -> dict:
    """Collect broad, read-only PC diagnostics. Each optional probe fails independently."""
    info: dict = {
        "os": f"{platform.system()} {platform.release()}",
        "os_version": platform.version()[:120],
        "os_edition": (platform.win32_edition() or "") if platform.system() == "Windows" else "",
        "hostname": platform.node()[:120],
        "machine": platform.machine(),
        "architecture": platform.architecture()[0],
        "cpu_name": _cpu_name(),
        "cpu_physical_cores": psutil.cpu_count(logical=False),
        "cpu_logical_cores": psutil.cpu_count(logical=True),
        "errors": [],
    }
    try:
        info["cpu_percent"] = psutil.cpu_percent(interval=0.35)
    except Exception as exc:
        info["cpu_percent"] = None
        info["errors"].append(f"CPU usage unavailable ({type(exc).__name__})")
    try:
        frequency = psutil.cpu_freq()
        info["cpu_frequency_mhz"] = round(frequency.current, 0) if frequency else None
    except Exception:
        info["cpu_frequency_mhz"] = None
    try:
        memory = psutil.virtual_memory()
        info.update({
            "ram_total_gb": round(memory.total / (1024 ** 3), 2),
            "ram_used_gb": round(memory.used / (1024 ** 3), 2),
            "ram_available_gb": round(memory.available / (1024 ** 3), 2),
            "ram_percent": memory.percent,
        })
    except Exception as exc:
        info["errors"].append(f"Memory information unavailable ({type(exc).__name__})")
    disks = []
    try:
        for partition in psutil.disk_partitions(all=False):
            mount = partition.mountpoint
            try:
                usage = psutil.disk_usage(mount)
                disks.append({
                    "mount": str(mount)[:80], "filesystem": str(partition.fstype)[:30],
                    "total_gb": round(usage.total / (1024 ** 3), 2),
                    "used_gb": round(usage.used / (1024 ** 3), 2),
                    "free_gb": round(usage.free / (1024 ** 3), 2),
                    "percent": usage.percent,
                })
            except (OSError, PermissionError):
                continue
    except Exception as exc:
        info["errors"].append(f"Disk information unavailable ({type(exc).__name__})")
    info["disks"] = disks[:16]
    try:
        boot = psutil.boot_time()
        info["boot_time"] = datetime.fromtimestamp(boot, timezone.utc).isoformat(timespec="seconds")
        info["uptime_seconds"] = max(0, int(time.time() - boot))
    except Exception:
        info["boot_time"] = None
        info["uptime_seconds"] = None
    try:
        battery = psutil.sensors_battery()
        info["battery_percent"] = round(battery.percent, 1) if battery else None
        info["battery_plugged"] = bool(battery.power_plugged) if battery else None
    except Exception:
        info["battery_percent"] = None
        info["battery_plugged"] = None
    return info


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


def build_file_index(max_items: int = MAX_CACHED_FILES, max_seconds: float = 12.0) -> dict:
    """Build a metadata-only index of common working folders; never read file contents."""
    roots = allowed_user_roots()
    files_index: list[dict] = []
    started = time.monotonic()
    truncated = False
    for label, root in roots.items():
        for current, dirs, files in os.walk(root, topdown=True, followlinks=False):
            if time.monotonic() - started > max_seconds or len(files_index) >= max_items:
                truncated = True
                break
            current_path = Path(current)
            depth = len(current_path.relative_to(root).parts)
            dirs[:] = [
                name for name in dirs
                if not name.startswith(".") and name.casefold() not in SKIP_DIR_NAMES and depth < 6
            ]
            for filename in files:
                if time.monotonic() - started > max_seconds or len(files_index) >= max_items:
                    truncated = True
                    break
                candidate = current_path / filename
                if filename.startswith(".") or _is_sensitive_file(candidate):
                    continue
                try:
                    resolved = candidate.resolve()
                    if root != resolved and root not in resolved.parents:
                        continue
                    stat = resolved.stat()
                    if not resolved.is_file():
                        continue
                    files_index.append({
                        "name": filename[:180],
                        "path": str(resolved)[:1000],
                        "folder": label.title(),
                        "size_bytes": int(stat.st_size),
                        "modified": time.strftime("%Y-%m-%d %H:%M", time.localtime(stat.st_mtime)),
                        "extension": candidate.suffix.lower()[:20] or "(no extension)",
                    })
                except OSError:
                    continue
            if truncated:
                break
        if truncated:
            break
    files_index.sort(key=lambda item: item.get("modified", ""), reverse=True)
    return {
        "files": files_index,
        "count": len(files_index),
        "truncated": truncated,
        "searched_folders": [name.title() for name in roots],
        "metadata_only": True,
    }


def create_snapshot() -> dict:
    """Capture system facts and file metadata for later viewing when the PC is offline."""
    indexed = build_file_index()
    return {
        "schema_version": 1,
        "device_name": (platform.node() or "Windows computer")[:80],
        "captured_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "system": get_system_info(),
        "files": indexed["files"],
        "file_count": indexed["count"],
        "file_index_truncated": indexed["truncated"],
        "searched_folders": indexed["searched_folders"],
        "metadata_only": True,
    }


def save_local_snapshot(snapshot: dict) -> None:
    APP_DIR.mkdir(parents=True, exist_ok=True)
    temporary = SNAPSHOT_PATH.with_suffix(".tmp")
    temporary.write_text(json.dumps(snapshot, ensure_ascii=False), encoding="utf-8")
    temporary.replace(SNAPSHOT_PATH)


def refresh_local_snapshot() -> dict:
    snapshot = create_snapshot()
    save_local_snapshot(snapshot)
    return snapshot


def upload_snapshot(config: dict, snapshot: dict) -> None:
    post_json(
        normalize_server_url(config["server_url"]),
        "/api/companion/snapshot",
        snapshot,
        {"Authorization": "Bearer " + str(config["device_token"])},
    )


def action_needs_local_approval(action: str, params: dict) -> bool:
    """Skip prompts only for narrowly scoped, read-only operations."""
    if action == "system_info":
        return False
    if action == "file_search" and not bool(params.get("search_contents", False)):
        return False
    return True


def _is_sensitive_file(path: Path) -> bool:
    name = path.name.casefold()
    parts = [part.casefold() for part in path.parts]
    if any(marker in name for marker in BLOCKED_FILE_MARKERS):
        return True
    if path.suffix.casefold() in {".pem", ".key", ".p12", ".pfx", ".kdbx", ".keystore"}:
        return True
    return any(part in {".ssh", ".gnupg", "credentials", "secrets", "secret", "private"} for part in parts)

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
        return "Read detailed CPU, memory, storage, OS, uptime and battery information (read-only)"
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


async def snapshot_sync_loop(config: dict) -> None:
    """Refresh and sync metadata periodically; the local copy survives network outages."""
    while True:
        await asyncio.sleep(SNAPSHOT_REFRESH_SECONDS)
        try:
            snapshot = await asyncio.to_thread(refresh_local_snapshot)
            await asyncio.to_thread(upload_snapshot, config, snapshot)
            print(f"[SNAPSHOT] Synced {snapshot['file_count']} file entries and current PC status.")
        except Exception as exc:
            detail = str(exc).strip().replace("\n", " ")[:180]
            print(f"[SNAPSHOT] Local copy saved if possible; cloud sync failed: {type(exc).__name__}: {detail}")


REMOTE_CONTROL_ACTIONS = {
    "open_app", "open_url", "type_text", "press_key", "mouse_move", "mouse_click",
    "window_list", "window_focus", "window_minimize", "window_restore",
}


async def create_webrtc_peer(ws, session_id: str, offer_sdp: str, ice_server_config: list[dict]):
    """Negotiate an encrypted browser-to-companion WebRTC video stream."""
    from fractions import Fraction
    from aiortc import RTCPeerConnection, RTCSessionDescription, RTCConfiguration, RTCIceServer, VideoStreamTrack
    import av

    if not isinstance(offer_sdp, str) or not offer_sdp.startswith("v=") or len(offer_sdp) > 200_000:
        raise ValueError("The browser WebRTC offer is invalid or too large.")

    ice_servers = []
    for item in ice_server_config if isinstance(ice_server_config, list) else []:
        if not isinstance(item, dict):
            continue
        urls = item.get("urls")
        urls = [u for u in urls if isinstance(u, str) and u.startswith(("stun:", "turn:"))] if isinstance(urls, list) else ([urls] if isinstance(urls, str) and urls.startswith(("stun:", "turn:")) else [])
        if not urls:
            continue
        ice_servers.append(RTCIceServer(
            urls=urls,
            username=str(item.get("username", ""))[:160] or None,
            credential=str(item.get("credential", ""))[:256] or None,
        ))

    class DesktopScreenTrack(VideoStreamTrack):
        """Capture only while a locally approved, time-limited session is active."""
        def __init__(self):
            super().__init__()
            self._frame_index = 0
            self._started_at = None
            self._fps = 12

        async def recv(self):
            loop = asyncio.get_running_loop()
            if self._started_at is None:
                self._started_at = loop.time()
            target = self._started_at + (self._frame_index / self._fps)
            delay = target - loop.time()
            if delay > 0:
                await asyncio.sleep(delay)

            def capture():
                import pyautogui
                image = pyautogui.screenshot()
                image.thumbnail((1280, 800))
                return av.VideoFrame.from_image(image.convert("RGB"))

            try:
                frame = await asyncio.to_thread(capture)
            except Exception as exc:
                detail = str(exc).strip().replace("\n", " ")[:160]
                with contextlib.suppress(Exception):
                    await ws.send(json.dumps({"type": "webrtc_error", "session_id": session_id,
                                              "message": f"Screen capture failed: {type(exc).__name__}: {detail}"}))
                raise
            frame.pts = self._frame_index * (90000 // self._fps)
            frame.time_base = Fraction(1, 90000)
            self._frame_index += 1
            return frame

    pc = RTCPeerConnection(configuration=RTCConfiguration(iceServers=ice_servers))
    pc.addTrack(DesktopScreenTrack())

    @pc.on("connectionstatechange")
    async def on_connection_state_change():
        print(f"[WEBRTC] Connection state: {pc.connectionState}")
        if pc.connectionState == "failed":
            await pc.close()

    try:
        await pc.setRemoteDescription(RTCSessionDescription(sdp=offer_sdp, type="offer"))
        answer = await pc.createAnswer()
        await pc.setLocalDescription(answer)
        local_sdp = pc.localDescription.sdp if pc.localDescription else ""
        if not local_sdp or len(local_sdp) > 200_000:
            raise RuntimeError("The WebRTC answer was empty or too large.")
        await ws.send(json.dumps({"type": "webrtc_answer", "session_id": session_id, "sdp": local_sdp}, separators=(",", ":")))
        return pc
    except Exception:
        await pc.close()
        raise


async def companion_loop(config: dict) -> None:
    base_url = normalize_server_url(config["server_url"])
    websocket_url = ("wss://" if base_url.startswith("https://") else "ws://") + base_url.split("://", 1)[1] + "/ws/companion"
    print(f"JARVIS companion: {config.get('device_name', platform.node())}")
    print("The connection is outbound-only. Read-only PC status and filename-only search run without prompts.")
    print("File-content search/previews and desktop-changing actions still require one local approval.")
    print("Remote screen/control sessions require a fresh approval at this laptop and expire after 10 minutes.")
    print("Remote control uses a bounded mouse/keyboard allowlist; no shell or arbitrary file access is exposed.")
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
                print("[ONLINE] JARVIS is connected to this computer.")
                try:
                    snapshot = await asyncio.to_thread(refresh_local_snapshot)
                    await asyncio.to_thread(upload_snapshot, config, snapshot)
                    print(f"[SNAPSHOT] Saved PC status and {snapshot['file_count']} filename entries for offline viewing.\n")
                except Exception as exc:
                    detail = str(exc).strip().replace("\n", " ")[:180]
                    print(f"[SNAPSHOT] Could not sync now ({type(exc).__name__}: {detail}). Local capture may still be available.\n")
                heartbeat_task = asyncio.create_task(send_application_heartbeats(ws))
                snapshot_task = asyncio.create_task(snapshot_sync_loop(config))
                remote_session = None
                peer_connection = None
                try:
                    async for raw in ws:
                        if len(raw.encode("utf-8")) > MAX_MESSAGE_BYTES:
                            continue
                        try:
                            message = json.loads(raw)
                        except json.JSONDecodeError:
                            continue
                        if not isinstance(message, dict):
                            continue
                        if message.get("type") == "remote_session_request":
                            session_id = str(message.get("session_id", ""))[:100]
                            mode = str(message.get("mode", "view"))
                            expires_at = float(message.get("expires_at", 0) or 0)
                            if mode not in {"view", "control"} or not session_id or expires_at <= time.time():
                                await ws.send(json.dumps({"type": "remote_session_response", "session_id": session_id, "accepted": False}))
                                continue
                            print("\n" + "=" * 64)
                            print("REMOTE ACCESS REQUEST — REVIEW BEFORE APPROVING")
                            print(f"Mode: {'SCREEN VIEW' if mode == 'view' else 'SCREEN VIEW + REMOTE CONTROL'}")
                            print("A signed-in JARVIS browser session is requesting access to this computer.")
                            print("The session is time-limited (maximum 10 minutes) and can be stopped here or in the browser.")
                            if mode == "control":
                                print("The browser can use the approved mouse, key, app and window actions while this session is active.")
                            decision = (await asyncio.to_thread(input, "Allow this remote session on this laptop? [y/N]: ")).strip().lower()
                            accepted = decision in {"y", "yes"}
                            if peer_connection:
                                with contextlib.suppress(Exception):
                                    await peer_connection.close()
                                peer_connection = None
                            remote_session = {"session_id": session_id, "mode": mode, "expires_at": expires_at,
                                              "ice_servers": message.get("ice_servers", [])} if accepted else None
                            await ws.send(json.dumps({"type": "remote_session_response", "session_id": session_id, "accepted": accepted}))
                            if accepted:
                                print("[REMOTE SESSION ACTIVE] Waiting for the browser to negotiate an encrypted WebRTC screen stream.\n")
                            else:
                                print("[REMOTE SESSION DENIED] No screen or control access was granted.\n")
                            continue
                        if message.get("type") == "remote_session_stop":
                            session_id = str(message.get("session_id", ""))
                            if remote_session and remote_session.get("session_id") == session_id:
                                remote_session = None
                                if peer_connection:
                                    with contextlib.suppress(Exception):
                                        await peer_connection.close()
                                    peer_connection = None
                                print("[REMOTE SESSION ENDED] Screen sharing and remote control have stopped.\n")
                            continue
                        if message.get("type") == "webrtc_offer":
                            offer_session_id = str(message.get("session_id", ""))
                            offer_sdp = message.get("sdp", "")
                            allowed = bool(remote_session and remote_session.get("session_id") == offer_session_id
                                           and remote_session.get("mode") in {"view", "control"}
                                           and remote_session.get("expires_at", 0) > time.time())
                            if not allowed:
                                continue
                            try:
                                if peer_connection:
                                    with contextlib.suppress(Exception):
                                        await peer_connection.close()
                                peer_connection = await create_webrtc_peer(
                                    ws, offer_session_id, offer_sdp, remote_session.get("ice_servers", []))
                            except Exception as exc:
                                detail = str(exc).strip().replace("\n", " ")[:160]
                                print(f"[WEBRTC] Negotiation failed safely: {type(exc).__name__}: {detail}")
                                with contextlib.suppress(Exception):
                                    await ws.send(json.dumps({"type": "webrtc_error", "session_id": offer_session_id,
                                                              "message": f"{type(exc).__name__}: {detail}"}))
                            continue
                        if message.get("type") != "command":
                            continue
                        command_id = str(message.get("command_id", ""))[:100]
                        action = str(message.get("action", ""))
                        params = message.get("params", {}) if isinstance(message.get("params"), dict) else {}
                        remote_origin = message.get("origin") == "remote_control"
                        remote_ok = bool(
                            remote_origin and remote_session
                            and message.get("session_id") == remote_session.get("session_id")
                            and remote_session.get("mode") == "control"
                            and float(remote_session.get("expires_at", 0)) > time.time()
                            and action in REMOTE_CONTROL_ACTIONS
                        )
                        if remote_origin and not remote_ok:
                            await ws.send(json.dumps({"type": "result", "command_id": command_id, "ok": False,
                                                      "message": "Remote-control session is not approved or has expired. No action was performed.", "data": {}}))
                            continue
                        summary = action_summary(action, params)
                        print("\n" + "=" * 64)
                        print("JARVIS REQUEST")
                        print(summary)
                        needs_approval = action_needs_local_approval(action, params)
                        if remote_ok:
                            needs_approval = False  # The local one-time remote-session approval covers this bounded action allowlist.
                        if needs_approval:
                            print("This action can read file contents or change the visible desktop.")
                            decision = (await asyncio.to_thread(input, "Approve this action on this computer? [y/N]: ")).strip().lower()
                            if decision not in {"y", "yes"}:
                                ok, result_text, data = False, "Declined locally. No action was performed.", {}
                                await ws.send(json.dumps({"type": "result", "command_id": command_id,
                                                          "ok": ok, "message": result_text, "data": data}, ensure_ascii=False))
                                print("[NOT DONE] " + result_text + "\n")
                                continue
                        else:
                            print("[AUTO-APPROVED — READ ONLY] No file contents or desktop controls are accessed.")
                        try:
                            ok, result_text, data = perform_action(action, params)
                        except Exception as exc:
                            detail = str(exc).strip().replace("\n", " ")[:220]
                            ok, result_text, data = False, f"Task failed safely: {type(exc).__name__}: {detail or 'No additional details.'}", {}
                        await ws.send(json.dumps({"type": "result", "command_id": command_id,
                                                  "ok": ok, "message": result_text, "data": data}, ensure_ascii=False))
                        print(("[DONE] " if ok else "[NOT DONE] ") + result_text + "\n")
                finally:
                    if peer_connection:
                        with contextlib.suppress(Exception):
                            await peer_connection.close()
                    heartbeat_task.cancel()
                    snapshot_task.cancel()
                    with contextlib.suppress(asyncio.CancelledError):
                        await heartbeat_task
                    with contextlib.suppress(asyncio.CancelledError):
                        await snapshot_task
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
