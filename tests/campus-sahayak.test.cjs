const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

// API tests must use isolated temporary storage, never the live Supabase project.
// The Supabase persistence tests mock fetch separately in their own test file.
for (const key of ['SUPABASE_URL', 'SUPABASE_SECRET_KEY', 'SUPABASE_STORAGE_BUCKET', 'SUPABASE_STATE_TABLE']) {
  delete process.env[key];
}

delete process.env.AI_API_KEY;
delete process.env.AI_CHAT_MODEL;
delete process.env.AI_EMBEDDING_MODEL;
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'college-hub-sahayak-'));
process.env.COLLEGE_HUB_DATA_DIR = tempDir;
process.env.HOST = '127.0.0.1';
const { server } = require('../server');
const { loadDatabase, saveDatabase } = require('../lib/database');
const { hashPassword } = require('../lib/security');
const {
  NOT_VERIFIED, detectLanguage, detectUrgency, emergencyMessage,
  lexicalScore, makeChunks, rankChunks
} = require('../lib/campus-sahayak');

function cookieFrom(response) { return (response.headers.get('set-cookie') || '').split(';')[0]; }
async function jsonRequest(base, route, { method = 'GET', body, cookie } = {}) {
  const response = await fetch(base + route, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  return { response, data: await response.json().catch(() => ({})) };
}

test('CampusSahayak language, emergency and retrieval helpers are conservative', async () => {
  assert.equal(detectLanguage('What is the hostel leave process?', 'auto'), 'en');
  assert.equal(detectLanguage('Hostel leave ke liye kya process hai?', 'auto'), 'hinglish');
  assert.equal(detectLanguage('छात्रावास में छुट्टी कैसे लें?', 'auto'), 'hi');
  assert.equal(detectUrgency('I need medical help urgently.').type, 'medical');
  assert.equal(detectUrgency('There is a fire in the building.').type, 'fire');
  assert.equal(detectUrgency('I lost my college ID card.').type, 'lost-id');
  assert.equal(detectUrgency('When is the next exam?'), null);
  assert.match(emergencyMessage('mental-health', 'en'), /trusted person|counsellor/i);
  assert.ok(NOT_VERIFIED.includes('cannot verify'));
  const chunks = makeChunks([{ page: 2, text: 'The hostel leave process requires students to submit a signed application to the hostel warden two days before leaving. The form must include the departure date, return date and guardian contact details.' }]);
  assert.equal(chunks[0].page, 2);
  const ranked = await rankChunks('How do I apply for hostel leave?', chunks);
  assert.equal(ranked.length, 1);
  assert.ok(lexicalScore('hostel leave process', chunks[0].text).matched >= 2);
});

test('CampusSahayak enforces department access, indexes text, cites sources and routes emergencies', async t => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const db = loadDatabase();
  db.users.push(
    { id: crypto.randomUUID(), name: 'AIML Department', username: 'aiml.staff', passwordHash: hashPassword('Secure-Test-Password!'), role: 'department', department: 'AIML', semester: '' },
    { id: crypto.randomUUID(), name: 'AIML Student', username: 'aiml.student', passwordHash: hashPassword('Student-Test-Password!'), role: 'student', department: 'AIML', semester: 'Semester 1' },
    { id: crypto.randomUUID(), name: 'CSE Student', username: 'cse.student', passwordHash: hashPassword('CSE-Test-Password!'), role: 'student', department: 'CSE', semester: 'Semester 1' }
  );
  saveDatabase(db);

  const staffLogin = await jsonRequest(base, '/api/auth/login', { method: 'POST', body: { collegeCode: 'DEFAULT', username: 'aiml.staff', password: 'Secure-Test-Password!', portal: 'department' } });
  assert.equal(staffLogin.response.status, 200);
  const staffCookie = cookieFrom(staffLogin.response);
  const selectedScope = await jsonRequest(base, '/api/auth/select-scope', { method: 'POST', cookie: staffCookie, body: { scopeId: staffLogin.data.scopes[0].id } });
  assert.equal(selectedScope.response.status, 200);
  const studentLogin = await jsonRequest(base, '/api/auth/login', { method: 'POST', body: { collegeCode: 'DEFAULT', username: 'aiml.student', password: 'Student-Test-Password!', portal: 'student' } });
  assert.equal(studentLogin.response.status, 200);
  const studentCookie = cookieFrom(studentLogin.response);
  const cseLogin = await jsonRequest(base, '/api/auth/login', { method: 'POST', body: { collegeCode: 'DEFAULT', username: 'cse.student', password: 'CSE-Test-Password!', portal: 'student' } });
  const cseCookie = cookieFrom(cseLogin.response);

  const denied = await jsonRequest(base, '/api/campus-sahayak/documents', { method: 'POST', cookie: studentCookie, body: { name: 'policy.txt', type: 'text/plain', dataUrl: 'data:text/plain;base64,' + Buffer.from('not allowed').toString('base64') } });
  assert.equal(denied.response.status, 403);

  const officialText = 'Official Hostel Leave Policy: Students must submit a signed hostel leave application to the hostel warden at least two days before departure. The application must include the departure date, expected return date, student ID and guardian contact number. Approval from the warden is required before leaving the hostel.';
  const upload = await jsonRequest(base, '/api/campus-sahayak/documents', {
    method: 'POST', cookie: staffCookie,
    body: { name: 'Hostel-Leave-Policy.txt', type: 'text/plain', dataUrl: 'data:text/plain;base64,' + Buffer.from(officialText).toString('base64') }
  });
  assert.equal(upload.response.status, 201, upload.data.error);
  assert.equal(upload.data.document.name, 'Hostel-Leave-Policy.txt');
  assert.ok(upload.data.document.chunkCount >= 1);

  const docsForStudent = await jsonRequest(base, '/api/campus-sahayak/documents', { cookie: studentCookie });
  assert.equal(docsForStudent.data.documents.length, 1);
  const docsForOtherDepartment = await jsonRequest(base, '/api/campus-sahayak/documents', { cookie: cseCookie });
  assert.equal(docsForOtherDepartment.data.documents.length, 0);

  const answer = await jsonRequest(base, '/api/campus-sahayak/chat', { method: 'POST', cookie: studentCookie, body: { question: 'How do I apply for hostel leave?', language: 'en' } });
  assert.equal(answer.response.status, 200);
  assert.ok(answer.data.answer.includes('official documents'), JSON.stringify(answer.data));
  assert.equal(answer.data.sources[0].documentName, 'Hostel-Leave-Policy.txt');
  assert.equal(answer.data.sources[0].pageLabel, 'Page not numbered');
  assert.ok(answer.data.sources[0].excerpt.includes('hostel leave'));

  const unsupported = await jsonRequest(base, '/api/campus-sahayak/chat', { method: 'POST', cookie: studentCookie, body: { question: 'What is the exact scholarship amount for next year?', language: 'en' } });
  assert.equal(unsupported.data.answer, NOT_VERIFIED);
  assert.deepEqual(unsupported.data.sources, []);

  const blockedContacts = await jsonRequest(base, '/api/campus-sahayak/contacts', { method: 'PUT', cookie: studentCookie, body: { contacts: { emergency: { name: 'Test', phone: '12345' } } } });
  assert.equal(blockedContacts.response.status, 403);
  const contacts = await jsonRequest(base, '/api/campus-sahayak/contacts', { method: 'PUT', cookie: staffCookie, body: { contacts: { emergency: { name: 'Campus Help Desk', phone: '+91 9876543210' }, security: { name: 'Security Office', phone: '1234567890' }, mapUrl: 'https://www.google.com/maps/search/?api=1&query=campus', safetyNote: 'Use the main gate after office hours.', offlineRules: 'During an emergency, move to a safe public assembly point.' } } });
  assert.equal(contacts.response.status, 200, contacts.data.error);
  assert.equal(contacts.data.contacts.emergency.phone, '+91 9876543210');

  const emergency = await jsonRequest(base, '/api/campus-sahayak/chat', { method: 'POST', cookie: studentCookie, body: { question: 'I need medical help urgently.', language: 'en' } });
  assert.equal(emergency.data.mode, 'emergency');
  assert.equal(emergency.data.urgency, 'medical');
  assert.equal(emergency.data.contacts.emergency.phone, '+91 9876543210');
  const analytics = await jsonRequest(base, '/api/campus-sahayak/analytics', { cookie: staffCookie });
  assert.ok(analytics.data.analytics.queries >= 3);
  assert.ok(analytics.data.analytics.emergencyAlerts >= 1);

  const deleted = await jsonRequest(base, `/api/campus-sahayak/documents/${upload.data.document.id}`, { method: 'DELETE', cookie: staffCookie });
  assert.equal(deleted.response.status, 200);
  const finalDocs = await jsonRequest(base, '/api/campus-sahayak/documents', { cookie: studentCookie });
  assert.equal(finalDocs.data.documents.length, 0);
});
