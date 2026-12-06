# College Hub 5.4.1.1 — Multi-college CampusSahayak & Attendance

College Hub is a configurable campus information portal designed to host multiple colleges/universities in one application. Each college has its own college code, branches, teacher/staff accounts, student accounts, courses, sections, content and attendance records.

## Sign-in model — no Gmail/email login

The sign-in page has two portals: **Student** and **Teacher / staff**. Both use:

1. **College code** — selects the institution.
2. **Unique Login ID** — e.g. staff ID, employee number, university roll number or another identifier issued by the college. It is not an email address.
3. **Password** — private secret issued by the college administrator.

A password alone is not used as the account identity. The Login ID identifies the account and the password proves access. Login IDs must be unique inside each college; two different colleges can issue the same Login ID without colliding because the college code scopes the account.

After a teacher/staff login is verified, the app presents only the branch/course/semester/section workspaces assigned to that account. The teacher chooses one and enters that workspace. Students do not get this scope chooser; their account is already linked to one branch, programme, semester and section.

Email addresses are not used for sign-in. Legacy account records are migrated to a non-email Login ID based on the old email's local part, then the email field is removed from the stored user record. Administrators should review and, if needed, issue better staff IDs/roll numbers for legacy accounts.

## College administrator features

A college administrator can open **Settings → Manage this college** to:

- View this college's teacher/staff, student and branch counts against its configured limits.
- Change the college name and unique college code.
- Set maximum teacher/staff accounts, student accounts, branches and sections per course.
- Add a branch within the configured branch limit.
- Create teacher/staff accounts using a unique Login ID and initial password, with a specific branch, course, semester and section assignment.
- Create student accounts and assign each one to a branch, course, semester and section.

The administrator can configure courses/programmes under **Attendance → Course & programme settings**. Each course has its own semester count (1–20) and its own section list. For example, an MCA may have 4 semesters and BTech may have 8 semesters in the same college. The attendance selectors are built from the configured course rather than a universal fixed semester count.

The college administrator is the only role allowed to modify college-wide account configuration and course structure. Ordinary teachers can manage assigned department content and record attendance only within their assigned teaching scope.

## Main application features

- College- and branch-separated notes, CA papers, calendar entries, announcements and suggestions.
- Student read-only views; teacher/staff publishing permissions are enforced by the server.
- Notes and papers can be filtered by the subjects present in their own resource sections.
- Attendance by course, semester and section. Teachers mark Present, Absent, Late or Excused. Students see only their own records.
- CampusSahayak answers from the signed-in department's indexed college documents and configured emergency contacts. It should say when the uploaded sources do not support an answer.
- English/Hindi/Hinglish support, browser voice input/output where supported, and an offline emergency information pack.
- Passwords are stored as salted scrypt hashes; session cookies are HttpOnly and SameSite.

## Deploy on Render + Supabase

Use Node.js 18 or newer.

1. In Supabase, run `supabase/setup.sql` once in SQL Editor. It creates the `college_hub_state` table and the private `college-documents` bucket.
2. In Render → Web Service → Environment, set these server-side variables:

   | Key | Value |
   |---|---|
   | `SUPABASE_URL` | Your base project URL, e.g. `https://your-project-ref.supabase.co` (do not add `/rest/v1/`) |
   | `SUPABASE_SECRET_KEY` | Your Supabase secret key; never expose it to browser code or GitHub |
   | `SUPABASE_STORAGE_BUCKET` | `college-documents` |
   | `SUPABASE_STATE_TABLE` | `college_hub_state` |

3. Keep the Render Root Directory blank when `package.json` is at the repository root.
4. Build command:

   ```bash
   npm install && npm test && npm run seed-demo
   ```

5. Start command:

   ```bash
   npm start
   ```

On a Supabase deployment, `seed-demo` intentionally skips unless `ENABLE_DEMO_SEED=true`. For a real college, do not enable demo seeding; create a college administrator as described below. Existing Supabase setup does not require another SQL migration for v5.4.

## Register a new college tenant

A platform operator creates a new college one time from a trusted computer that has this project's `.env` configured with the correct Supabase URL and server-only secret key. Do not place `.env` in GitHub.

Set the following variables and run `npm run create-college`:

```env
SUPABASE_URL=https://your-project-ref.supabase.co
SUPABASE_SECRET_KEY=your-server-only-supabase-secret
SUPABASE_STORAGE_BUCKET=college-documents
SUPABASE_STATE_TABLE=college_hub_state

NEW_COLLEGE_CODE=NORTH01
NEW_COLLEGE_NAME=North University
NEW_COLLEGE_BRANCHES=CSE:Computer Science;ECE:Electronics;ME:Mechanical Engineering
NEW_COLLEGE_MAX_TEACHERS=300
NEW_COLLEGE_MAX_STUDENTS=10000
NEW_COLLEGE_MAX_BRANCHES=20
NEW_COLLEGE_MAX_SECTIONS=30
NEW_COLLEGE_ADMIN_USERNAME=north.admin
NEW_COLLEGE_ADMIN_PASSWORD=replace-with-a-private-password-of-12-or-more-characters
```

