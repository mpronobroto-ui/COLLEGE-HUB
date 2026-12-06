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

const DEFAULT_COLLEGE_ID = 'default';
const DEFAULT_LIMITS = Object.freeze({ maxTeachers: 300, maxStudents: 10000, maxBranches: 50, maxSectionsPerProgramme: 30 });

function configuredBranches() {
  const configured = String(process.env.COLLEGE_BRANCHES || '').trim();
  if (!configured) return DEPARTMENTS.map(item => ({ ...item }));
  const branches = configured.split(';').map(value => {
    const separator = value.indexOf(':');
    const id = (separator >= 0 ? value.slice(0, separator) : value).trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 30);
    const name = (separator >= 0 ? value.slice(separator + 1) : value).trim().slice(0, 120);
    return id && name ? { id, name } : null;
  }).filter(Boolean);
  if (!branches.length || new Set(branches.map(item => item.id)).size !== branches.length) {
    throw new Error('COLLEGE_BRANCHES must contain unique entries such as CSE:Computer Science;ECE:Electronics.');
  }
  return branches;
}

function configuredLimits() {
  const read = (key, fallback, max) => {
    const raw = process.env[key];
    if (raw === undefined || raw === '') return fallback;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 1 || value > max) throw new Error(`${key} must be a whole number from 1 to ${max}.`);
    return value;
  };
  return {
    maxTeachers: read('COLLEGE_MAX_TEACHERS', DEFAULT_LIMITS.maxTeachers, 100000),
    maxStudents: read('COLLEGE_MAX_STUDENTS', DEFAULT_LIMITS.maxStudents, 1000000),
    maxBranches: read('COLLEGE_MAX_BRANCHES', DEFAULT_LIMITS.maxBranches, 500),
    maxSectionsPerProgramme: read('COLLEGE_MAX_SECTIONS', DEFAULT_LIMITS.maxSectionsPerProgramme, 200)
  };
}

function defaultCollege() {
  const departments = configuredBranches();
  const limits = configuredLimits();
  if (departments.length > limits.maxBranches) throw new Error('COLLEGE_BRANCHES contains more branches than COLLEGE_MAX_BRANCHES permits.');
  return {
    id: DEFAULT_COLLEGE_ID,
    code: String(process.env.COLLEGE_CODE || 'DEFAULT').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 30),
    name: String(process.env.COLLEGE_NAME || 'Your College').trim().slice(0, 160),
    departments, limits,
    createdAt: new Date().toISOString()
  };
}

function tenantDepartmentKey(collegeId, departmentId) {
  return !collegeId || collegeId === DEFAULT_COLLEGE_ID
    ? String(departmentId)
    : `${String(collegeId)}::${String(departmentId)}`;
}

function emptyDepartmentData(department, collegeName = process.env.COLLEGE_NAME || 'Your College') {
  return {
    profile: {
      college: collegeName,
      course: department,
      semester: 'Select your semester',
      year: new Date().getFullYear() + '–' + (new Date().getFullYear() + 1),
      student: ''
    },
    events: [], resources: [], papers: [], suggestions: [], updates: [], attendanceSessions: [], programmes: []
  };
}

function emptyEmergencyContacts() {
  return { emergency: { name: '', phone: '' }, security: { name: '', phone: '' }, warden: { name: '', phone: '' }, medical: { name: '', phone: '' }, counselling: { name: '', phone: '' }, mapUrl: '', safetyNote: '', offlineRules: '' };
}
function emptyAnalytics() { return { queries: 0, unanswered: [], emergencyAlerts: 0, topicCounts: {}, recentEvents: [] }; }
function freshDatabase() {
  const college = defaultCollege();
  return {
    schemaVersion: 4,
    colleges: [college],
    users: [],
    departments: Object.fromEntries(college.departments.map(d => [d.id, emptyDepartmentData(d.name, college.name)])),
    files: [], knowledgeDocuments: [],
    emergencyContacts: Object.fromEntries(college.departments.map(d => [d.id, emptyEmergencyContacts()])),
    campusSahayakAnalytics: Object.fromEntries(college.departments.map(d => [d.id, emptyAnalytics()]))
  };
}

