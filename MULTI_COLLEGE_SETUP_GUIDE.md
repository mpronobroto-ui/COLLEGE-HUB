# Multi-college setup guide (College Hub 5.4.2)

For a brand-new deployment, follow [`FIRST_TIME_SETUP.md`](FIRST_TIME_SETUP.md) first. It includes the `.env.example` template and the first college administrator setup steps.

## Login model

There is no Gmail/email login. A person signs in with **College code + unique Login ID + password**. Login IDs are unique within their college, and the college code scopes the identity. Each person must have an individual Login ID and private password; do not share accounts.

After teacher/staff credentials are verified, the system shows only the branch/course/semester/section assignments attached to that account. The teacher selects one assigned workspace. A student is pre-assigned to a branch, course, semester and section.

## Create an institution

A platform operator (not an arbitrary website visitor) creates a college tenant once. Use a trusted machine with `.env` configured for the right Supabase project. Never commit `.env`.

Required environment variables:

```env
NEW_COLLEGE_CODE=NORTH01
NEW_COLLEGE_NAME=North University
NEW_COLLEGE_BRANCHES=CSE:Computer Science;ECE:Electronics;ME:Mechanical Engineering
NEW_COLLEGE_ADMIN_USERNAME=north.admin
NEW_COLLEGE_ADMIN_PASSWORD=replace-with-private-12-plus-character-password
```

Optional capacity settings:

```env
NEW_COLLEGE_MAX_TEACHERS=300
NEW_COLLEGE_MAX_STUDENTS=10000
NEW_COLLEGE_MAX_BRANCHES=20
NEW_COLLEGE_MAX_SECTIONS=30
```

Run:

```bash
npm run create-college
```

The script writes a new tenant into the Supabase state row, creates branch workspaces and creates its first `college_admin` account. Share the college code and initial admin credentials through a private channel.

## Configure an existing/default college

Sign in as its college administrator and open **Settings → Manage this college**:

- Set the institution's official name and unique college code.
- Set maximum teacher/staff accounts, student accounts, branches and sections per programme.
- Add branches within the branch limit.
- Create teacher/staff accounts with one branch/course/semester/section assignment.
- Create student accounts and assign their branch/course/semester/section.

Course records are configured under **Attendance → Course & programme settings**. Each course has its own semester count (1–20) and list of sections. The configured section list is the source used for teacher scope selection, student registration and attendance.

If the existing college does not have an admin account, run `npm run create-college-admin` from a trusted computer with `COLLEGE_CODE`, `COLLEGE_ADMIN_USERNAME`, `COLLEGE_ADMIN_PASSWORD` (12+ chars), and optional `COLLEGE_ADMIN_NAME`, plus the Supabase environment variables in `.env`.

## Create accounts in the web app

**Teacher/staff:** Settings → Manage this college → Create teacher/staff login. Select a branch, a configured course, allowed semester(s) and section(s). For All sections, a teacher will see a separate section choice for each configured section after login. Multi-branch or multiple distinct assignments can be provisioned using `npm run create-department-user` with `COLLEGE_HUB_ASSIGNMENTS` JSON.

**Student:** Settings → Manage this college → Create student login. Select branch, course, semester and section. The server checks that the selected values exist and enforces the college's student limit.

Initial passwords must be at least 12 characters. Give each person a unique Login ID; a Login ID may be the institution's roll number, employee code or a college-issued username. Do not use an email address as the ID.

## Important limits

- `maxTeachers` includes teacher/staff and college administrator accounts.
- `maxStudents` limits student accounts.
- `maxBranches` limits branches in the college.
- `maxSectionsPerProgramme` limits the number of sections in an individual course.
- The college admin cannot lower a limit below the current usage or configured section count.
- Course semester counts may be set from 1 to 20; there is no hard-coded eight-semester requirement.

## Supabase and Render

Use the existing private `college-documents` Storage bucket and `college_hub_state` table created by `supabase/setup.sql`. No additional SQL is required for this feature.

Render Build Command:

```bash
npm install && npm test && npm run seed-demo
```

Render Start Command:

```bash
npm start
```

On Supabase-backed deployments, `seed-demo` skips automatically unless `ENABLE_DEMO_SEED=true`. Do not enable demo seeding for a real college.

## Multi-tenancy limitation

The app checks tenant IDs on accounts, content, attendance and uploaded-file paths. However, this prototype stores most structured application data in one JSONB state row (`college_hub_state`) and enforces tenant separation in the application layer. Before production use across many large colleges, migrate to normalized tables with database-enforced RLS, constraints, audit logs, backups, and concurrent write handling. Current tests demonstrate application-level tenant boundaries; they do not certify enterprise-grade production isolation or scale.
