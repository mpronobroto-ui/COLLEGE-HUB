# College Hub 5.3.1 — CampusSahayak + Configurable Courses, Attendance & Supabase Login Fix

**College Hub** is a department-separated college information portal. Students sign in to view their own department's academic information. Department accounts sign in to publish and manage that department's semester dates, notes, CA papers, attendance, topic suggestions and announcements.

## What's included

- Separate **Student Login** and **Department Login** portals.
- Student and department accounts are provisioned by an authorised administrator. Student accounts store their department, course/programme and semester.
- Role checks are enforced by the Node.js server, not only by hiding buttons in the browser.
- Every department has a separate content space. A user from one department cannot read another department's files or edit its records.
- Department staff can upload PDF, office documents, text files and PNG/JPEG files (up to 10 MB per file).
- Students can view shared materials and notices but cannot publish, edit or delete department content.
- Transparent CA suggestion matching, evidence from saved paper records, semester calendar and `.ics` export.
- Configurable academic structure: each department can offer multiple courses/programmes, and each course has its own semester count (1–20).
- Attendance tracker: department staff select a course and one of its semesters, then mark Present, Absent, Late or Excused; students see only their own course/semester attendance percentage and class history.

### Attendance workflow

1. Sign in through Department login and open **Attendance → Course & programme settings**. Add each course/programme offered by that department and set its semester count independently. For example, MCA may have 4 semesters while BTech may have 8.
2. Provision student accounts with the exact course/programme and semester after checking the official student roster.
3. In **Attendance**, choose the course and one of its available semesters, enter the subject and class date, then load the matching student list.
4. Mark each student Present, Absent, Late or Excused and save. The roster is restricted to that department + course/programme + semester.
5. Students can view only their own attendance records. Department staff can delete an incorrect session and record it again. Present and Late count as attended; Excused sessions are excluded from the percentage denominator.

Attendance is stored in the existing department state in Supabase when Supabase persistence is configured. No additional Supabase table or SQL migration is required for this release. The college should verify student account names and semesters before taking attendance; this build does not include biometric, GPS or QR-based identity verification.

- Passwords are stored as salted scrypt hashes; sessions use HttpOnly, SameSite cookies.
- No third-party npm dependencies are required.

## Run locally

**This version requires Node.js 18 or newer.** It cannot run by double-clicking `index.html`, because account authentication and department permissions are checked by the server.

1. Extract the project folder.
2. Open a terminal inside `college_hub`.
3. Optional: create the demonstration accounts:

   ```bash
   npm run seed-demo
   ```

4. Start the server:

   ```bash
   npm start
   ```

5. Open `http://localhost:8080` in a browser.

There are no npm packages to install. The first server run creates `data/college-hub.json` and `data/uploads/` automatically.

## Demo login details

Run `npm run seed-demo` first. For local-only development it uses the demonstration password below. On Supabase-backed deployment, set a private `DEMO_PASSWORD` (at least 12 characters) in Render; v5.3.1 writes these demo accounts to the Supabase state row:

`CollegeHub-Demo-2026!`

| Portal | Email | Department selector |
|---|---|---|
| Student | `student.demo@collegehub.demo` | AIML (select it at login) |
| Department | `aiml.department@collegehub.demo` | AIML |
| Department | `cse.department@collegehub.demo` | CSE |
| Department | `ece.department@collegehub.demo` | ECE |

The demonstration data in the AIML workspace is labelled as sample content. Replace it with verified college information before presenting the app as a real information source.

Demo accounts are for testing only. For an actual college deployment, provision verified institutional accounts instead; do not rely on shared demo identities.

## Attendance tracking

The Attendance page uses the already-provisioned student accounts as the class roster. Department staff first configure courses/programmes for their department, each with its own number of semesters from 1 to 20. They then choose a programme and semester, enter a subject/date and optional period/topic, load the matching student list, mark each student Present, Absent, Late or Excused, and save. The server verifies programme ownership and the selected semester count. Students can view only attendance for their own programme, semester and account. Department staff can remove an incorrect session and record it again.

