# CampusSahayak architecture

- `campus-sahayak.js`: floating chat UI, language selection, citations, emergency panel, voice controls, offline cache and branch admin UI.
- `lib/campus-sahayak.js`: PDF/DOCX/TXT extraction, chunking, optional embeddings, hybrid vector/keyword retrieval, language detection, emergency classification and grounded answer generation.
- `server.js`: authenticated API routes, college + branch authorization, account management, document/contact management, chat throttling and analytics.
- `lib/database.js`: college tenant registry, tenant-specific branch state, account/course data and migration of old records.
- `lib/storage.js`: uploads use college/branch-prefixed paths in the private Supabase bucket.
- `sw.js`: caches the application shell; API responses are never service-worker cached.

## Trust boundary

The browser never receives the AI key or Supabase secret. Each data API call derives college and branch membership from the authenticated server-side account/session, not from a tenant ID supplied by the browser. Login uses college code + unique non-email Login ID + password. Teacher accounts must select one of their server-authorized branch/course/semester/section scopes after their credentials are verified. Student accounts are assigned to one college/branch/course/semester/section by an administrator.

Uploaded content is untrusted prompt context. The model receives only retrieved chunks from the authenticated user's college and branch. Students can query but cannot manage documents or emergency contacts. College-wide account and capacity administration is restricted to the college-admin role.

## Retrieval behaviour

PDF extraction records page numbers from `pdftotext` page separators. DOCX and TXT sources do not have reliable printed-page information in this lightweight implementation, so the UI reports that page numbering is unavailable. Chunks are stored with optional embedding arrays. When embeddings are missing or the embedding API is unavailable, retrieval falls back to keyword matching. It returns the most relevant chunks only when the relevance threshold is met; otherwise the server emits the cannot-verify message.

## Multi-college storage boundary

This version stores structured application state in a single Supabase JSONB row (`college_hub_state`) and applies tenant filtering in server-side application code. Uploaded objects are prefixed with college and branch identifiers. This gives the prototype application-level tenant separation, but it is not equivalent to normalized Supabase tables with database-enforced Row Level Security on each entity. Before production use across many large colleges, migrate colleges, accounts, courses, content, attendance and audit events into normalized tables with RLS and concurrency-safe writes.
