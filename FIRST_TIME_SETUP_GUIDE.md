# College Hub — First-time College Setup (Supabase + Render)

This guide is for the first college and its first College Admin account.

## Important distinction

Supabase SQL Editor creates the database table and private Storage bucket. It does **not** create a College Hub login. College Hub passwords use the application's Node.js `scrypt` password-hashing function, so do not insert a guessed password hash using SQL.

The project already includes the supported provisioning command: `npm run create-college` (`scripts/create-college.js`). It creates the college, its branches, and the first `college_admin` user, then saves the state through the configured Supabase connection.

## Step 1 — Run the Supabase schema

1. Open your Supabase project.
2. Open **SQL Editor** and create a new query.
3. Open `supabase/setup.sql` from this project and copy its complete contents into the editor.
4. Click **Run**. Confirm that `college_hub_state` exists and the `college-documents` bucket is private.

Do not paste any API key or password into the SQL editor.

## Step 2 — Check Render environment variables

In Render → your College Hub Web Service → Environment, confirm these are set:

- `SUPABASE_URL` — your project URL, ending in `.supabase.co` (no `/rest/v1/`)
- `SUPABASE_SECRET_KEY` — the current server-side Supabase secret/service key; never expose it in browser code or share it
- `SUPABASE_STATE_TABLE` — `college_hub_state`
- `SUPABASE_STORAGE_BUCKET` — `college-documents`

Save changes and let Render redeploy if it asks.

## Step 3 — Provision the first college on the Render service

Use the Render service's **Shell** if it is available for your service/plan. The laptop does not need to be on; this command runs in Render's environment.

Set these environment variables in the Render service before running the command (use your own values):

- `NEW_COLLEGE_CODE` — a unique code, e.g. `ABC01`
- `NEW_COLLEGE_NAME` — the full college name
- `NEW_COLLEGE_BRANCHES` — semicolon-separated branch definitions, e.g. `CSE:Computer Science and Engineering;AIML:Computer Science and Engineering (AI and ML);BCA:Bachelor of Computer Applications`
- `NEW_COLLEGE_ADMIN_USERNAME` — a unique admin Login ID (3–64 characters; letters, numbers, dot, underscore, hyphen)
- `NEW_COLLEGE_ADMIN_PASSWORD` — a strong password of at least 12 characters

Optional capacity settings:

- `NEW_COLLEGE_MAX_TEACHERS` (default 300)
- `NEW_COLLEGE_MAX_STUDENTS` (default 10000)
- `NEW_COLLEGE_MAX_BRANCHES` (default 50)
- `NEW_COLLEGE_MAX_SECTIONS` (default 30)

Then run:

```bash
npm run create-college
```

Wait for `College created: ...` and `Initial administrator login ID: ...` in the Shell output. Do not run it a second time with the same college code; it will correctly reject duplicate college codes.

If Render Shell is not available on your plan, do not try to run the command in SQL Editor. Use a one-off Render Job with the same service environment and command `npm run create-college`, or run the script from a trusted Node.js environment configured with the same Supabase environment variables.

## Step 4 — Sign in

Open the deployed College Hub URL, choose **Teacher / staff**, select the college, and enter:

- College code: the value of `NEW_COLLEGE_CODE`
- Login ID: the value of `NEW_COLLEGE_ADMIN_USERNAME`
- Password: the value of `NEW_COLLEGE_ADMIN_PASSWORD`

The first account is a College Admin. It can then configure programmes, sections, staff and student accounts.

## Security notes

- Never share your password or Supabase secret key in chat, screenshots, GitHub, or frontend JavaScript.
- Remove the temporary `NEW_COLLEGE_ADMIN_PASSWORD` environment variable from Render after successful provisioning. Keep the admin password in a password manager.
- If a Supabase secret key was previously exposed, revoke/rotate it in Supabase and update Render with the replacement before provisioning.
- If provisioning reports a Supabase connection or permission error, stop and check the Render environment variables; do not paste secret values into support messages.
