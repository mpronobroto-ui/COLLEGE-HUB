'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

for (const key of ['SUPABASE_URL', 'SUPABASE_SECRET_KEY', 'SUPABASE_STORAGE_BUCKET', 'SUPABASE_STATE_TABLE', 'COLLEGE_CODE', 'COLLEGE_NAME', 'COLLEGE_BRANCHES']) delete process.env[key];
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'college-hub-admin-'));
process.env.COLLEGE_HUB_DATA_DIR = tempDir;
process.env.HOST = '127.0.0.1';
const { server } = require('../server');
const { loadDatabase, saveDatabase } = require('../lib/database');
const { hashPassword } = require('../lib/security');

function cookieFrom(response) { return (response.headers.get('set-cookie') || '').split(';')[0]; }
async function request(base, route, { method = 'GET', body, cookie } = {}) {
  const response = await fetch(base + route, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  return { response, data: await response.json().catch(() => ({})) };
}

 test('college administrators can provision tenant-scoped teacher and student IDs within configured limits', async t => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const db = loadDatabase();
  const college = db.colleges.find(item => item.id === 'default');
  college.limits = { maxTeachers: 2, maxStudents: 1, maxBranches: 20, maxSectionsPerProgramme: 5 };
  db.departments.AIML.programmes = [{ id: 'btech-aiml', name: 'BTech AIML', semesterCount: 8, sections: ['A', 'B'] }];
  const adminPassword = 'College-Admin-Password!';
  db.users.push({ id: crypto.randomUUID(), collegeId: 'default', name: 'College Admin', username: 'college.admin', passwordHash: hashPassword(adminPassword), role: 'college_admin', department: 'AIML', assignments: [{ department: 'AIML', programmeId: '*', semester: '*', section: '*' }] });
  saveDatabase(db);

  const adminLogin = await request(base, '/api/auth/login', { method: 'POST', body: { collegeCode: college.code, username: 'college.admin', password: adminPassword, portal: 'department' } });
  assert.equal(adminLogin.response.status, 200, adminLogin.data.error);
  const adminCookie = cookieFrom(adminLogin.response);
  const selected = await request(base, '/api/auth/select-scope', { method: 'POST', cookie: adminCookie, body: { scopeId: adminLogin.data.scopes.find(item => item.department === 'AIML').id } });
  assert.equal(selected.response.status, 200, selected.data.error);

  const config = await request(base, '/api/admin/college-config', { cookie: adminCookie });
  assert.equal(config.response.status, 200);
  assert.equal(config.data.college.limits.maxTeachers, 2);
  assert.equal(config.data.programmesByDepartment.AIML[0].id, 'btech-aiml');

  const teacher = await request(base, '/api/admin/accounts/teacher', { method: 'POST', cookie: adminCookie, body: {
    name: 'AIML Teacher', username: 'staff001', password: 'Teacher-Unique-Password!',
    department: 'AIML', programmeId: 'btech-aiml', semester: '*', section: '*'
  } });
  assert.equal(teacher.response.status, 201, teacher.data.error);
  assert.equal(teacher.data.account.username, 'staff001');

  const teacherLogin = await request(base, '/api/auth/login', { method: 'POST', body: { collegeCode: college.code, username: 'staff001', password: 'Teacher-Unique-Password!', portal: 'department' } });
  assert.equal(teacherLogin.response.status, 200, teacherLogin.data.error);
  assert.deepEqual(teacherLogin.data.scopes.map(item => item.section).sort(), ['A', 'B']);

  const cappedTeacher = await request(base, '/api/admin/accounts/teacher', { method: 'POST', cookie: adminCookie, body: {
    name: 'Another Teacher', username: 'staff002', password: 'Another-Teacher-Password!',
    department: 'AIML', programmeId: 'btech-aiml', semester: '*', section: '*'
  } });
  assert.equal(cappedTeacher.response.status, 409);

  const student = await request(base, '/api/admin/accounts/student', { method: 'POST', cookie: adminCookie, body: {
    name: 'Test Student', username: 'roll001', password: 'Student-Unique-Password!',
    department: 'AIML', programmeId: 'btech-aiml', semester: 'Semester 1', section: 'B'
  } });
  assert.equal(student.response.status, 201, student.data.error);
  const studentLogin = await request(base, '/api/auth/login', { method: 'POST', body: { collegeCode: college.code, username: 'roll001', password: 'Student-Unique-Password!', portal: 'student' } });
  assert.equal(studentLogin.response.status, 200, studentLogin.data.error);
  assert.equal(studentLogin.data.user.section, 'B');

  const cappedStudent = await request(base, '/api/admin/accounts/student', { method: 'POST', cookie: adminCookie, body: {
    name: 'Second Student', username: 'roll002', password: 'Second-Student-Password!',
    department: 'AIML', programmeId: 'btech-aiml', semester: 'Semester 1', section: 'A'
  } });
  assert.equal(cappedStudent.response.status, 409);

  const invalidLowerCap = await request(base, '/api/admin/college-limits', { method: 'PUT', cookie: adminCookie, body: { maxTeachers: 2, maxStudents: 0, maxBranches: 20, maxSectionsPerProgramme: 5 } });
  assert.equal(invalidLowerCap.response.status, 400);
  const savedLimits = await request(base, '/api/admin/college-limits', { method: 'PUT', cookie: adminCookie, body: { maxTeachers: 3, maxStudents: 2, maxBranches: 20, maxSectionsPerProgramme: 5 } });
  assert.equal(savedLimits.response.status, 200, savedLimits.data.error);
  assert.equal(savedLimits.data.limits.maxStudents, 2);
  const addedBranch = await request(base, '/api/admin/branches', { method: 'POST', cookie: adminCookie, body: { id: 'MECH', name: 'Mechanical Engineering' } });
  assert.equal(addedBranch.response.status, 201, addedBranch.data.error);
  const updatedAdminLogin = await request(base, '/api/auth/login', { method: 'POST', body: { collegeCode: college.code, username: 'college.admin', password: adminPassword, portal: 'department' } });
  assert.equal(updatedAdminLogin.response.status, 200);
  assert.ok(updatedAdminLogin.data.scopes.some(item => item.department === 'MECH'), 'college admins should automatically receive access to newly added branches');
  const updatedProfile = await request(base, '/api/admin/college-profile', { method: 'PUT', cookie: adminCookie, body: { name: 'Custom College Name', code: 'CUSTOM01' } });
  assert.equal(updatedProfile.response.status, 200, updatedProfile.data.error);
  const collegesAfterRename = await request(base, '/api/colleges');
  assert.ok(collegesAfterRename.data.colleges.some(item => item.code === 'CUSTOM01' && item.name === 'Custom College Name'));
  const loginWithNewCode = await request(base, '/api/auth/login', { method: 'POST', body: { collegeCode: 'CUSTOM01', username: 'college.admin', password: adminPassword, portal: 'department' } });
  assert.equal(loginWithNewCode.response.status, 200, loginWithNewCode.data.error);

  const teacherCookie = cookieFrom(teacherLogin.response);
  const teacherScope = await request(base, '/api/auth/select-scope', { method: 'POST', cookie: teacherCookie, body: { scopeId: teacherLogin.data.scopes[0].id } });
  assert.equal(teacherScope.response.status, 200);
  const deniedTeacherAdminView = await request(base, '/api/admin/college-config', { cookie: teacherCookie });
  assert.equal(deniedTeacherAdminView.response.status, 403, 'ordinary teacher accounts cannot view college-wide account management');
  const forbiddenStudentCreation = await request(base, '/api/admin/accounts/student', { method: 'POST', cookie: cookieFrom(studentLogin.response), body: {
    name: 'Not Allowed', username: 'notallowed', password: 'Not-Allowed-Password!',
    department: 'AIML', programmeId: 'btech-aiml', semester: 'Semester 1', section: 'A'
  } });
  assert.equal(forbiddenStudentCreation.response.status, 403);
});
