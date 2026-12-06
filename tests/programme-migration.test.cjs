'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { freshDatabase, normalizeDatabase } = require('../lib/database');

test('legacy students and attendance are migrated without assuming a fixed semester count', () => {
  const legacy = freshDatabase();
  const studentId = crypto.randomUUID();
  legacy.users.push({
    id: studentId, role: 'student', name: 'Legacy Student', department: 'AIML',
    semester: 'Semester 6'
  });
  legacy.departments.AIML.attendanceSessions.push({
    id: crypto.randomUUID(), semester: 'Semester 6', subject: 'Mathematics', entries: [{ studentId, status: 'present' }]
  });

  const migrated = normalizeDatabase(legacy);
  const student = migrated.users.find(user => user.id === studentId);
  const programme = migrated.departments.AIML.programmes.find(item => item.id === student.programmeId);
  const session = migrated.departments.AIML.attendanceSessions[0];

  assert.ok(student.programmeId);
  assert.equal(student.programmeId, session.programmeId);
  assert.equal(programme.semesterCount, 6);
  assert.match(programme.name, /Existing students/);
  assert.equal(session.programmeId, programme.id);
});
