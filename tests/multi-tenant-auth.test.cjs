'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

for (const key of ['SUPABASE_URL', 'SUPABASE_SECRET_KEY', 'SUPABASE_STORAGE_BUCKET', 'SUPABASE_STATE_TABLE', 'COLLEGE_CODE', 'COLLEGE_NAME', 'COLLEGE_BRANCHES']) delete process.env[key];
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'college-hub-tenants-'));
process.env.COLLEGE_HUB_DATA_DIR = tempDir;
process.env.HOST = '127.0.0.1';
const { server } = require('../server');
const { loadDatabase, saveDatabase, tenantDepartmentKey, emptyDepartmentData } = require('../lib/database');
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

test('colleges have isolated accounts and teacher login offers only assigned branch/section scopes', async t => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const db = loadDatabase();
  const north = {
    id: 'north-campus', code: 'NORTH', name: 'North College',
    departments: [{ id: 'CSE', name: 'Computer Science' }, { id: 'ECE', name: 'Electronics' }],
    limits: { maxTeachers: 20, maxStudents: 1000, maxBranches: 10, maxSectionsPerProgramme: 10 }
  };
  db.colleges.push(north);

  const defaultCse = db.departments.CSE;
  defaultCse.programmes = [{ id: 'default-btech', name: 'BTech CSE', code: 'BT-CSE', semesterCount: 8, sections: ['A'] }];
  const northCseKey = tenantDepartmentKey(north.id, 'CSE');
  db.departments[northCseKey] = emptyDepartmentData('CSE', north.name);
  db.departments[northCseKey].programmes = [{ id: 'north-btech', name: 'BTech CSE', code: 'BT-CSE', semesterCount: 8, sections: ['A', 'B'] }];
  db.users.push(
    { id: crypto.randomUUID(), collegeId: 'default', name: 'Default College Student', username: 'student001', passwordHash: hashPassword('Default-Student-Password!'), role: 'student', department: 'CSE', programmeId: 'default-btech', programmeName: 'BTech CSE', semester: 'Semester 1', section: 'A' },
    { id: crypto.randomUUID(), collegeId: north.id, name: 'North College Student', username: 'student001', passwordHash: hashPassword('North-Student-Password!'), role: 'student', department: 'CSE', programmeId: 'north-btech', programmeName: 'BTech CSE', semester: 'Semester 1', section: 'B' },
    { id: crypto.randomUUID(), collegeId: north.id, name: 'North College Teacher', username: 'teacher007', passwordHash: hashPassword('North-Teacher-Password!'), role: 'department', department: 'CSE', assignments: [{ department: 'CSE', programmeId: '*', semester: '*', section: '*' }] }
  );
  saveDatabase(db);

  const colleges = await request(base, '/api/colleges');
  assert.equal(colleges.response.status, 200);
  assert.deepEqual(colleges.data.colleges.map(item => item.code).sort(), ['DEFAULT', 'NORTH']);

  const defaultLogin = await request(base, '/api/auth/login', { method: 'POST', body: { collegeCode: 'DEFAULT', username: 'student001', password: 'Default-Student-Password!', portal: 'student' } });
  assert.equal(defaultLogin.response.status, 200, defaultLogin.data.error);
  const northLogin = await request(base, '/api/auth/login', { method: 'POST', body: { collegeCode: 'NORTH', username: 'student001', password: 'North-Student-Password!', portal: 'student' } });
  assert.equal(northLogin.response.status, 200, northLogin.data.error);
  const defaultProfile = await request(base, '/api/data', { cookie: cookieFrom(defaultLogin.response) });
  const northProfile = await request(base, '/api/data', { cookie: cookieFrom(northLogin.response) });
  assert.equal(defaultProfile.data.data.profile.college, 'Your College');
  assert.equal(northProfile.data.data.profile.college, 'North College');

  const wrongTenant = await request(base, '/api/auth/login', { method: 'POST', body: { collegeCode: 'DEFAULT', username: 'student001', password: 'North-Student-Password!', portal: 'student' } });
  assert.equal(wrongTenant.response.status, 401);

  const teacherLogin = await request(base, '/api/auth/login', { method: 'POST', body: { collegeCode: 'NORTH', username: 'teacher007', password: 'North-Teacher-Password!', portal: 'department' } });
  assert.equal(teacherLogin.response.status, 200, teacherLogin.data.error);
  assert.equal(teacherLogin.data.requiresScope, true);
  assert.deepEqual(teacherLogin.data.scopes.map(item => item.section).sort(), ['A', 'B']);
  assert.ok(teacherLogin.data.scopes.every(item => item.department === 'CSE'));
  const teacherCookie = cookieFrom(teacherLogin.response);
  const sectionB = teacherLogin.data.scopes.find(item => item.section === 'B');
  const selected = await request(base, '/api/auth/select-scope', { method: 'POST', cookie: teacherCookie, body: { scopeId: sectionB.id } });
  assert.equal(selected.response.status, 200, selected.data.error);
  assert.equal(selected.data.user.collegeCode, 'NORTH');
  assert.equal(selected.data.user.section, 'B');

  const roster = await request(base, '/api/attendance?programmeId=north-btech&semester=Semester%201&section=B', { cookie: teacherCookie });
  assert.equal(roster.response.status, 200, roster.data.error);
  assert.deepEqual(roster.data.students.map(item => item.name), ['North College Student']);
  const deniedOtherTenantCourse = await request(base, '/api/attendance?programmeId=default-btech&semester=Semester%201&section=A', { cookie: teacherCookie });
  assert.equal(deniedOtherTenantCourse.response.status, 400);
});
