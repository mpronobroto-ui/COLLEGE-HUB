# Coding Contest Upload Checklist

- [ ] Extract the complete `college_hub` project folder.
- [ ] Use Node.js 18 or newer.
- [ ] Run `npm test` and confirm all tests pass.
- [ ] Run `npm run seed-demo` for local judging / screen recording.
- [ ] Run `npm start` and confirm `http://localhost:8080` opens.
- [ ] Demonstrate AIML department publishing and AIML student read-only access.
- [ ] Demonstrate that CSE has a separate workspace.
- [ ] Replace sample content with verified material if showing real college details.
- [ ] Do not upload the generated `data/` folder, real account records, passwords, or student documents to a public GitHub repository.
- [ ] Upload the source ZIP or push the project files to the contest's repository requirement.
- [ ] Include the project report and demo guide.
- [ ] For Render, run `supabase/setup.sql` in the Supabase SQL Editor before using persistent Supabase storage.
- [ ] Set `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `SUPABASE_STORAGE_BUCKET=college-documents` and `SUPABASE_STATE_TABLE=college_hub_state` as Render server-side environment variables.
- [ ] Deploy only if contest rules request a live URL; use HTTPS and persistent storage.
- [ ] Test a department upload while signed into a student account from the same department, then test after redeployment.

This build requires a Node.js server. `index.html` alone is not a working authenticated version.