function normalizeBranches(college) {
  const raw = Array.isArray(college.departments) ? college.departments : (Array.isArray(college.branches) ? college.branches : DEPARTMENTS);
  const seen = new Set();
  const branches = raw.map(item => {
    const id = String(item?.id || item?.code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 30);
    const name = String(item?.name || id).trim().slice(0, 120);
    if (!id || !name || seen.has(id)) return null;
    seen.add(id);
    return { id, name };
  }).filter(Boolean);
  return branches.length ? branches : DEPARTMENTS.map(item => ({ ...item }));
}

function normalizeDatabase(parsed) {
  const base = freshDatabase();
  const rawColleges = Array.isArray(parsed?.colleges) ? parsed.colleges : [];
  const collegesById = new Map();
  const envDefault = defaultCollege();
  for (const raw of rawColleges) {
    if (!raw || typeof raw !== 'object') continue;
    const id = String(raw.id || '').trim().slice(0, 80);
    const code = String(raw.code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 30);
    const name = String(raw.name || '').trim().slice(0, 160);
    if (!id || !code || !name || collegesById.has(id)) continue;
    const limits = raw.limits && typeof raw.limits === 'object' ? raw.limits : {};
    collegesById.set(id, {
      id, code, name, departments: normalizeBranches(raw),
      limits: {
        maxTeachers: Math.max(1, Math.min(100000, Number(limits.maxTeachers) || DEFAULT_LIMITS.maxTeachers)),
        maxStudents: Math.max(1, Math.min(1000000, Number(limits.maxStudents) || DEFAULT_LIMITS.maxStudents)),
        maxBranches: Math.max(1, Math.min(500, Number(limits.maxBranches) || DEFAULT_LIMITS.maxBranches)),
        maxSectionsPerProgramme: Math.max(1, Math.min(200, Number(limits.maxSectionsPerProgramme) || DEFAULT_LIMITS.maxSectionsPerProgramme))
      },
      createdAt: raw.createdAt || new Date().toISOString()
    });
  }
  if (!collegesById.has(DEFAULT_COLLEGE_ID)) collegesById.set(DEFAULT_COLLEGE_ID, envDefault);
  else if (rawColleges.length === 0) collegesById.set(DEFAULT_COLLEGE_ID, envDefault);
  const colleges = [...collegesById.values()];
  const users = Array.isArray(parsed?.users) ? parsed.users : [];
  const userNames = new Set();
  for (const user of users) {
    user.collegeId = String(user.collegeId || DEFAULT_COLLEGE_ID);
    if (!collegesById.has(user.collegeId)) user.collegeId = DEFAULT_COLLEGE_ID;
    let username = String(user.username || (user.email ? user.email.split('@')[0] : '') || `user-${String(user.id || '').slice(0, 8)}`).trim().toLowerCase();
    username = username.replace(/[^a-z0-9._-]/g, '').slice(0, 64) || `user-${String(user.id || '').slice(0, 8)}`;
    const key = `${user.collegeId}:${username}`;
    if (userNames.has(key)) username = `${username}-${String(user.id || '').slice(0, 6).toLowerCase()}`;
    userNames.add(`${user.collegeId}:${username}`);
    user.username = username;
    delete user.email; // legacy email addresses are migrated to a Login ID, then removed from the account record.
    user.role = user.role === 'teacher' ? 'department' : user.role;
    user.section = String(user.section || (user.role === 'student' ? 'A' : '*')).trim().slice(0, 30);
    if (Array.isArray(user.assignments)) user.assignments = user.assignments.map(item => ({
      department: String(item.department || user.department || '').trim().toUpperCase(),
      programmeId: String(item.programmeId || '*'),
      semester: String(item.semester || '*'),
      section: String(item.section || '*').trim().slice(0, 30)
    }));
  }

  const departments = { ...(parsed?.departments || {}) };
  const emergencyContacts = { ...(parsed?.emergencyContacts || {}) };
  const campusSahayakAnalytics = { ...(parsed?.campusSahayakAnalytics || {}) };
  for (const college of colleges) {
    for (const branch of college.departments) {
      const key = tenantDepartmentKey(college.id, branch.id);
      const saved = departments[key] || (college.id === DEFAULT_COLLEGE_ID ? departments[branch.id] : null) || {};
      const state = {
        ...emptyDepartmentData(branch.id, college.name), ...saved,
        profile: { ...emptyDepartmentData(branch.id, college.name).profile, ...(saved.profile || {}), college: college.name, course: branch.name },
        events: Array.isArray(saved.events) ? saved.events : [],
        resources: Array.isArray(saved.resources) ? saved.resources : [],
        papers: Array.isArray(saved.papers) ? saved.papers : [],
        suggestions: Array.isArray(saved.suggestions) ? saved.suggestions : [],
        updates: Array.isArray(saved.updates) ? saved.updates : [],
        attendanceSessions: Array.isArray(saved.attendanceSessions) ? saved.attendanceSessions : [],
        programmes: Array.isArray(saved.programmes) ? saved.programmes : []
      };
      const legacyUsers = users.filter(user => user.collegeId === college.id && user.role === 'student' && user.department === branch.id && !user.programmeId);
      const legacySessions = state.attendanceSessions.filter(session => !session.programmeId);
      if (legacyUsers.length || legacySessions.length) {
        const legacyId = `legacy-${branch.id.toLowerCase()}`;
        let inferredCount = 1;
        for (const value of [...legacyUsers.map(user => user.semester), ...legacySessions.map(session => session.semester)]) {
          const match = String(value || '').match(/^Semester\s+(\d+)$/i);
          if (match) inferredCount = Math.max(inferredCount, Number(match[1]));
        }
        let legacyProgramme = state.programmes.find(programme => programme.id === legacyId);
        if (!legacyProgramme) {
          legacyProgramme = { id: legacyId, name: 'Existing students / course — please configure', code: 'LEGACY', semesterCount: inferredCount, sections: ['A'], legacy: true };
          state.programmes.push(legacyProgramme);
        } else legacyProgramme.semesterCount = Math.max(Number(legacyProgramme.semesterCount) || 1, inferredCount);
        legacyUsers.forEach(user => { user.programmeId = legacyProgramme.id; user.programmeName = legacyProgramme.name; });
        legacySessions.forEach(session => { session.programmeId = legacyProgramme.id; session.programmeName = legacyProgramme.name; session.section ||= 'A'; });
      }
      state.programmes = state.programmes.filter(item => item && typeof item === 'object' && typeof item.id === 'string' && typeof item.name === 'string').map(item => ({
        id: item.id.slice(0, 80), name: item.name.trim().slice(0, 120), code: String(item.code || '').trim().slice(0, 30),
        semesterCount: Math.min(20, Math.max(1, Number.parseInt(item.semesterCount, 10) || 1)),
        sections: [...new Set((Array.isArray(item.sections) && item.sections.length ? item.sections : ['A']).map(section => String(section).trim().toUpperCase().slice(0, 30)).filter(Boolean))].slice(0, college.limits.maxSectionsPerProgramme),
        ...(item.legacy ? { legacy: true } : {})
      }));
      departments[key] = state;
      emergencyContacts[key] = emergencyContacts[key] || emptyEmergencyContacts();
      campusSahayakAnalytics[key] = campusSahayakAnalytics[key] || emptyAnalytics();
    }
  }

  for (const user of users) {
    const college = collegesById.get(user.collegeId);
    if (!college.departments.some(branch => branch.id === user.department)) user.department = college.departments[0]?.id || DEPARTMENTS[0].id;
    if (user.role === 'student' && user.programmeId) {
      const state = departments[tenantDepartmentKey(user.collegeId, user.department)];
      const programme = state?.programmes.find(item => item.id === user.programmeId);
      if (programme) {
        user.programmeName = programme.name;
        if (!programme.sections.includes(user.section)) user.section = programme.sections[0] || 'A';
      }
    }
  }

  const files = Array.isArray(parsed?.files) ? parsed.files : [];
  files.forEach(item => { item.collegeId ||= DEFAULT_COLLEGE_ID; });
  const knowledgeDocuments = Array.isArray(parsed?.knowledgeDocuments) ? parsed.knowledgeDocuments : [];
  knowledgeDocuments.forEach(item => { item.collegeId ||= DEFAULT_COLLEGE_ID; });
  return {
    ...base, ...(parsed || {}), schemaVersion: 4, colleges, users, departments,
    files, knowledgeDocuments, emergencyContacts, campusSahayakAnalytics
  };
}

