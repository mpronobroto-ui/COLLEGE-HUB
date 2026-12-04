# JARVIS AI — Competition Build (Render + Windows Companion)

JARVIS is a browser-based AI workspace built with FastAPI, Gemini, a Windows companion, and a local approval workflow. The hosted service plans tasks; a paired companion on your computer carries out only predefined actions. It connects outward to the hosted service over HTTPS/WSS and does not open a listening port on your computer.

## What's in this build

### AI task planning

- Gemini-powered chat and natural-language task planning.
- Up to five ordered steps can be proposed for a computer task.
- Every step is individually reviewed in the browser and separately approved in the visible companion terminal.
- The AI may only propose actions in the strict server-side allowlist. Model output is validated again by the API before it reaches the companion.

### Approved local computer actions

- Open Calculator, Notepad, or File Explorer.
- Open a validated public HTTP/HTTPS URL in the default browser.
- Read basic OS, CPU, RAM, and disk information.
- Type up to 300 single-line ASCII characters into an open Notepad window (the companion explicitly focuses that window after local approval).
- Send a small allowlist of low-risk keys/shortcuts to a selected Notepad, Calculator, or browser window: Enter, Tab, Escape, arrows, F5, Ctrl+L, Ctrl+T, and Alt+Tab.
- Move the pointer or send one left-click at a specified screen coordinate.
- List visible window titles; focus, minimize, or restore a selected window.

Mouse, keyboard, and window actions are deliberately bounded. The companion never runs AI-generated shell commands, PowerShell, scripts, or arbitrary Python. It does not provide unrestricted remote desktop, arbitrary file access, deletion, unattended clicking, or automatic purchasing/account actions. Always check the active window and local terminal prompt before approving a keyboard or mouse action. PyAutoGUI's failsafe is enabled; moving the pointer to any corner of the primary monitor aborts an automation call.

### Data analysis

- CSV, XLSX, and XLS uploads up to 15 MB.
- Row/column counts, missing values, duplicate-row checks, numeric statistics, preview, and potential IQR outlier flags.
- Distribution charts for numeric fields, or common-value charts for non-numeric columns when appropriate.
- Downloadable JSON analysis report.
- Optional Gemini commentary. This is opt-in and sends only aggregate statistics, column labels, and data-quality counts to Gemini; the original spreadsheet rows are not sent for the AI commentary.

### Security, reliability, and usability

- Password-protected owner session with eight-hour expiry and login throttling.
- One-time 8-digit pairing code, five-minute expiry, per-source throttling, hashed companion tokens, and device revocation.
- Browser approval plus local companion approval for each computer action.
- Server-side action validation, security response headers, and bounded input sizes.
- Audit history for sign-ins, device pairing/revocation, companion connections, computer action results, workspace file creation, and spreadsheet analysis. Secrets and uploaded row contents are not logged.
- Companion heartbeat, ping/pong, and exponential reconnect backoff with jitter.
- Dashboard panels for Assistant, My computer, Data analysis, My files, Cloud monitor, and Activity & security.

## 1. Deploy the updated project to Render

If you already deployed an earlier JARVIS version, commit and push **all updated project files** to the same GitHub repository. Render will redeploy the updated code. If this is a new deployment, push the contents of this project folder to a private GitHub repository and create a Render Blueprint from `render.yaml`.

Configure these environment variables in Render. For an existing service, open **Render → jarvis-ai → Environment** and manually change the two Gemini model variables to the exact values below; an existing dashboard value can continue overriding the values in `render.yaml` until it is updated.

| Variable | Value |
|---|---|
| `JARVIS_ADMIN_PASSWORD` | Unique password, at least 12 characters |
| `JARVIS_SECRET_KEY` | Random secret, at least 32 characters |
| `GEMINI_API_KEY` | Your Gemini API key |
| `GEMINI_MODEL_NAME` | Model available to your Gemini account; default `gemini-3.5-flash-lite` (fast, lightweight) |
| `GEMINI_FALLBACK_MODELS` | Optional. Comma-separated backup models used when the main model is overloaded; default `gemini-3.1-flash-lite,gemini-3.8-flash` |
| `OPENWEATHER_API_KEY` | Optional; only needed for weather |

Generate a secret locally in PowerShell:

```powershell
py -c "import secrets; print(secrets.token_urlsafe(48))"
```

Never commit `.env`, a companion `config.json`, device tokens, or API keys to GitHub. If a key has ever been pasted into a public or shared source file, revoke it and create a replacement.

## 2. Pair the Windows computer

