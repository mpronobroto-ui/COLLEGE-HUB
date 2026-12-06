const test = require('node:test');
const assert = require('node:assert/strict');
const { hashPassword, verifyPassword, canAccessDepartment } = require('../lib/security');

test('passwords are stored as salted hashes and verified safely', () => {
  const hash = hashPassword('Example-Password-123!');
  assert.notEqual(hash, 'Example-Password-123!');
  assert.equal(verifyPassword('Example-Password-123!', hash), true);
  assert.equal(verifyPassword('wrong-password', hash), false);
});

test('a signed-in account can access only its own department', () => {
  const aimlStudent = { role: 'student', department: 'AIML' };
  assert.equal(canAccessDepartment(aimlStudent, 'AIML'), true);
  assert.equal(canAccessDepartment(aimlStudent, 'CSE'), false);
  assert.equal(canAccessDepartment(null, 'AIML'), false);
});
