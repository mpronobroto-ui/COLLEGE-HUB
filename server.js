'use strict';

require('./lib/env').loadEnv();

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { URL } = require('node:url');
const {
  DATA_DIR, FILES_DIR, DEPARTMENTS, loadDatabaseAsync, saveDatabaseAsync,
  findDepartment, emptyDepartmentData
} = require('./lib/database');
const { isRemoteStorageEnabled, uploadStoredObject, downloadStoredObject, deleteStoredObject } = require('./lib/storage');
const { hashPassword, verifyPassword, publicUser, canAccessDepartment } = require('./lib/security');
const {
  NOT_VERIFIED, indexDocument, extractDocument, makeChunks, rankChunks, detectLanguage, detectUrgency,
  emergencyMessage, toSafeContact, excerptFor, generateGroundedAnswer
} = require('./lib/campus-sahayak');

const HOST = process.env.HOST || '0.0.0.0';
const PORT = Number(process.env.PORT || 8080);
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const sessions = new Map();
const loginAttempts = new Map();
const MAX_JSON_BYTES = 15 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const MAX_KNOWLEDGE_UPLOAD_BYTES = 8 * 1024 * 1024;
const KNOWLEDGE_DIR = path.join(DATA_DIR, 'campus-sahayak');
const campusChatLimits = new Map();
const STATIC_ROOT = path.resolve(__dirname);
const PUBLIC_FRONTEND_FILES = new Set(['/index.html', '/styles.css', '/matcher.js', '/calendar.js', '/auth.js', '/app.js', '/campus-sahayak.js', '/offline-emergency.js', '/manifest.webmanifest', '/college-hub.svg', '/sw.js']);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8'
};
const ALLOWED_UPLOADS = new Set([
  'application/pdf', 'image/png', 'image/jpeg', 'text/plain',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/msword', 'application/vnd.ms-powerpoint', 'application/vnd.ms-excel'
]);

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders
  });
  res.end(body);
}

function parseCookies(header = '') {
  return Object.fromEntries(header.split(';').map(part => part.trim()).filter(Boolean).map(part => {
    const index = part.indexOf('=');
    return index < 0 ? [part, ''] : [part.slice(0, index), decodeURIComponent(part.slice(index + 1))];
  }));
}