The attendance percentage counts Present and Late as attended and excludes Excused sessions from the denominator. Only student accounts already present in the College Hub database with the same department, programme and semester appear in the roster. This release uses the existing Supabase `college_hub_state` JSONB record, so it needs no new SQL table, bucket or environment variable. Programme settings are stored in that same department record. It does not use GPS, camera, biometric or QR identity checks.

## Create a department account

Department staff and student accounts are created by a trusted administrator on the server. No public sign-up form can grant access to a department.

macOS / Linux:

```bash
COLLEGE_HUB_DEPARTMENT=CSE \
COLLEGE_HUB_NAME="CSE Department Office" \
COLLEGE_HUB_EMAIL="cse-office@your-college.edu" \
COLLEGE_HUB_PASSWORD="replace-with-a-strong-password" \
npm run create-department-user
```

Windows PowerShell:

```powershell
$env:COLLEGE_HUB_DEPARTMENT = "CSE"
$env:COLLEGE_HUB_NAME = "CSE Department Office"
$env:COLLEGE_HUB_EMAIL = "cse-office@your-college.edu"
$env:COLLEGE_HUB_PASSWORD = "replace-with-a-strong-password"
npm run create-department-user
```

Use a unique password with at least 10 characters. Clear the password environment variable after provisioning. Supported department codes:

`CSE`, `AIML`, `IT`, `ECE`, `EE`, `EEE`, `ME`, `CE`, `BSH`, `OTHER`.

Student accounts are provisioned by the college administrator after checking the student roster. This prevents an unverified visitor from simply choosing a department and viewing its internal resources.


## Create a student account

macOS / Linux:

```bash
COLLEGE_HUB_DEPARTMENT=AIML \
COLLEGE_HUB_NAME="Student Name" \
COLLEGE_HUB_EMAIL="student@your-college.edu" \
COLLEGE_HUB_PASSWORD="replace-with-a-strong-password" \
COLLEGE_HUB_PROGRAMME="BTech CSE (AI & ML)" \
COLLEGE_HUB_SEMESTER="Semester 1" \
npm run create-student-user
```

Windows PowerShell:

```powershell
$env:COLLEGE_HUB_DEPARTMENT = "AIML"
$env:COLLEGE_HUB_NAME = "Student Name"
$env:COLLEGE_HUB_EMAIL = "student@your-college.edu"
$env:COLLEGE_HUB_PASSWORD = "replace-with-a-strong-password"
$env:COLLEGE_HUB_PROGRAMME = "BTech CSE (AI & ML)"
$env:COLLEGE_HUB_SEMESTER = "Semester 1"
npm run create-student-user
```

The selected department, programme and semester are stored on the student account. Before running the command, create the programme in Department login → Attendance → Course & programme settings. `COLLEGE_HUB_PROGRAMME` accepts the exact programme name, code or ID. The student must choose the same department during login. The admin should verify the student's college identity before provisioning the account.

## Courses and programme lengths

Each department workspace can define multiple course/programme records. A programme stores a name, optional course code and an independently configured semester count from 1 to 20. The attendance selector is generated from that programme's count; there is no fixed eight-semester selector. A course with four semesters will show only Semester 1–4, while a course with eight will show Semester 1–8.

Older student accounts and attendance sessions created before programme support are automatically grouped into a clearly labelled `Existing students / course — please configure` programme. Its semester count is inferred from the semester values already present. Department staff should rename/configure this legacy entry before provisioning new students. The migration preserves the old records and does not silently assume every course has eight semesters.

Student accounts are provisioned with `COLLEGE_HUB_PROGRAMME` as well as `COLLEGE_HUB_SEMESTER`. The provisioning scripts use `loadDatabaseAsync` / `saveDatabaseAsync`, so when run in a trusted environment with the production Supabase environment variables set, they can write new accounts into the shared Supabase state. Never commit a local `.env` file or expose the secret key in browser code.

