# CampusSahayak architecture

- `campus-sahayak.js`: floating chat UI, language selection, citations, emergency panel, voice controls, offline cache and department admin UI.
- `lib/campus-sahayak.js`: PDF/DOCX/TXT extraction, chunking, optional embeddings, hybrid vector/keyword retrieval, language detection, emergency classification and grounded answer generation.
- `server.js`: authenticated API routes, department authorization, document/contact management, chat throttling and analytics.
- `lib/database.js`: department-scoped document chunks, contact configuration and analytics persisted with the existing College Hub JSON database.
- `sw.js`: caches the application shell; API responses are never service-worker cached.

## Trust boundary

The browser never receives the AI key. Each API call derives the department from the authenticated server-side session, not from a department value supplied by the browser. Uploaded content is treated as untrusted prompt context. Student accounts can query but cannot manage documents or emergency contacts. The model receives only retrieved chunks from the authenticated user's department.

## Retrieval behaviour

PDF extraction records page numbers from `pdftotext` page separators. DOCX and TXT sources do not have reliable printed-page information in this lightweight implementation, so the UI explicitly reports that page numbering is unavailable. Chunks are stored with optional embedding arrays. When embeddings are missing or the embedding API is unavailable, the retrieval engine falls back to keyword matching. It returns the most relevant chunks only when the relevance threshold is met; otherwise the server emits the exact abstention message.
