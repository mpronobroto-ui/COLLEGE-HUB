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
