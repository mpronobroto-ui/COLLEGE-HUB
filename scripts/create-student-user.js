'use strict';
require('../lib/env').loadEnv();
const crypto = require('node:crypto');
const { loadDatabaseAsync, saveDatabaseAsync, findDepartment } = require('../lib/database');
const { hashPassword } = require('../lib/security');

async function main() {
  const {
    COLLEGE_HUB_DEPARTMENT, COLLEGE_HUB_PROGRAMME, COLLEGE_HUB_NAME,
    COLLEGE_HUB_EMAIL, COLLEGE_HUB_PASSWORD, COLLEGE_HUB_SEMESTER
  } = process.env;
  if (!COLLEGE_HUB_DEPARTMENT || !COLLEGE_HUB_PROGRAMME || !COLLEGE_HUB_NAME || !COLLEGE_HUB_EMAIL || !COLLEGE_HUB_PASSWORD || !COLLEGE_HUB_SEMESTER) {
    throw new Error('Set COLLEGE_HUB_DEPARTMENT, COLLEGE_HUB_PROGRAMME, COLLEGE_HUB_NAME, COLLEGE_HUB_EMAIL, COLLEGE_HUB_PASSWORD and COLLEGE_HUB_SEMESTER before running this command.');
  }
  const department = COLLEGE_HUB_DEPARTMENT.toUpperCase();
  if (!findDepartment(department)) throw new Error('Unknown department code. Check the department list in README.md.');
  if (COLLEGE_HUB_PASSWORD.length < 10) throw new Error('Password must contain at least 10 characters.');
  const email = COLLEGE_HUB_EMAIL.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter a valid email address.');
  const semesterMatch = String(COLLEGE_HUB_SEMESTER).trim().match(/^Semester\s+(\d+)$/i);
  if (!semesterMatch) throw new Error('Semester must use the format Semester 1, Semester 2, and so on.');
  const semesterNumber = Number(semesterMatch[1]);
  const db = await loadDatabaseAsync();
  const departmentData = db.departments[department];
  const programmeQuery = COLLEGE_HUB_PROGRAMME.trim().toLowerCase();
  const programme = (departmentData.programmes || []).find(item =>
    item.id.toLowerCase() === programmeQuery || item.name.toLowerCase() === programmeQuery || (item.code && item.code.toLowerCase() === programmeQuery)
  );
  if (!programme) throw new Error(`Programme not found in ${department}. Department staff must create it in Attendance → Course & programme settings first.`);
  if (!Number.isInteger(semesterNumber) || semesterNumber < 1 || semesterNumber > programme.semesterCount) {
    throw new Error(`${programme.name} has ${programme.semesterCount} semester(s). Choose Semester 1 through Semester ${programme.semesterCount}.`);
  }
  if (db.users.some(user => user.email === email)) throw new Error('That email already has an account.');
  db.users.push({
    id: crypto.randomUUID(), name: COLLEGE_HUB_NAME.trim(), email,
    passwordHash: hashPassword(COLLEGE_HUB_PASSWORD), role: 'student',
    department, programmeId: programme.id, programmeName: programme.name,
    semester: `Semester ${semesterNumber}`, createdAt: new Date().toISOString()
  });
  await saveDatabaseAsync(db);
  console.log(`Student account created for ${department} / ${programme.name} / Semester ${semesterNumber}: ${email}`);
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
