const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = process.env.COLLEGE_HUB_DATA_DIR
  ? path.resolve(process.env.COLLEGE_HUB_DATA_DIR)
  : path.join(__dirname, '..', 'data');
const DB_FILE = path.join(DATA_DIR, 'college-hub.json');
const FILES_DIR = path.join(DATA_DIR, 'uploads');

const DEPARTMENTS = [
  { id: 'CSE', name: 'Computer Science & Engineering' },
  { id: 'AIML', name: 'Computer Science & Engineering (AI & ML)' },
  { id: 'IT', name: 'Information Technology' },
  { id: 'ECE', name: 'Electronics & Communication Engineering' },
  { id: 'EE', name: 'Electrical Engineering' },
  { id: 'EEE', name: 'Electrical & Electronics Engineering' },
  { id: 'ME', name: 'Mechanical Engineering' },
  { id: 'CE', name: 'Civil Engineering' },
  { id: 'BSH', name: 'Basic Science & Humanities' },
  { id: 'OTHER', name: 'Other' }
];

function emptyDepartmentData(department) {
  return {
    profile: {
      college: process.env.COLLEGE_NAME || 'Your College',
      course: department,
      semester: 'Select your semester',
      year: new Date().getFullYear() + '–' + (new Date().getFullYear() + 1),
      student: ''
    },
    events: [], resources: [], papers: [], suggestions: [], updates: [], attendanceSessions: [], programmes: []
  };
}

function freshDatabase() {
  return {
    schemaVersion: 2,
    users: [],
    departments: Object.fromEntries(DEPARTMENTS.map(d => [d.id, emptyDepartmentData(d.id)])),
    files: [],
    knowledgeDocuments: [],
    emergencyContacts: Object.fromEntries(DEPARTMENTS.map(d => [d.id, { emergency: { name: '', phone: '' }, security: { name: '', phone: '' }, warden: { name: '', phone: '' }, medical: { name: '', phone: '' }, counselling: { name: '', phone: '' }, mapUrl: '', safetyNote: '', offlineRules: '' }])),
    campusSahayakAnalytics: Object.fromEntries(DEPARTMENTS.map(d => [d.id, { queries: 0, unanswered: [], emergencyAlerts: 0, topicCounts: {}, recentEvents: [] }]))
  };
}

function ensureDataFiles() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(FILES_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(DB_FILE, JSON.stringify(freshDatabase(), null, 2), { mode: 0o600 });
  }
}

function normalizeDatabase(parsed) {
  const base = freshDatabase();
  const users = Array.isArray(parsed?.users) ? parsed.users : [];
  const departments = Object.fromEntries(DEPARTMENTS.map(department => {
    const saved = parsed?.departments?.[department.id] || {};
    const departmentData = {
      ...base.departments[department.id],
      ...saved,
      profile: { ...base.departments[department.id].profile, ...(saved.profile || {}) },
      attendanceSessions: Array.isArray(saved.attendanceSessions) ? saved.attendanceSessions : [],
      programmes: Array.isArray(saved.programmes) ? saved.programmes : []
    };

    // Backward-compatible migration: keep older students and attendance records
    // together in one explicitly named programme. Its semester count is inferred
    // from existing records; it is never assumed to be four or eight.
    const legacyUsers = users.filter(user => user.role === 'student' && user.department === department.id && !user.programmeId);
    const legacySessions = departmentData.attendanceSessions.filter(session => !session.programmeId);
    if (legacyUsers.length || legacySessions.length) {
      const legacyId = `legacy-${department.id.toLowerCase()}`;
      let inferredCount = 1;
      for (const value of [
        ...legacyUsers.map(user => user.semester),
        ...legacySessions.map(session => session.semester)
      ]) {
        const match = String(value || '').match(/^Semester\s+(\d+)$/i);
        if (match) inferredCount = Math.max(inferredCount, Number(match[1]));
      }
      let legacyProgramme = departmentData.programmes.find(programme => programme.id === legacyId);
      if (!legacyProgramme) {
        legacyProgramme = {
          id: legacyId,
          name: 'Existing students / course — please configure',
          code: 'LEGACY',
          semesterCount: inferredCount,
          legacy: true
        };
        departmentData.programmes.push(legacyProgramme);
      } else {
        legacyProgramme.semesterCount = Math.max(Number(legacyProgramme.semesterCount) || 1, inferredCount);
      }
      legacyUsers.forEach(user => {
        user.programmeId = legacyProgramme.id;
        user.programmeName = legacyProgramme.name;
      });
      legacySessions.forEach(session => {
        session.programmeId = legacyProgramme.id;
        session.programmeName = legacyProgramme.name;
      });
    }

    // Normalize programme records and discard malformed entries from old or
    // manually edited JSON data before exposing them to the application.
    departmentData.programmes = departmentData.programmes
      .filter(programme => programme && typeof programme === 'object' && typeof programme.id === 'string' && typeof programme.name === 'string')
      .map(programme => ({
        id: programme.id.slice(0, 80),
        name: programme.name.trim().slice(0, 120),
        code: String(programme.code || '').trim().slice(0, 30),
        semesterCount: Math.min(20, Math.max(1, Number.parseInt(programme.semesterCount, 10) || 1)),
        ...(programme.legacy ? { legacy: true } : {})
      }));
    return [department.id, departmentData];
  }));

  // Refresh the display name stored on student records after the programme
  // list has been normalized. Programme IDs remain the stable relationship.
  for (const user of users) {
    if (user.role !== 'student' || !user.programmeId) continue;
    const programme = departments[user.department]?.programmes.find(item => item.id === user.programmeId);
    if (programme) user.programmeName = programme.name;
  }

  return {
    ...base,
    ...(parsed || {}),
    users,
    files: Array.isArray(parsed?.files) ? parsed.files : [],
    knowledgeDocuments: Array.isArray(parsed?.knowledgeDocuments) ? parsed.knowledgeDocuments : [],
    emergencyContacts: { ...base.emergencyContacts, ...(parsed?.emergencyContacts || {}) },
    campusSahayakAnalytics: { ...base.campusSahayakAnalytics, ...(parsed?.campusSahayakAnalytics || {}) },
    departments
  };
}

