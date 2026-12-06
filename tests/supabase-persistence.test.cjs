const test = require('node:test');
const assert = require('node:assert/strict');
const { loadDatabaseAsync, saveDatabaseAsync } = require('../lib/database');
const { uploadStoredObject, downloadStoredObject, deleteStoredObject } = require('../lib/storage');

const originalFetch = global.fetch;
const originalEnv = {
  SUPABASE_URL: process.env.SUPABASE_URL,
  SUPABASE_SECRET_KEY: process.env.SUPABASE_SECRET_KEY,
  SUPABASE_STORAGE_BUCKET: process.env.SUPABASE_STORAGE_BUCKET,
  SUPABASE_STATE_TABLE: process.env.SUPABASE_STATE_TABLE
};

function enableSupabase() {
  process.env.SUPABASE_URL = 'https://project-ref.supabase.co';
  process.env.SUPABASE_SECRET_KEY = 'sb_secret_test_only';
  process.env.SUPABASE_STORAGE_BUCKET = 'college-documents';
  process.env.SUPABASE_STATE_TABLE = 'college_hub_state';
}

test('Supabase JSONB state is saved and loaded using the server-only apikey header', async () => {
  enableSupabase();
  let storedState = null;
  const requests = [];
  global.fetch = async (url, options = {}) => {
    requests.push({ url: String(url), options });
    if (options.method === 'POST') {
      storedState = JSON.parse(options.body).state;
      return new Response(null, { status: 201 });
    }
    return new Response(JSON.stringify(storedState ? [{ state: storedState }] : []), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  };

  try {
    const state = { schemaVersion: 1, users: [{ id: 'u1' }], departments: { AIML: { resources: [{ subject: 'Mathematics' }] } } };
    await saveDatabaseAsync(state);
    const loaded = await loadDatabaseAsync();
    assert.equal(loaded.users[0].id, 'u1');
    assert.equal(loaded.departments.AIML.resources[0].subject, 'Mathematics');
    assert.equal(requests[0].options.headers.apikey, 'sb_secret_test_only');
    assert.equal(requests[0].options.headers.Authorization, undefined);
    assert.match(requests[0].url, /rest\/v1\/college_hub_state\?on_conflict=id$/);
    assert.match(requests[1].url, /rest\/v1\/college_hub_state\?id=eq\.main&select=state$/);
  } finally {
    global.fetch = originalFetch;
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test('Supabase Storage uploads, downloads and deletes department-scoped objects', async () => {
  enableSupabase();
  const calls = [];
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (!options.method || options.method === 'GET') return new Response(Buffer.from('test-file'), { status: 200 });
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  try {
    const bytes = Buffer.from('test-file');
    await uploadStoredObject('AIML/notes/file-1.pdf', bytes, 'application/pdf');
    const downloaded = await downloadStoredObject('AIML/notes/file-1.pdf');
    await deleteStoredObject('AIML/notes/file-1.pdf');
    assert.equal(downloaded.toString('utf8'), 'test-file');
    assert.equal(calls[0].options.method, 'POST');
    assert.equal(calls[0].options.headers.apikey, 'sb_secret_test_only');
    assert.match(calls[0].url, /storage\/v1\/object\/college-documents\/AIML\/notes\/file-1\.pdf$/);
    assert.match(calls[1].url, /storage\/v1\/object\/authenticated\/college-documents\/AIML\/notes\/file-1\.pdf$/);
    assert.equal(calls[2].options.method, 'DELETE');
    assert.deepEqual(JSON.parse(calls[2].options.body), { prefixes: ['AIML/notes/file-1.pdf'] });
  } finally {
    global.fetch = originalFetch;
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