```bash
npm run create-college
```

This creates the tenant and its first college administrator. Share the college code, Login ID and initial password with that administrator through a private channel. The administrator should change/replace the initial credentials through your institution's controlled account process. A new tenant is isolated by its college ID and code within the application.

### Configure the already-created/default college

Sign in as its college administrator and open **Settings → Manage this college**. Set the institution name and unique college code, adjust capacity limits, and add branches as required.

If the existing college does not yet have a college administrator, create one from a trusted computer with the same Supabase environment configured:

```env
COLLEGE_CODE=DEFAULT
COLLEGE_ADMIN_USERNAME=college.admin
COLLEGE_ADMIN_PASSWORD=replace-with-a-private-password-of-12-or-more-characters
COLLEGE_ADMIN_NAME=College Administrator
```

```bash
npm run create-college-admin
```

Use the currently registered college code instead of `DEFAULT` if it has already been changed.

## Create staff and student accounts

Once a college administrator is signed in, use **Settings → Manage this college**. The account-creation forms enforce that college's configured teacher/student limits and validate the selected branch/course/semester/section. The administrator gives the generated Login ID and initial password to the person privately.

For a teacher who needs assignments across multiple branches or many separate course scopes, the trusted provisioning script can be used instead. Set `COLLEGE_CODE`, `COLLEGE_HUB_DEPARTMENT`, `COLLEGE_HUB_NAME`, `COLLEGE_HUB_USERNAME`, `COLLEGE_HUB_PASSWORD`, and optionally `COLLEGE_HUB_ASSIGNMENTS` (JSON array), then run `npm run create-department-user`. For a student, set `COLLEGE_CODE`, `COLLEGE_HUB_DEPARTMENT`, `COLLEGE_HUB_PROGRAMME`, `COLLEGE_HUB_NAME`, `COLLEGE_HUB_USERNAME`, `COLLEGE_HUB_PASSWORD`, `COLLEGE_HUB_SEMESTER`, and `COLLEGE_HUB_SECTION`, then run `npm run create-student-user`.

All initial passwords must be at least 12 characters. Never send passwords in public chat, email groups or screenshots. Provide a separate unique Login ID to each person; never share a teacher login between multiple staff.

## Per-college customisation

Each college has independent limits for:

- `maxTeachers`: maximum teacher/staff accounts, including the college administrator.
- `maxStudents`: maximum student accounts.
- `maxBranches`: maximum branches.
- `maxSectionsPerProgramme`: maximum sections allowed on one course/programme.

The administrator can adjust these caps in the Settings panel. Actual course semester lengths and section labels are configured separately in Attendance → Course & programme settings. There is no fixed universal course count or fixed eight-semester limit.

A platform operator can also set initial defaults when creating a tenant using the `NEW_COLLEGE_MAX_*` variables shown above.

## Demo accounts

For local-only development, run `npm run seed-demo`. The local demo college code defaults to `DEFAULT`; demo Login IDs are `admin.demo`, `cse.staff.demo`, `aiml.staff.demo`, `ece.staff.demo` and `student.demo`. The local demo password is `CollegeHub-Demo-2026!`.

Do not use these shared demo credentials in a real college. On Supabase, demo seeding is disabled by default. Only a developer/test deployment should set `ENABLE_DEMO_SEED=true` and a private `DEMO_PASSWORD` of at least 12 characters.

## Privacy, tenancy and production readiness

- The service stores tenant IDs on accounts and application records, checks college membership server-side, and prefixes uploaded file paths with college and branch identifiers.
- This version persists application data in one `college_hub_state` JSONB row and stores attachments in a private Supabase Storage bucket. Tenant filtering is implemented in the application layer, but the JSONB row is a prototype storage design—not a normalized multi-tenant database with row-level security on every business table.
- It is suitable for a prototype, demonstration or carefully controlled pilot. Before running many colleges at production scale, migrate accounts, colleges, courses, content, attendance and audit events into normalized Supabase tables with appropriate Row Level Security (RLS), database constraints, backup/recovery and concurrent-write handling. Do not treat the current JSONB state row as enterprise-scale infrastructure.
- Do not upload confidential student records until the institution has reviewed privacy, access, retention, consent and backup requirements. Keep the Supabase secret key server-side only.
- The project does not provide email login, email recovery, SMS OTP, biometric identity verification or official SIS integration. The institution must issue and manage Login IDs and passwords.

## Tests

Run `npm test`. The test suite checks non-email Login ID and password login, college tenant separation, assigned teacher scope selection, college-admin account provisioning and capacity limits, dynamic course semesters, attendance access rules, source-grounded CampusSahayak retrieval and Supabase persistence/storage mocks.
