## 4.4.2 — Groq request reliability and workspace refinement

- Normal chat, tutoring, writing, research, and code generation now use plain-text completions instead of forcing every response through JSON validation.
- Strict JSON Schema is requested only for explicit local-computer action plans; JSON-format errors are isolated and safely fall back to a plain-language explanation with no action execution.
- Added a shared Groq cooldown after token/request rate limits, honoring the provider reset headers and preventing repeat calls while the window is blocked.
- Reduced prompt history and default output budgets to lower token-per-minute pressure.
- Added clearer Groq quota and structured-output error messaging.
- Expanded explicit computer-command detection for file search and file inspection without turning instructional questions into actions.
- Changed the Recent Chats list to grow naturally; the full sidebar scrolls instead of showing a tiny nested scrollbar.
- Kept the animated ambient aurora background and added specialist model overrides for accounts with access to additional Groq-hosted models.

## 4.3.0 — Signature workspace refresh

- Desktop interface restyled to match the supplied reference: floating rounded shell, pale ambient background, split icon rail, conversation sidebar, and deep blue luminous main canvas.
- New animated glass orb and four specialist welcome cards: YouTube Content Writer, Cold Email Template, Strategic Market Analyst, and Graphic Designer.
- Mobile rail icons explicitly remain visible; the conversation panel opens as a slide-over drawer over a full-width chat.
- Static asset cache versions bumped to 4.3.0.

## 4.2.1 — Render ASGI health-check fix

- Disabled FastAPI native OpenTelemetry logs, metrics, tracing, and auto-configuration.
- Added `FASTAPI_OTEL_AUTO_CONFIGURE=false` to Render environment configuration.
- Pinned FastAPI to `0.165.1` so deploys use a reproducible framework version.
- Fixes the `get_logger()` positional-argument TypeError shown in Render logs, which was causing `/api/health` to return HTTP 500.

# Changelog

## 4.1.0
- Fixed desktop three-column layout with explicit CSS grid areas.
- Reworked mobile UI into a top navigation rail and responsive conversation drawer.
- Added a clickable drawer backdrop and Escape-to-close behavior.
- Added mobile safe-area support and stylesheet cache busting.


## 4.0.0 — Reference-inspired chat workspace
- Rebuilt the layout into a three-column workspace with a compact icon rail, searchable conversation sidebar, and dedicated main chat canvas.
- Added six working quick-start agents for coding, data analysis, study tutoring, project planning, content writing, and travel planning. Each starts a prompt in the active chat.
- Added a Tools menu linking to existing Data Studio, My Files, My Computer, and Cloud Monitor panels.
- Added collapsible conversation sidebar behavior on mobile and refined responsive styling.
- Kept all assistant outputs in the chat thread. Programs render as named, visible code blocks with Copy, Download, and Save to My Files actions.
- Retained the Groq-only backend and existing computer-action approval safeguards.

## 3.3.0 — Groq-only code assistant
- Changed the default Groq-hosted model to Qwen 3.8 27B.
- Rejected OpenAI-developed and Gemini-named model IDs from Groq model configuration.
- Added code-writing instructions, code-aware request budgets, and follow-up detection such as “do it”.
- Added Markdown rendering and code blocks with Copy, Download, and Save to My Files actions.
- Increased chat-history content capacity for longer code responses.

## 3.2.0 — Groq-only workspace refresh
- Removed legacy AI provider integrations and dependencies. Groq is the only language-model provider.
- Added bounded timeouts, model reporting, and an authenticated Groq connection test.
- Added conversation context, themes, local searchable chat history, export, voice input, and read-aloud.
- Added workspace file preview/download and improved cloud monitoring.
- Added Groq-only provider and action-safety tests.


## 4.2.0 — Live data and reliability

- Handle city/device time queries from a deterministic clock instead of generated model text.
- Retrieve current conditions from OpenWeather, report the provider observation timestamp, and cache city results for 60 seconds.
- Bound conversation context and generated output sizes to reduce token spikes.
- Serialize AI requests and retry a transient Groq 5xx/timeout/capacity failure once.
- Respect Groq retry/reset headers and avoid repeatedly retrying exhausted quotas.
- Use delegated quick-agent click handling and block duplicate simultaneous chat requests.
