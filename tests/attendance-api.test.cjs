const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

for (const key of ['SUPABASE_URL', 'SUPABASE_SECRET_KEY', 'SUPABASE_STORAGE_BUCKET', 'SUPABASE_STATE_TABLE']) delete process.env[key];
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'college-hub-attendance-'));
process.env.COLLEGE_HUB_DATA_DIR = tempDir;
process.env.HOST = '127.0.0.1';
const { server } = require('../server');
const { loadDatabase, saveDatabase } = require('../lib/database');
const { hashPassword } = require('../lib/security');

function cookieFrom(response) { return (response.headers.get('set-cookie') || '').split(';')[0]; }
async function jsonRequest(base, route, { method = 'GET', body, cookie } = {}) {
  const response = await fetch(base + route, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  return { response, data: await response.json().catch(() => ({})) };
}
async function login(base, identity, password, portal, department) {
  const username = String(identity).trim().toLowerCase();
  const result = await jsonRequest(base, '/api/auth/login', { method: 'POST', body: { collegeCode: 'DEFAULT', username, password, portal } });
  assert.equal(result.response.status, 200, JSON.stringify(result.data));
  const cookie = cookieFrom(result.response);
  if (result.data.requiresScope) {
    const matching = result.data.scopes.find(scope => scope.department === department) || result.data.scopes[0];
    const selected = await jsonRequest(base, '/api/auth/select-scope', { method: 'POST', cookie, body: { scopeId: matching.id } });
    assert.equal(selected.response.status, 200, JSON.stringify(selected.data));
  }
  return cookie;
}

test('department staff can mark attendance and students can read only their own department/programme/semester records', async t => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const db = loadDatabase();
  db.departments.AIML.programmes = [
    { id: 'aiml-btech', name: 'BTech CSE (AI & ML)', code: 'BTECH-AIML', semesterCount: 8 },
    { id: 'aiml-mca', name: 'MCA', code: 'MCA', semesterCount: 4 }
  ];
  db.departments.CSE.programmes = [{ id: 'cse-btech', name: 'BTech CSE', code: 'BTECH-CSE', semesterCount: 8 }];
  const staffPassword = 'Staff-Attendance-Password!';
  const studentPassword = 'Student-Attendance-Password!';
  const staff = { id: crypto.randomUUID(), name: 'AIML Staff', username: 'aiml.staff', passwordHash: hashPassword(staffPassword), role: 'department', department: 'AIML', semester: '' };
  const studentOne = { id: crypto.randomUUID(), name: 'Student One', username: 'student.one', passwordHash: hashPassword(studentPassword), role: 'student', department: 'AIML', programmeId: 'aiml-btech', programmeName: 'BTech CSE (AI & ML)', semester: 'Semester 1' };
  const studentTwo = { id: crypto.randomUUID(), name: 'Student Two', username: 'student.two', passwordHash: hashPassword(studentPassword), role: 'student', department: 'AIML', programmeId: 'aiml-btech', programmeName: 'BTech CSE (AI & ML)', semester: 'Semester 1' };
  const studentOtherSemester = { id: crypto.randomUUID(), name: 'Student Other Semester', username: 'student.other', passwordHash: hashPassword(studentPassword), role: 'student', department: 'AIML', programmeId: 'aiml-btech', programmeName: 'BTech CSE (AI & ML)', semester: 'Semester 2' };
  const studentOtherDepartment = { id: crypto.randomUUID(), name: 'CSE Student', username: 'cse.student', passwordHash: hashPassword(studentPassword), role: 'student', department: 'CSE', programmeId: 'cse-btech', programmeName: 'BTech CSE', semester: 'Semester 1' };
  const studentMca = { id: crypto.randomUUID(), name: 'MCA Student', username: 'mca.student', passwordHash: hashPassword(studentPassword), role: 'student', department: 'AIML', programmeId: 'aiml-mca', programmeName: 'MCA', semester: 'Semester 1' };
  db.users.push(staff, studentOne, studentTwo, studentOtherSemester, studentOtherDepartment, studentMca);
  saveDatabase(db);

  const staffCookie = await login(base, staff.username, staffPassword, 'department', 'AIML');
  const studentOneCookie = await login(base, studentOne.username, studentPassword, 'student', 'AIML');
  const studentTwoCookie = await login(base, studentTwo.username, studentPassword, 'student', 'AIML');
  const cseCookie = await login(base, studentOtherDepartment.username, studentPassword, 'student', 'CSE');
  const mcaCookie = await login(base, studentMca.username, studentPassword, 'student', 'AIML');

  const roster = await jsonRequest(base, '/api/attendance?programmeId=aiml-btech&semester=Semester%201&section=A', { cookie: staffCookie });
  assert.equal(roster.response.status, 200);
  assert.deepEqual(roster.data.students.map(student => student.id).sort(), [studentOne.id, studentTwo.id].sort());
  assert.equal(roster.data.students.some(student => student.id === studentOtherSemester.id), false);
  assert.equal(roster.data.students.some(student => student.id === studentMca.id), false, 'same-department students in another course must not be mixed into the roster');

  const deniedStudentWrite = await jsonRequest(base, '/api/attendance', {
    method: 'POST', cookie: studentOneCookie,
    body: { programmeId: 'aiml-btech', semester: 'Semester 1', section: 'A', subject: 'Mathematics', date: new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }), records: [] }
  });
  assert.equal(deniedStudentWrite.response.status, 403);
  const deniedProgrammeCreate = await jsonRequest(base, '/api/attendance/programmes', { method: 'POST', cookie: studentOneCookie, body: { name: 'Unauthorised course', semesterCount: 4 } });
  assert.equal(deniedProgrammeCreate.response.status, 403);

  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  const missingRecord = await jsonRequest(base, '/api/attendance', {
    method: 'POST', cookie: staffCookie,
    body: { programmeId: 'aiml-btech', semester: 'Semester 1', section: 'A', subject: 'Engineering Mathematics', date, records: [{ studentId: studentOne.id, status: 'present' }] }
  });
  assert.equal(missingRecord.response.status, 400);

  const saved = await jsonRequest(base, '/api/attendance', {
    method: 'POST', cookie: staffCookie,
    body: {
      programmeId: 'aiml-btech', semester: 'Semester 1', section: 'A', subject: 'Engineering Mathematics', date, period: 'Period 1', topic: 'Matrices',
      records: [{ studentId: studentOne.id, status: 'present' }, { studentId: studentTwo.id, status: 'absent' }]
    }
  });
  assert.equal(saved.response.status, 201, saved.data.error);
  assert.equal(saved.data.session.entries, 2);

  const ownRecords = await jsonRequest(base, '/api/attendance', { cookie: studentOneCookie });
  assert.equal(ownRecords.response.status, 200);
  assert.equal(ownRecords.data.sessions.length, 1);
  assert.equal(ownRecords.data.sessions[0].status, 'present');
  assert.equal(ownRecords.data.summary.percentage, 100);

  const otherRecords = await jsonRequest(base, '/api/attendance', { cookie: studentTwoCookie });
  assert.equal(otherRecords.data.sessions[0].status, 'absent');
  assert.equal(otherRecords.data.summary.percentage, 0);

  const crossDepartment = await jsonRequest(base, '/api/attendance', { cookie: cseCookie });
  assert.equal(crossDepartment.data.sessions.length, 0);
  const otherCourse = await jsonRequest(base, '/api/attendance', { cookie: mcaCookie });
  assert.equal(otherCourse.data.sessions.length, 0, 'attendance from another course in same department must remain private to that course');

  const studentDepartmentData = await jsonRequest(base, '/api/data', { cookie: studentOneCookie });
  assert.equal(Object.hasOwn(studentDepartmentData.data.data, 'attendanceSessions'), false);

  const staffHistory = await jsonRequest(base, '/api/attendance?programmeId=aiml-btech&semester=Semester%201&section=A', { cookie: staffCookie });
  assert.equal(staffHistory.data.sessions.length, 1);
  const deleted = await jsonRequest(base, '/api/attendance/' + saved.data.session.id, { method: 'DELETE', cookie: staffCookie });
  assert.equal(deleted.response.status, 200);
  const refreshed = await jsonRequest(base, '/api/attendance', { cookie: studentOneCookie });
  assert.equal(refreshed.data.sessions.length, 0);
});

