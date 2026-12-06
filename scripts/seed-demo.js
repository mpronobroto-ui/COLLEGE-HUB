'use strict';
const crypto = require('node:crypto');
const { loadDatabase, saveDatabase } = require('../lib/database');
const { hashPassword } = require('../lib/security');

const db = loadDatabase();
const demoPassword = process.env.DEMO_PASSWORD || 'CollegeHub-Demo-2026!';
const accounts = [
  { name: 'CSE Department Demo', email: 'cse.department@collegehub.demo', department: 'CSE' },
  { name: 'AIML Department Demo', email: 'aiml.department@collegehub.demo', department: 'AIML' },
  { name: 'ECE Department Demo', email: 'ece.department@collegehub.demo', department: 'ECE' }
];
for (const account of accounts) {
  const existing = db.users.find(user => user.email === account.email);
  const record = {
    id: existing?.id || crypto.randomUUID(), name: account.name, email: account.email,
    passwordHash: hashPassword(demoPassword), role: 'department', department: account.department,
    semester: '', createdAt: existing?.createdAt || new Date().toISOString()
  };
  if (existing) Object.assign(existing, record); else db.users.push(record);
}
const studentEmail = 'student.demo@collegehub.demo';
if (!db.users.some(user => user.email === studentEmail)) {
  db.users.push({
    id: crypto.randomUUID(), name: 'Demo Student', email: studentEmail,
    passwordHash: hashPassword(demoPassword), role: 'student', department: 'AIML',
    semester: 'Semester 1', createdAt: new Date().toISOString()
  });
}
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
saveDatabase(db);
console.log('Demo accounts created. These credentials are for local evaluation only:');
console.log('Department portals: cse.department@collegehub.demo / aiml.department@collegehub.demo / ece.department@collegehub.demo');
console.log('Student portal: student.demo@collegehub.demo');
console.log(`Password for all demo accounts: ${demoPassword}`);
console.log('Do not use demo accounts or this shared password for a real college deployment.');