## Access model

| Capability | Student | Department staff |
|---|---:|---:|
| View own department's notes and papers | Yes | Yes |
| View own department's dates and notices | Yes | Yes |
| View own attendance records | Yes | No |
| Mark or delete attendance sessions | No | Yes |
| View CA topic matching insights | Yes | Yes |
| Upload shared notes / papers | No | Yes |
| Add or edit semester dates | No | Yes |
| Publish announcements / suggestions | No | Yes |
| Edit another department's records | No | No |
| Download files from another department | No | No |

Each account is permanently assigned to one department in the user record. The API checks the session role and department on every protected data or file request. UI visibility is only an extra convenience; it is not the security boundary.

## Supabase persistence (recommended for Render)

The app can use Supabase for persistent shared department data and private uploaded files. Without the Supabase variables below, it falls back to the local JSON database and local folders, which are not durable on hosts with an ephemeral filesystem.

1. Open your Supabase project and run `supabase/setup.sql` once in **SQL Editor**. This creates the `college_hub_state` table and the private `college-documents` Storage bucket.
2. In Render, set these server-side environment variables:

   | Key | Value |
   |---|---|
   | `SUPABASE_URL` | `https://your-project-ref.supabase.co` (base URL only; do not add `/rest/v1/`) |
   | `SUPABASE_SECRET_KEY` | Your `sb_secret_...` key; never expose it in frontend code or GitHub |
   | `SUPABASE_STORAGE_BUCKET` | `college-documents` |
   | `SUPABASE_STATE_TABLE` | `college_hub_state` |

3. Save the variables and redeploy Render. The first server request creates the initial Supabase state row if the table is empty.
4. If you want demo logins for testing, set `DEMO_PASSWORD` in Render to a private value at least 12 characters long, and use the build command `npm install && npm test && npm run seed-demo`. In v5.3.1, `seed-demo` writes users to the Supabase state row read by the live login route.
5. For a real institution deployment, omit `npm run seed-demo` and provision verified staff/student accounts using the supplied account scripts from a trusted computer with the Supabase variables set.
6. Upload a test note as department staff, then sign in as a student in the **same department**. The note and attachment should still be available after a refresh and a later redeploy.

The app stores its application state in one JSONB row and files in the private bucket. This is a simple persistence layer for a small demo / contest app, not a high-concurrency production college database. Make regular backups and do not upload confidential student records. Existing data that only existed on a previous Render instance is not guaranteed to be recoverable after that instance has restarted or been redeployed; export/back up any data still visible before changing deployments.

## Data and privacy

- When Supabase is configured, department state and account records are saved in the `college_hub_state` JSONB row, and attachments are saved in the private `college-documents` bucket.
- Without Supabase configuration, the app uses `data/college-hub.json` and local upload folders. These local paths are ignored by Git and may be lost on ephemeral hosting.
- Back up the managed data and uploaded documents securely. This project is a contest/demo prototype, not a high-availability production college system.
- Accounts are provisioned by an administrator. Before real college use, connect the process to a verified student roster or institutional identity provider, add account recovery / disable workflows, and use a proper managed database with backups.
- Deploy behind HTTPS. The server sets secure cookies when it detects HTTPS from the hosting proxy.
- When running without Supabase, use persistent host storage for both the database and uploaded files; an ephemeral filesystem can lose data on restart or redeploy.

## Tests

Run:

```bash
npm test
```

The tests cover the CA matching engine, calendar export, password hashing, student read-only permissions, department account selection, department data separation, attendance role restrictions, attendance privacy and persistence of seeded demo accounts to Supabase.

## Suggested contest demo

1. Sign in as the AIML department account and upload a note or add a CA date.
2. Sign out and sign in as the AIML student. Show that the same content is visible but edit / upload controls are absent.
3. Try the CSE department login and show that it has its own separate workspace.
4. Show CA suggestion matching and the paper evidence behind each percentage.
5. Explain the server-side role checks and the boundary between this prototype and a production college identity system.