test('attendance uses each programme semester count instead of a fixed 1-to-8 limit', async t => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const db = loadDatabase();
  db.departments.AIML.programmes = [
    { id: 'two-year-course', name: 'Diploma in Computing', code: 'DIP-COMP', semesterCount: 4 },
    { id: 'four-year-course', name: 'BTech Computing', code: 'BTECH-COMP', semesterCount: 8 }
  ];
  const password = 'Staff-Attendance-Password!';
  const staff = { id: crypto.randomUUID(), name: 'AIML Staff', username: 'aiml.staff', passwordHash: hashPassword(password), role: 'department', department: 'AIML', semester: '' };
  const fourSemesterStudent = { id: crypto.randomUUID(), name: 'Diploma Student', username: 'diploma.student', passwordHash: hashPassword('Student-Attendance-Password!'), role: 'student', department: 'AIML', programmeId: 'two-year-course', programmeName: 'Diploma in Computing', semester: 'Semester 4' };
  const eightSemesterStudent = { id: crypto.randomUUID(), name: 'BTech Student', username: 'btech.student', passwordHash: hashPassword('Student-Attendance-Password!'), role: 'student', department: 'AIML', programmeId: 'four-year-course', programmeName: 'BTech Computing', semester: 'Semester 8' };
  db.users.push(staff, fourSemesterStudent, eightSemesterStudent);
  saveDatabase(db);
  const staffCookie = await login(base, staff.username, password, 'department', 'AIML');

  const validFour = await jsonRequest(base, '/api/attendance?programmeId=two-year-course&semester=Semester%204&section=A', { cookie: staffCookie });
  assert.equal(validFour.response.status, 200, validFour.data.error);
  assert.deepEqual(validFour.data.students.map(item => item.id), [fourSemesterStudent.id]);
  const validEight = await jsonRequest(base, '/api/attendance?programmeId=four-year-course&semester=Semester%208&section=A', { cookie: staffCookie });
  assert.equal(validEight.response.status, 200, validEight.data.error);
  assert.deepEqual(validEight.data.students.map(item => item.id), [eightSemesterStudent.id]);

  const invalidForFour = await jsonRequest(base, '/api/attendance?programmeId=two-year-course&semester=Semester%205&section=A', { cookie: staffCookie });
  assert.equal(invalidForFour.response.status, 400);
  const future = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
  const futureDate = await jsonRequest(base, '/api/attendance', { method: 'POST', cookie: staffCookie, body: { programmeId: 'two-year-course', semester: 'Semester 1', section: 'A', subject: 'Math', date: future, records: [] } });
  assert.equal(futureDate.response.status, 400);
});

