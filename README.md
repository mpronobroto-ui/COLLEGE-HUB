# JARVIS AI — Groq-only Personal Workspace

JARVIS is a private browser-based AI workspace powered **exclusively by GroqCloud**. It combines a FastAPI service, a responsive assistant dashboard, spreadsheet analysis, a workspace file manager, system monitoring, an audit trail, and an optional Windows companion with approval-based desktop controls.

## What's included

### Groq AI assistant
- Groq Chat Completions API is the only language-model provider. There are no other AI SDKs, provider keys, or provider fallbacks in this project.
- Default model: `qwen/qwen3.8-27b` served through Groq. No OpenAI-developed model IDs or Gemini integration are used.
- Optional fallback IDs can be configured only after verifying that they are non-OpenAI models enabled for your Groq account.
- Optional `GROQ_AGENT_MODEL_CODING`, `GROQ_AGENT_MODEL_DATA`, `GROQ_AGENT_MODEL_TUTOR`, `GROQ_AGENT_MODEL_PLANNER`, `GROQ_AGENT_MODEL_WRITER`, `GROQ_AGENT_MODEL_RESEARCH`, `GROQ_AGENT_MODEL_COMPUTER`, `GROQ_AGENT_MODEL_TRAVEL`, `GROQ_AGENT_MODEL_MARKETING`, and `GROQ_AGENT_MODEL_DESIGN` settings allow per-agent model selection. Leave them blank to use the main configured model; only enter model IDs enabled for your own Groq account.
- Bounded recent-chat context to reduce token bursts, one in-flight Groq request at a time, short retry/backoff for transient provider failures, and `Retry-After`/rate-limit reset handling. Daily quotas are reported clearly and are never retried repeatedly.
- Conversation context sent to Groq is limited to the latest 4 messages, 1,100 characters per message, and 4,200 characters total to reduce token-per-minute spikes. The browser stores local conversation history in its own local storage.
- JSON task planning is validated server-side before any desktop plan reaches the companion.
- Authenticated **Test Groq connection** diagnostic in Cloud monitor.
- Current time queries use the server clock and requested city/device timezone; JARVIS does not ask the model to guess dates.
- Current weather queries use the OpenWeather API, include the observation timestamp, and cache a city result for at most 60 seconds. Default city: Kolkata, India.

### Upgraded assistant interface
- JARVIS 4.7.0 signature workspace inspired by the supplied Nexio-style visual reference: compact icon rail, searchable conversation sidebar with six quick-start agents, and a spacious main chat canvas.
- Agent shortcuts start a real chat prompt; Tools menu links to existing Data Studio, My Files, My Computer, and Cloud Monitor panels. The sidebar can collapse on mobile.
- All assistant deliverables are written directly in the conversation. Code appears in visible fenced blocks with Copy code, Download, and Save to My Files actions; normal writing and explanations remain in the same chat thread.
- Code-writing mode: JARVIS provides complete runnable programs in named Markdown code blocks, also recognizing short follow-ups such as “do it” after a coding request.
- Each generated code block includes Copy code, Download, and an explicit Save to My Files action. Code is never silently executed or saved.
- Premium responsive three-panel dashboard with a floating desktop frame, blue glass workspace, animated holographic JARVIS orb, colorful specialist agent cards, dark/light themes, and a mobile top rail with slide-over conversation drawer.
- Local conversation history with search, new conversation, clear conversation, and Markdown export.
- Copy response, browser text-to-speech, and speech-to-text input where supported.
- Keyboard shortcuts: `Ctrl/Cmd + K` focuses the composer; `Enter` sends; `Shift + Enter` adds a line.
- Provider badge, configured model display, response model and latency metadata.

### Data studio and workspace
- CSV, XLSX, and XLS uploads up to 15 MB.
- Row/column counts, missing-value checks, duplicates, numeric summary, IQR outlier insights, preview, and simple charts.
- Downloadable JSON analysis report.
- Optional Groq commentary sends aggregate statistics and column labels only; it does not send the original spreadsheet rows.
- Workspace file creation, text preview, and download.

### Windows companion
- One-time 8-digit pairing code with five-minute expiry, per-source throttling, hashed device tokens, and device revocation.
- Outbound HTTPS/WSS connection; it does not open a listening port on your computer.
- Read-only PC status and filename-only search in Desktop, Documents, and Downloads run without repeated prompts. The browser no longer asks for a duplicate confirmation.
- One local companion-terminal approval remains for desktop-changing actions, file-content searches, and file previews. This is the remaining safety boundary for operations that can affect the visible desktop or read document contents.
- PC information now includes OS/build, CPU model and cores, memory usage, storage volumes, uptime, and battery status where available.
- The companion saves a snapshot locally and syncs a metadata-only index of up to 2,500 files from Desktop, Documents, and Downloads every 15 minutes. The cloud copy contains filenames, local paths, sizes, and modified dates—not file contents—and supports offline lookup when the laptop is turned off. Keep the JARVIS server private because this metadata can reveal personal folder names.
- Cached file results cannot be opened or previewed while the laptop is off. They are the last synced view, not a live view; the companion refreshes the information when the laptop is running and connected.
- The companion never executes AI-generated shell commands, PowerShell, scripts, or arbitrary Python. It does not provide unrestricted remote desktop, arbitrary file access, deletion, unattended clicking, or automatic purchases/account actions.
- PyAutoGUI failsafe is enabled; moving the pointer to a primary-monitor corner aborts an automation call.

