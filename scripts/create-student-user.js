'use strict';
const crypto = require('node:crypto');
const { loadDatabase, saveDatabase, findDepartment } = require('../lib/database');
const { hashPassword } = require('../lib/security');

const { COLLEGE_HUB_DEPARTMENT, COLLEGE_HUB_NAME, COLLEGE_HUB_EMAIL, COLLEGE_HUB_PASSWORD, COLLEGE_HUB_SEMESTER } = process.env;
if (!COLLEGE_HUB_DEPARTMENT || !COLLEGE_HUB_NAME || !COLLEGE_HUB_EMAIL || !COLLEGE_HUB_PASSWORD || !COLLEGE_HUB_SEMESTER) {
  console.error('Set COLLEGE_HUB_DEPARTMENT, COLLEGE_HUB_NAME, COLLEGE_HUB_EMAIL, COLLEGE_HUB_PASSWORD and COLLEGE_HUB_SEMESTER before running this command.');
  process.exit(1);
}
const department = COLLEGE_HUB_DEPARTMENT.toUpperCase();
if (!findDepartment(department)) throw new Error('Unknown department code. Check the department list in README.md.');
if (!/^Semester\s[1-8]$/i.test(COLLEGE_HUB_SEMESTER)) throw new Error('Semester must be Semester 1 through Semester 8.');
if (COLLEGE_HUB_PASSWORD.length < 10) throw new Error('Password must contain at least 10 characters.');
const email = COLLEGE_HUB_EMAIL.trim().toLowerCase();
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter a valid email address.');
const db = loadDatabase();
if (db.users.some(user => user.email === email)) throw new Error('That email already has an account.');
db.users.push({
  id: crypto.randomUUID(), name: COLLEGE_HUB_NAME.trim(), email,
  passwordHash: hashPassword(COLLEGE_HUB_PASSWORD), role: 'student',
  department, semester: COLLEGE_HUB_SEMESTER, createdAt: new Date().toISOString()
});
saveDatabase(db);
console.log(`Student account created for ${department}, ${COLLEGE_HUB_SEMESTER}: ${email}`);