1. Open the Render HTTPS URL and sign in with `JARVIS_ADMIN_PASSWORD`.
2. Open **My computer** and select **Generate pairing code**.
3. On your Windows PC, extract this project and open its `companion` folder.
4. Double-click `PAIR_COMPANION.bat`, enter the Render URL, the eight-digit one-time code, and a device name.
5. Double-click `START_COMPANION.bat` and keep its terminal window open.
6. Return to JARVIS → My computer and press **Refresh**. The device should appear as online.

Python 3.10+ is required on Windows. The batch files install companion packages, including PyAutoGUI and PyGetWindow. If Python is not installed, install it from the official Python website and enable the Python Launcher.

The local token is saved under `%APPDATA%\JARVISCompanion\config.json`. Do not share that file. The pairing script attempts to restrict the token folder to the signed-in Windows account using Windows ACLs.

## 3. Try a multi-step task

With the companion online, send JARVIS a specific request such as:

> Open Notepad and type Hello from JARVIS.

If Gemini returns a safe plan, JARVIS shows its ordered steps. Review and approve the first step in the browser. Then review it again in the companion terminal. A successful step unlocks the next step. If a step is declined or fails, later steps remain locked.

For a competition demo, a useful sequence is: pair the PC → ask JARVIS to open Notepad → type a short harmless sentence → request PC status → upload a sample spreadsheet → show charts and the downloadable report → open the activity log.

## 4. Data-analysis privacy

Spreadsheet processing happens in the hosted JARVIS service. Avoid uploading confidential or personal data to a competition demo. The optional Gemini analysis checkbox is off by default. When enabled, JARVIS sends only aggregate statistics, column names, and quality counts—not the uploaded records—to Gemini for a written commentary. Check your Gemini account's data handling terms before using real sensitive datasets.

## 5. Render storage and availability

The device registry and audit log are stored in the JARVIS workspace. Render's ordinary service filesystem is ephemeral, so a restart/redeploy can erase paired-device registrations and audit history. A supported persistent disk can be mounted and selected with `JARVIS_PERSISTENT_DIR` (for example `/var/data`). Render plan features and limits can change; confirm current availability in your Render dashboard. If the device token is no longer recognised after a restart, pair the computer again.

The companion sends a small heartbeat every 25 seconds and reconnects with increasing delays if the network or service disconnects. The website may still be unavailable while a free Render instance is waking from inactivity.

## 6. Local development

```powershell
py -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
Copy-Item .env.example .env
# Edit .env with your JARVIS_ADMIN_PASSWORD, JARVIS_SECRET_KEY and optional API keys.
uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

Open `http://127.0.0.1:8000`. Pairing for a local test can use that URL and the companion accepts HTTP only for `localhost`/`127.0.0.1`. Public use must use HTTPS/WSS.

## Security boundaries and known limitations

- This is an approval-based productivity assistant, not unrestricted computer control.
- It does not execute arbitrary terminal commands or AI-written code.
- Mouse coordinates refer to the local primary-screen resolution; the companion rejects out-of-bounds clicks.
- Text entry in this version is single-line ASCII and only targets an open Notepad window. Keyboard shortcuts target a selected Notepad, Calculator, or browser window; Alt+Tab is global.
- The key allowlist intentionally excludes destructive shortcuts and arbitrary key sequences.
- Window management currently targets Windows desktop windows.
- The companion terminal must remain open; there is no hidden background service.
- Pairing registry and audit history are in-memory/persistent only according to the configured workspace disk. Free Render filesystems can lose them.
- Gemini errors are written to Render application logs with the model name and sanitized provider error (the API key is redacted). Temporary errors (503 "high demand", 500, 504, timeouts) immediately move to the next configured model. SDK-level retries are disabled so hidden exponential backoff does not hold the chat request for a long time; each model gets one short attempt. A bad API key or an unknown model name fails immediately with a specific message in the chat. `/api/health` shows the model order in `ai_models`.

This package has been syntax-checked and locally API-tested. It has not been deployed to your Render account or validated on your particular Windows PC. Test it with non-sensitive sample data first.

## Project layout

```text
JARVIS/
├── app/main.py
├── static/
│   ├── index.html
│   ├── style.css
│   └── app.js
├── companion/
│   ├── companion.py
│   ├── requirements.txt
│   ├── PAIR_COMPANION.bat
│   └── START_COMPANION.bat
├── tests/test_safety.py
├── workspace/.gitkeep
├── render.yaml
├── runtime.txt
├── requirements.txt
├── .env.example
├── .gitignore
└── README.md
```
