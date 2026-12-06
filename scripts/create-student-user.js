'use strict';
require('../lib/env').loadEnv();
const crypto = require('node:crypto');
const { loadDatabaseAsync, saveDatabaseAsync, getCollegeByCode, getDepartmentData } = require('../lib/database');
const { hashPassword } = require('../lib/security');

async function main() {
  const collegeCode = String(process.env.COLLEGE_CODE || 'DEFAULT').trim().toUpperCase();
  const { COLLEGE_HUB_DEPARTMENT, COLLEGE_HUB_PROGRAMME, COLLEGE_HUB_NAME, COLLEGE_HUB_USERNAME, COLLEGE_HUB_PASSWORD, COLLEGE_HUB_SEMESTER } = process.env;
  const section = String(process.env.COLLEGE_HUB_SECTION || 'A').trim().toUpperCase();
  if (!COLLEGE_HUB_DEPARTMENT || !COLLEGE_HUB_PROGRAMME || !COLLEGE_HUB_NAME || !COLLEGE_HUB_USERNAME || !COLLEGE_HUB_PASSWORD || !COLLEGE_HUB_SEMESTER) throw new Error('Set COLLEGE_HUB_DEPARTMENT, COLLEGE_HUB_PROGRAMME, COLLEGE_HUB_NAME, COLLEGE_HUB_USERNAME, COLLEGE_HUB_PASSWORD and COLLEGE_HUB_SEMESTER.');
  if (COLLEGE_HUB_PASSWORD.length < 12) throw new Error('Password must contain at least 12 characters.');
  const username = /^[a-z0-9._-]{3,64}$/i.test(COLLEGE_HUB_USERNAME.trim()) ? COLLEGE_HUB_USERNAME.trim().toLowerCase() : ''; 
  if (username.length < 3) throw new Error('Login ID must contain at least 3 letters or numbers.');
  const semesterMatch = String(COLLEGE_HUB_SEMESTER).trim().match(/^Semester\s+(\d+)$/i);
  if (!semesterMatch) throw new Error('Semester must use the format Semester 1, Semester 2, and so on.');
  const semesterNumber = Number(semesterMatch[1]);
  const db = await loadDatabaseAsync();
  const college = getCollegeByCode(db, collegeCode);
  if (!college) throw new Error(`College code ${collegeCode} is not registered.`);
  const department = COLLEGE_HUB_DEPARTMENT.toUpperCase();
  if (!college.departments.some(item => item.id === department)) throw new Error(`Branch ${department} is not configured for ${college.name}.`);
  const departmentData = getDepartmentData(db, college.id, department);
  const programmeQuery = COLLEGE_HUB_PROGRAMME.trim().toLowerCase();
  const programme = (departmentData.programmes || []).find(item => item.id.toLowerCase() === programmeQuery || item.name.toLowerCase() === programmeQuery || (item.code && item.code.toLowerCase() === programmeQuery));
  if (!programme) throw new Error(`Programme not found in ${department}. Teacher / staff must create it in Attendance → Course & programme settings first.`);
  if (!Number.isInteger(semesterNumber) || semesterNumber < 1 || semesterNumber > programme.semesterCount) throw new Error(`${programme.name} has ${programme.semesterCount} semester(s). Choose Semester 1 through Semester ${programme.semesterCount}.`);
  if (!(programme.sections || ['A']).includes(section)) throw new Error(`Section ${section} is not configured for ${programme.name}.`);
  if (db.users.some(user => (user.collegeId || 'default') === college.id && user.username === username)) throw new Error('That login ID already exists in this college.');
  const studentCount = db.users.filter(user => (user.collegeId || 'default') === college.id && user.role === 'student').length;
  if (studentCount >= college.limits.maxStudents) throw new Error(`This college has reached its student account limit (${college.limits.maxStudents}).`);
  db.users.push({ id: crypto.randomUUID(), collegeId: college.id, name: COLLEGE_HUB_NAME.trim().slice(0, 120), username, passwordHash: hashPassword(COLLEGE_HUB_PASSWORD), role: 'student', department, programmeId: programme.id, programmeName: programme.name, semester: `Semester ${semesterNumber}`, section, createdAt: new Date().toISOString() });
  await saveDatabaseAsync(db);
  console.log(`Student account created: ${college.code} / ${department} / ${programme.name} / Semester ${semesterNumber} / Section ${section}: ${username}`);
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
