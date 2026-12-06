'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { verifyPassword } = require('../lib/security');

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => resolve({ code, stdout, stderr }));
  });
}

test('seed-demo persists demo users to the Supabase state row', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'college-hub-seed-'));
  let savedState = null;
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url.startsWith('/rest/v1/college_hub_state')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('[]');
      return;
    }
    if (req.method === 'POST' && req.url.startsWith('/rest/v1/college_hub_state')) {
      let body = '';
      req.setEncoding('utf8');
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        savedState = JSON.parse(body).state;
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end('');
      });
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = server.address().port;
    const password = 'Owner-Only-Demo-Password-2026!';
    const result = await run(process.execPath, ['scripts/seed-demo.js'], {
      cwd: path.join(__dirname, '..'),
      env: {
        ...process.env,
        COLLEGE_HUB_DATA_DIR: tempDir,
        SUPABASE_URL: `http://127.0.0.1:${port}`,
        SUPABASE_SECRET_KEY: 'sb_secret_mock_only',
        SUPABASE_STATE_TABLE: 'college_hub_state',
        SUPABASE_STORAGE_BUCKET: 'college-documents',
        DEMO_PASSWORD: password,
        ENABLE_DEMO_SEED: 'true'
      }
    });

    assert.equal(result.code, 0, `${result.stdout}\n${result.stderr}`);
    assert.ok(savedState, 'expected a Supabase state row to be written');
    const expected = [
      ['admin.demo', 'college_admin', 'CSE'],
      ['cse.staff.demo', 'department', 'CSE'],
      ['aiml.staff.demo', 'department', 'AIML'],
      ['ece.staff.demo', 'department', 'ECE'],
      ['student.demo', 'student', 'AIML']
    ];
    for (const [loginId, role, department] of expected) {
      const user = savedState.users.find(item => item.username === loginId);
      assert.ok(user, `missing seeded account ${loginId}`);
      assert.equal(user.role, role);
      assert.equal(user.department, department);
      assert.equal(verifyPassword(password, user.passwordHash), true);
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('seed-demo refuses the public default password on Supabase deployments', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'college-hub-seed-no-password-'));
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('[]');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = server.address().port;
    const env = { ...process.env };
    delete env.DEMO_PASSWORD;
    Object.assign(env, {
      COLLEGE_HUB_DATA_DIR: tempDir,
      SUPABASE_URL: `http://127.0.0.1:${port}`,
      SUPABASE_SECRET_KEY: 'sb_secret_mock_only',
      SUPABASE_STATE_TABLE: 'college_hub_state',
      ENABLE_DEMO_SEED: 'true'
    });
    const result = await run(process.execPath, ['scripts/seed-demo.js'], { cwd: path.join(__dirname, '..'), env });
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /set DEMO_PASSWORD/i);
  } finally {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
