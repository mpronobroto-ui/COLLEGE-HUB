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
    events: [], resources: [], papers: [], suggestions: [], updates: []
  };
}

function freshDatabase() {
  return {
    schemaVersion: 1,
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

function loadDatabase() {
  ensureDataFiles();
  try {
    const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    const base = freshDatabase();
    return {
      ...base,
      ...parsed,
      users: Array.isArray(parsed.users) ? parsed.users : [],
      files: Array.isArray(parsed.files) ? parsed.files : [],
      knowledgeDocuments: Array.isArray(parsed.knowledgeDocuments) ? parsed.knowledgeDocuments : [],
      emergencyContacts: { ...base.emergencyContacts, ...(parsed.emergencyContacts || {}) },
      campusSahayakAnalytics: { ...base.campusSahayakAnalytics, ...(parsed.campusSahayakAnalytics || {}) },
      departments: { ...base.departments, ...(parsed.departments || {}) }
    };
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

function findDepartment(id) {
  return DEPARTMENTS.find(department => department.id === id);
}

module.exports = {
  DATA_DIR, DB_FILE, FILES_DIR, DEPARTMENTS,
  emptyDepartmentData, loadDatabase, saveDatabase, findDepartment
};
