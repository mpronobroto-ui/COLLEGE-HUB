# College Hub 5.4.1 upload and demo checklist

- [ ] Extract the complete project folder and use Node.js 18 or newer.
- [ ] Run `npm test` and confirm all tests pass.
- [ ] For a local demonstration only, run `npm run seed-demo` and then `npm start`.
- [ ] Show that login uses College code + unique non-email Login ID + password; no Gmail/email login field is present.
- [ ] Show a teacher signing in, then selecting one of the branch/course/semester/section scopes assigned by the college administrator.
- [ ] Show the college admin panel for college identity, teacher/student account provisioning, branch creation and configurable limits.
- [ ] Show different course semester counts and sections under Attendance → Course & programme settings.
- [ ] Demonstrate one teacher / student workflow and show that student accounts are read-only.
- [ ] Replace sample content with verified material if showing real college details.
- [ ] Do not upload `.env`, real account records, passwords or student documents to a public GitHub repository.
- [ ] For Render, run `supabase/setup.sql` in Supabase SQL Editor before using persistent Supabase storage.
- [ ] Set `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `SUPABASE_STORAGE_BUCKET=college-documents` and `SUPABASE_STATE_TABLE=college_hub_state` as Render server-side environment variables.
- [ ] Keep Render Root Directory blank when `package.json` is at the repository root.
- [ ] Build command: `npm install && npm test && npm run seed-demo`; start command: `npm start`.
- [ ] For a real institution, keep `ENABLE_DEMO_SEED` unset and provision the college admin securely.
- [ ] Test a department upload and student view in the same college, then test after redeployment.

This version is a multi-college prototype/pilot using one JSONB state row. It is not certified as a production-scale SIS platform or database-enforced RLS architecture.
