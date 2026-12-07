const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

// API tests must use isolated temporary storage, never the live Supabase project.
// The Supabase persistence tests mock fetch separately in their own test file.
for (const key of ['SUPABASE_URL', 'SUPABASE_SECRET_KEY', 'SUPABASE_STORAGE_BUCKET', 'SUPABASE_STATE_TABLE']) {
  delete process.env[key];
}

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'college-hub-auth-'));
process.env.COLLEGE_HUB_DATA_DIR = tempDir;
process.env.HOST = '127.0.0.1';
const { server } = require('../server');
const { loadDatabase, saveDatabase } = require('../lib/database');
const { hashPassword } = require('../lib/security');

function cookieFrom(response) {
  const value = response.headers.get('set-cookie') || '';
  return value.split(';')[0];
}

async function jsonRequest(base, route, { method = 'GET', body, cookie } = {}) {
  const response = await fetch(base + route, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  return { response, data: await response.json().catch(() => ({})) };
}

test('students are read-only and department accounts are isolated', async t => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const db = loadDatabase();
  db.users.push({
    id: crypto.randomUUID(), name: 'AIML Department', email: 'aiml.staff@test.invalid',
    passwordHash: hashPassword('Secure-Test-Password!'), role: 'department', department: 'AIML', semester: ''
  });
  saveDatabase(db);

  const setupDb = loadDatabase();
  setupDb.users.push({
    id: crypto.randomUUID(), name: 'Test Student', email: 'student@test.invalid',
    passwordHash: hashPassword('Student-Test-Password!'), role: 'student', department: 'AIML', semester: 'Semester 1'
  });
  saveDatabase(setupDb);
  const studentLogin = await jsonRequest(base, '/api/auth/login', {
    method: 'POST', body: { email: 'student@test.invalid', password: 'Student-Test-Password!', portal: 'student', department: 'AIML' }
  });
  assert.equal(studentLogin.response.status, 200);
  const studentCookie = cookieFrom(studentLogin.response);
  const studentData = await jsonRequest(base, '/api/data', { cookie: studentCookie });
  assert.equal(studentData.response.status, 200);
  assert.equal(studentData.data.user.role, 'student');

  const blockedWrite = await jsonRequest(base, '/api/data', {
    method: 'PUT', cookie: studentCookie,
    body: { data: { events: [], resources: [], papers: [], suggestions: [], updates: [] } }
  });
  assert.equal(blockedWrite.response.status, 403);
  const blockedUpload = await jsonRequest(base, '/api/files', {
    method: 'POST', cookie: studentCookie,
    body: { name: 'not-allowed.txt', type: 'text/plain', dataUrl: 'data:text/plain;base64,' + Buffer.from('should not upload').toString('base64') }
  });
  assert.equal(blockedUpload.response.status, 403);

  const staffLogin = await jsonRequest(base, '/api/auth/login', {
    method: 'POST',
    body: { email: 'aiml.staff@test.invalid', password: 'Secure-Test-Password!', portal: 'department', department: 'AIML' }
  });
  assert.equal(staffLogin.response.status, 200);
  const staffCookie = cookieFrom(staffLogin.response);
  const saved = await jsonRequest(base, '/api/data', {
    method: 'PUT', cookie: staffCookie,
    body: { data: { events: [{ id: 'event-1', title: 'AIML CA date', date: '2026-12-20' }], resources: [], papers: [], suggestions: [], updates: [] } }
  });
  assert.equal(saved.response.status, 200);

  const upload = await jsonRequest(base, '/api/files', {
    method: 'POST', cookie: staffCookie,
    body: { name: 'department-note.txt', type: 'text/plain', dataUrl: 'data:text/plain;base64,' + Buffer.from('department-only note').toString('base64') }
  });
  assert.equal(upload.response.status, 201);
  const studentFileResponse = await fetch(base + '/api/files/' + upload.data.id, { headers: { Cookie: studentCookie } });
  assert.equal(studentFileResponse.status, 200);
  assert.equal(await studentFileResponse.text(), 'department-only note');

  const cseDb = loadDatabase();
  cseDb.users.push({
    id: crypto.randomUUID(), name: 'CSE Student', email: 'cse-student@test.invalid',
    passwordHash: hashPassword('CSE-Student-Password!'), role: 'student', department: 'CSE', semester: 'Semester 1'
  });
  saveDatabase(cseDb);
  const cseLogin = await jsonRequest(base, '/api/auth/login', {
    method: 'POST', body: { email: 'cse-student@test.invalid', password: 'CSE-Student-Password!', portal: 'student', department: 'CSE' }
  });
  const cseFileResponse = await fetch(base + '/api/files/' + upload.data.id, { headers: { Cookie: cookieFrom(cseLogin.response) } });
  assert.equal(cseFileResponse.status, 404);

  const refreshedStudent = await jsonRequest(base, '/api/data', { cookie: studentCookie });
  assert.equal(refreshedStudent.data.data.events[0].title, 'AIML CA date');
  const wrongDepartmentLogin = await jsonRequest(base, '/api/auth/login', {
    method: 'POST',
    body: { email: 'aiml.staff@test.invalid', password: 'Secure-Test-Password!', portal: 'department', department: 'CSE' }
  });
  assert.equal(wrongDepartmentLogin.response.status, 401);
  const wrongStudentDepartment = await jsonRequest(base, '/api/auth/login', { method: 'POST', body: { email: 'student@test.invalid', password: 'Student-Test-Password!', portal: 'student', department: 'CSE' } });
  assert.equal(wrongStudentDepartment.response.status, 401);
});
