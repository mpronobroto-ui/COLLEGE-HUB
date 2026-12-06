const crypto = require('node:crypto');

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(String(password), salt, 64);
  return `${salt.toString('hex')}:${derived.toString('hex')}`;
}
function verifyPassword(password, storedHash) {
  if (typeof storedHash !== 'string' || !storedHash.includes(':')) return false;
  const [saltHex, hashHex] = storedHash.split(':');
  if (!/^[a-f0-9]{32}$/i.test(saltHex) || !/^[a-f0-9]{128}$/i.test(hashHex)) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(String(password), Buffer.from(saltHex, 'hex'), 64);
  return crypto.timingSafeEqual(expected, actual);
}
function publicUser(user, college = null) {
  return {
    id: user.id,
    name: user.name,
    username: user.username || '',
    role: user.role === 'college_admin' ? 'department' : user.role,
    accountType: user.accountType || (user.role === 'college_admin' ? 'college_admin' : user.role),
    collegeId: user.collegeId || 'default',
    collegeCode: college?.code || '',
    collegeName: college?.name || '',
    department: user.department,
    departmentName: user.departmentName || '',
    programmeId: user.programmeId || '',
    programme: user.programmeName || '',
    semester: user.semester || '',
    section: user.activeScope?.section || user.section || '',
    activeScope: user.activeScope || null
  };
}
function canAccessDepartment(user, entry) {
  if (!user || !entry) return false;
  if (typeof entry === 'string') return user.department === entry;
  return user.department === entry.department && (user.collegeId || 'default') === (entry.collegeId || 'default');
}
module.exports = { hashPassword, verifyPassword, publicUser, canAccessDepartment };