## Project structure

```text
college_hub/
├── index.html
├── styles.css
├── auth.js
├── app.js
├── matcher.js
├── calendar.js
├── server.js
├── lib/
│   ├── database.js
│   └── security.js
├── scripts/
│   ├── seed-demo.js
│   ├── create-department-user.js
│   └── create-student-user.js
├── tests/
│   ├── auth-api.test.cjs
│   └── security.test.cjs
├── docs/
└── data/                 # created locally; excluded from Git
```

## License

See [LICENSE](LICENSE).

---

# CampusSahayak — source-cited campus assistant

CampusSahayak is now integrated into the authenticated College Hub workspace. Use the floating **CampusSahayak** button on any signed-in page, or open **CampusSahayak AI** from the sidebar.

## Included in this build

- English, Hindi and Hinglish chat language selection, with automatic language detection.
- Department-isolated retrieval: students can search only knowledge documents uploaded for their own department.
- PDF, DOCX and TXT upload, extraction, chunking and re-indexing by department staff.
- Optional vector embeddings through the configured provider's `/embeddings` endpoint. If no embeddings model is configured, retrieval falls back to conservative keyword matching.
- A local JSON-backed chunk/vector store inside the private `data/college-hub.json` database. This keeps the contest project dependency-light; it is not a managed production vector database.
- Grounded text generation through the OpenAI Responses API by default. Compatible services exposing Chat Completions can be selected through `AI_API_MODE=chat-completions`.
- Every retrieved answer displays the source document, page label and a highlighted excerpt. PDFs carry extracted page numbers. DOCX pagination is layout-dependent, and TXT files have no page numbering; the UI states that rather than inventing page numbers.
- Exact abstention text when no relevant evidence is retrieved: `I cannot verify this from official college sources.`
- Emergency detection for fire, medical, security, harassment, mental-health and lost-ID queries. Emergency responses bypass the AI model and use conservative safety instructions plus contacts configured by department staff.
- Department staff can configure emergency, security, warden, medical and counselling contacts, a Google Maps link, a safety note and short critical offline instructions.
- Voice input (browser Speech Recognition) and answer read-aloud (browser Speech Synthesis), when supported by the browser.
- Offline emergency pack: last-saved department contacts, map URL and approved critical offline notes are cached in that browser's local storage. A saved-pack viewer is available from the sign-in screen even if the server session cannot reconnect. The app shell is precached by the service worker. AI chat and document search require an internet connection; Google Maps content itself may also need a connection.
- Basic department analytics: total queries, unanswered questions, topic counts and emergency alert counts.

## 1. Start the app

Node.js 18 or newer is required.

```bash
npm run seed-demo
npm start
```

Open `http://localhost:8080`.

For the pre-existing demo accounts, run `npm run seed-demo` first. For local development, the demo password is `CollegeHub-Demo-2026!`. For a Supabase-backed Render deployment, set a private `DEMO_PASSWORD` value in Render before running `npm run seed-demo`; the public local password is rejected for Supabase deployments.

## 2. Configure the AI API key

1. Copy `.env.example` to `.env`.
2. Put your provider's secret key in `AI_API_KEY`.
3. Set `AI_CHAT_MODEL` to a text-generation model that your provider account can use.
4. Optionally set `AI_EMBEDDING_MODEL` to an embedding model supported by the same provider.
5. Keep `.env` private. It is ignored by Git and the static server does not serve server-side files.
6. Restart `npm start` after changing `.env`.

Example configuration keys:

```env
AI_BASE_URL=https://api.openai.com/v1
AI_API_KEY=your_secret_key
AI_CHAT_MODEL=your_supported_text_model
AI_API_MODE=responses
AI_EMBEDDING_MODEL=your_supported_embedding_model
```

The default `AI_API_MODE=responses` uses `POST /responses` with the model, instructions and retrieved document excerpts. For a third-party provider that supports an OpenAI-style Chat Completions endpoint instead, use `AI_API_MODE=chat-completions`. Embeddings are requested from `POST /embeddings` when `AI_EMBEDDING_MODEL` is set. API keys are used only by the Node.js server; they are never sent to the browser.