test('department staff can create and edit programmes; courses with students or attendance cannot be deleted', async t => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const db = loadDatabase();
  const password = 'Staff-Attendance-Password!';
  db.users.push({ id: crypto.randomUUID(), name: 'AIML College Admin', username: 'aiml.staff', passwordHash: hashPassword(password), role: 'college_admin', department: 'AIML', semester: '' });
  saveDatabase(db);
  const cookie = await login(base, 'aiml.staff', password, 'department', 'AIML');
  const created = await jsonRequest(base, '/api/attendance/programmes', { method: 'POST', cookie, body: { name: 'Master of Computer Applications', code: 'MCA', semesterCount: 4 } });
  assert.equal(created.response.status, 201, created.data.error);
  const programmeId = created.data.programme.id;
  const updated = await jsonRequest(base, '/api/attendance/programmes/' + programmeId, { method: 'PUT', cookie, body: { name: 'MCA', code: 'MCA', semesterCount: 6 } });
  assert.equal(updated.response.status, 200, updated.data.error);
  assert.equal(updated.data.programme.semesterCount, 6);
  const dbWithStudent = loadDatabase();
  dbWithStudent.users.push({ id: crypto.randomUUID(), name: 'MCA Student', username: 'mca-course-student', passwordHash: hashPassword('Student-Attendance-Password!'), role: 'student', department: 'AIML', programmeId, programmeName: 'MCA', semester: 'Semester 5' });
  saveDatabase(dbWithStudent);
  const invalidShrink = await jsonRequest(base, '/api/attendance/programmes/' + programmeId, { method: 'PUT', cookie, body: { name: 'MCA', code: 'MCA', semesterCount: 4 } });
  assert.equal(invalidShrink.response.status, 400);
  const protectedDelete = await jsonRequest(base, '/api/attendance/programmes/' + programmeId, { method: 'DELETE', cookie });
  assert.equal(protectedDelete.response.status, 409);
  const emptyCourse = await jsonRequest(base, '/api/attendance/programmes', { method: 'POST', cookie, body: { name: 'Unused elective programme', code: 'UNUSED', semesterCount: 2 } });
  assert.equal(emptyCourse.response.status, 201);
  const deleted = await jsonRequest(base, '/api/attendance/programmes/' + emptyCourse.data.programme.id, { method: 'DELETE', cookie });
  assert.equal(deleted.response.status, 200, deleted.data.error);
});
