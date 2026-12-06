function storageConfig() {
  const url = String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = String(process.env.SUPABASE_SECRET_KEY || '').trim();
  if (!url && !key) return null;
  if (!url || !key) throw new Error('Supabase Storage requires both SUPABASE_URL and SUPABASE_SECRET_KEY.');
  const bucket = String(process.env.SUPABASE_STORAGE_BUCKET || 'college-documents').trim();
  if (!/^[a-z0-9][a-z0-9._-]{1,62}$/i.test(bucket)) throw new Error('SUPABASE_STORAGE_BUCKET must be a valid bucket name.');
  return { url, key, bucket };
}

function encodeObjectPath(objectPath) {
  return String(objectPath).split('/').map(part => encodeURIComponent(part)).join('/');
}

async function storageRequest(config, endpoint, options = {}) {
  const response = await fetch(`${config.url}${endpoint}`, {
    ...options,
    headers: {
      apikey: config.key,
      ...(options.headers || {})
    }
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 600);
    const hint = response.status === 404 ? ' Check that the private college-documents bucket exists in Supabase Storage.' : '';
    throw new Error(`Supabase Storage request failed (${response.status}). ${detail}${hint}`);
  }
  return response;
}

function isRemoteStorageEnabled() {
  return Boolean(storageConfig());
}

async function uploadStoredObject(objectPath, buffer, contentType) {
  const config = storageConfig();
  if (!config) throw new Error('Supabase Storage is not configured.');
  await storageRequest(config, `/storage/v1/object/${encodeURIComponent(config.bucket)}/${encodeObjectPath(objectPath)}`, {
    method: 'POST',
    headers: {
      'Content-Type': contentType || 'application/octet-stream',
      'x-upsert': 'true'
    },
    body: buffer
  });
}

async function downloadStoredObject(objectPath) {
  const config = storageConfig();
  if (!config) throw new Error('Supabase Storage is not configured.');
  const response = await storageRequest(config, `/storage/v1/object/authenticated/${encodeURIComponent(config.bucket)}/${encodeObjectPath(objectPath)}`);
  return Buffer.from(await response.arrayBuffer());
}

async function deleteStoredObject(objectPath) {
  if (!objectPath) return;
  const config = storageConfig();
  if (!config) return;
  await storageRequest(config, `/storage/v1/object/${encodeURIComponent(config.bucket)}`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prefixes: [String(objectPath)] })
  });
}

module.exports = { isRemoteStorageEnabled, uploadStoredObject, downloadStoredObject, deleteStoredObject };
