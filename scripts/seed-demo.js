'use strict';
require('../lib/env').loadEnv();

const crypto = require('node:crypto');
const { loadDatabaseAsync, saveDatabaseAsync } = require('../lib/database');
const { hashPassword } = require('../lib/security');

function upsertUser(db, { name, username, passwordHash, role, department, programme, collegeId, assignments }) {
  const existing = db.users.find(user => (user.collegeId || 'default') === (collegeId || 'default') && String(user.username || '').toLowerCase() === username.toLowerCase());
  const record = {
    id: existing?.id || crypto.randomUUID(),
    collegeId: collegeId || 'default',
    name, username: username.toLowerCase(),
    passwordHash,
    role,
    department,
    semester: role === 'student' ? 'Semester 1' : '',
    ...(Array.isArray(assignments) ? { assignments } : {}),
    ...(programme ? {
      programmeId: programme.id,
      programmeName: programme.name
    } : {}),
    createdAt: existing?.createdAt || new Date().toISOString()
  };
  if (existing) Object.assign(existing, record);
  else db.users.push(record);
}

async function main() {
  const usingSupabase = Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SECRET_KEY);
  const demoPassword = process.env.DEMO_PASSWORD || 'CollegeHub-Demo-2026!';
  if (usingSupabase && String(process.env.ENABLE_DEMO_SEED || '').toLowerCase() !== 'true') {
    console.log('Demo seeding skipped for this multi-college deployment. Provision a college administrator and issue real college-specific login IDs instead.');
    return;
  }

  // The default password is only suitable for local evaluation. On a deployed
  // Supabase-backed service, require an owner-controlled secret instead.
  if (usingSupabase && (!process.env.DEMO_PASSWORD || demoPassword.length < 12)) {
    throw new Error('For Supabase deployments, set DEMO_PASSWORD in the server environment to a private password of at least 12 characters before running npm run seed-demo. Do not use the public local-demo password.');
  }

  const db = await loadDatabaseAsync();
  const defaultCollege = db.colleges.find(college => college.id === 'default');
  const aimlBranch = defaultCollege?.departments.find(branch => branch.id === 'AIML');
  if (!aimlBranch) {
    console.log('Demo seeding skipped: the configured default college does not have an AIML branch.');
    return;
  }
  const aimlData = db.departments.AIML || (db.departments.AIML = { programmes: [], events: [], resources: [], papers: [], suggestions: [], updates: [], attendanceSessions: [] });
  const aimlProgrammes = aimlData.programmes || (aimlData.programmes = []);
  let demoProgramme = aimlProgrammes.find(item => item.id === 'demo-btech-aiml');
  if (!demoProgramme) demoProgramme = aimlProgrammes.find(item => item.name === 'BTech CSE (AI & ML)');
  if (!demoProgramme) {
    demoProgramme = { id: 'demo-btech-aiml', name: 'BTech CSE (AI & ML)', code: 'BTECH-AIML', semesterCount: 8 };
    aimlProgrammes.push(demoProgramme);
  }
  if (!aimlProgrammes.some(item => String(item.name).toLowerCase() === 'mca')) {
    aimlProgrammes.push({ id: 'demo-mca', name: 'MCA', code: 'MCA', semesterCount: 4 });
  }

  const passwordHash = hashPassword(demoPassword);
  const departmentAccounts = [
    { name: 'CSE Department Demo', username: 'cse.staff.demo', department: 'CSE' },
    { name: 'AIML Department Demo', username: 'aiml.staff.demo', department: 'AIML' },
    { name: 'ECE Department Demo', username: 'ece.staff.demo', department: 'ECE' }
  ];
  for (const account of departmentAccounts) {
    if (defaultCollege.departments.some(branch => branch.id === account.department)) upsertUser(db, { ...account, passwordHash, role: 'department' });
  }
  const adminBranches = defaultCollege.departments.map(branch => ({ department: branch.id, programmeId: '*', semester: '*', section: '*' }));
  upsertUser(db, { name: 'College Administrator Demo', username: 'admin.demo', passwordHash, role: 'college_admin', department: defaultCollege.departments[0].id, assignments: adminBranches });

  upsertUser(db, {
    name: 'Demo Student',
    username: 'student.demo',
    passwordHash,
    role: 'student',
    department: 'AIML',
    programme: demoProgramme
  });

  const aiml = db.departments.AIML;
  if (aiml.events.length === 0 && aiml.resources.length === 0) {
    aiml.events = [
      { id: 'demo-event-1', title: 'DEMO: CA 2 revision window', date: '2026-12-14', type: 'CA exam', subject: 'Engineering Mathematics', details: 'Illustrative date. Replace with an official department timetable.' }
    ];
    aiml.resources = [
      { id: 'demo-resource-1', title: 'DEMO: Mathematics notes', subject: 'Engineering Mathematics', description: 'Illustrative resource record for testing the student and department views.', tags: 'matrices, rank, eigenvalues', date: '2026-12-06', url: '' }
    ];
    aiml.papers = [
      { id: 'demo-paper-1', title: 'DEMO: Previous CA paper record', subject: 'Engineering Mathematics', description: 'Sample metadata only. Upload a real paper to test attachments.', tags: 'matrices, rank, eigenvalues', ca: 'CA 1', year: '2026', date: '2026-12-01', url: '' }
    ];
    aiml.suggestions = [
      { id: 'demo-suggestion-1', topic: 'Matrix rank and eigenvalues', subject: 'Engineering Mathematics', keywords: 'matrices, rank, eigenvalues' }
    ];
    aiml.updates = [
      { id: 'demo-update-1', title: 'DEMO: Welcome to the AIML department space', category: 'Getting started', message: 'This is sample content for the contest demonstration, not an official college notice.', date: '2026-12-06' }
    ];
  }

  // Crucial: persist via the same storage path the deployed server reads.
  await saveDatabaseAsync(db);
  console.log(`Demo accounts saved to ${usingSupabase ? 'Supabase' : 'local development storage'}.`);
  console.log('Administrator login ID: admin.demo');
  console.log('Department login IDs: cse.staff.demo / aiml.staff.demo / ece.staff.demo (for configured branches)');
  console.log('Student login ID: student.demo');
  console.log(`College code: ${defaultCollege.code}`);
  console.log('Use the private DEMO_PASSWORD value configured by the owner.');
  console.log('These are demonstration accounts only; replace them with verified college accounts before real use.');
}

main().catch(error => {
  console.error(`Demo account setup failed: ${error.message}`);
  process.exitCode = 1;
});
