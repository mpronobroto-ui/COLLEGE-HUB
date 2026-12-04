const $ = id => document.getElementById(id);
let authToken = sessionStorage.getItem('jarvis_token') || '';
let selectedDeviceId = '';
let latestAnalysis = null;
let availableWindows = [];

async function rawApi(path, options = {}) {
  const response = await fetch(path, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.detail || `Request failed (${response.status})`);
  return data;
}
async function api(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (authToken) headers.set('Authorization', `Bearer ${authToken}`);
  const response = await fetch(path, { ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) { signOut(); throw new Error('Your session expired. Please sign in again.'); }
  if (!response.ok) throw new Error(data.detail || `Request failed (${response.status})`);
  return data;
}
function showApp() { $('loginScreen').hidden = true; $('appShell').hidden = false; $('connection').textContent = 'Private session'; }
function signOut() { authToken = ''; sessionStorage.removeItem('jarvis_token'); $('appShell').hidden = true; $('loginScreen').hidden = false; $('loginPassword').value = ''; }
$('loginForm').addEventListener('submit', async event => {
  event.preventDefault(); $('loginError').textContent = 'Signing in…';
  try {
    const data = await rawApi('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: $('loginPassword').value }) });
    authToken = data.access_token; sessionStorage.setItem('jarvis_token', authToken); $('loginError').textContent = ''; showApp(); await refreshDevices();
  } catch (error) { $('loginError').textContent = error.message; }
});
$('logoutBtn').onclick = signOut;
if (authToken) api('/api/companion/devices').then(() => { showApp(); refreshDevices(); }).catch(() => signOut());

function addMessage(role, message) {
  const box = document.createElement('div'); box.className = `message ${role}`;
  const meta = document.createElement('div'); meta.className = 'meta'; meta.textContent = role === 'user' ? 'YOU' : 'JARVIS';
  const body = document.createElement('div'); body.className = 'message-body'; body.textContent = message;
  box.append(meta, body); $('messages').append(box); $('messages').scrollTop = $('messages').scrollHeight; return box;
}
function setMessageText(box, text) { const body = box.querySelector('.message-body'); if (body) body.textContent = text; }
function actionLabel(action, params = {}) {
  const names = { open_app: `Open ${params.app}`, open_url: `Open ${params.url}`, system_info: 'Read PC system information',
    type_text: `Type text in Notepad (${(params.text || '').length} characters)`, press_key: `Press ${params.key}`,
    mouse_move: `Move pointer to (${params.x}, ${params.y})`, mouse_click: `One left-click at (${params.x}, ${params.y})`,
    window_list: 'List visible windows', window_focus: `Focus ${params.title}`, window_minimize: `Minimize ${params.title}`, window_restore: `Restore ${params.title}` };
  return names[action] || 'Approved computer action';
}
function renderActionResult(parent, result) {
  const block = document.createElement('div'); block.className = 'action-result';
  block.textContent = `${result.ok ? 'Completed: ' : 'Not completed: '}${result.message || 'No result returned.'}`; parent.append(block);
  if (result.data && Array.isArray(result.data.windows)) {
    availableWindows = result.data.windows;
    $('windowSelect').replaceChildren();
    const empty = document.createElement('option'); empty.value = ''; empty.textContent = availableWindows.length ? 'Choose a visible window' : 'No titled windows found'; $('windowSelect').append(empty);
    availableWindows.forEach(title => { const option = document.createElement('option'); option.value = title; option.textContent = title; $('windowSelect').append(option); });
  }
  if (result.data && Object.keys(result.data).length) {
    const pre = document.createElement('pre'); pre.textContent = JSON.stringify(result.data, null, 2); parent.append(pre);
  }
  return block;
}
function showActionSuggestion(box, result) {
  const btn = document.createElement('button'); btn.className = 'primary inline-action'; btn.textContent = 'Review and request on my computer';
  btn.onclick = async () => {
    btn.disabled = true; btn.textContent = 'Waiting for your computer…';
    try { const data = await requestCompanionAction(result.action, result.params || {}); renderActionResult(box, data); }
    catch (error) { const note = document.createElement('div'); note.className = 'action-result'; note.textContent = error.message; box.append(note); }
    finally { btn.disabled = false; btn.textContent = 'Review and request on my computer'; }
  };
  box.append(btn);
}
function renderTaskPlan(box, result) {
  const intro = document.createElement('p'); intro.className = 'plan-intro'; intro.textContent = `${result.message} Each step must be approved separately, in order.`; box.append(intro);
  const list = document.createElement('div'); list.className = 'plan-list';
  let previousCompleted = true;
  result.steps.forEach((step, index) => {
    const card = document.createElement('div'); card.className = 'plan-step';
    const number = document.createElement('span'); number.className = 'step-number'; number.textContent = String(index + 1);
    const details = document.createElement('div'); details.className = 'step-details';
    const label = document.createElement('b'); label.textContent = actionLabel(step.action, step.params);
    const state = document.createElement('small'); state.textContent = index === 0 ? 'Ready for your approval' : 'Waiting for previous step';
    details.append(label, state);
    const button = document.createElement('button'); button.className = 'secondary step-button'; button.textContent = 'Review step'; button.disabled = index !== 0;
    button.onclick = async () => {
      button.disabled = true; button.textContent = 'Waiting…'; state.textContent = 'Waiting for browser and local approval';
      try {
        const outcome = await requestCompanionAction(step.action, step.params || {});
        state.textContent = outcome.ok ? 'Completed' : 'Declined or failed';
        state.className = outcome.ok ? 'step-success' : 'step-failed';
        renderActionResult(card, outcome);
        if (outcome.ok) {
          const next = list.children[index + 1];
          if (next) { const nextButton = next.querySelector('button'); const nextState = next.querySelector('.step-details small'); nextButton.disabled = false; nextState.textContent = 'Ready for your approval'; }
        } else { state.textContent += ' · Later steps remain locked'; }
        button.textContent = outcome.ok ? 'Completed' : 'Finished';
      } catch (error) {
        state.textContent = error.message; state.className = 'step-failed'; button.disabled = false; button.textContent = 'Try again';
      }
    };
    card.append(number, details, button); list.append(card);
  });
  box.append(list);
}
$('chatForm').addEventListener('submit', async event => {
  event.preventDefault(); const text = $('message').value.trim(); if (!text) return;
  $('message').value = ''; $('welcome').hidden = true; addMessage('user', text); const waiting = addMessage('assistant', 'Thinking…');
  try {
    const result = await api('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: text }) });
    setMessageText(waiting, result.message || 'Done.');
    if (result.type === 'action_suggestion') showActionSuggestion(waiting, result);
    if (result.type === 'task_plan') renderTaskPlan(waiting, result);
    if (result.type === 'search' || result.type === 'open_url') {
      const link = document.createElement('a'); link.href = result.url; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = 'Open link'; link.className = 'inline-link'; waiting.append(link);
    }
    if (result.type === 'system_info') { const pre = document.createElement('pre'); pre.textContent = JSON.stringify(result.data, null, 2); waiting.append(pre); }
  } catch (error) { setMessageText(waiting, error.message); }
});
document.querySelectorAll('[data-prompt]').forEach(button => button.onclick = () => { $('message').value = button.dataset.prompt; $('chatForm').requestSubmit(); });
$('newChat').onclick = () => { $('messages').replaceChildren(); $('welcome').hidden = false; $('message').focus(); };
$('voiceBtn').onclick = () => {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) { addMessage('assistant', 'Voice input is not supported here. Try Chrome or Edge.'); return; }
  const rec = new Recognition(); rec.lang = 'en-IN'; rec.onresult = event => $('message').value = event.results[0][0].transcript; rec.start();
};

function setPanel(name) {
  document.querySelectorAll('.nav').forEach(button => button.classList.toggle('active', button.dataset.panel === name));
  document.querySelectorAll('.panel').forEach(panel => panel.classList.toggle('active', panel.id === `${name}Panel`));
  const titles = { chat: 'How can I help?', companion: 'Your computer', analysis: 'Data analysis studio', files: 'My workspace', system: 'Cloud monitor', activity: 'Activity and security' };
  $('pageTitle').textContent = titles[name] || 'JARVIS';
  if (name === 'files') loadFiles(); if (name === 'system') loadSystem(); if (name === 'companion') refreshDevices(); if (name === 'activity') loadAudit();
}
document.querySelectorAll('.nav').forEach(button => button.onclick = () => setPanel(button.dataset.panel));

async function refreshDevices() {
  if (!authToken) return; const list = $('deviceList');
  try {
    const result = await api('/api/companion/devices'); const devices = result.devices || []; list.replaceChildren(); $('deviceSelect').replaceChildren();
    const empty = document.createElement('option'); empty.value = ''; empty.textContent = devices.length ? 'Select a computer' : 'No paired computer'; $('deviceSelect').append(empty);
    devices.forEach(device => {
      const option = document.createElement('option'); option.value = device.device_id; option.textContent = device.name; $('deviceSelect').append(option);
      const row = document.createElement('div'); row.className = 'device-row'; const text = document.createElement('div');
      const strong = document.createElement('b'); strong.textContent = device.name; const small = document.createElement('small'); small.textContent = device.online ? `Connected now · last heartbeat ${device.last_seen ? new Date(device.last_seen * 1000).toLocaleTimeString() : 'recently'}` : 'Paired · companion offline';
      text.append(strong, small); const status = document.createElement('span'); status.className = device.online ? 'device-online' : 'device-offline'; status.textContent = device.online ? 'ONLINE' : 'OFFLINE';
      const revoke = document.createElement('button'); revoke.className = 'revoke-btn'; revoke.textContent = 'Revoke'; revoke.onclick = () => revokeDevice(device.device_id, device.name);
      row.append(text, status, revoke); list.append(row);
    });
    if (!devices.some(device => device.device_id === selectedDeviceId)) selectedDeviceId = devices[0]?.device_id || '';
    $('deviceSelect').value = selectedDeviceId; if (!devices.length) list.textContent = 'No devices paired yet. Generate a code above.';
  } catch (error) { list.textContent = error.message; }
}
$('deviceSelect').onchange = () => { selectedDeviceId = $('deviceSelect').value; };
$('refreshDevices').onclick = refreshDevices;
$('startPairing').onclick = async () => {
  const button = $('startPairing'); button.disabled = true;
  try { const data = await api('/api/companion/pair/start', { method: 'POST' }); $('pairCode').replaceChildren(); $('pairCode').append(document.createTextNode(data.pair_code)); const note = document.createElement('span'); note.className = 'small-note'; note.textContent = 'Valid for 5 minutes · one use'; $('pairCode').append(note); }
  catch (error) { $('companionResult').textContent = error.message; }
  finally { button.disabled = false; }
};
async function revokeDevice(deviceId, name) {
  if (!confirm(`Revoke JARVIS access for ${name}? The companion will disconnect.`)) return;
  try { await api('/api/companion/revoke', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device_id: deviceId }) }); selectedDeviceId = ''; await refreshDevices(); $('companionResult').textContent = 'Device access revoked.'; }
  catch (error) { $('companionResult').textContent = error.message; }
}
async function requestCompanionAction(action, params = {}) {
  if (!selectedDeviceId) throw new Error('Select a paired computer first.');
  const description = actionLabel(action, params);
  if (!confirm(`Send this request to your computer?\n\n${description}\n\nYou must approve it again in the companion terminal.`)) throw new Error('Cancelled in browser.');
  $('companionResult').textContent = 'Waiting for local approval on your computer…';
  const result = await api('/api/companion/command', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device_id: selectedDeviceId, action, params }) });
  $('companionResult').textContent = `${result.ok ? 'Completed: ' : 'Not completed: '}${result.message}`;
  if (result.data && Array.isArray(result.data.windows)) {
    availableWindows = result.data.windows; $('windowSelect').replaceChildren();
    const empty = document.createElement('option'); empty.value = ''; empty.textContent = availableWindows.length ? 'Choose a visible window' : 'No titled windows found'; $('windowSelect').append(empty);
    availableWindows.forEach(title => { const option = document.createElement('option'); option.value = title; option.textContent = title; $('windowSelect').append(option); });
  }
  if (result.data && Object.keys(result.data).length) $('companionResult').textContent += `\n${JSON.stringify(result.data, null, 2)}`;
  return result;
}
document.querySelectorAll('.action-card').forEach(button => button.onclick = async () => {
  const action = button.dataset.action; const params = button.dataset.app ? { app: button.dataset.app } : {};
  try { await requestCompanionAction(action, params); } catch (error) { $('companionResult').textContent = error.message; }
});
$('openComputerUrl').onclick = async () => { try { const url = $('computerUrl').value.trim(); if (!url) throw new Error('Enter a website address first.'); await requestCompanionAction('open_url', { url }); } catch (error) { $('companionResult').textContent = error.message; } };
$('typeTextBtn').onclick = async () => { try { const text = $('typeText').value; if (!text) throw new Error('Enter text to type first.'); await requestCompanionAction('type_text', { text, target_app: 'notepad' }); } catch (error) { $('companionResult').textContent = error.message; } };
$('pressKeyBtn').onclick = async () => { try { await requestCompanionAction('press_key', { key: $('safeKey').value, target_app: $('keyTargetApp').value }); } catch (error) { $('companionResult').textContent = error.message; } };
$('moveMouseBtn').onclick = async () => { try { if ($('mouseX').value === '' || $('mouseY').value === '') throw new Error('Enter both screen coordinates first.'); await requestCompanionAction('mouse_move', { x: Number($('mouseX').value), y: Number($('mouseY').value) }); } catch (error) { $('companionResult').textContent = error.message; } };
$('clickMouseBtn').onclick = async () => { try { if ($('mouseX').value === '' || $('mouseY').value === '') throw new Error('Enter both screen coordinates first.'); await requestCompanionAction('mouse_click', { x: Number($('mouseX').value), y: Number($('mouseY').value) }); } catch (error) { $('companionResult').textContent = error.message; } };
$('focusWindowBtn').onclick = async () => { try { const title = $('windowSelect').value; if (!title) throw new Error('List windows and select a window first.'); await requestCompanionAction('window_focus', { title }); } catch (error) { $('companionResult').textContent = error.message; } };
$('minimizeWindowBtn').onclick = async () => { try { const title = $('windowSelect').value; if (!title) throw new Error('List windows and select a window first.'); await requestCompanionAction('window_minimize', { title }); } catch (error) { $('companionResult').textContent = error.message; } };
$('restoreWindowBtn').onclick = async () => { try { const title = $('windowSelect').value; if (!title) throw new Error('List windows and select a window first.'); await requestCompanionAction('window_restore', { title }); } catch (error) { $('companionResult').textContent = error.message; } };

