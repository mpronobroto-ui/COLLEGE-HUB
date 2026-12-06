'use strict';
require('../lib/env').loadEnv();
const crypto = require('node:crypto');
const { loadDatabaseAsync, saveDatabaseAsync, tenantDepartmentKey, emptyDepartmentData, DEFAULT_LIMITS } = require('../lib/database');
const { hashPassword } = require('../lib/security');

function positiveInt(value, fallback, max) {
  const number = Number(value || fallback);
  if (!Number.isInteger(number) || number < 1 || number > max) throw new Error(`A configured capacity must be a whole number from 1 to ${max}.`);
  return number;
}

async function main() {
  // This command provisions the tenant used by the deployed Render app. Refuse
  // local-only setup so a successful-looking command cannot create an account
  // that is invisible to the Supabase-backed deployment.
  if (!String(process.env.SUPABASE_URL || '').trim() || !String(process.env.SUPABASE_SECRET_KEY || '').trim()) {
    throw new Error('Supabase is not configured. Set SUPABASE_URL and SUPABASE_SECRET_KEY in .env before running npm run create-college. This command must write to the same Supabase project used by Render.');
  }
  const code = String(process.env.NEW_COLLEGE_CODE || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 30);
  const name = String(process.env.NEW_COLLEGE_NAME || '').trim().slice(0, 160);
  const rawAdminUsername = String(process.env.NEW_COLLEGE_ADMIN_USERNAME || '').trim();
  const adminUsername = /^[a-z0-9._-]{3,64}$/i.test(rawAdminUsername) ? rawAdminUsername.toLowerCase() : '';
  const adminPassword = String(process.env.NEW_COLLEGE_ADMIN_PASSWORD || '');
  const rawBranches = String(process.env.NEW_COLLEGE_BRANCHES || '').split(';').map(value => value.trim()).filter(Boolean);
  if (!code || !name || !adminUsername || !adminPassword || !rawBranches.length) {
    throw new Error('Set NEW_COLLEGE_CODE, NEW_COLLEGE_NAME, NEW_COLLEGE_BRANCHES, NEW_COLLEGE_ADMIN_USERNAME and NEW_COLLEGE_ADMIN_PASSWORD. Branch format: CSE:Computer Science;ECE:Electronics.');
  }
  if (adminPassword.length < 12) throw new Error('The initial college-admin password must be at least 12 characters.');
  const departments = rawBranches.map(value => {
    const split = value.indexOf(':');
    const id = (split >= 0 ? value.slice(0, split) : value).trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 30);
    const branchName = (split >= 0 ? value.slice(split + 1) : value).trim().slice(0, 120);
    if (!id || !branchName) throw new Error(`Invalid branch definition: ${value}`);
    return { id, name: branchName };
  });
  if (new Set(departments.map(item => item.id)).size !== departments.length) throw new Error('Branch codes must be unique within a college.');
  const limits = {
    maxTeachers: positiveInt(process.env.NEW_COLLEGE_MAX_TEACHERS, DEFAULT_LIMITS.maxTeachers, 100000),
    maxStudents: positiveInt(process.env.NEW_COLLEGE_MAX_STUDENTS, DEFAULT_LIMITS.maxStudents, 1000000),
    maxBranches: positiveInt(process.env.NEW_COLLEGE_MAX_BRANCHES, Math.max(50, departments.length), 500),
    maxSectionsPerProgramme: positiveInt(process.env.NEW_COLLEGE_MAX_SECTIONS, DEFAULT_LIMITS.maxSectionsPerProgramme, 200)
  };
  if (departments.length > limits.maxBranches) throw new Error(`This college has ${departments.length} branches, above its configured limit of ${limits.maxBranches}.`);

  const db = await loadDatabaseAsync();
  if (db.colleges.some(item => item.code === code && item.id !== 'default')) throw new Error(`College code ${code} is already registered.`);
  const now = new Date().toISOString();
  // On a genuinely empty first install, turn the built-in placeholder tenant
  // into the real college. This prevents an extra 'Your College' entry in the
  // login dropdown. If the default tenant already has accounts or other tenants
  // exist, provision a separate tenant and preserve existing data.
  const defaultTenant = db.colleges.find(item => item.id === 'default');
  const defaultTenantHasUsers = db.users.some(user => (user.collegeId || 'default') === 'default');
  const otherTenantExists = db.colleges.some(item => item.id !== 'default');
  const reuseDefaultTenant = Boolean(defaultTenant && !defaultTenantHasUsers && !otherTenantExists);
  const id = reuseDefaultTenant ? 'default' : crypto.randomUUID();
  const college = { id, code, name, departments, limits, createdAt: now };
  if (reuseDefaultTenant) Object.assign(defaultTenant, college);
  else db.colleges.push(college);
  for (const branch of departments) {
    const key = tenantDepartmentKey(id, branch.id);
    db.departments[key] = emptyDepartmentData(branch.id, name);
    db.emergencyContacts[key] = { emergency: { name: '', phone: '' }, security: { name: '', phone: '' }, warden: { name: '', phone: '' }, medical: { name: '', phone: '' }, counselling: { name: '', phone: '' }, mapUrl: '', safetyNote: '', offlineRules: '' };
    db.campusSahayakAnalytics[key] = { queries: 0, unanswered: [], emergencyAlerts: 0, topicCounts: {}, recentEvents: [] };
  }
  if (db.users.some(user => (user.collegeId || 'default') === id && user.username === adminUsername)) throw new Error('The initial admin login ID already exists.');
  const adminBranch = departments[0].id;
  db.users.push({
    id: crypto.randomUUID(), collegeId: id, name: `${name} Administrator`, username: adminUsername,
    passwordHash: hashPassword(adminPassword), role: 'college_admin', department: adminBranch,
    assignments: departments.map(branch => ({ department: branch.id, programmeId: '*', semester: '*', section: '*' })),
    section: '*', createdAt: new Date().toISOString()
  });
  await saveDatabaseAsync(db);
  console.log(`College created: ${name} (${code})`);
  console.log(`Branches: ${departments.map(item => item.id).join(', ')}`);
  console.log(`Capacity limits: ${limits.maxTeachers} teachers, ${limits.maxStudents} students, ${limits.maxBranches} branches, ${limits.maxSectionsPerProgramme} sections per programme.`);
  console.log(`Initial administrator login ID: ${adminUsername}`);
  console.log('Use the college code and password on the College Hub sign-in page. Keep the password private.');
}
main().catch(error => { console.error(`College provisioning failed: ${error.message}`); process.exitCode = 1; });