function ensureDataFiles() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(FILES_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) fs.writeFileSync(DB_FILE, JSON.stringify(freshDatabase(), null, 2), { mode: 0o600 });
}
function loadDatabase() {
  ensureDataFiles();
  try { return normalizeDatabase(JSON.parse(fs.readFileSync(DB_FILE, 'utf8'))); }
  catch (error) { throw new Error(`Cannot read the College Hub database (${error.message}). Back up data/college-hub.json before repairing it.`); }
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
  return { url, key, table: String(process.env.SUPABASE_STATE_TABLE || 'college_hub_state').trim() };
}
async function supabaseFetch(config, endpoint, options = {}) {
  const response = await fetch(`${config.url}${endpoint}`, {
    ...options,
    headers: { apikey: config.key, ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) }
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 700);
    const hint = response.status === 404 || response.status === 400 ? ' Check that supabase/setup.sql was run in the Supabase SQL Editor and that the table name is correct.' : '';
    throw new Error(`Supabase database request failed (${response.status}). ${detail}${hint}`);
  }
  return response;
}
async function loadDatabaseAsync() {
  const config = supabaseConfig();
  if (!config) return loadDatabase();
  const response = await supabaseFetch(config, `/rest/v1/${encodeURIComponent(config.table)}?id=eq.main&select=state`);
  const rows = await response.json();
  if (Array.isArray(rows) && rows.length && rows[0]?.state) return normalizeDatabase(rows[0].state);
  const initial = loadDatabase();
  const { uploadStoredObject } = require('./storage');
  for (const file of initial.files) {
    if (file.storagePath) continue;
    const localPath = path.join(FILES_DIR, file.id + (file.extension || ''));
    if (!fs.existsSync(localPath)) continue;
    const objectPath = `${file.collegeId || DEFAULT_COLLEGE_ID}/${file.department}/notes/${file.id}${file.extension || ''}`;
    await uploadStoredObject(objectPath, fs.readFileSync(localPath), file.type || 'application/octet-stream');
    file.storagePath = objectPath;
  }
  for (const doc of initial.knowledgeDocuments) {
    if (doc.storagePath) continue;
    const localPath = path.join(DATA_DIR, 'campus-sahayak', doc.id + (doc.extension || ''));
    if (!fs.existsSync(localPath)) continue;
    const objectPath = `${doc.collegeId || DEFAULT_COLLEGE_ID}/${doc.department}/campus-sahayak/${doc.id}${doc.extension || ''}`;
    await uploadStoredObject(objectPath, fs.readFileSync(localPath), doc.type || 'application/octet-stream');
    doc.storagePath = objectPath;
  }
  await saveDatabaseAsync(initial);
  return initial;
}
async function saveDatabaseAsync(database) {
  const config = supabaseConfig();
  if (!config) return saveDatabase(database);
  await supabaseFetch(config, `/rest/v1/${encodeURIComponent(config.table)}?on_conflict=id`, {
    method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ id: 'main', state: database, updated_at: new Date().toISOString() })
  });
}
function getCollegeById(db, collegeId) { return (db.colleges || []).find(item => item.id === (collegeId || DEFAULT_COLLEGE_ID)) || null; }
function getCollegeByCode(db, code) { const normalized = String(code || '').trim().toUpperCase(); return (db.colleges || []).find(item => item.code === normalized) || null; }
function tenantDepartmentKeyForUser(user) { return tenantDepartmentKey(user.collegeId || DEFAULT_COLLEGE_ID, user.department); }
function getDepartmentData(db, collegeId, departmentId) {
  const college = getCollegeById(db, collegeId);
  return db.departments[tenantDepartmentKey(college?.id || DEFAULT_COLLEGE_ID, departmentId)] || emptyDepartmentData(departmentId, college?.name);
}
function setDepartmentData(db, collegeId, departmentId, value) {
  const college = getCollegeById(db, collegeId);
  db.departments[tenantDepartmentKey(college?.id || DEFAULT_COLLEGE_ID, departmentId)] = value;
}
function findDepartment(id, collegeId, db) {
  const college = db ? getCollegeById(db, collegeId) : null;
  return (college?.departments || DEPARTMENTS).find(department => department.id === id);
}
module.exports = {
  DATA_DIR, FILES_DIR, DEPARTMENTS, DEFAULT_COLLEGE_ID, DEFAULT_LIMITS,
  freshDatabase, normalizeDatabase, loadDatabase, saveDatabase, loadDatabaseAsync, saveDatabaseAsync,
  findDepartment, emptyDepartmentData, tenantDepartmentKey, tenantDepartmentKeyForUser,
  getCollegeById, getCollegeByCode, getDepartmentData, setDepartmentData
};