function readJson(req, limit = MAX_JSON_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', chunk => {
      total += chunk.length;
      if (total > limit) {
        reject(Object.assign(new Error('Request is too large.'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { reject(Object.assign(new Error('Request body must be valid JSON.'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

async function getSessionUser(req) {
  const cookies = parseCookies(req.headers.cookie || '');
  const token = cookies.ch_session;
  if (!token) return null;
  const session = sessions.get(token);
  if (!session || session.expiresAt < Date.now()) {
    sessions.delete(token);
    return null;
  }
  session.expiresAt = Date.now() + SESSION_TTL_MS;
  const db = await loadDatabaseAsync();
  return db.users.find(user => user.id === session.userId) || null;
}

async function authRequired(req, res) {
  const user = await getSessionUser(req);
  if (!user) {
    sendJson(res, 401, { error: 'Please sign in to continue.' });
    return null;
  }
  return user;
}

function setSession(res, user, req) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { userId: user.id, expiresAt: Date.now() + SESSION_TTL_MS });
  const secure = req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted;
  res.setHeader('Set-Cookie', `ch_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${secure ? '; Secure' : ''}`);
}

function clearSession(req, res) {
  const cookies = parseCookies(req.headers.cookie || '');
  if (cookies.ch_session) sessions.delete(cookies.ch_session);
  const secure = req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted;
  res.setHeader('Set-Cookie', `ch_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure ? '; Secure' : ''}`);
}

function isRateLimited(req, email) {
  const ip = req.socket.remoteAddress || 'unknown';
  const key = `${ip}:${String(email || '').toLowerCase()}`;
  const now = Date.now();
  const attempt = loginAttempts.get(key) || { count: 0, firstAt: now };
  if (now - attempt.firstAt > 15 * 60 * 1000) {
    loginAttempts.set(key, { count: 0, firstAt: now });
    return false;
  }
  return attempt.count >= 8;
}

function recordFailedLogin(req, email) {
  const ip = req.socket.remoteAddress || 'unknown';
  const key = `${ip}:${String(email || '').toLowerCase()}`;
  const now = Date.now();
  const attempt = loginAttempts.get(key) || { count: 0, firstAt: now };
  if (now - attempt.firstAt > 15 * 60 * 1000) {
    loginAttempts.set(key, { count: 1, firstAt: now });
  } else {
    attempt.count += 1;
    loginAttempts.set(key, attempt);
  }
}


function requireSameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    const host = String(req.headers.host || '').toLowerCase();
    return parsed.host.toLowerCase() === host;
  } catch { return false; }
}

function safeDocumentName(value) {
  const name = path.basename(String(value || 'official-document')).replace(/[\r\n"\\<>]/g, '_').trim().slice(0, 160);
  return name || 'official-document';
}

function publicKnowledgeDocument(doc) {
  return {
    id: doc.id, name: doc.name, type: doc.type, size: doc.size,
    uploadedAt: doc.uploadedAt, uploadedBy: doc.uploadedBy,
    chunkCount: Array.isArray(doc.chunks) ? doc.chunks.length : 0,
    pageMode: doc.pageMode || 'unknown',
    embeddingStatus: doc.embeddingStatus || 'not-configured'
  };
}

function cleanContact(value) {
  const contact = value && typeof value === 'object' ? value : {};
  const name = String(contact.name || '').trim().slice(0, 100);
  const phone = String(contact.phone || '').trim().slice(0, 40);
  return { name, phone };
}

function sanitizeEmergencyContacts(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Object.assign(new Error('Invalid emergency contact settings.'), { status: 400 });
  const result = {
    emergency: cleanContact(input.emergency),
    security: cleanContact(input.security),
    warden: cleanContact(input.warden),
    medical: cleanContact(input.medical),
    counselling: cleanContact(input.counselling),
    mapUrl: String(input.mapUrl || '').trim().slice(0, 500),
    safetyNote: String(input.safetyNote || '').trim().slice(0, 700),
    offlineRules: String(input.offlineRules || '').trim().slice(0, 1600)
  };
  if (result.mapUrl) {
    let map;
    try { map = new URL(result.mapUrl); } catch { throw Object.assign(new Error('Enter a valid Google Maps URL.'), { status: 400 }); }
    const validHost = ['google.com', 'www.google.com', 'maps.google.com', 'goo.gl'].includes(map.hostname.toLowerCase());
    if (map.protocol !== 'https:' || !validHost || !(/maps|goo\.gl/.test(map.hostname + map.pathname))) throw Object.assign(new Error('Enter a secure Google Maps link.'), { status: 400 });
  }
  return result;
}

function recordCampusQuery(db, department, entry) {
  const analytics = db.campusSahayakAnalytics[department] || { queries: 0, unanswered: [], emergencyAlerts: 0, topicCounts: {}, recentEvents: [] };
  analytics.queries += 1;
  if (entry.urgency) analytics.emergencyAlerts += 1;
  const topic = String(entry.topic || 'general').slice(0, 40);
  analytics.topicCounts[topic] = (analytics.topicCounts[topic] || 0) + 1;
  if (entry.unanswered) {
    analytics.unanswered = Array.isArray(analytics.unanswered) ? analytics.unanswered : [];
    analytics.unanswered.unshift({ question: String(entry.question || '').slice(0, 240), at: new Date().toISOString() });
    analytics.unanswered = analytics.unanswered.slice(0, 30);
  }
  analytics.recentEvents = Array.isArray(analytics.recentEvents) ? analytics.recentEvents : [];
  analytics.recentEvents.unshift({ type: entry.urgency || (entry.unanswered ? 'unanswered' : 'query'), at: new Date().toISOString() });
  analytics.recentEvents = analytics.recentEvents.slice(0, 50);
  db.campusSahayakAnalytics[department] = analytics;
}

function classifyTopic(question) {
  const q = String(question || '').toLowerCase();
  const groups = [
    ['hostel', /hostel|warden|छात्रावास/], ['fees', /fee|fees|payment|tuition|शुल्क|फीस/],
    ['scholarships', /scholarship|stipend|छात्रवृत्ति/], ['exams', /exam|ca |semester|assessment|परिक्षा|परीक्षा/],
    ['academics', /syllabus|attendance|class|academic|पाठ्यक्रम|उपस्थिति/],
    ['facilities', /library|laboratory|lab |canteen|transport|facility|सुविधा/],
    ['clubs-events', /club|event|fest|society|कार्यक्रम/]
  ];
  return groups.find(([, pattern]) => pattern.test(q))?.[0] || 'general';
}

function chatRateLimited(userId) {
  const now = Date.now();
  const current = campusChatLimits.get(userId) || { count: 0, start: now };
  if (now - current.start > 60_000) { campusChatLimits.set(userId, { count: 1, start: now }); return false; }
  current.count += 1;
  campusChatLimits.set(userId, current);
  return current.count > 20;
}

async function saveKnowledgeDocument(user, body, existingId = null) {
  const name = safeDocumentName(body.name);
  const extension = path.extname(name).toLowerCase();
  const allowed = {
    '.pdf': 'application/pdf',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.txt': 'text/plain'
  };
  if (!allowed[extension]) throw Object.assign(new Error('Only PDF, DOCX and TXT files are supported.'), { status: 400 });
  const dataUrl = String(body.dataUrl || '');
  const match = dataUrl.match(/^data:([^;,]+);base64,([A-Za-z0-9+/=]+)$/);
  if (!match) throw Object.assign(new Error('The uploaded document data is invalid.'), { status: 400 });
  const type = allowed[extension];
  if (match[1].toLowerCase() !== type) throw Object.assign(new Error('The file content type does not match its extension.'), { status: 400 });
  const buffer = Buffer.from(match[2], 'base64');
  if (!buffer.length || buffer.length > MAX_KNOWLEDGE_UPLOAD_BYTES) throw Object.assign(new Error('Knowledge documents must be smaller than 8 MB.'), { status: 413 });
  if (extension === '.pdf' && buffer.subarray(0, 5).toString('ascii') !== '%PDF-') throw Object.assign(new Error('The uploaded file is not a valid PDF.'), { status: 400 });
  if (extension === '.docx' && buffer.subarray(0, 2).toString('ascii') !== 'PK') throw Object.assign(new Error('The uploaded file is not a valid DOCX file.'), { status: 400 });
  if (extension === '.txt' && buffer.includes(0)) throw Object.assign(new Error('TXT file must be plain UTF-8 text.'), { status: 400 });

  const indexed = await indexDocument(buffer, name, type);
  const id = existingId || crypto.randomUUID();
  const db = await loadDatabaseAsync();
  const old = existingId ? db.knowledgeDocuments.find(doc => doc.id === existingId && doc.department === user.department) : null;
  if (existingId && !old) throw Object.assign(new Error('Document not found in this department.'), { status: 404 });

  let storagePath = null;
  if (isRemoteStorageEnabled()) {
    storagePath = `${user.department}/campus-sahayak/${id}${extension}`;
    await uploadStoredObject(storagePath, buffer, type);
  } else {
    fs.mkdirSync(KNOWLEDGE_DIR, { recursive: true });
    const filePath = path.join(KNOWLEDGE_DIR, id + extension);
    const tempPath = filePath + '.tmp';
    fs.writeFileSync(tempPath, buffer, { mode: 0o600 });
    fs.renameSync(tempPath, filePath);
  }

  const doc = {
    id, department: user.department, name, type, extension, size: buffer.length,
    uploadedAt: new Date().toISOString(), uploadedBy: user.name,
    pageMode: indexed.pageMode, embeddingStatus: indexed.embeddingStatus,
    ...(storagePath ? { storagePath } : {}),
    chunks: indexed.chunks
  };
  if (old) db.knowledgeDocuments = db.knowledgeDocuments.map(entry => entry.id === id ? doc : entry);
  else db.knowledgeDocuments.push(doc);
  try {
    await saveDatabaseAsync(db);
  } catch (error) {
    if (storagePath) await deleteStoredObject(storagePath).catch(() => {});
    throw error;
  }
  if (old) {
    if (old.storagePath && old.storagePath !== storagePath) await deleteStoredObject(old.storagePath).catch(() => {});
    else if (!old.storagePath && old.extension !== extension) {
      try { fs.unlinkSync(path.join(KNOWLEDGE_DIR, old.id + old.extension)); } catch {}
    }
  }
  return publicKnowledgeDocument(doc);
}

function sanitizeDepartmentData(input, current, user) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Object.assign(new Error('Invalid department data.'), { status: 400 });
  const collections = ['events', 'resources', 'papers', 'suggestions', 'updates'];
  const result = { ...current, profile: { ...current.profile } };
  for (const key of collections) {
    if (!Array.isArray(input[key])) throw Object.assign(new Error(`Invalid ${key} collection.`), { status: 400 });
    if (input[key].length > 500) throw Object.assign(new Error(`${key} collection is too large.`), { status: 400 });
    result[key] = input[key].map(item => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) throw Object.assign(new Error('Invalid content record.'), { status: 400 });
      const clean = {};
      for (const field of ['id','title','date','type','subject','details','description','tags','fileName','fileId','url','ca','year','topic','keywords','category','message']) {
        if (item[field] !== undefined && item[field] !== null) {
          const value = String(item[field]);
          if (value.length > (field === 'description' || field === 'message' || field === 'details' ? 5000 : 500)) throw Object.assign(new Error('A content field is too long.'), { status: 400 });
          clean[field] = value;
        }
      }
      return clean;
    });
  }
  result.profile.college = String(current.profile.college || 'Your College');
  result.profile.course = findDepartment(user.department).name;
  result.profile.semester = 'Department workspace';
  result.profile.year = current.profile.year || '';
  result.profile.student = user.name;
  return result;
}

function parseSemesterNumber(value) {
  const match = String(value || '').trim().match(/^Semester\s+(\d+)$/i);
  return match ? Number(match[1]) : NaN;
}

function validSemesterForProgramme(value, programme) {
  const number = parseSemesterNumber(value);
  return Number.isInteger(number) && number >= 1 && number <= Number(programme?.semesterCount || 0);
}

async function handleApi(req, res, url) {
  const route = url.pathname;
  if (route === '/api/departments' && req.method === 'GET') {
    return sendJson(res, 200, { departments: DEPARTMENTS });
  }

  if (route === '/api/auth/login' && req.method === 'POST') {
    const body = await readJson(req, 32 * 1024);
    if (isRateLimited(req, body.email)) return sendJson(res, 429, { error: 'Too many failed attempts. Try again in 15 minutes.' });
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    const portal = String(body.portal || 'student');
    const department = String(body.department || '').trim().toUpperCase();
    const db = await loadDatabaseAsync();
    const user = db.users.find(entry => entry.email === email);
    const validRole = user && (portal === 'student' ? user.role === 'student' && user.department === department : portal === 'department' && user.role === 'department' && user.department === department);
    if (!validRole || !verifyPassword(password, user.passwordHash)) {
      recordFailedLogin(req, email);
      return sendJson(res, 401, { error: 'Email, password or department does not match this login.' });
    }
    loginAttempts.delete(`${req.socket.remoteAddress || 'unknown'}:${email}`);
    setSession(res, user, req);
    return sendJson(res, 200, { user: publicUser(user) });
  }

  if (route === '/api/auth/logout' && req.method === 'POST') {
    clearSession(req, res);
    return sendJson(res, 200, { ok: true });
  }

  if (route === '/api/auth/me' && req.method === 'GET') {
    const user = await getSessionUser(req);
    if (!user) return sendJson(res, 200, { user: null });
    return sendJson(res, 200, { user: publicUser(user) });
  }

  if (route === '/api/attendance/programmes' && req.method === 'GET') {
    const user = await authRequired(req, res);
    if (!user) return;
    const db = await loadDatabaseAsync();
    const departmentData = db.departments[user.department] || emptyDepartmentData(user.department);
    return sendJson(res, 200, {
      programmes: departmentData.programmes || [],
      currentProgrammeId: user.role === 'student' ? (user.programmeId || '') : ''
    });
  }

  if (route === '/api/attendance/programmes' && req.method === 'POST') {
    const user = await authRequired(req, res);
    if (!user) return;
    if (user.role !== 'department') return sendJson(res, 403, { error: 'Only department staff can manage courses and programmes.' });
    const body = await readJson(req, 24 * 1024);
    const name = String(body.name || '').trim().slice(0, 120);
    const code = String(body.code || '').trim().slice(0, 30);
    const semesterCount = Number(body.semesterCount);
    if (name.length < 2) return sendJson(res, 400, { error: 'Enter a course or programme name.' });
    if (!Number.isInteger(semesterCount) || semesterCount < 1 || semesterCount > 20) {
      return sendJson(res, 400, { error: 'Semester count must be a whole number from 1 to 20.' });
    }
    const db = await loadDatabaseAsync();
    const departmentData = db.departments[user.department] || emptyDepartmentData(user.department);
    departmentData.programmes = Array.isArray(departmentData.programmes) ? departmentData.programmes : [];
    if (departmentData.programmes.some(item => item.name.toLowerCase() === name.toLowerCase() || (code && item.code && item.code.toLowerCase() === code.toLowerCase()))) {
      return sendJson(res, 409, { error: 'A course with this name or code already exists in this department.' });
    }
    const programme = { id: crypto.randomUUID(), name, code, semesterCount };
    departmentData.programmes.push(programme);
    db.departments[user.department] = departmentData;
    await saveDatabaseAsync(db);
    return sendJson(res, 201, { ok: true, programme });
  }

  const programmeMatch = route.match(/^\/api\/attendance\/programmes\/([a-z0-9-]{1,80})$/i);
  if (programmeMatch && req.method === 'PUT') {
    const user = await authRequired(req, res);
    if (!user) return;
    if (user.role !== 'department') return sendJson(res, 403, { error: 'Only department staff can manage courses and programmes.' });
    const body = await readJson(req, 24 * 1024);
    const name = String(body.name || '').trim().slice(0, 120);
    const code = String(body.code || '').trim().slice(0, 30);
    const semesterCount = Number(body.semesterCount);
    if (name.length < 2) return sendJson(res, 400, { error: 'Enter a course or programme name.' });
    if (!Number.isInteger(semesterCount) || semesterCount < 1 || semesterCount > 20) {
      return sendJson(res, 400, { error: 'Semester count must be a whole number from 1 to 20.' });
    }
    const db = await loadDatabaseAsync();
    const departmentData = db.departments[user.department] || emptyDepartmentData(user.department);
    const programmes = Array.isArray(departmentData.programmes) ? departmentData.programmes : [];
    const programme = programmes.find(item => item.id === programmeMatch[1]);
    if (!programme) return sendJson(res, 404, { error: 'Course or programme not found.' });
    if (programmes.some(item => item.id !== programme.id && (item.name.toLowerCase() === name.toLowerCase() || (code && item.code && item.code.toLowerCase() === code.toLowerCase())))) {
      return sendJson(res, 409, { error: 'Another course already uses this name or code.' });
    }
    const assignedStudents = db.users.filter(item => item.role === 'student' && item.department === user.department && item.programmeId === programme.id);
    const recordedSessions = (departmentData.attendanceSessions || []).filter(session => session.programmeId === programme.id);
    const highestAssignedSemester = Math.max(0, ...assignedStudents.map(item => parseSemesterNumber(item.semester) || 0));
    const highestRecordedSemester = Math.max(0, ...recordedSessions.map(item => parseSemesterNumber(item.semester) || 0));
    const highestUsedSemester = Math.max(highestAssignedSemester, highestRecordedSemester);
    if (semesterCount < highestUsedSemester) {
      return sendJson(res, 400, { error: `This programme already has students or records through Semester ${highestUsedSemester}. The semester count cannot be reduced below that.` });
    }
    programme.name = name;
    programme.code = code;
    programme.semesterCount = semesterCount;
    delete programme.legacy;
    assignedStudents.forEach(student => { student.programmeName = name; });
    recordedSessions.forEach(session => { session.programmeName = name; });
    db.departments[user.department] = departmentData;
    await saveDatabaseAsync(db);
    return sendJson(res, 200, { ok: true, programme });
  }

  if (programmeMatch && req.method === 'DELETE') {
    const user = await authRequired(req, res);
    if (!user) return;
    if (user.role !== 'department') return sendJson(res, 403, { error: 'Only department staff can manage courses and programmes.' });
    const db = await loadDatabaseAsync();
    const departmentData = db.departments[user.department] || emptyDepartmentData(user.department);
    const programmes = Array.isArray(departmentData.programmes) ? departmentData.programmes : [];
    const programme = programmes.find(item => item.id === programmeMatch[1]);
    if (!programme) return sendJson(res, 404, { error: 'Course or programme not found.' });
    const hasStudents = db.users.some(item => item.role === 'student' && item.department === user.department && item.programmeId === programme.id);
    const hasSessions = (departmentData.attendanceSessions || []).some(session => session.programmeId === programme.id);
    if (hasStudents || hasSessions) return sendJson(res, 409, { error: 'This course has student accounts or attendance history. It cannot be deleted until those records are moved.' });
    departmentData.programmes = programmes.filter(item => item.id !== programme.id);
    db.departments[user.department] = departmentData;
    await saveDatabaseAsync(db);
    return sendJson(res, 200, { ok: true });
  }

  if (route === '/api/attendance' && req.method === 'GET') {
    const user = await authRequired(req, res);
    if (!user) return;
    const db = await loadDatabaseAsync();
    const departmentData = db.departments[user.department] || emptyDepartmentData(user.department);
    const sessions = Array.isArray(departmentData.attendanceSessions) ? departmentData.attendanceSessions : [];

    if (user.role === 'student') {
      const ownSessions = sessions
        .filter(session => session.semester === user.semester && (session.programmeId || `legacy-${String(user.department).toLowerCase()}`) === user.programmeId)
        .map(session => {
          const entry = (session.entries || []).find(item => item.studentId === user.id);
          return entry ? {
            id: session.id, date: session.date, subject: session.subject,
            period: session.period || '', topic: session.topic || '',
            programmeId: session.programmeId || '', programme: session.programmeName || user.programmeName || '',
            semester: session.semester, status: entry.status
          } : null;
        })
        .filter(Boolean)
        .sort((a, b) => b.date.localeCompare(a.date) || a.subject.localeCompare(b.subject));
      const countable = ownSessions.filter(item => item.status !== 'excused');
      const attended = countable.filter(item => item.status === 'present' || item.status === 'late').length;
      return sendJson(res, 200, {
        sessions: ownSessions,
        programme: user.programmeName || '',
        semester: user.semester || '',
        summary: {
          total: countable.length,
          attended,
          absent: countable.filter(item => item.status === 'absent').length,
          excused: ownSessions.filter(item => item.status === 'excused').length,
          percentage: countable.length ? Math.round((attended / countable.length) * 1000) / 10 : null
        }
      });
    }

    const semester = String(url.searchParams.get('semester') || '').trim();
    const programmeId = String(url.searchParams.get('programmeId') || '').trim();
    const programme = (departmentData.programmes || []).find(item => item.id === programmeId);
    if (!programme) return sendJson(res, 400, { error: 'Select a valid course or programme.' });
    if (!validSemesterForProgramme(semester, programme)) return sendJson(res, 400, { error: `Choose a semester from 1 to ${programme.semesterCount} for ${programme.name}.` });
    const students = db.users
      .filter(item => item.role === 'student' && item.department === user.department && item.programmeId === programmeId && item.semester === semester)
      .map(item => ({ id: item.id, name: item.name, email: item.email }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const semesterSessions = sessions
      .filter(session => session.semester === semester && (session.programmeId || `legacy-${String(user.department).toLowerCase()}`) === programmeId)
      .map(session => ({
        ...session,
        entries: (session.entries || []).map(entry => ({
          studentId: entry.studentId,
          studentName: students.find(student => student.id === entry.studentId)?.name || 'Former student',
          status: entry.status
        }))
      }))
      .sort((a, b) => b.date.localeCompare(a.date) || a.subject.localeCompare(b.subject));
    return sendJson(res, 200, { programme, semester, students, sessions: semesterSessions });
  }

  if (route === '/api/attendance' && req.method === 'POST') {
    const user = await authRequired(req, res);
    if (!user) return;
    if (user.role !== 'department') return sendJson(res, 403, { error: 'Only department staff can mark attendance.' });
    const body = await readJson(req, 512 * 1024);
    const semester = String(body.semester || '').trim();
    const programmeId = String(body.programmeId || '').trim();
    const subject = String(body.subject || '').trim().slice(0, 120);
    const date = String(body.date || '').trim();
    const period = String(body.period || '').trim().slice(0, 60);
    const topic = String(body.topic || '').trim().slice(0, 160);
    if (subject.length < 2) return sendJson(res, 400, { error: 'Enter a subject name.' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`)) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) {
      return sendJson(res, 400, { error: 'Enter a valid attendance date.' });
    }
    const collegeToday = new Intl.DateTimeFormat('en-CA', { timeZone: process.env.COLLEGE_TIME_ZONE || 'Asia/Kolkata' }).format(new Date());
    if (date > collegeToday) return sendJson(res, 400, { error: 'Attendance cannot be marked for a future date.' });
    if (!Array.isArray(body.records) || body.records.length > 500) return sendJson(res, 400, { error: 'Provide attendance status for each listed student.' });

    const db = await loadDatabaseAsync();
    const departmentData = db.departments[user.department] || emptyDepartmentData(user.department);
    const programme = (departmentData.programmes || []).find(item => item.id === programmeId);
    if (!programme) return sendJson(res, 400, { error: 'Select a valid course or programme.' });
    if (!validSemesterForProgramme(semester, programme)) return sendJson(res, 400, { error: `Choose a semester from 1 to ${programme.semesterCount} for ${programme.name}.` });
    const roster = db.users.filter(item => item.role === 'student' && item.department === user.department && item.programmeId === programmeId && item.semester === semester);
    if (!roster.length) return sendJson(res, 400, { error: `No student accounts are registered for ${programme.name}, ${semester} yet.` });
    const allowedIds = new Set(roster.map(item => item.id));
    const seen = new Set();
    const statuses = new Set(['present', 'absent', 'late', 'excused']);
    const entries = [];
    for (const record of body.records) {
      const studentId = String(record?.studentId || '');
      const status = String(record?.status || '').toLowerCase();
      if (!allowedIds.has(studentId) || seen.has(studentId) || !statuses.has(status)) {
        return sendJson(res, 400, { error: 'Attendance contains an invalid student or status. Reload the class list and try again.' });
      }
      seen.add(studentId);
      entries.push({ studentId, status });
    }
    if (seen.size !== roster.length) return sendJson(res, 400, { error: 'Mark every student before saving attendance.' });

    departmentData.attendanceSessions = Array.isArray(departmentData.attendanceSessions) ? departmentData.attendanceSessions : [];
    const session = {
      id: crypto.randomUUID(), department: user.department, programmeId, programmeName: programme.name, semester, subject, date,
      period, topic, entries, markedBy: user.name, createdAt: new Date().toISOString()
    };
    departmentData.attendanceSessions.unshift(session);
    db.departments[user.department] = departmentData;
    await saveDatabaseAsync(db);
    return sendJson(res, 201, { ok: true, session: { ...session, entries: session.entries.length } });
  }

  const attendanceMatch = route.match(/^\/api\/attendance\/([0-9a-f-]{36})$/i);
  if (attendanceMatch && req.method === 'DELETE') {
    const user = await authRequired(req, res);
    if (!user) return;
    if (user.role !== 'department') return sendJson(res, 403, { error: 'Only department staff can delete attendance sessions.' });
    const db = await loadDatabaseAsync();
    const departmentData = db.departments[user.department] || emptyDepartmentData(user.department);
    const sessions = Array.isArray(departmentData.attendanceSessions) ? departmentData.attendanceSessions : [];
    const filtered = sessions.filter(session => session.id !== attendanceMatch[1]);
    if (filtered.length === sessions.length) return sendJson(res, 404, { error: 'Attendance session not found.' });
    departmentData.attendanceSessions = filtered;
    db.departments[user.department] = departmentData;
    await saveDatabaseAsync(db);
    return sendJson(res, 200, { ok: true });
  }

  if (route === '/api/data' && req.method === 'GET') {
    const user = await authRequired(req, res);
    if (!user) return;
    const db = await loadDatabaseAsync();
    const stored = db.departments[user.department] || emptyDepartmentData(user.department);
    const data = { ...stored, profile: {
      ...stored.profile,
      college: process.env.COLLEGE_NAME || stored.profile.college || 'Your College',
      course: user.role === 'student' ? (user.programmeName || findDepartment(user.department).name) : findDepartment(user.department).name,
      semester: user.role === 'student' ? user.semester : 'Department workspace',
      student: user.name
    } };
    // Attendance is exposed only through /api/attendance, which filters records per student.
    delete data.attendanceSessions;
    return sendJson(res, 200, { data, user: publicUser(user) });
  }

  if (route === '/api/data' && req.method === 'PUT') {
    const user = await authRequired(req, res);
    if (!user) return;
    if (user.role !== 'department') return sendJson(res, 403, { error: 'Student accounts have read-only access. Department staff manage published content.' });
    const body = await readJson(req);
    const db = await loadDatabaseAsync();
    const current = db.departments[user.department] || emptyDepartmentData(user.department);
    db.departments[user.department] = sanitizeDepartmentData(body.data, current, user);
    await saveDatabaseAsync(db);
    return sendJson(res, 200, { ok: true, savedAt: new Date().toISOString() });
  }

  if (route === '/api/files' && req.method === 'POST') {
    const user = await authRequired(req, res);
    if (!user) return;
    if (user.role !== 'department') return sendJson(res, 403, { error: 'Only department staff can publish shared files.' });
    const body = await readJson(req, 15 * 1024 * 1024);
    const name = path.basename(String(body.name || 'attachment')).replace(/[\r\n"\\]/g, '_').slice(0, 160);
    const type = String(body.type || 'application/octet-stream').toLowerCase();
    const dataUrl = String(body.dataUrl || '');
    const match = dataUrl.match(/^data:([^;,]+);base64,([A-Za-z0-9+/=]+)$/);
    if (!match || match[1].toLowerCase() !== type || !ALLOWED_UPLOADS.has(type)) return sendJson(res, 400, { error: 'This file type is not allowed. Upload PDF, Office documents, text or PNG/JPEG files.' });
    const bytes = Buffer.from(match[2], 'base64');
    if (!bytes.length || bytes.length > MAX_UPLOAD_BYTES) return sendJson(res, 413, { error: 'File must be smaller than 10 MB.' });
    const id = crypto.randomUUID();
    const extension = path.extname(name).slice(0, 12);
    const db = await loadDatabaseAsync();
    let storagePath = null;
    if (isRemoteStorageEnabled()) {
      storagePath = `${user.department}/notes/${id}${extension}`;
      await uploadStoredObject(storagePath, bytes, type);
    } else {
      fs.writeFileSync(path.join(FILES_DIR, id + extension), bytes, { flag: 'wx', mode: 0o600 });
    }
    db.files.push({ id, department: user.department, name, type, size: bytes.length, extension, ...(storagePath ? { storagePath } : {}) });
    try {
      await saveDatabaseAsync(db);
    } catch (error) {
      if (storagePath) await deleteStoredObject(storagePath).catch(() => {});
      else { try { fs.unlinkSync(path.join(FILES_DIR, id + extension)); } catch {} }
      throw error;
    }
    return sendJson(res, 201, { id, name });
  }

  const fileMatch = route.match(/^\/api\/files\/([0-9a-f-]{36})$/i);
  if (fileMatch) {
    const user = await authRequired(req, res);
    if (!user) return;
    const db = await loadDatabaseAsync();
    const file = db.files.find(entry => entry.id === fileMatch[1] && canAccessDepartment(user, entry.department));
    if (!file) return sendJson(res, 404, { error: 'File not found.' });
    const filePath = path.join(FILES_DIR, file.id + file.extension);
    if (req.method === 'DELETE') {
      if (user.role !== 'department') return sendJson(res, 403, { error: 'Only department staff can remove shared files.' });
      db.files = db.files.filter(entry => entry.id !== file.id);
      await saveDatabaseAsync(db);
      if (file.storagePath) await deleteStoredObject(file.storagePath);
      else { try { fs.unlinkSync(filePath); } catch {} }
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'GET') {
      const safeName = file.name.replace(/[\r\n"\\]/g, '_');
      if (file.storagePath) {
        const bytes = await downloadStoredObject(file.storagePath);
        res.writeHead(200, {
          'Content-Type': file.type,
          'Content-Length': bytes.length,
          'Content-Disposition': `attachment; filename="${safeName}"`,
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff'
        });
        return res.end(bytes);
      }
      if (!fs.existsSync(filePath)) return sendJson(res, 404, { error: 'File is missing from server storage.' });
      res.writeHead(200, {
        'Content-Type': file.type,
        'Content-Length': file.size,
        'Content-Disposition': `attachment; filename="${safeName}"`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff'
      });
      return fs.createReadStream(filePath).pipe(res);
    }
  }


  if (route.startsWith('/api/campus-sahayak/')) {
    const user = await authRequired(req, res);
    if (!user) return;
    const department = user.department;

    if (route === '/api/campus-sahayak/documents' && req.method === 'GET') {
      const db = await loadDatabaseAsync();
      const documents = db.knowledgeDocuments.filter(doc => doc.department === department).map(publicKnowledgeDocument).sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
      return sendJson(res, 200, { documents, aiConfigured: Boolean(process.env.AI_API_KEY && process.env.AI_CHAT_MODEL), embeddingsConfigured: Boolean(process.env.AI_API_KEY && process.env.AI_EMBEDDING_MODEL) });
    }

    if (route === '/api/campus-sahayak/documents' && req.method === 'POST') {
      if (user.role !== 'department') return sendJson(res, 403, { error: 'Only department staff can upload official knowledge documents.' });
      if (!requireSameOrigin(req)) return sendJson(res, 403, { error: 'Cross-origin request blocked.' });
      const body = await readJson(req, 12 * 1024 * 1024);
      const document = await saveKnowledgeDocument(user, body);
      return sendJson(res, 201, { document });
    }

    const knowledgeMatch = route.match(/^\/api\/campus-sahayak\/documents\/([0-9a-f-]{36})$/i);
    if (knowledgeMatch) {
      if (req.method === 'PUT') {
        if (user.role !== 'department') return sendJson(res, 403, { error: 'Only department staff can update official knowledge documents.' });
        if (!requireSameOrigin(req)) return sendJson(res, 403, { error: 'Cross-origin request blocked.' });
        const body = await readJson(req, 12 * 1024 * 1024);
        const document = await saveKnowledgeDocument(user, body, knowledgeMatch[1]);
        return sendJson(res, 200, { document });
      }
      if (req.method === 'DELETE') {
        if (user.role !== 'department') return sendJson(res, 403, { error: 'Only department staff can delete official knowledge documents.' });
        if (!requireSameOrigin(req)) return sendJson(res, 403, { error: 'Cross-origin request blocked.' });
        const db = await loadDatabaseAsync();
        const doc = db.knowledgeDocuments.find(entry => entry.id === knowledgeMatch[1] && entry.department === department);
        if (!doc) return sendJson(res, 404, { error: 'Document not found.' });
        db.knowledgeDocuments = db.knowledgeDocuments.filter(entry => entry.id !== doc.id);
        await saveDatabaseAsync(db);
        if (doc.storagePath) await deleteStoredObject(doc.storagePath);
        else { try { fs.unlinkSync(path.join(KNOWLEDGE_DIR, doc.id + doc.extension)); } catch {} }
        return sendJson(res, 200, { ok: true });
      }
    }

    if (route === '/api/campus-sahayak/contacts' && req.method === 'GET') {
      const db = await loadDatabaseAsync();
      const contacts = db.emergencyContacts[department] || {};
      return sendJson(res, 200, { contacts, department, cachedAt: new Date().toISOString() });
    }

    if (route === '/api/campus-sahayak/contacts' && req.method === 'PUT') {
      if (user.role !== 'department') return sendJson(res, 403, { error: 'Only department staff can manage emergency contacts.' });
      if (!requireSameOrigin(req)) return sendJson(res, 403, { error: 'Cross-origin request blocked.' });
      const body = await readJson(req, 32 * 1024);
      const contacts = sanitizeEmergencyContacts(body.contacts);
      const db = await loadDatabaseAsync();
      db.emergencyContacts[department] = contacts;
      await saveDatabaseAsync(db);
      return sendJson(res, 200, { contacts, savedAt: new Date().toISOString() });
    }

    if (route === '/api/campus-sahayak/chat' && req.method === 'POST') {
      if (!requireSameOrigin(req)) return sendJson(res, 403, { error: 'Cross-origin request blocked.' });
      if (chatRateLimited(user.id)) return sendJson(res, 429, { error: 'Too many CampusSahayak questions. Please try again in a minute.' });
      const body = await readJson(req, 24 * 1024);
      const question = String(body.question || '').trim().slice(0, 1200);
      if (!question) return sendJson(res, 400, { error: 'Enter a question first.' });
      const language = detectLanguage(question, String(body.language || 'auto'));
      const urgency = detectUrgency(question);
      const db = await loadDatabaseAsync();
      const contacts = db.emergencyContacts[department] || {};
      if (urgency) {
        recordCampusQuery(db, department, { urgency: urgency.type, topic: urgency.type });
        await saveDatabaseAsync(db);
        return sendJson(res, 200, {
          mode: urgency.level, language, urgency: urgency.type,
          answer: emergencyMessage(urgency.type, language),
          contacts: Object.fromEntries(['emergency', 'security', 'warden', 'medical', 'counselling'].map(key => [key, toSafeContact(contacts[key])])),
          mapUrl: contacts.mapUrl || '', safetyNote: contacts.safetyNote || '',
          verifiedContactsOnly: true
        });
      }
      const docs = db.knowledgeDocuments.filter(doc => doc.department === department);
      const lowerQuestion = question.toLowerCase();
      const asksAllNotes = /\b(all|every|list|show|what|which)\b.{0,45}\b(notes?|materials?|handouts?|study materials?)\b|\b(notes?|materials?)\b.{0,45}\b(all|available|uploaded|do we have)\b/i.test(question);
      const asksCollegeRules = /\b(all )?(college|campus|department|hostel|student|academic|exam|attendance|library|fee|discipline)?\s*(rules?|regulations?|polic(y|ies)|code of conduct|guidelines|dress code|leave rules?)\b|\bwhat am i allowed\b|\bwhat are the rules\b/i.test(question);
      const flatChunks = docs.flatMap(doc => (doc.chunks || []).map(chunk => ({ ...chunk, documentId: doc.id, documentName: doc.name, pageMode: doc.pageMode })));
      const ranked = await rankChunks(question, flatChunks, asksCollegeRules ? 12 : 7);
      const sources = ranked.slice(0, asksCollegeRules ? 8 : 4).map((item, index) => ({
        id: `S${index + 1}`,
        documentId: item.chunk.documentId,
        documentName: item.chunk.documentName,
        page: item.chunk.page,
        pageLabel: item.chunk.page ? `Page ${item.chunk.page}` : (item.chunk.pageMode === 'layout-dependent' ? 'Page unavailable (DOCX layout varies)' : 'Page not numbered'),
        excerpt: excerptFor(question, item.chunk.text),
        fullText: item.chunk.text,
        score: Number(item.score.toFixed(3))
      }));

      // Also search the files published in Notes & materials. These are stored
      // separately from CampusSahayak knowledge documents and were previously invisible to chat.
      const departmentData = db.departments?.[department] || {};
      const noteRecords = Array.isArray(departmentData.resources) ? departmentData.resources : [];
      const noteFiles = [];
      for (const note of noteRecords.slice(0, 500)) {
        const file = note.fileId ? db.files.find(item => item.id === note.fileId && item.department === department) : null;
        const metadataText = [
          `Notes & materials record: ${note.title || note.fileName || 'Untitled note'}`,
          `Subject: ${note.subject || 'Not specified'}`,
          `Description: ${note.description || note.details || 'None'}`,
          `Keywords: ${note.tags || note.keywords || 'None'}`,
          `Uploaded date: ${note.date || 'Not specified'}`,
          `Resource type: ${note.type || 'Not specified'}`
        ].join('\n');
        if (!file) {
          if (metadataText.length > 50) noteFiles.push({ note, text: metadataText, page: null, pageMode: 'not-applicable' });
          continue;
        }
        try {
          const bytes = file.storagePath
            ? await downloadStoredObject(file.storagePath)
            : fs.readFileSync(path.join(FILES_DIR, file.id + (file.extension || '')));
          const extracted = await extractDocument(bytes, file.name || note.fileName || note.title || 'note', file.type || 'application/octet-stream');
          const chunks = makeChunks(extracted.pages);
          for (const chunk of chunks) {
            noteFiles.push({ note, text: `${metadataText}\n\n${chunk.text}`, page: chunk.page, pageMode: extracted.pageMode });
          }
        } catch (error) {
          console.warn('[CampusSahayak] Could not read Notes & materials file:', file.name, error.message);
          // Keep searchable title/subject/description even if the attachment is not text-extractable.
          noteFiles.push({ note, text: metadataText, page: null, pageMode: 'not-applicable' });
        }
      }
      const rankedNotes = await rankChunks(question, noteFiles.map((item, index) => ({
        id: `note-${index}`, text: item.text, page: item.page, pageMode: item.pageMode,
        documentId: item.note.id || null,
        documentName: item.note.title || item.note.fileName || 'Department note'
      })), asksAllNotes ? 40 : 10);
      // For an explicit catalogue request, include every note's saved metadata even if its
      // wording does not match the question. File text is still limited to relevant chunks.
      if (asksAllNotes) {
        const included = new Set(rankedNotes.map(item => item.chunk.documentId));
        for (const note of noteRecords) {
          if (included.has(note.id)) continue;
          const metadata = `Notes & materials record: ${note.title || note.fileName || 'Untitled note'}\nSubject: ${note.subject || 'Not specified'}\nDescription: ${note.description || note.details || 'None'}\nKeywords: ${note.tags || note.keywords || 'None'}\nUploaded date: ${note.date || 'Not specified'}`;
          noteFiles.push({ note, text: metadata, page: null, pageMode: 'not-applicable' });
          rankedNotes.push({ chunk: { documentId: note.id || null, documentName: note.title || note.fileName || 'Department note', page: null, text: metadata }, score: 0.01 });
        }
      }
      for (const item of rankedNotes) {
        if (!asksAllNotes && item.score <= 0) continue;
        const chunk = item.chunk;
        sources.push({
          id: `S${sources.length + 1}`, documentId: chunk.documentId,
          documentName: `Notes & materials: ${chunk.documentName}`,
          page: chunk.page,
          pageLabel: chunk.page ? `Page ${chunk.page}` : 'Department notes record',
          excerpt: excerptFor(question, chunk.text), fullText: chunk.text,
          score: Number(item.score.toFixed(3))
        });
      }

      // CA suggestions and previous papers are stored in the department workspace,
      // separately from the document-search index. Include them for CA-related questions.
      const caQuestion = /\b(ca|class assessment|continuous assessment|internal assessment|suggestions?|important topics?|previous papers?|question papers?)\b/i.test(question);
      const caSuggestions = Array.isArray(departmentData.suggestions) ? departmentData.suggestions : [];
      const caPapers = Array.isArray(departmentData.papers) ? departmentData.papers : [];
      if (caQuestion && caSuggestions.length) {
        const questionLower = question.toLowerCase();
        const mentionedSubjects = [...new Set([...caSuggestions, ...caPapers]
          .map(item => String(item.subject || '').trim()).filter(Boolean))]
          .filter(subject => questionLower.includes(subject.toLowerCase()));
        const selectedSuggestions = mentionedSubjects.length
          ? caSuggestions.filter(item => mentionedSubjects.some(subject => String(item.subject || '').toLowerCase() === subject.toLowerCase()))
          : caSuggestions;
        const selectedPapers = mentionedSubjects.length
          ? caPapers.filter(item => mentionedSubjects.some(subject => String(item.subject || '').toLowerCase() === subject.toLowerCase()))
          : caPapers;
        const structuredLines = [
          'DEPARTMENT-ENTERED CA SUGGESTIONS (these are suggestions entered by department staff, not guaranteed exam questions):',
          ...selectedSuggestions.map((item, index) => `${index + 1}. Subject: ${item.subject || 'Not specified'}; Suggested topic: ${item.topic || item.title || 'Not specified'}; Keywords: ${item.keywords || 'None'}`),
          '',
          'SAVED PREVIOUS CA PAPERS (use only as historical practice-paper evidence):',
          ...selectedPapers.slice(0, 30).map((item, index) => `${index + 1}. Subject: ${item.subject || 'Not specified'}; Paper: ${item.title || 'Untitled'}; CA: ${item.ca || 'Not specified'}; Year: ${item.year || 'Not specified'}; Description/tags: ${item.description || item.tags || 'None'}`)
        ].join('\n');
        sources.push({
          id: `S${sources.length + 1}`, documentId: null,
          documentName: 'Department CA suggestions and previous papers',
          page: null, pageLabel: 'Department workspace records',
          excerpt: structuredLines.slice(0, 500), fullText: structuredLines, score: 1
        });
      }
      if (!sources.length && asksAllNotes && noteRecords.length === 0) {
        sources.push({ id: 'S1', documentId: null, documentName: 'Department Notes & materials catalogue', page: null, pageLabel: 'Department workspace records', excerpt: 'No Notes & materials records are currently uploaded for this department.', fullText: 'No Notes & materials records are currently uploaded for this department.', score: 1 });
      }
      if (!sources.length && asksCollegeRules && docs.length === 0) {
        sources.push({ id: 'S1', documentId: null, documentName: 'Official college rules catalogue', page: null, pageLabel: 'Department knowledge base', excerpt: 'No official college rules documents are currently indexed for this department.', fullText: 'No official college rules documents are currently indexed for this department.', score: 1 });
      }
      if (!sources.length) {
        recordCampusQuery(db, department, { unanswered: true, question, topic: classifyTopic(question) });
        await saveDatabaseAsync(db);
        return sendJson(res, 200, { mode: 'general', language, answer: NOT_VERIFIED, sources: [], verified: false });
      }
      let answer = '';
      let aiAvailable = Boolean(process.env.AI_API_KEY && process.env.AI_CHAT_MODEL);
      try { answer = await generateGroundedAnswer(question, language, sources); }
      catch (error) {
        console.error('[CampusSahayak] AI answer failed:', error.message);
        answer = NOT_VERIFIED;
        aiAvailable = false;
      }
      const isVerified = Boolean(answer && !answer.includes(NOT_VERIFIED));
      recordCampusQuery(db, department, { unanswered: !isVerified, question, topic: classifyTopic(question) });
      await saveDatabaseAsync(db);
      return sendJson(res, 200, { mode: 'general', language, answer, sources: sources.map(({ fullText, ...source }) => source), verified: isVerified, aiAvailable, retrieval: flatChunks.some(chunk => Array.isArray(chunk.embedding)) ? 'semantic+keyword' : 'keyword' });
    }

    if (route === '/api/campus-sahayak/analytics' && req.method === 'GET') {
      if (user.role !== 'department') return sendJson(res, 403, { error: 'Only department staff can view CampusSahayak analytics.' });
      const db = await loadDatabaseAsync();
      return sendJson(res, 200, { analytics: db.campusSahayakAnalytics[department] || { queries: 0, unanswered: [], emergencyAlerts: 0, topicCounts: {}, recentEvents: [] } });
    }

    if (route === '/api/campus-sahayak/offline-pack' && req.method === 'GET') {
      const db = await loadDatabaseAsync();
      return sendJson(res, 200, { contacts: db.emergencyContacts[department] || {}, department, savedAt: new Date().toISOString() });
    }
  }

  return sendJson(res, 404, { error: 'API route not found.' });
}

function serveStatic(req, res, url) {
  let requestPath;
  try { requestPath = decodeURIComponent(url.pathname); }
  catch { return sendJson(res, 400, { error: 'Invalid URL.' }); }
  if (requestPath === '/') requestPath = '/index.html';
  if (!PUBLIC_FRONTEND_FILES.has(requestPath)) return sendJson(res, 404, { error: 'Not found.' });
  const resolved = path.resolve(STATIC_ROOT, '.' + requestPath);
  if (!resolved.startsWith(STATIC_ROOT + path.sep) && resolved !== path.join(STATIC_ROOT, 'index.html')) {
    return sendJson(res, 403, { error: 'Forbidden.' });
  }
  if (resolved.startsWith(DATA_DIR + path.sep)) return sendJson(res, 404, { error: 'Not found.' });
  fs.stat(resolved, (error, stat) => {
    if (error || !stat.isFile()) return sendJson(res, 404, { error: 'Not found.' });
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ['.html', '.js'].includes(ext) ? 'no-cache' : 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff'
    });
    fs.createReadStream(resolved).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'");
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) {
      if (!['GET', 'POST', 'PUT', 'DELETE'].includes(req.method)) return sendJson(res, 405, { error: 'Method not allowed.' });
      await handleApi(req, res, url);
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'Method not allowed.' });
    serveStatic(req, res, url);
  } catch (error) {
    if (!res.headersSent) sendJson(res, error.status || 500, { error: error.status ? error.message : 'The server could not complete that request.' });
    else res.destroy();
    if (!error.status) console.error(error);
  }
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`College Hub is running at http://${HOST}:${PORT}`);
    console.log('Press Ctrl+C to stop the server.');
  });
}

module.exports = { server, sanitizeDepartmentData, sanitizeEmergencyContacts, saveKnowledgeDocument };
