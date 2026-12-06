# College Hub 5.4.2 — first-time setup

This package is prepared for the Supabase project URL and resource names supplied by the owner. The Supabase secret key was deliberately **not** copied into this ZIP. A secret key pasted into a chat should be considered exposed: revoke/rotate it in Supabase, then use the new key only in your local `.env` file and Render environment settings.

## 1. Prepare the Supabase project

1. Open the Supabase project whose URL is `https://peumbpmmxojexwqujrla.supabase.co`.
2. In **SQL Editor**, run `supabase/setup.sql` once. This creates the `college_hub_state` table and the private `college-documents` bucket. If they already exist, the script is designed to be repeatable.
3. In **Project Settings → API Keys**, create/rotate a server-side secret key. Do not use a publishable/anon key. Do not put the secret in frontend code or GitHub.

## 2. Create your local `.env` file

1. In this folder, make a copy of `.env.example` and name the copy `.env`.
2. Open `.env` and replace `SUPABASE_SECRET_KEY` with the newly rotated server-side secret key.
3. Replace `NEW_COLLEGE_CODE` with a unique code (letters/numbers/underscore/hyphen; no spaces).
4. Replace `NEW_COLLEGE_NAME` with the real institution name.
5. Change `NEW_COLLEGE_BRANCHES` to the institution's actual departments/branches. Use `CODE:Display Name` entries separated by semicolons.
6. Set a private `NEW_COLLEGE_ADMIN_PASSWORD` with at least 12 characters. Do not share it in chat or commit `.env`.
7. Keep `SUPABASE_STATE_TABLE=college_hub_state` and `SUPABASE_STORAGE_BUCKET=college-documents` as shown unless you deliberately created different names.

Example (replace the college-specific sample values):

```env
SUPABASE_URL=https://peumbpmmxojexwqujrla.supabase.co
SUPABASE_SECRET_KEY=PASTE_YOUR_NEW_ROTATED_SUPABASE_SECRET_KEY_HERE
SUPABASE_STATE_TABLE=college_hub_state
SUPABASE_STORAGE_BUCKET=college-documents
NEW_COLLEGE_CODE=MYCOLLEGE01
NEW_COLLEGE_NAME=My College
NEW_COLLEGE_BRANCHES=CSE:Computer Science;ECE:Electronics
NEW_COLLEGE_ADMIN_USERNAME=college.admin
NEW_COLLEGE_ADMIN_PASSWORD=UseYourOwnPrivatePassword12
```

## 3. Create the first college and admin account

Open Command Prompt/PowerShell in this `college_hub` folder (the folder containing `package.json`) and run:

```bash
npm install
npm run create-college
```

The command now refuses to run without both Supabase settings, to avoid accidentally creating an account only in local files. It writes the college and its first administrator into the configured Supabase `college_hub_state` row. On a clean first installation, the built-in placeholder tenant is converted into the real college so the login dropdown does not keep an extra `Your College` entry. Existing tenants/accounts are preserved.

A successful command prints the college code and initial administrator Login ID. The password is the one you set in `.env`.

## 4. Sign in

Start the app locally with:

```bash
npm start
```

Open `http://localhost:3000`. Select your college from the College dropdown, choose **Teacher / Staff** (college administrators use this workspace), and sign in with:

- **College code:** your `NEW_COLLEGE_CODE`
- **Login ID:** your `NEW_COLLEGE_ADMIN_USERNAME`
- **Password:** your `NEW_COLLEGE_ADMIN_PASSWORD`

The college admin can then configure courses/programmes (including BCA), semester counts, sections, teacher accounts and student accounts from the management/settings areas. A programme such as BCA is configured inside the relevant branch; `NEW_COLLEGE_BRANCHES` is for departments/branches, not the programme list.

## 5. Configure Render

In the Render web service's Environment settings, set the same values for:

- `SUPABASE_URL`
- `SUPABASE_SECRET_KEY` (the **new** rotated key)
- `SUPABASE_STATE_TABLE=college_hub_state`
- `SUPABASE_STORAGE_BUCKET=college-documents`

Then redeploy/restart the Render service. The college record was created in Supabase, so Render will read the same college and administrator account when it connects to that same project. Do not set `NEW_COLLEGE_*` on Render; those are only used by the one-time provisioning command.

## 6. Keep secrets safe

- `.env` is excluded by `.gitignore`; never upload it to GitHub.
- Do not send a Supabase secret key or administrator password in screenshots/messages.
- If the exposed key has not yet been rotated, do that before using this package.
- Do not run `npm run create-college` repeatedly with the same college code.

## Validation

This package's automated test suite is run with `npm test`. It tests application authentication, tenant scoping, attendance, Supabase persistence and storage behavior using test data/mocks; it does not validate live access to your Supabase project.