### Security and operations
- Password-protected owner session with eight-hour expiry and login throttling.
- Strict server-side action validation, bounded inputs, security response headers, and audit history.
- Companion heartbeat and exponential reconnect backoff with jitter.
- Cloud monitor reports server CPU, RAM, disk, host, and operating system.
- Activity & security shows sign-ins, pairing/revocation, companion state, file creation, and analysis events.


## 4.3.0 — Signature workspace refresh

- Reworked the desktop UI to more closely match the supplied reference: pale ambient outer canvas, rounded floating app frame, narrow split-pane icon rail, conversation dock, and a luminous blue chat workspace.
- Refreshed the welcome experience with an animated glass-like JARVIS orb and four specialist quick-start cards. Existing six sidebar agents and their prompt actions remain intact.
- Refined the responsive mobile rail and conversation drawer; explicitly keeps navigation glyphs visible at phone widths and avoids horizontal overflow.
- Added cache-busting for the new CSS and JavaScript build.


## 4.4.2 — Groq request reliability and interface refinement

- Normal chat and code requests use plain-text completions. JSON Schema mode is reserved for explicit local-computer actions, where structured validation is needed.
- If Groq rejects an action-plan schema, JARVIS safely retries once in plain text; it never executes actions from that unconstrained recovery response.
- A shared cooldown reads Groq's rate-limit reset headers and pauses subsequent requests while the token/request window is blocked.
- Context and output token budgets are bounded more tightly to reduce token-per-minute pressure. The app cannot bypass the account's Groq quota.
- The Recent Chats section no longer has its own tiny scrollbar; the sidebar itself scrolls when the user expands history.
- Specialist agents use distinct role instructions. They all default to the configured Qwen model unless optional per-agent Groq model overrides are set and the account has access to those models.
- The existing animated ambient background is retained.

## Render telemetry compatibility fix (v4.2.1)

- FastAPI native OpenTelemetry tracing, metrics, and logs are explicitly disabled because this service does not export them. This prevents an externally configured OpenTelemetry logger provider from breaking all ASGI requests and Render health checks.
- Automatic FastAPI OpenTelemetry exporter configuration is disabled in `render.yaml` with `FASTAPI_OTEL_AUTO_CONFIGURE=false`.
- FastAPI is pinned to `0.165.1` for reproducible deployments instead of allowing an unbounded upgrade.

## 1. Configure Groq

Create a Groq API key at <https://console.groq.com/keys>. In Render, open **jarvis-ai → Environment** and set:

| Key | Value |
|---|---|
| `GROQ_API_KEY` | Your private Groq API key |
| `GROQ_MODEL_NAME` | `qwen/qwen3.8-27b` |
| `GROQ_FALLBACK_MODELS` | *(blank by default; optional verified non-OpenAI model IDs)* |
| `JARVIS_ADMIN_PASSWORD` | Unique password of at least 12 characters |
| `JARVIS_SECRET_KEY` | Random secret of at least 32 characters |
| `OPENWEATHER_API_KEY` | Required for live weather lookups |
| `JARVIS_DEFAULT_CITY` | `Kolkata,IN` (default city when the prompt says only “weather”) |

`qwen/qwen3.8-27b` is listed in Groq’s production model catalog as of this build; model availability and account access can still change. Requests are sent to `api.groq.com`; the `/openai/v1/` segment in Groq’s documented compatibility URL is only an API route format and does not select an OpenAI model or send requests to OpenAI. Model IDs and availability can vary by Groq account, plan, or deprecation. Check Groq's current [supported models](https://console.groq.com/docs/models) and [deprecation notices](https://console.groq.com/docs/deprecations) before changing the model chain. The primary model is tried first. Backups are tried only when a preceding request fails, so fallback is not a parallel request and can add delay during provider outages. The application filters out model IDs under the `openai/` namespace and any Gemini-named model IDs.

Generate a secret locally in PowerShell:

```powershell
py -c "import secrets; print(secrets.token_urlsafe(48))"
```

Never commit `.env`, API keys, companion config files, or device tokens to GitHub. If a key has been exposed, revoke it and create a replacement.

## 2. Deploy to Render

