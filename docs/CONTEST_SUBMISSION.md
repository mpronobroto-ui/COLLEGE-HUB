# College Hub — contest submission overview

## Problem
College information is often scattered across notices, PDFs, department groups and handwritten schedules. Students waste time finding the correct information and may rely on outdated or unverified messages.

## Solution
College Hub provides department-separated student and staff workspaces. CampusSahayak adds a multilingual, source-cited assistant that searches only uploaded department documents, abstains when it cannot verify a claim, and provides configured emergency contacts without relying on the language model for emergency decisions.

## Demonstrable features
- Student and department sign-in with server-side role and department checks.
- Semester calendar, notes, CA papers, topic matching and announcements.
- CampusSahayak chat in English, Hindi and Hinglish.
- PDF, DOCX and TXT upload, text extraction, indexing and citations.
- Optional embeddings and RAG generation using a server-side AI API key.
- Emergency contact configuration, call links, map link and offline contact pack.
- Browser voice input/output where supported.
- Department-level query analytics and unanswered-question feedback.

## Run and demonstrate
See the root README for local setup, AI environment variables, PDF extraction setup and demo account details. Run `npm test` before presentation. Use only college-approved source documents and verified campus contacts for a live demonstration.

## Honest limitations
The current version uses a JSON-backed local database and vector arrays; it is a contest prototype, not a production multi-tenant service. It does not have an independent global super-admin, automatic OCR, live timetable integration, automatic emergency dispatch, or a dedicated managed vector database. Emergency contacts must be supplied by the college. AI answers are supported by retrieved excerpts but still require human verification for critical matters.
