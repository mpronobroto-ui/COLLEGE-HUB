'use strict';
require('../lib/env').loadEnv();
const crypto = require('node:crypto');
const { loadDatabaseAsync, saveDatabaseAsync, getCollegeByCode } = require('../lib/database');
const { hashPassword } = require('../lib/security');

async function main() {
  const collegeCode = String(process.env.COLLEGE_CODE || 'DEFAULT').trim().toUpperCase();
  const { COLLEGE_HUB_DEPARTMENT, COLLEGE_HUB_NAME, COLLEGE_HUB_USERNAME, COLLEGE_HUB_PASSWORD } = process.env;
  if (!COLLEGE_HUB_DEPARTMENT || !COLLEGE_HUB_NAME || !COLLEGE_HUB_USERNAME || !COLLEGE_HUB_PASSWORD) throw new Error('Set COLLEGE_HUB_DEPARTMENT, COLLEGE_HUB_NAME, COLLEGE_HUB_USERNAME and COLLEGE_HUB_PASSWORD.');
  if (COLLEGE_HUB_PASSWORD.length < 12) throw new Error('Password must contain at least 12 characters.');
  const username = /^[a-z0-9._-]{3,64}$/i.test(COLLEGE_HUB_USERNAME.trim()) ? COLLEGE_HUB_USERNAME.trim().toLowerCase() : ''; 
  if (username.length < 3) throw new Error('Login ID must contain at least 3 letters or numbers.');
  const db = await loadDatabaseAsync();
  const college = getCollegeByCode(db, collegeCode);
  if (!college) throw new Error(`College code ${collegeCode} is not registered.`);
  const department = COLLEGE_HUB_DEPARTMENT.toUpperCase();
  if (!college.departments.some(item => item.id === department)) throw new Error(`Branch ${department} is not configured for ${college.name}.`);
  if (db.users.some(user => (user.collegeId || 'default') === college.id && user.username === username)) throw new Error('That login ID already exists in this college.');
  const teacherCount = db.users.filter(user => (user.collegeId || 'default') === college.id && ['department', 'college_admin'].includes(user.role)).length;
  if (teacherCount >= college.limits.maxTeachers) throw new Error(`This college has reached its teacher/staff account limit (${college.limits.maxTeachers}).`);
  let assignments;
  try { assignments = process.env.COLLEGE_HUB_ASSIGNMENTS ? JSON.parse(process.env.COLLEGE_HUB_ASSIGNMENTS) : [{ department, section: '*' }]; }
  catch { throw new Error('COLLEGE_HUB_ASSIGNMENTS must be valid JSON.'); }
  if (!Array.isArray(assignments) || !assignments.length || assignments.some(item => !college.departments.some(branch => branch.id === String(item.department || department).toUpperCase()))) throw new Error('Assignments must be a non-empty JSON array of configured branch / programme / semester / section scopes.');
  const normalizedAssignments = assignments.map(item => ({ department: String(item.department || department).toUpperCase(), programmeId: String(item.programmeId || '*'), semester: String(item.semester || '*'), section: String(item.section || '*').toUpperCase() }));
  db.users.push({ id: crypto.randomUUID(), collegeId: college.id, name: COLLEGE_HUB_NAME.trim().slice(0, 120), username, passwordHash: hashPassword(COLLEGE_HUB_PASSWORD), role: 'department', department, assignments: normalizedAssignments, section: '*', createdAt: new Date().toISOString() });
  await saveDatabaseAsync(db);
  console.log(`Teacher/staff account created for ${college.code} / ${department}: ${username}`);
  console.log(`Assigned workspaces: ${normalizedAssignments.map(item => `${item.department}/${item.programmeId}/${item.semester}/${item.section}`).join('; ')}`);
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