function loadDatabase() {
  ensureDataFiles();
  try {
    return normalizeDatabase(JSON.parse(fs.readFileSync(DB_FILE, 'utf8')));
  } catch (error) {
    throw new Error(`Cannot read the College Hub database (${error.message}). Back up data/college-hub.json before repairing it.`);
  }
}

function saveDatabase(database) {
  ensureDataFiles();
  const tempFile = DB_FILE + '.tmp';
  fs.writeFileSync(tempFile, JSON.stringify(database, null, 2), { mode: 0o600 });
  fs.renameSync(tempFile, DB_FILE);
}

function supabaseConfig() {
  const url = String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = String(process.env.SUPABASE_SECRET_KEY || '').trim();
  if (!url && !key) return null;
  if (!url || !key) throw new Error('Supabase is only partly configured. Set both SUPABASE_URL and SUPABASE_SECRET_KEY in Render.');
  return {
    url,
    key,
    table: String(process.env.SUPABASE_STATE_TABLE || 'college_hub_state').trim()
  };
}

async function supabaseFetch(config, endpoint, options = {}) {
  const response = await fetch(`${config.url}${endpoint}`, {
    ...options,
    headers: {
      apikey: config.key,
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {})
    }
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 700);
    const hint = response.status === 404 || response.status === 400
      ? ' Check that supabase/setup.sql was run in the Supabase SQL Editor and that the table name is correct.'
      : '';
    throw new Error(`Supabase database request failed (${response.status}). ${detail}${hint}`);
  }
  return response;
}

async function loadDatabaseAsync() {
  const config = supabaseConfig();
  if (!config) return loadDatabase();

  const response = await supabaseFetch(
    config,
    `/rest/v1/${encodeURIComponent(config.table)}?id=eq.main&select=state`
  );
  const rows = await response.json();
  if (Array.isArray(rows) && rows.length && rows[0]?.state) {
    return normalizeDatabase(rows[0].state);
  }

  // First connection: migrate the locally seeded database and any local attachments.
  const initial = loadDatabase();
  const { uploadStoredObject } = require('./storage');
  for (const file of initial.files) {
    if (file.storagePath) continue;
    const localPath = path.join(FILES_DIR, file.id + (file.extension || ''));
    if (!fs.existsSync(localPath)) continue;
    const objectPath = `${file.department}/notes/${file.id}${file.extension || ''}`;
    await uploadStoredObject(objectPath, fs.readFileSync(localPath), file.type || 'application/octet-stream');
    file.storagePath = objectPath;
  }
  const knowledgeDir = path.join(DATA_DIR, 'campus-sahayak');
  for (const doc of initial.knowledgeDocuments) {
    if (doc.storagePath) continue;
    const localPath = path.join(knowledgeDir, doc.id + (doc.extension || ''));
    if (!fs.existsSync(localPath)) continue;
    const objectPath = `${doc.department}/campus-sahayak/${doc.id}${doc.extension || ''}`;
    await uploadStoredObject(objectPath, fs.readFileSync(localPath), doc.type || 'application/octet-stream');
    doc.storagePath = objectPath;
  }
  await saveDatabaseAsync(initial);
  return initial;
}

async function saveDatabaseAsync(database) {
  const config = supabaseConfig();
  if (!config) {
    saveDatabase(database);
    return;
  }
  await supabaseFetch(
    config,
    `/rest/v1/${encodeURIComponent(config.table)}?on_conflict=id`,
    {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({ id: 'main', state: database, updated_at: new Date().toISOString() })
    }
  );
}

function findDepartment(id) {
  return DEPARTMENTS.find(department => department.id === id);
}

module.exports = {
  DATA_DIR, DB_FILE, FILES_DIR, DEPARTMENTS,
  emptyDepartmentData, freshDatabase, loadDatabase, saveDatabase,
  loadDatabaseAsync, saveDatabaseAsync, findDepartment, normalizeDatabase
};