1. Extract this project ZIP.
2. Push the **contents** of this project folder to your GitHub repository.
3. If an older version is already deployed, replace all repository files with this build and commit the changes.
4. In Render, confirm the service uses `render.yaml` or update the existing environment variables manually.
5. Save environment changes and deploy the latest commit.
6. Open `/api/health`. A configured deployment should show `version: "4.7.0"`, `ai_provider: "Groq"`, a non-empty `ai_models` list, and `auth_configured: true`. `groq_cooldown_seconds` reports the remaining local cooldown after a rate-limit response.
7. Sign in and open **Cloud monitor → Test Groq connection** to check the actual API key/model request.

The Render Blueprint uses the free plan by default. A free service can spin down after inactivity, causing a cold-start delay before the first request. Model timeouts do not remove that hosting delay. An always-on plan is needed to avoid free-instance spin-down. **For the offline PC snapshot to survive server redeploys/restarts, attach persistent storage and set `JARVIS_PERSISTENT_DIR` to its mount path** (for example, `/var/data`). Without persistent storage, the cache may be lost when the host replaces its instance. For reliable remote screen connectivity across restrictive networks, use the dedicated Linux VPS + Coturn deployment in [REMOTE_ACCESS.md](REMOTE_ACCESS.md): ordinary web hosting alone does not provide the required public TURN UDP relay ports.

## 3. Pair your Windows computer

1. Open the deployed JARVIS URL and sign in.
2. Open **My computer** and click **Generate pairing code**.
3. Extract the project on your Windows PC and open its `companion` folder.
4. Run `PAIR_COMPANION.bat`, enter the Render URL, the one-time code, and a device name.
5. Run `START_COMPANION.bat` and keep the terminal open.
6. Return to JARVIS → My computer and refresh the device list. The companion automatically creates the first snapshot and sends it to the JARVIS server.
7. Leave the companion running for updated snapshots. It refreshes the saved PC status and filename index every 15 minutes. Open **Show saved PC info & file index** to see the latest snapshot even when the laptop is offline.

Python 3.11+ is required for the WebRTC companion. The batch files install companion dependencies. The local token and local snapshot are saved under `%APPDATA%\JARVISCompanion\`; do not share `config.json` or that folder. The cloud snapshot stores file names, paths, sizes, modified dates, and basic hardware details. No file contents are uploaded for the offline index.

## 4. Local development

```powershell
py -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
Copy-Item .env.example .env
# Edit .env with the Groq key and JARVIS owner secrets.
uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

Open <http://127.0.0.1:8000>. For local pairing, the companion accepts HTTP only for `localhost` / `127.0.0.1`. Public use must use HTTPS/WSS.

Run automated tests (including snapshot, approval-policy, file-search, and safety tests):

```powershell
py -m unittest discover -s tests -v
```

## 5. Storage and privacy notes

- Conversation history is stored in the browser's local storage on the device and browser where you use JARVIS. Clearing browser storage removes that local history. Use Export to save a Markdown copy.
- Workspace files, paired-device registry, and audit history are stored under `workspace` by default.
- Render's ordinary service filesystem is ephemeral. A restart/redeploy may erase device registrations, workspace files, and audit history. Configure a supported persistent disk and `JARVIS_PERSISTENT_DIR` (for example `/var/data`) to persist them.
- Spreadsheet processing happens on the hosted JARVIS service. For AI commentary, only aggregate statistics and column names are sent to Groq; original data rows are not included.
- The Windows companion terminal must remain open. There is no hidden background service.
- JARVIS is not unrestricted remote access. Read-only status and filename lookup use no repeated approval; approve desktop changes and file-content access in the visible companion terminal.


## 4.1.0 — Responsive workspace layout

- Fixed the desktop three-column grid using explicit named grid areas so the icon rail, conversation sidebar, and chat workspace cannot wrap into implicit rows.
- Reworked mobile navigation into a compact top rail and a conversation drawer with a dismissible backdrop.
- Added mobile safe-area spacing, responsive agent cards, a full-width chat composer, and overflow protection.
- Added a cache-busted stylesheet URL so browsers fetch the current layout after deployment.


## 4.2.0 — Live-data and reliability fix

- Added deterministic current-time handling for Kolkata, other common timezones, and the browser's timezone. Time answers are generated from the server clock, not the language model.
- Added current OpenWeather responses with observation timestamps, configured default city, and a 60-second cache.
- Reduced prompt history to 8 recent messages / 12,000 total characters to limit token-per-minute spikes.
- Serialized Groq requests, retried one transient 5xx/timeout/capacity error, and respected short rate-limit retry headers without repeatedly retrying daily quota exhaustion.
- Improved HTTP-status-specific error messages and Render log details.
- Added delegated quick-agent click handling and a one-request-at-a-time guard to prevent duplicate concurrent submissions.


## Remote access (v4.7.0)

Remote screen video now uses WebRTC with DTLS-SRTP media encryption. JARVIS handles authenticated signaling; video travels directly between the browser and companion when possible, or through an optional Coturn TURN relay. The companion still requires visible local approval for each time-limited session. See [REMOTE_ACCESS.md](REMOTE_ACCESS.md) for TURN setup, firewall ports, security limits, and installation steps.