OpenAI's current developer quickstart uses the Responses API for new text-generation requests: <https://platform.openai.com/docs/overview>. The older Assistants API is not used by this project.

**Billing note:** Model API calls may be billable under your provider account. Uploading and keyword-only searching can be tested without configuring an AI key; the assistant will show retrieved official excerpts rather than pretending it generated an AI summary.

## 3. PDF extraction requirement

PDF files are converted to page-separated text using Poppler's `pdftotext` command. Install Poppler and ensure `pdftotext` is available on `PATH`:

- Windows: install a Poppler build and add its `bin` folder to PATH.
- macOS: `brew install poppler`.
- Debian / Ubuntu: `sudo apt install poppler-utils`.

DOCX extraction is handled by the built-in ZIP/XML reader. TXT files are read as UTF-8. Scanned/image-only PDFs do not contain selectable text and are rejected with a clear message; they need OCR before upload. The app does not run OCR automatically.

## 4. Upload official documents

1. Sign in using your **Department login** for the department that owns the document.
2. Open **CampusSahayak AI** in the sidebar.
3. Upload a college-approved PDF, DOCX or TXT file (up to 8 MB).
4. Wait for the indexing status to finish.
5. Test a question that is explicitly answered in the uploaded document.
6. Check the document name, page label and excerpt shown under the answer.
7. Use **Replace** to upload a revised version of a document; it is re-indexed automatically. Use **Delete** to remove it from retrieval.

The current assistant searches only the signed-in department's document set. An AIML student cannot retrieve CSE documents, and vice versa. Department staff accounts manage documents and contacts for their own department; this build does not include a separate cross-college super-admin account.

## 5. Configure emergency contacts and offline information

In **CampusSahayak AI → Manage CampusSahayak**, a department staff account can enter the official details provided by the college: emergency desk, campus security, hostel warden, medical room, counselling support, a Google Maps campus/location URL, a campus-approved safety note and short critical offline rules/instructions.

Do not guess or invent campus phone numbers. Empty fields intentionally display as not configured. Contact updates are copied to the current signed-in browser's offline pack. For offline emergency use, the student must have opened CampusSahayak online at least once on that device after the latest contacts were saved. If the user reloads while offline or is signed out, use **Open saved emergency pack** on the sign-in screen and choose the department. Offline mode provides cached contacts and critical offline notes; it cannot query the AI or fetch live map tiles.

## 6. Voice support and accessibility

Voice input depends on the browser's Speech Recognition implementation and may not be available in every browser or environment. Text-to-speech uses the browser's speech synthesis engine. Use HTTPS in a hosted environment (or localhost while developing), and allow microphone permission when prompted by the browser.

## 7. Tests

```bash
npm test
```

The suite covers login roles, department boundaries, attendance marking and student-only attendance views, text indexing, source citations, abstention when evidence is missing, emergency routing, contact permissions and document deletion.

## 8. Important production limitations

This is a contest/demo minimum version, not yet a production campus emergency platform:

- The Supabase option currently stores application state as one JSONB row for simplicity. Use normalized tables, proper migration/versioning and concurrency controls before multi-server or institutional use.
- Embedding vectors are stored in the JSON database. For a larger knowledge base, migrate to a dedicated vector database such as PostgreSQL with pgvector, and re-index all documents.
- Department staff are the department-level admins. A separately governed global admin / audit workflow is not included.
- Emergency contacts and instructions must be verified by the college before use. The assistant does not contact emergency responders automatically.
- Emergency keyword detection is rule-based and cannot identify every emergency. It must not be the only way a student can request help.
- AI output can still be wrong even with retrieval. Keep the citations visible and ask college staff to verify critical information.
- Review data retention and privacy requirements before uploading student records or confidential documents. Upload only approved public or internal guidance, not personal student records.
