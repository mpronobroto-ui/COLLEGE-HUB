'use strict';
require('../lib/env').loadEnv();
const crypto = require('node:crypto');
const { loadDatabaseAsync, saveDatabaseAsync, findDepartment } = require('../lib/database');
const { hashPassword } = require('../lib/security');

async function main() {
  const { COLLEGE_HUB_DEPARTMENT, COLLEGE_HUB_NAME, COLLEGE_HUB_EMAIL, COLLEGE_HUB_PASSWORD } = process.env;
  if (!COLLEGE_HUB_DEPARTMENT || !COLLEGE_HUB_NAME || !COLLEGE_HUB_EMAIL || !COLLEGE_HUB_PASSWORD) {
    throw new Error('Set COLLEGE_HUB_DEPARTMENT, COLLEGE_HUB_NAME, COLLEGE_HUB_EMAIL and COLLEGE_HUB_PASSWORD before running this command.');
  }
  const department = COLLEGE_HUB_DEPARTMENT.toUpperCase();
  if (!findDepartment(department)) throw new Error('Unknown department code. Check the department list in README.md.');
  if (COLLEGE_HUB_PASSWORD.length < 10) throw new Error('Password must contain at least 10 characters.');
  const email = COLLEGE_HUB_EMAIL.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter a valid email address.');
  const db = await loadDatabaseAsync();
  if (db.users.some(user => user.email === email)) throw new Error('That email already has an account.');
  db.users.push({
    id: crypto.randomUUID(), name: COLLEGE_HUB_NAME.trim(), email,
    passwordHash: hashPassword(COLLEGE_HUB_PASSWORD), role: 'department',
    department, semester: '', createdAt: new Date().toISOString()
  });
  await saveDatabaseAsync(db);
  console.log(`Department account created for ${department}: ${email}`);
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