function addMetric(parent, label, value) { const card = document.createElement('div'); card.className = 'metric'; const small = document.createElement('small'); small.textContent = label; const strong = document.createElement('b'); strong.textContent = value; card.append(small, strong); parent.append(card); }
function renderChart(chart) {
  const card = document.createElement('div'); card.className = 'chart-card'; const title = document.createElement('h3'); title.textContent = chart.title; card.append(title);
  const max = Math.max(1, ...chart.values); const bars = document.createElement('div'); bars.className = 'bar-chart';
  chart.values.forEach((value, index) => {
    const row = document.createElement('div'); row.className = 'bar-row'; const label = document.createElement('span'); label.className = 'bar-label'; label.textContent = chart.labels[index];
    const track = document.createElement('div'); track.className = 'bar-track'; const bar = document.createElement('div'); bar.className = 'bar-fill'; bar.style.width = `${Math.max(2, value / max * 100)}%`; track.append(bar);
    const amount = document.createElement('b'); amount.textContent = String(value); row.append(label, track, amount); bars.append(row);
  });
  card.append(bars); return card;
}
function renderAnalysis(data) {
  const out = $('analysisResult'); out.replaceChildren(); latestAnalysis = data;
  const summary = document.createElement('div'); summary.className = 'analysis-summary';
  const title = document.createElement('h3'); title.textContent = `${data.filename} · ${data.rows} rows · ${data.columns} columns`;
  const metrics = document.createElement('div'); metrics.className = 'system-grid'; addMetric(metrics, 'Rows', data.rows.toLocaleString()); addMetric(metrics, 'Columns', data.columns); addMetric(metrics, 'Duplicate rows', data.duplicate_rows); addMetric(metrics, 'Columns with missing data', Object.values(data.missing_values).filter(value => value > 0).length);
  summary.append(title, metrics); out.append(summary);
  const insights = document.createElement('div'); insights.className = 'result-box'; const insightTitle = document.createElement('h3'); insightTitle.textContent = 'Data-quality and statistical findings'; const list = document.createElement('ul'); list.className = 'insight-list';
  (data.insights || []).forEach(text => { const item = document.createElement('li'); item.textContent = text; list.append(item); }); insights.append(insightTitle, list);
  if (data.ai_insights) { const aiTitle = document.createElement('h3'); aiTitle.textContent = 'Gemini commentary (aggregate statistics only)'; const aiText = document.createElement('p'); aiText.textContent = data.ai_insights; insights.append(aiTitle, aiText); }
  out.append(insights);
  const numeric = data.numeric_summary || {}; const numericColumns = Object.keys(numeric);
  if (numericColumns.length) {
    const statsWrap = document.createElement('div'); statsWrap.className = 'result-box table-wrap';
    const statsTitle = document.createElement('h3'); statsTitle.textContent = 'Descriptive statistics';
    const statsTable = document.createElement('table'); const statsHead = document.createElement('thead'); const statsHeadRow = document.createElement('tr');
    const firstHead = document.createElement('th'); firstHead.textContent = 'Measure'; statsHeadRow.append(firstHead);
    numericColumns.forEach(column => { const th = document.createElement('th'); th.textContent = column; statsHeadRow.append(th); });
    statsHead.append(statsHeadRow); statsTable.append(statsHead); const statsBody = document.createElement('tbody');
    ['count', 'mean', 'std', 'min', '25%', '50%', '75%', 'max'].forEach(measure => {
      const tr = document.createElement('tr'); const nameCell = document.createElement('td'); nameCell.textContent = measure; tr.append(nameCell);
      numericColumns.forEach(column => { const td = document.createElement('td'); const value = numeric[column][measure]; td.textContent = value == null ? '—' : String(value); tr.append(td); });
      statsBody.append(tr);
    });
    statsTable.append(statsBody); statsWrap.append(statsTitle, statsTable); out.append(statsWrap);
  }
  if (Array.isArray(data.charts) && data.charts.length) { const charts = document.createElement('div'); charts.className = 'charts-grid'; data.charts.forEach(chart => charts.append(renderChart(chart))); out.append(charts); }
  const tableWrap = document.createElement('div'); tableWrap.className = 'result-box table-wrap'; const tableTitle = document.createElement('h3'); tableTitle.textContent = 'Preview · first 10 rows'; const table = document.createElement('table');
  const columns = data.column_names || []; const thead = document.createElement('thead'); const header = document.createElement('tr'); columns.forEach(column => { const th = document.createElement('th'); th.textContent = column; header.append(th); }); thead.append(header); table.append(thead);
  const tbody = document.createElement('tbody'); (data.preview || []).forEach(row => { const tr = document.createElement('tr'); columns.forEach(column => { const td = document.createElement('td'); td.textContent = row[column] == null ? '—' : String(row[column]); tr.append(td); }); tbody.append(tr); }); table.append(tbody); tableWrap.append(tableTitle, table); out.append(tableWrap);
  const download = document.createElement('button'); download.className = 'secondary download-report'; download.textContent = 'Download analysis report (JSON)'; download.onclick = () => { const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }); const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = `${(data.filename || 'jarvis-analysis').replace(/[^a-zA-Z0-9._-]/g, '_')}.analysis.json`; link.click(); URL.revokeObjectURL(url); }; out.append(download);
}
$('dataFile').onchange = async event => {
  const file = event.target.files[0]; if (!file) return; const out = $('analysisResult'); out.textContent = 'Analyzing file…';
  const form = new FormData(); form.append('file', file); form.append('include_ai_insights', $('aiInsightsOptIn').checked ? 'true' : 'false');
  try { const result = await api('/api/analyze', { method: 'POST', body: form }); renderAnalysis(result); }
  catch (error) { out.textContent = error.message; }
  finally { event.target.value = ''; }
};

