# Changelog

## 3.2.0 — Groq-only workspace refresh

- Removed all legacy AI provider code, model settings, dependencies, labels, and tests. GroqCloud is the only language-model provider.
- Set a fast GPT-OSS 20B primary model and configurable Groq-only backup chain.
- Added bounded connect/read timeouts, fallback attempt logs, provider/model reporting, and an authenticated Groq connection test.
- Added conversation history context to assistant requests.
- Redesigned the responsive dashboard, added dark/light themes, local searchable chat history, Markdown export, copy controls, voice input, and browser read-aloud.
- Added text-file preview/download in workspace and improved cloud monitoring.
- Replaced stale tests with Groq-only request, fallback, context, and action-safety tests.
