# College Hub — contest submission overview

## Problem
College information is often scattered across notices, PDFs, department groups and handwritten schedules. Students waste time finding the correct information and may rely on outdated or unverified messages. Multi-campus and multi-college organisations also need different academic structures, user capacities and section arrangements.

## Solution
College Hub provides college-separated, branch-separated student and staff workspaces. Each college has a unique code, its own Login IDs, teacher/student accounts, branches, courses, semesters, sections, notes, papers and attendance. No Gmail/email login is used. Teachers authenticate with a college-issued Login ID and password, then select one of their assigned branch/course/semester/section workspaces.

College administrators can customise college name/code and capacities, add branches, issue teacher and student accounts, and configure course-specific semester counts and sections. CampusSahayak adds a multilingual, source-cited assistant that searches uploaded college documents, abstains when it cannot verify a claim, and displays configured emergency contacts without relying on the language model for emergency decisions.

## Demonstrable features
- Student and teacher/staff sign-in using college code + unique Login ID + password (no email login).
- College admin console for account provisioning, branch setup, college identity and capacity limits.
- Tenant-scoped teacher workspace selection after login.
- Multiple courses per branch, each with its own 1–20 semester count and section list.
- Semester calendar, notes, CA papers, attendance, topic matching and announcements.
- CampusSahayak chat in English, Hindi and Hinglish.
- PDF, DOCX and TXT upload, text extraction, indexing and source citations.
- Emergency contact configuration, call links, map link and offline contact pack.
- Browser voice input/output where supported.

## Run and demonstrate
See the root README and `MULTI_COLLEGE_SETUP_GUIDE.md` for account setup, tenant provisioning and deployment. Run `npm test` before presentation. Use only college-approved source documents and verified campus contacts for a live demonstration.

## Honest limitations
The current prototype persists structured app data in a single Supabase `college_hub_state` JSONB row and applies tenant separation in server-side application code. It is not yet a normalized multi-tenant SaaS database with database-enforced RLS on every business table. It should be demonstrated as a prototype or controlled pilot, not represented as enterprise-scale production infrastructure. Before large-scale college adoption, migrate to normalized tables with RLS, constraints, backups, audit logs and concurrent-write handling. It does not have official SIS integration, biometric attendance, automatic emergency dispatch or built-in email/SMS account recovery.
