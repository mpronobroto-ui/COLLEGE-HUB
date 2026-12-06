# 4-minute College Hub + CampusSahayak demo

1. Start with `npm run seed-demo`, `npm start`, and open `http://localhost:8080`.
2. Select college code `DEFAULT` and use the unique Login ID `admin.demo` with the local demo password. Choose Teacher / staff and select an assigned workspace.
3. Open Settings → Manage this college. Show the college identity, capacity counters, limits, branch creation and teacher/student account forms. Do not expose passwords on a presentation screen.
4. Open Attendance → Course & programme settings. Show that MCA and BTech can have different semester counts and section lists.
5. Sign out and demonstrate a teacher login using `aiml.staff.demo`. After credentials are accepted, choose the assigned branch/course/section workspace. Explain that teachers do not get access to unassigned scopes.
6. Upload a verified college PDF, DOCX or TXT document in CampusSahayak. For a UI-only dry run, `sample-docs/DEMO-hostel-leave-policy.txt` is available, but it is explicitly not an official policy.
7. Ask a question answered by the uploaded document. Point out the document title, page label and excerpt beneath the answer. Ask a question the source does not answer and show the cannot-verify response.
8. Demonstrate Hindi/Hinglish, voice input/output where the browser supports them, and configured emergency contacts. Do not call test phone numbers.
9. Sign in as `student.demo` in the same college. Show student read-only access and only the student's own attendance records.

Local demo password: `CollegeHub-Demo-2026!`. These credentials are local-only and must never be used for a real institution. Supabase-backed deployments skip demo seeding by default.

Do not claim any demo policy or contact value is officially approved unless the college has verified it.