async function loadFiles() {
  const list = $('fileList');
  try { const data = await api('/api/files'); list.replaceChildren(); if (!data.files.length) { list.textContent = 'No files yet.'; return; } data.files.forEach(file => { const row = document.createElement('div'); row.className = 'file-item'; row.textContent = `▤ ${file.name} · ${file.size} bytes`; list.append(row); }); }
  catch (error) { list.textContent = error.message; }
}
$('createFile').onclick = async () => {
  try { await api('/api/files', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: $('fileName').value, content: $('fileContent').value }) }); $('fileName').value = ''; $('fileContent').value = ''; loadFiles(); }
  catch (error) { alert(error.message); }
};
async function loadSystem() {
  const grid = $('systemGrid'); grid.textContent = 'Loading…';
  try { const data = await api('/api/system'); grid.replaceChildren(); [['Runtime OS', data.os], ['CPU usage', `${data.cpu_percent}%`], ['Memory used', `${data.ram_percent}%`], ['Installed RAM', `${data.ram_total_gb} GB`], ['Disk used', `${data.disk_percent}%`], ['Host', data.hostname]].forEach(([label, value]) => addMetric(grid, label, value)); }
  catch (error) { grid.textContent = error.message; }
}
$('refreshSystem').onclick = loadSystem;
async function loadAudit() {
  const list = $('auditList'); list.textContent = 'Loading activity…';
  try {
    const data = await api('/api/audit'); list.replaceChildren();
    if (!data.events.length) { list.textContent = 'No activity recorded yet.'; return; }
    data.events.forEach(event => { const row = document.createElement('div'); row.className = 'audit-row'; const info = document.createElement('div'); const title = document.createElement('b'); title.textContent = event.event.replaceAll('_', ' '); const detail = document.createElement('small'); detail.textContent = event.detail || ''; info.append(title, detail); const time = document.createElement('time'); time.textContent = event.time ? new Date(event.time).toLocaleString() : ''; const state = document.createElement('span'); state.className = `audit-status ${event.status === 'success' || event.status === 'online' ? 'good' : event.status === 'denied' || event.status === 'error' ? 'bad' : ''}`; state.textContent = event.status; row.append(info, state, time); list.append(row); });
  } catch (error) { list.textContent = error.message; }
}
$('refreshAudit').onclick = loadAudit;
rawApi('/api/health').then(data => { if (!data.auth_configured) $('loginError').textContent = 'Owner setup required: set JARVIS_ADMIN_PASSWORD and JARVIS_SECRET_KEY in your hosting environment.'; }).catch(() => {});
