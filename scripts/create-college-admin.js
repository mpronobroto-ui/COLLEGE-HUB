#!/usr/bin/env node
'use strict';
require('../lib/env').loadEnv();
const crypto = require('node:crypto');
const { loadDatabaseAsync, saveDatabaseAsync, getCollegeByCode } = require('../lib/database');
const { hashPassword } = require('../lib/security');

async function main() {
  const collegeCode = String(process.env.COLLEGE_CODE || 'DEFAULT').trim().toUpperCase();
  const rawUsername = String(process.env.COLLEGE_ADMIN_USERNAME || '').trim();
  const username = /^[a-z0-9._-]{3,64}$/i.test(rawUsername) ? rawUsername.toLowerCase() : '';
  const password = String(process.env.COLLEGE_ADMIN_PASSWORD || '');
  const name = String(process.env.COLLEGE_ADMIN_NAME || 'College Administrator').trim().slice(0, 120);
  if (username.length < 3 || password.length < 12) throw new Error('Set COLLEGE_ADMIN_USERNAME (at least 3 characters) and COLLEGE_ADMIN_PASSWORD (at least 12 characters).');
  const db = await loadDatabaseAsync();
  const college = getCollegeByCode(db, collegeCode);
  if (!college) throw new Error(`College code ${collegeCode} is not registered.`);
  if (db.users.some(user => (user.collegeId || 'default') === college.id && user.username === username)) throw new Error('That login ID already exists in this college.');
  const admins = db.users.filter(user => (user.collegeId || 'default') === college.id && ['department', 'college_admin'].includes(user.role)).length;
  if (admins >= college.limits.maxTeachers) throw new Error(`This college has reached its configured teacher/staff account limit (${college.limits.maxTeachers}).`);
  const assignments = college.departments.map(branch => ({ department: branch.id, programmeId: '*', semester: '*', section: '*' }));
  db.users.push({
    id: crypto.randomUUID(), collegeId: college.id, name, username,
    passwordHash: hashPassword(password), role: 'college_admin',
    department: college.departments[0].id, section: '*', assignments,
    createdAt: new Date().toISOString()
  });
  await saveDatabaseAsync(db);
  console.log(`College administrator created for ${college.name} (${college.code}).`);
  console.log(`Login ID: ${username}`);
  console.log('Use the college code and private password on the Teacher / staff login tab.');
}
main().catch(error => { console.error(`Administrator creation failed: ${error.message}`); process.exitCode = 1; });
