const $ = id => document.getElementById(id);
let authToken = sessionStorage.getItem('jarvis_token') || '';
let remoteSocket = null;
let remotePeerConnection = null;
let remoteSession = null;
let remotePollCancelled = false;
let remoteScreenSize = { width: 1, height: 1 };
let selectedDeviceId = '';
let selectedDeviceOnline = false;
let currentSnapshot = null;
let currentSnapshotDeviceId = '';
let deviceOnlineMap = {};
let latestAnalysis = null;
let availableWindows = [];
let conversations = readConversations();
let activeConversationId = conversations[0]?.id || null;
let toastTimer = null;
let chatRequestInFlight = false;
let historyExpanded = false;
let activeAgentId = 'general';
let agentModelMap = {};
const AGENT_NAMES = { general: 'JARVIS', coding: 'Code Engineer', data: 'Data Analyst', tutor: 'Study Tutor', planner: 'Project Planner', writer: 'Business Writer', marketing: 'YouTube & Marketing Creator', research: 'Research Analyst', design: 'UI & Brand Designer', computer: 'Computer Assistant', travel: 'Travel Planner' };

function readConversations() {
  try {
    const items = JSON.parse(localStorage.getItem('jarvis_conversations') || '[]');
    return Array.isArray(items) ? items.filter(item => item && typeof item.id === 'string' && Array.isArray(item.messages)).map(item => ({ ...item, agentId: AGENT_NAMES[item.agentId] ? item.agentId : 'general' })).slice(0, 12) : [];
  } catch { return []; }
}
function persistConversations() {
  conversations = conversations.slice(0, 12);
  try { localStorage.setItem('jarvis_conversations', JSON.stringify(conversations)); } catch { showToast('Browser storage is full. Export an older conversation.'); }
  renderHistoryList();
}
function activeConversation() { return conversations.find(item => item.id === activeConversationId) || null; }
function createConversation(agentId = 'general', title = 'New conversation') {
  setPanel('chat');
  const id = (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const item = { id, title, agentId: AGENT_NAMES[agentId] ? agentId : 'general', updatedAt: Date.now(), messages: [] };
  conversations.unshift(item); activeConversationId = id; activeAgentId = item.agentId; persistConversations(); renderConversation(); updateAgentChrome(); $('message').focus();
}
function renderHistoryList() {
  const list = $('historyList'); if (!list) return;
  const query = ($('historySearch')?.value || '').trim().toLowerCase();
  const visible = conversations.filter(item => !query || item.title.toLowerCase().includes(query) || item.messages.some(message => (message.content || '').toLowerCase().includes(query)));
  list.replaceChildren(); $('historyCount').textContent = String(conversations.length);
  if (!visible.length) { const empty = document.createElement('div'); empty.className = 'history-empty'; empty.textContent = conversations.length ? 'No matching conversations.' : 'Your conversations will appear here.'; list.append(empty); }
  const shown = query || historyExpanded ? visible.slice(0, 12) : visible.slice(0, 4);
  shown.forEach(item => {
    const button = document.createElement('button'); button.className = `history-item${item.id === activeConversationId ? ' active' : ''}`; button.title = item.title || 'Untitled conversation';
    const heading = document.createElement('span'); heading.className = 'history-title'; heading.textContent = item.title || 'Untitled conversation';
    const last = item.messages[item.messages.length - 1]; const preview = document.createElement('small'); preview.className = 'history-preview'; preview.textContent = last ? String(last.content || '').replace(/\s+/g, ' ').slice(0, 46) : (AGENT_NAMES[item.agentId] || 'New chat');
    const foot = document.createElement('span'); foot.className = 'history-foot'; const agent = document.createElement('i'); agent.textContent = AGENT_NAMES[item.agentId] || 'JARVIS'; const time = document.createElement('time'); time.textContent = item.updatedAt ? new Date(item.updatedAt).toLocaleDateString([], { month: 'short', day: 'numeric' }) : ''; foot.append(agent, time);
    button.append(heading, preview, foot);
    button.onclick = () => { activeConversationId = item.id; activeAgentId = item.agentId || 'general'; renderHistoryList(); renderConversation(); updateAgentChrome(); setPanel('chat'); setSidebarOpen(false); };
    list.append(button);
  });
  list.classList.toggle('expanded', Boolean(query) || historyExpanded);
  const more = $('historyMore');
  if (more) {
    more.hidden = Boolean(query) || visible.length <= 4;
    more.textContent = historyExpanded ? 'Show recent chats' : `View all ${visible.length} chats`;
    more.setAttribute('aria-expanded', String(historyExpanded));
  }
}
function updateAgentChrome() {
  const name = AGENT_NAMES[activeAgentId] || 'JARVIS';
  const title = $('pageTitle'); if (title) title.textContent = activeAgentId === 'general' ? 'JARVIS AI' : `JARVIS AI · ${name}`;
  const notice = $('activeAgentNotice'); if (notice && !notice.hidden) { const model = agentModelMap[activeAgentId]?.model || $('headerModel')?.textContent || 'Groq model'; notice.textContent = `${name} · ${model} · specialist instructions active`; }
  document.querySelectorAll('[data-agent]').forEach(button => button.classList.toggle('agent-selected', button.dataset.agent === activeAgentId));
}
function selectAgent(agentId) {
  const safeId = AGENT_NAMES[agentId] ? agentId : 'general';
  const current = activeConversation();
  if (current?.messages?.length) createConversation(safeId, AGENT_NAMES[safeId]);
  else if (current) { current.agentId = safeId; current.title = AGENT_NAMES[safeId]; current.updatedAt = Date.now(); activeAgentId = safeId; persistConversations(); renderConversation(); }
  else createConversation(safeId, AGENT_NAMES[safeId]);
  activeAgentId = safeId; renderHistoryList(); setPanel('chat'); updateAgentChrome(); setSidebarOpen(false);
  const agentNote = $('activeAgentNotice'); if (agentNote) { agentNote.hidden = false; } updateAgentChrome();
  showToast(`${AGENT_NAMES[safeId]} selected.`);
}

function showToast(message) {
  const toast = $('toast'); if (!toast) return;
  toast.textContent = message; toast.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => toast.classList.remove('show'), 2600);
}
async function rawApi(path, options = {}) {
  const response = await fetch(path, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.detail || `Request failed (${response.status})`);
  return data;
}
async function api(path, options = {}) {
  const { timeoutMs = (path === '/api/chat' ? 42000 : 18000), ...fetchOptions } = options;
  const headers = new Headers(fetchOptions.headers || {});
  if (authToken) headers.set('Authorization', `Bearer ${authToken}`);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(path, { ...fetchOptions, headers, signal: controller.signal });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) { signOut(); throw new Error('Your session expired. Please sign in again.'); }
    if (!response.ok) throw new Error(data.detail || `Request failed (${response.status})`);
    return data;
  } catch (error) {
    if (error.name === 'AbortError') throw new Error(path === '/api/chat' ? 'JARVIS timed out while waiting for Groq. Your message is saved; wait for the Groq reset window and try again.' : 'The server request timed out. Check your connection and try again.');
    throw error;
  } finally { clearTimeout(timeout); }
}
function showApp() {
  $('loginScreen').hidden = true; $('appShell').hidden = false; $('connection').textContent = 'Private session';
  if (!activeConversationId || !activeConversation()) createConversation(); else renderConversation();
  renderHistoryList(); loadHealth();
}
function signOut() { remotePollCancelled = true; if (remotePeerConnection) { try { remotePeerConnection.close(); } catch {} remotePeerConnection = null; } if (remoteSession && selectedDeviceId && authToken) { fetch('/api/companion/remote-session/stop', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${authToken}` }, body: JSON.stringify({ device_id: selectedDeviceId, session_id: remoteSession.session_id }) }).catch(() => {}); } if (remoteSocket) { try { remoteSocket.close(); } catch {} remoteSocket = null; } remoteSession = null; authToken = ''; sessionStorage.removeItem('jarvis_token'); $('appShell').hidden = true; $('loginScreen').hidden = false; $('loginPassword').value = ''; }
$('loginForm').addEventListener('submit', async event => {
  event.preventDefault(); $('loginError').textContent = 'Verifying secure session…';
  try {
    const data = await rawApi('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: $('loginPassword').value, totp_code: $('loginTotp').value.trim() || null }) });
    authToken = data.access_token; sessionStorage.setItem('jarvis_token', authToken); $('loginPassword').value = ''; $('loginTotp').value = ''; $('loginError').textContent = ''; showApp(); await refreshDevices();
  } catch (error) { $('loginError').textContent = error.message; }
});
$('logoutBtn').onclick = signOut;
$('railProfile').onclick = signOut;
$('focusSearch').onclick = () => $('historySearch').focus();
function setSidebarOpen(open) {
  const shell = $('appShell');
  shell.classList.toggle('sidebar-open', Boolean(open));
  $('toggleSidebar')?.setAttribute('aria-expanded', String(Boolean(open)));
  $('sidebarBackdrop')?.setAttribute('aria-hidden', String(!open));
}
$('toggleSidebar').onclick = () => setSidebarOpen(!$('appShell').classList.contains('sidebar-open'));
$('sidebarBackdrop').onclick = () => setSidebarOpen(false);
document.addEventListener('keydown', event => { if (event.key === 'Escape') setSidebarOpen(false); });
$('toolsMenuBtn').onclick = () => { const menu = $('toolsMenu'); const open = menu.hidden; menu.hidden = !open; $('toolsMenuBtn').setAttribute('aria-expanded', String(open)); };
document.querySelectorAll('[data-open-panel]').forEach(button => button.addEventListener('click', () => { $('toolsMenu').hidden = true; $('toolsMenuBtn').setAttribute('aria-expanded', 'false'); setPanel(button.dataset.openPanel); }));
document.addEventListener('click', event => { if (!event.target.closest('.tools-menu-wrap')) { const menu = $('toolsMenu'); if (menu) menu.hidden = true; const toggle = $('toolsMenuBtn'); if (toggle) toggle.setAttribute('aria-expanded', 'false'); } });
if (authToken) api('/api/companion/devices').then(() => { showApp(); refreshDevices(); }).catch(() => signOut());

function appendInlineMarkdown(parent, text) {
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|~~[^~]+~~|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\))/g;
  let cursor = 0; let match;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > cursor) parent.append(document.createTextNode(text.slice(cursor, match.index)));
    const token = match[0]; let element;
    if (token.startsWith('`')) { element = document.createElement('code'); element.textContent = token.slice(1, -1); }
    else if (token.startsWith('**')) { element = document.createElement('strong'); element.textContent = token.slice(2, -2); }
    else if (token.startsWith('~~')) { element = document.createElement('del'); element.textContent = token.slice(2, -2); }
    else if (token.startsWith('*')) { element = document.createElement('em'); element.textContent = token.slice(1, -1); }
    else { element = document.createElement('a'); element.textContent = match[2]; element.href = match[3]; element.target = '_blank'; element.rel = 'noopener noreferrer'; }
    parent.append(element); cursor = pattern.lastIndex;
  }
  if (cursor < text.length) parent.append(document.createTextNode(text.slice(cursor)));
}
function codeFilename(language, info) {
  const found = String(info || '').match(/(?:^|\s)filename=([^\s]+)/i);
  const explicit = found?.[1] ? found[1].replace(/^['"]|['"]$/g, '') : '';
  const base = explicit || ({ python: 'program.py', py: 'program.py', javascript: 'script.js', js: 'script.js', typescript: 'script.ts', ts: 'script.ts', html: 'index.html', css: 'styles.css', java: 'Main.java', c: 'main.c', cpp: 'main.cpp', sql: 'query.sql', json: 'data.json', bash: 'script.sh', sh: 'script.sh' }[String(language || '').toLowerCase()] || 'generated-code.txt');
  return safeFileName(base.split(/[\\/]/).pop());
}
function renderCodeBlock(parent, language, info, source) {
  const wrap = document.createElement('section'); wrap.className = 'code-block';
  const toolbar = document.createElement('div'); toolbar.className = 'code-toolbar';
  const label = document.createElement('span'); label.className = 'code-language'; label.textContent = language || 'code';
  const actions = document.createElement('div'); actions.className = 'code-actions';
  const copy = document.createElement('button'); copy.type = 'button'; copy.className = 'message-action'; copy.textContent = 'Copy code';
  copy.onclick = async () => { try { await navigator.clipboard.writeText(source); showToast('Code copied.'); } catch { showToast('Clipboard access is unavailable in this browser.'); } };
  const filename = codeFilename(language, info);
  const download = document.createElement('button'); download.type = 'button'; download.className = 'message-action'; download.textContent = 'Download';
  download.onclick = () => { downloadBlob(source, filename, 'text/plain;charset=utf-8'); showToast(`Downloaded ${filename}.`); };
  const save = document.createElement('button'); save.type = 'button'; save.className = 'message-action'; save.textContent = 'Save to My Files';
  save.onclick = async () => {
    save.disabled = true; save.textContent = 'Saving…';
    try {
      await api('/api/files', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: filename, content: source }) });
      showToast(`Saved ${filename} to My Files.`);
      if (document.getElementById('fileList')) loadFiles();
    } catch (error) { showToast(error.message.includes('already exists') ? `${filename} already exists. Change the filename in the code fence and try again.` : error.message); }
    finally { save.disabled = false; save.textContent = 'Save to My Files'; }
  };
  actions.append(copy, download, save); toolbar.append(label, actions);
  const pre = document.createElement('pre'); const code = document.createElement('code');
  if (language) code.className = `language-${language.toLowerCase().replace(/[^a-z0-9_-]/g, '')}`;
  code.textContent = source; pre.append(code); wrap.append(toolbar, pre); parent.append(wrap);
}
function renderAssistantMarkdown(container, markdown) {
  container.replaceChildren();
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const fence = line.match(/^```([\w.+-]*)\s*(.*)$/);
    if (fence) {
      const language = fence[1] || 'text'; const info = fence[2] || ''; const codeLines = []; i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) { codeLines.push(lines[i]); i++; }
      if (i < lines.length) i++;
      renderCodeBlock(container, language, info, codeLines.join('\n')); continue;
    }
    const heading = line.match(/^(#{1,3})\s+(.+)$/);
    if (heading) { const h = document.createElement(`h${heading[1].length + 2}`); appendInlineMarkdown(h, heading[2]); container.append(h); i++; continue; }
    if (/^\s*[-*]\s+/.test(line)) {
      const list = document.createElement('ul');
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) { const li = document.createElement('li'); appendInlineMarkdown(li, lines[i].replace(/^\s*[-*]\s+/, '')); list.append(li); i++; }
      container.append(list); continue;
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const list = document.createElement('ol');
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) { const li = document.createElement('li'); appendInlineMarkdown(li, lines[i].replace(/^\s*\d+[.)]\s+/, '')); list.append(li); i++; }
      container.append(list); continue;
    }
    if (line.startsWith('> ')) { const quote = document.createElement('blockquote'); appendInlineMarkdown(quote, line.slice(2)); container.append(quote); i++; continue; }
    const paragraph = document.createElement('p');
    while (i < lines.length && lines[i].trim() && !/^```/.test(lines[i]) && !/^#{1,3}\s/.test(lines[i]) && !/^\s*[-*]\s+/.test(lines[i]) && !/^\s*\d+[.)]\s+/.test(lines[i]) && !lines[i].startsWith('> ')) {
      if (paragraph.childNodes.length) paragraph.append(document.createTextNode(' '));
      appendInlineMarkdown(paragraph, lines[i]); i++;
    }
    container.append(paragraph);
  }
}

function addMessage(role, message, metadata = {}) {
  const box = document.createElement('article'); box.className = `message ${role}`;
  const metaRow = document.createElement('div'); metaRow.className = 'meta-row';
  const meta = document.createElement('div'); meta.className = 'meta'; meta.textContent = role === 'user' ? 'YOU' : 'JARVIS';
  const time = document.createElement('time'); time.className = 'message-time'; time.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  metaRow.append(meta, time);
  const body = document.createElement('div'); body.className = 'message-body';
  if (role === 'assistant' && message !== 'Thinking…') renderAssistantMarkdown(body, message); else body.textContent = message;
  box.append(metaRow, body);
  if (role === 'assistant' && message !== 'Thinking…') addMessageActions(box, message);
  if (metadata.ai) addAiMeta(box, metadata.ai);
  $('messages').append(box); $('messages').scrollTop = $('messages').scrollHeight; return box;
}
function setMessageText(box, text) {
  const body = box.querySelector('.message-body'); if (body) renderAssistantMarkdown(body, text);
  const actions = box.querySelector('.message-actions'); if (actions) actions.remove();
  if (text !== 'Thinking…') addMessageActions(box, text);
}
function addMessageActions(box, text) {
  const actions = document.createElement('div'); actions.className = 'message-actions';
  const copy = document.createElement('button'); copy.className = 'message-action'; copy.textContent = 'Copy'; copy.onclick = async () => { try { await navigator.clipboard.writeText(text); showToast('Message copied.'); } catch { showToast('Clipboard access is unavailable in this browser.'); } };
  actions.append(copy);
  if ('speechSynthesis' in window) { const speak = document.createElement('button'); speak.className = 'message-action'; speak.textContent = 'Read aloud'; speak.onclick = () => { speechSynthesis.cancel(); const utterance = new SpeechSynthesisUtterance(text); utterance.lang = 'en-IN'; speechSynthesis.speak(utterance); }; actions.append(speak); }
  box.append(actions);
}
function addAiMeta(box, ai) {
  if (!ai) return;
  const old = box.querySelector('.ai-meta'); if (old) old.remove();
  const meta = document.createElement('div'); meta.className = 'ai-meta';
  const bits = [ai.provider || 'Groq']; if (ai.model) bits.push(ai.model); if (ai.agent && AGENT_NAMES[ai.agent] && ai.agent !== 'general') bits.push(AGENT_NAMES[ai.agent]); if (Number.isFinite(ai.latency_ms)) bits.push(`${ai.latency_ms.toLocaleString()} ms`);
  meta.textContent = bits.join(' · '); box.append(meta);
}
function renderStoredMessage(message) {
  const box = addMessage(message.role, message.content || '', { ai: message.ai });
  if (message.role === 'assistant' && message.kind === 'task_plan') {
    const note = document.createElement('div'); note.className = 'reference-note';
    note.textContent = 'Saved plan for reference only. Send this request again to generate a fresh plan and action flow.'; box.append(note);
  }
  return box;
}
function renderConversation() {
  const current = activeConversation(); if (current) activeAgentId = current.agentId || 'general'; $('messages').replaceChildren();
  const hasMessages = Boolean(current?.messages?.length); $('welcome').hidden = hasMessages;
  if (current) current.messages.forEach(renderStoredMessage);
  if ($('activeAgentNotice')) { $('activeAgentNotice').hidden = activeAgentId === 'general' || hasMessages; $('activeAgentNotice').textContent = `${AGENT_NAMES[activeAgentId] || 'JARVIS'} is active`; }
  updateAgentChrome(); $('messages').scrollTop = $('messages').scrollHeight;
}
function saveMessage(message) {
  const current = activeConversation(); if (!current) return;
  current.messages.push(message); current.updatedAt = Date.now();
  if (message.role === 'user' && current.title === 'New conversation') current.title = message.content.slice(0, 38) + (message.content.length > 38 ? '…' : '');
  if (current.messages.length > 24) current.messages = current.messages.slice(-24);
  conversations.sort((a, b) => b.updatedAt - a.updatedAt); persistConversations();
}
function actionLabel(action, params = {}) {
  const names = { open_app: `Open ${params.app}`, open_url: `Open ${params.url}`, system_info: 'Read PC system information',
    type_text: `Type text in Notepad (${(params.text || '').length} characters)`, press_key: `Press ${params.key}`,
    mouse_move: `Move pointer to (${params.x}, ${params.y})`, mouse_click: `One left-click at (${params.x}, ${params.y})`,
    file_search: `Search PC files for ${params.query || ''}`, file_info: `Inspect ${params.path || 'selected file'}`, window_list: 'List visible windows', window_focus: `Focus ${params.title}`, window_minimize: `Minimize ${params.title}`, window_restore: `Restore ${params.title}` };
  return names[action] || 'Approved computer action';
}
function formatUptime(seconds) {
  if (seconds == null || seconds === '' || !Number.isFinite(Number(seconds))) return 'Not reported';
  const total = Math.max(0, Math.floor(Number(seconds)));
  const days = Math.floor(total / 86400), hours = Math.floor((total % 86400) / 3600), minutes = Math.floor((total % 3600) / 60);
  return `${days}d ${hours}h ${minutes}m`;
}
function renderSystemInfo(host, data) {
  if (!host || !data) return;
  const card = document.createElement('div'); card.className = 'system-info-card';
  const heading = document.createElement('b'); heading.textContent = 'PC system information'; card.append(heading);
  const facts = [
    ['Operating system', [data.os, data.os_edition].filter(Boolean).join(' · ') || 'Not reported'],
    ['Version / build', data.os_version || 'Not reported'],
    ['Computer name', data.hostname || 'Not reported'],
    ['Processor', data.cpu_name || 'Not reported'],
    ['CPU cores / threads', `${data.cpu_physical_cores ?? '—'} cores / ${data.cpu_logical_cores ?? '—'} threads`],
    ['CPU usage', Number.isFinite(Number(data.cpu_percent)) ? `${data.cpu_percent}%` : 'Not reported'],
    ['CPU frequency', data.cpu_frequency_mhz != null ? `${data.cpu_frequency_mhz} MHz` : 'Not reported'],
    ['Memory', data.ram_total_gb != null ? `${data.ram_used_gb ?? '—'} GB used / ${data.ram_total_gb} GB total (${data.ram_percent ?? '—'}%)` : 'Not reported'],
    ['Architecture', [data.machine, data.architecture].filter(Boolean).join(' · ') || 'Not reported'],
    ['Uptime', formatUptime(data.uptime_seconds)],
    ['Battery', data.battery_percent == null ? 'Not available' : `${data.battery_percent}%${data.battery_plugged ? ' · plugged in' : ''}`],
  ];
  const grid = document.createElement('div'); grid.className = 'system-info-grid';
  facts.forEach(([label, value]) => { const item = document.createElement('div'); item.className = 'system-info-fact'; const key = document.createElement('small'); key.textContent = label; const val = document.createElement('span'); val.textContent = value; item.append(key, val); grid.append(item); });
  card.append(grid);
  if (Array.isArray(data.disks) && data.disks.length) {
    const diskTitle = document.createElement('small'); diskTitle.className = 'system-info-subtitle'; diskTitle.textContent = 'Storage volumes'; card.append(diskTitle);
    data.disks.forEach(disk => { const row = document.createElement('div'); row.className = 'system-disk-row'; const name = document.createElement('b'); name.textContent = `${disk.mount || 'Drive'} · ${disk.filesystem || 'Volume'}`; const usage = document.createElement('span'); usage.textContent = `${disk.used_gb ?? '—'} / ${disk.total_gb ?? '—'} GB used · ${disk.percent ?? '—'}%`; row.append(name, usage); card.append(row); });
  }
  host.append(card);
}
function renderActionResult(parent, result) {
  const block = document.createElement('div'); block.className = 'action-result'; block.textContent = `${result.ok ? 'Completed: ' : 'Not completed: '}${result.message || 'No result returned.'}`; parent.append(block);
  if (result.data && Array.isArray(result.data.windows)) {
    availableWindows = result.data.windows; $('windowSelect').replaceChildren();
    const empty = document.createElement('option'); empty.value = ''; empty.textContent = availableWindows.length ? 'Choose a visible window' : 'No titled windows found'; $('windowSelect').append(empty);
    availableWindows.forEach(title => { const option = document.createElement('option'); option.value = title; option.textContent = title; $('windowSelect').append(option); });
  }
  if (result.data && Object.keys(result.data).length) {
    if (result.data.cpu_name || result.data.ram_total_gb || result.data.disks) renderSystemInfo(parent, result.data);
    else { const pre = document.createElement('pre'); pre.textContent = JSON.stringify(result.data, null, 2); parent.append(pre); }
  }
  return block;
}
function showActionSuggestion(box, result) {
  const btn = document.createElement('button'); btn.className = 'primary inline-action'; btn.textContent = 'Run on my computer';
  btn.onclick = async () => { btn.disabled = true; btn.textContent = 'Waiting for your computer…'; try { renderActionResult(box, await requestCompanionAction(result.action, result.params || {})); } catch (error) { const note = document.createElement('div'); note.className = 'action-result'; note.textContent = error.message; box.append(note); } finally { btn.disabled = false; btn.textContent = 'Run on my computer'; } };
  box.append(btn);
}
function renderTaskPlan(box, result) {
  const intro = document.createElement('p'); intro.className = 'plan-intro'; intro.textContent = `${result.message} Run each step in order; the companion asks for local approval only when needed.`; box.append(intro);
  const list = document.createElement('div'); list.className = 'plan-list';
  result.steps.forEach((step, index) => {
    const card = document.createElement('div'); card.className = 'plan-step';
    const number = document.createElement('span'); number.className = 'step-number'; number.textContent = String(index + 1);
    const details = document.createElement('div'); details.className = 'step-details';
    const label = document.createElement('b'); label.textContent = actionLabel(step.action, step.params);
    const state = document.createElement('small'); state.textContent = index === 0 ? 'Ready to run' : 'Waiting for previous step'; details.append(label, state);
    const button = document.createElement('button'); button.className = 'secondary step-button'; button.textContent = 'Run step'; button.disabled = index !== 0;
    button.onclick = async () => {
      button.disabled = true; button.textContent = 'Waiting…'; state.textContent = 'Waiting for local approval when this step needs it';
      try {
        const outcome = await requestCompanionAction(step.action, step.params || {}); state.textContent = outcome.ok ? 'Completed' : 'Declined or failed'; state.className = outcome.ok ? 'step-success' : 'step-failed'; renderActionResult(card, outcome);
        if (outcome.ok) { const next = list.children[index + 1]; if (next) { next.querySelector('button').disabled = false; next.querySelector('.step-details small').textContent = 'Ready to run'; } }
        else state.textContent += ' · Later steps remain locked'; button.textContent = outcome.ok ? 'Completed' : 'Finished';
      } catch (error) { state.textContent = error.message; state.className = 'step-failed'; button.disabled = false; button.textContent = 'Try again'; }
    };
    card.append(number, details, button); list.append(card);
  });
  box.append(list);
}
async function sendMessage(text) {
  if (!text.trim()) return;
  if (chatRequestInFlight) { showToast('JARVIS is already answering. Please wait for the current reply.'); return; }
  chatRequestInFlight = true;
  $('appShell').classList.add('is-thinking');
  setSidebarOpen(false);
  if (!activeConversation()) createConversation();
  const current = activeConversation(); const priorHistory = current.messages.slice(-8).map(item => ({ role: item.role, content: item.content })).filter(item => item.content);
  $('welcome').hidden = true; $('message').value = ''; autoResizeMessage();
  saveMessage({ role: 'user', content: text, createdAt: Date.now() });
  addMessage('user', text);
  const waiting = addMessage('assistant', 'Thinking…');
  const indicator = document.createElement('span'); indicator.className = 'typing-dots'; indicator.innerHTML = '<i></i><i></i><i></i>'; waiting.querySelector('.message-body').replaceChildren(indicator);
  $('sendButton')?.setAttribute('disabled', 'disabled');
  try {
    const result = await api('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: text, history: priorHistory, client_timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || null, agent_id: activeConversation()?.agentId || activeAgentId || 'general' }) });
    const content = result.message || 'Done.'; setMessageText(waiting, content);
    if (result.type === 'action_suggestion') showActionSuggestion(waiting, result);
    if (result.type === 'task_plan') renderTaskPlan(waiting, result);
    if (result.type === 'search' || result.type === 'open_url') { const link = document.createElement('a'); link.href = result.url; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = 'Open link'; link.className = 'inline-link'; waiting.append(link); }
    if (result.type === 'system_info') { const pre = document.createElement('pre'); pre.textContent = JSON.stringify(result.data, null, 2); waiting.append(pre); }
    const providerMeta = result.ai || { provider: result.source === 'openweather' ? 'OpenWeather' : result.source === 'server-clock' ? 'Live clock' : 'Groq' };
    addAiMeta(waiting, providerMeta);
    saveMessage({ role: 'assistant', content, kind: result.type, steps: result.steps || [], ai: providerMeta, createdAt: Date.now() });
    if (result.ai?.model) { $('headerModel').textContent = result.ai.model; $('sidebarModel').textContent = result.ai.model; $('welcomeModel').textContent = result.ai.model; }
  } catch (error) {
    setMessageText(waiting, error.message); saveMessage({ role: 'assistant', content: error.message, createdAt: Date.now() });
  } finally { chatRequestInFlight = false; $('appShell').classList.remove('is-thinking'); $('sendButton')?.removeAttribute('disabled'); $('message').focus(); }
}
$('chatForm').addEventListener('submit', event => { event.preventDefault(); sendMessage($('message').value.trim()); });
document.addEventListener('click', event => {
  const agentButton = event.target.closest('[data-agent]');
  if (agentButton) { event.preventDefault(); selectAgent(agentButton.dataset.agent || 'general'); return; }
  const promptButton = event.target.closest('[data-prompt]');
  if (promptButton) { event.preventDefault(); const prompt = promptButton.dataset.prompt || ''; if (prompt) sendMessage(prompt); }
});
$('newChat').onclick = createConversation;
$('clearChatBtn').onclick = () => { const current = activeConversation(); if (!current?.messages.length) return; if (!confirm('Clear the messages in this conversation? This only removes the local browser copy.')) return; current.messages = []; current.title = 'New conversation'; current.updatedAt = Date.now(); persistConversations(); renderConversation(); };
$('historySearch').addEventListener('input', () => { historyExpanded = Boolean($('historySearch').value.trim()); renderHistoryList(); });
$('historyMore').onclick = () => { historyExpanded = !historyExpanded; renderHistoryList(); };
$('exportChat').onclick = () => {
  const current = activeConversation(); if (!current?.messages.length) { showToast('There are no messages to export.'); return; }
  const markdown = `# ${current.title}\n\n${current.messages.map(item => `**${item.role === 'user' ? 'You' : 'JARVIS'}**\n\n${item.content}`).join('\n\n---\n\n')}\n`;
  downloadBlob(markdown, `${safeFileName(current.title)}.md`, 'text/markdown'); showToast('Conversation exported.');
};
function downloadBlob(content, filename, type) { const blob = new Blob([content], { type }); const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = filename; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
function safeFileName(value) { return String(value || 'jarvis').replace(/[^a-z0-9._-]+/gi, '-').slice(0, 60) || 'jarvis'; }
function autoResizeMessage() { const input = $('message'); input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 150)}px`; }
$('message').addEventListener('input', autoResizeMessage);
$('message').addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); $('chatForm').requestSubmit(); } });
$('voiceBtn').onclick = () => {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) { showToast('Voice input is not supported here. Try Chrome or Edge.'); return; }
  const rec = new Recognition(); rec.lang = 'en-IN'; rec.interimResults = true; rec.continuous = false;
  const shell = $('appShell'); shell.classList.add('is-listening');
  rec.onresult = event => { $('message').value = Array.from(event.results).map(item => item[0].transcript).join(''); autoResizeMessage(); };
  rec.onerror = event => showToast(`Voice input: ${event.error}`);
  rec.onend = () => shell.classList.remove('is-listening');
  try { rec.start(); showToast('Listening… speak now.'); } catch (error) { shell.classList.remove('is-listening'); showToast('Voice input could not start. Check microphone permission.'); }
};
document.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); $('message').focus(); }
  if (event.key === 'Escape' && document.activeElement === $('message')) $('message').blur();
});
const savedTheme = localStorage.getItem('jarvis_theme') || 'dark'; document.documentElement.dataset.theme = savedTheme;
$('themeToggle').onclick = () => { const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = next; localStorage.setItem('jarvis_theme', next); };

function setPanel(name) {
  document.querySelectorAll('.nav').forEach(button => button.classList.toggle('active', button.dataset.panel === name));
  document.querySelectorAll('.panel').forEach(panel => panel.classList.toggle('active', panel.id === `${name}Panel`));
  const titles = { chat: 'JARVIS AI v4.7.0', companion: 'Your computer', analysis: 'Data studio', files: 'My workspace', system: 'Cloud monitor', activity: 'Activity & security' };
  $('pageTitle').textContent = titles[name] || 'JARVIS'; if (name === 'chat') updateAgentChrome(); $('breadcrumb').textContent = name === 'chat' ? 'JARVIS AI / PERSONAL WORKSPACE' : `WORKSPACE / ${String(name).toUpperCase()}`; if (window.innerWidth <= 760) setSidebarOpen(false);
  if (name === 'files') loadFiles(); if (name === 'system') loadSystem(); if (name === 'companion') refreshDevices(); if (name === 'activity') loadAudit();
}
document.querySelectorAll('.nav').forEach(button => button.onclick = () => setPanel(button.dataset.panel));

async function loadHealth() {
  try {
    const data = await rawApi('/api/health');
    const configured = Boolean(data.ai_configured); $('providerLed').style.background = configured ? 'var(--green)' : 'var(--red)';
    $('providerStatus').textContent = configured ? 'Groq configured' : 'Groq not configured';
    const model = data.groq_model || 'Add GROQ_API_KEY'; agentModelMap = data.ai_agents || {}; $('sidebarModel').textContent = model; $('headerModel').textContent = model; $('welcomeModel').textContent = model; updateAgentChrome();
    $('providerStatus').title = (data.ai_models || []).join(' · ');
    if (!data.auth_configured) $('loginError').textContent = 'Owner setup required: set JARVIS_ADMIN_PASSWORD and JARVIS_SECRET_KEY in Render Environment.';
  } catch { $('providerStatus').textContent = 'Provider status unavailable'; $('providerLed').style.background = 'var(--amber)'; }
}
function closeRemoteViewerUi(message = 'Remote session ended.') {
  if (remoteSocket) { try { remoteSocket.close(); } catch {} remoteSocket = null; }
  if (remotePeerConnection) { try { remotePeerConnection.close(); } catch {} remotePeerConnection = null; }
  remoteSession = null;
  const video = $('remoteScreen'); if (video) { try { video.pause(); } catch {} video.srcObject = null; video.hidden = true; }
  const placeholder = $('remoteScreenPlaceholder'); if (placeholder) { placeholder.hidden = false; placeholder.textContent = 'Your laptop screen will appear here after local approval.'; }
  const start = $('startRemoteSession'); if (start) start.disabled = !selectedDeviceOnline;
  const stop = $('stopRemoteSession'); if (stop) stop.disabled = true;
  const send = $('remoteSendText'); if (send) send.disabled = true;
  const status = $('remoteStatus'); if (status) status.textContent = message;
}
async function remoteAction(action, params = {}) {
  if (!remoteSession || remoteSession.mode !== 'control') throw new Error('Start and locally approve a remote-control session first.');
  return api('/api/companion/remote-action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device_id: selectedDeviceId, session_id: remoteSession.session_id, action, params }) });
}
function waitForIceGatheringComplete(peer, timeoutMs = 20000) {
  if (peer.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { cleanup(); reject(new Error('ICE gathering timed out. Check the configured STUN/TURN server and firewall.')); }, timeoutMs);
    const onChange = () => {
      if (peer.iceGatheringState === 'complete') { cleanup(); resolve(); }
    };
    const cleanup = () => { clearTimeout(timer); peer.removeEventListener('icegatheringstatechange', onChange); };
    peer.addEventListener('icegatheringstatechange', onChange);
  });
}
async function connectRemoteViewer(session, iceServers = []) {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(`${protocol}//${location.host}/ws/remote-view/${encodeURIComponent(selectedDeviceId)}`);
  remoteSocket = socket;
  socket.addEventListener('open', () => socket.send(JSON.stringify({ token: authToken })));
  socket.addEventListener('message', async event => {
    let message; try { message = JSON.parse(event.data); } catch { return; }
    if (message.type === 'ready') {
      $('remoteStatus').textContent = `Laptop approved · establishing encrypted WebRTC video · session expires in 10 minutes.${message.turn_configured ? '' : ' TURN is not configured; some networks may block the direct connection.'}`;
      try {
        const peer = new RTCPeerConnection({ iceServers: Array.isArray(iceServers) ? iceServers : [] });
        remotePeerConnection = peer;
        peer.addTransceiver('video', { direction: 'recvonly' });
        peer.addEventListener('track', event => {
          const video = $('remoteScreen');
          video.srcObject = event.streams?.[0] || new MediaStream([event.track]);
          video.onloadedmetadata = () => { remoteScreenSize = { width: video.videoWidth || 1, height: video.videoHeight || 1 }; };
          video.hidden = false;
          $('remoteScreenPlaceholder').hidden = true;
          video.play().catch(() => { $('remoteStatus').textContent = 'Video is ready. Press play in the screen preview if your browser blocked autoplay.'; });
        });
        peer.addEventListener('connectionstatechange', () => {
          if (peer.connectionState === 'connected') $('remoteStatus').textContent = 'Connected · encrypted WebRTC screen stream · approved remote actions are available.';
          else if (peer.connectionState === 'failed') $('remoteStatus').textContent = 'WebRTC connection failed. Check TURN configuration and the VPS firewall.';
          else if (peer.connectionState === 'disconnected') $('remoteStatus').textContent = 'WebRTC connection interrupted. Trying to recover…';
        });
        peer.addEventListener('iceconnectionstatechange', () => {
          if (peer.iceConnectionState === 'failed') $('remoteStatus').textContent = 'ICE connection failed. A working TURN server is usually required across restrictive networks.';
        });
        const offer = await peer.createOffer();
        await peer.setLocalDescription(offer);
        await waitForIceGatheringComplete(peer);
        if (socket.readyState !== WebSocket.OPEN || remoteSession?.session_id !== session.session_id) return;
        socket.send(JSON.stringify({ type: 'webrtc_offer', session_id: session.session_id, sdp: peer.localDescription.sdp }));
      } catch (error) {
        $('remoteStatus').textContent = `Could not start WebRTC: ${error.message}`;
      }
      return;
    }
    if (message.type === 'webrtc_answer' && message.session_id === session.session_id) {
      try {
        if (!remotePeerConnection || !message.sdp) throw new Error('The laptop returned an invalid WebRTC answer.');
        await remotePeerConnection.setRemoteDescription({ type: 'answer', sdp: message.sdp });
      } catch (error) { $('remoteStatus').textContent = `WebRTC negotiation failed: ${error.message}`; }
      return;
    }
    if (message.type === 'webrtc_error') {
      $('remoteStatus').textContent = `WebRTC error: ${message.message || 'negotiation failed'}`;
    }
  });
  socket.addEventListener('close', event => {
    if (remoteSocket === socket) closeRemoteViewerUi(event.reason || 'Remote screen connection closed. Start a new session to reconnect.');
  });
  socket.addEventListener('error', () => { $('remoteStatus').textContent = 'Remote signaling connection failed. Check the JARVIS server connection and try again.'; });
}

async function startRemoteSession() {
  if (!selectedDeviceId) { $('remoteStatus').textContent = 'Select a paired laptop first.'; return; }
  if (!selectedDeviceOnline) { $('remoteStatus').textContent = 'The laptop is offline. Start the companion on the laptop before requesting remote access.'; return; }
  const start = $('startRemoteSession'); start.disabled = true;
  const mode = $('remoteMode').value;
  closeRemoteViewerUi('Sending remote-access request to the laptop…');
  start.disabled = true;
  try {
    const created = await api('/api/companion/remote-session/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device_id: selectedDeviceId, mode }) });
    remoteSession = { session_id: created.session_id, mode };
    $('stopRemoteSession').disabled = false;
    $('remoteStatus').textContent = 'Waiting for approval in the visible JARVIS companion window on the laptop…';
    remotePollCancelled = false;
    for (let attempt = 0; attempt < 120 && !remotePollCancelled; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      const state = await api(`/api/companion/remote-session/${encodeURIComponent(selectedDeviceId)}`);
      if (state.session_id !== created.session_id) throw new Error('Remote session was replaced or ended.');
      if (state.status === 'active') {
        remoteSession = { session_id: created.session_id, mode, expires_at: state.expires_at };
        await connectRemoteViewer(remoteSession, created.ice_servers || []);
        $('stopRemoteSession').disabled = false;
        $('startRemoteSession').disabled = true;
        $('remoteSendText').disabled = mode !== 'control';
        $('remoteStatus').textContent = 'Approved on the laptop. Connecting to the live screen…';
        return;
      }
      if (state.status === 'denied') throw new Error('The laptop user denied this remote-access request.');
      if (['stopped', 'expired', 'disconnected', 'inactive'].includes(state.status)) throw new Error(`Remote session ended: ${state.status}.`);
    }
    if (!remotePollCancelled) throw new Error('No approval received. The request timed out.');
  } catch (error) {
    closeRemoteViewerUi(error.message);
  } finally {
    if (!remoteSession) start.disabled = !selectedDeviceOnline;
  }
}
async function stopRemoteSession() {
  remotePollCancelled = true;
  const session = remoteSession;
  if (session && selectedDeviceId) {
    try { await api('/api/companion/remote-session/stop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device_id: selectedDeviceId, session_id: session.session_id }) }); }
    catch (error) { $('remoteStatus').textContent = error.message; }
  }
  closeRemoteViewerUi('Remote session stopped.');
}
$('startRemoteSession')?.addEventListener('click', startRemoteSession);
$('stopRemoteSession')?.addEventListener('click', stopRemoteSession);
$('remoteScreen')?.addEventListener('click', async event => {
  $('remoteScreenWrap')?.focus();
  if (!remoteSession || remoteSession.mode !== 'control') return;
  const rect = event.currentTarget.getBoundingClientRect();
  const x = Math.max(0, Math.min(remoteScreenSize.width - 1, Math.round((event.clientX - rect.left) * remoteScreenSize.width / rect.width)));
  const y = Math.max(0, Math.min(remoteScreenSize.height - 1, Math.round((event.clientY - rect.top) * remoteScreenSize.height / rect.height)));
  try { await remoteAction('mouse_click', { x, y }); } catch (error) { $('remoteStatus').textContent = error.message; }
});
$('remoteScreenWrap')?.addEventListener('keydown', async event => {
  if (!remoteSession || remoteSession.mode !== 'control') return;
  const keys = { Enter: 'ENTER', Tab: 'TAB', Escape: 'ESC', ArrowUp: 'UP', ArrowDown: 'DOWN', ArrowLeft: 'LEFT', ArrowRight: 'RIGHT', F5: 'F5' };
  let key = keys[event.key];
  if (event.ctrlKey && event.key.toLowerCase() === 'l') key = 'CTRL+L';
  if (event.ctrlKey && event.key.toLowerCase() === 't') key = 'CTRL+T';
  if (event.altKey && event.key === 'Tab') key = 'ALT+TAB';
  if (!key) return;
  event.preventDefault();
  try { await remoteAction('press_key', { key, target_app: 'browser' }); } catch (error) { $('remoteStatus').textContent = error.message; }
});
$('remoteSendText')?.addEventListener('click', async () => {
  const text = $('remoteText').value;
  if (!text) return;
  try { const result = await remoteAction('type_text', { text, target_app: 'notepad' }); $('remoteStatus').textContent = result.message || 'Text action sent.'; }
  catch (error) { $('remoteStatus').textContent = error.message; }
});

async function refreshDevices() {
  if (!authToken) return; const list = $('deviceList');
  try {
    const result = await api('/api/companion/devices'); const devices = result.devices || []; list.replaceChildren(); $('deviceSelect').replaceChildren();
    deviceOnlineMap = Object.fromEntries(devices.map(device => [device.device_id, Boolean(device.online)]));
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
    $('deviceSelect').value = selectedDeviceId; selectedDeviceOnline = Boolean(deviceOnlineMap[selectedDeviceId]);
    if (!devices.length) { list.textContent = 'No devices paired yet. Generate a code above.'; currentSnapshot = null; currentSnapshotDeviceId = ''; $('computerSnapshot').textContent = 'No paired computer.'; }
    else await loadCachedSnapshot();
    const remoteStart = $('startRemoteSession'); if (remoteStart && !remoteSession) remoteStart.disabled = !selectedDeviceOnline;
  } catch (error) { list.textContent = error.message; }
}
async function loadCachedSnapshot() {
  if (!selectedDeviceId) throw new Error('Select a paired computer first.');
  const status = $('snapshotStatus'); if (status) status.textContent = 'Loading saved computer information…';
  const result = await api(`/api/companion/snapshot/${encodeURIComponent(selectedDeviceId)}`);
  currentSnapshot = result.available ? result.snapshot : null; currentSnapshotDeviceId = selectedDeviceId;
  selectedDeviceOnline = Boolean(result.online ?? deviceOnlineMap[selectedDeviceId]);
  renderPcSnapshot(result);
  return result;
}
function renderPcSnapshot(result) {
  const host = $('computerSnapshot'); if (!host) return; host.replaceChildren();
  if (!result?.available || !result.snapshot) {
    const note = document.createElement('p'); note.className = 'small-note'; note.textContent = result?.message || 'No saved PC snapshot is available. Start the companion while the laptop is on and connected.'; host.append(note);
    $('snapshotStatus').textContent = 'No snapshot saved yet.'; return;
  }
  const snap = result.snapshot; const intro = document.createElement('div'); intro.className = 'snapshot-heading';
  const title = document.createElement('b'); title.textContent = `${snap.device_name || 'Your PC'} · ${selectedDeviceOnline ? 'currently online' : 'offline — showing saved data'}`;
  const stamp = document.createElement('small'); stamp.textContent = `Last saved: ${snap.captured_at ? new Date(snap.captured_at).toLocaleString() : 'unknown'}`; intro.append(title, stamp); host.append(intro);
  renderSystemInfo(host, snap.system || {});
  const files = document.createElement('div'); files.className = 'snapshot-index-note';
  files.textContent = `${snap.file_count || (snap.files || []).length} file metadata entries saved from ${(snap.searched_folders || []).join(', ') || 'approved folders'}.${snap.file_index_truncated ? ' The saved index reached its size/time limit.' : ''} File contents are not stored.`;
  host.append(files);
  $('snapshotStatus').textContent = selectedDeviceOnline ? 'Live PC is connected; saved snapshot shown below.' : 'PC is off or disconnected; saved snapshot is still available.';
}
$('deviceSelect').onchange = async () => { if (remoteSession) await stopRemoteSession(); selectedDeviceId = $('deviceSelect').value; selectedDeviceOnline = Boolean(deviceOnlineMap[selectedDeviceId]); currentSnapshot = null; currentSnapshotDeviceId = ''; if (selectedDeviceId) { try { await loadCachedSnapshot(); } catch (error) { $('computerSnapshot').textContent = error.message; } } };
$('loadPcSnapshot').onclick = async () => { try { await loadCachedSnapshot(); } catch (error) { $('snapshotStatus').textContent = error.message; } };
$('refreshDevices').onclick = refreshDevices;
$('startPairing').onclick = async () => {
  const button = $('startPairing'); button.disabled = true;
  try { const data = await api('/api/companion/pair/start', { method: 'POST' }); $('pairCode').replaceChildren(document.createTextNode(data.pair_code)); const note = document.createElement('span'); note.className = 'small-note'; note.textContent = 'Valid for 5 minutes · one use'; $('pairCode').append(note); }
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
  if (!selectedDeviceOnline && (action === 'system_info' || (action === 'file_search' && !params.search_contents))) {
    if (!currentSnapshot || currentSnapshotDeviceId !== selectedDeviceId) await loadCachedSnapshot();
    if (!currentSnapshot) throw new Error('The PC is offline and no saved snapshot is available yet. Start the companion once while the laptop is on and connected.');
    if (action === 'system_info') {
      $('companionResult').textContent = `Showing the last saved PC status from ${currentSnapshot.captured_at || 'an unknown time'}. The laptop is offline.`;
      renderSystemInfo($('companionResult'), currentSnapshot.system || {});
      return { ok: true, message: 'Showing the last saved PC status (offline snapshot).', data: currentSnapshot.system || {}, cached: true };
    }
    const query = String(params.query || '').trim().toLocaleLowerCase();
    const folder = String(params.folder || 'all').toLowerCase();
    const files = (currentSnapshot.files || []).filter(file => (folder === 'all' || String(file.folder).toLowerCase() === folder) && String(file.name || '').toLocaleLowerCase().includes(query)).slice(0, 100).map(file => ({ ...file, match_type: 'filename' }));
    const cachedResult = { files, count: files.length, truncated: Boolean(currentSnapshot.file_index_truncated), cached: true, captured_at: currentSnapshot.captured_at };
    $('companionResult').textContent = 'PC is offline. Searching the last saved filename index; file contents are not available.';
    renderComputerFileResults(cachedResult);
    return { ok: true, message: `Found ${files.length} result(s) in the saved offline index.`, data: cachedResult, cached: true };
  }
  if (!selectedDeviceOnline) throw new Error('Your computer is offline. Only saved PC information and filename metadata are available until it reconnects.');
  const needsApproval = action !== 'system_info' && !(action === 'file_search' && !params.search_contents);
  $('companionResult').textContent = needsApproval ? 'Waiting for one local approval in the companion terminal…' : 'Running a read-only request on your PC…';
  const result = await api('/api/companion/command', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device_id: selectedDeviceId, action, params }) });
  $('companionResult').textContent = `${result.ok ? 'Completed: ' : 'Not completed: '}${result.message}`;
  if (result.data && Array.isArray(result.data.windows)) { availableWindows = result.data.windows; $('windowSelect').replaceChildren(); const empty = document.createElement('option'); empty.value = ''; empty.textContent = availableWindows.length ? 'Choose a visible window' : 'No titled windows found'; $('windowSelect').append(empty); availableWindows.forEach(title => { const option = document.createElement('option'); option.value = title; option.textContent = title; $('windowSelect').append(option); }); }
  if (action === 'file_search') renderComputerFileResults(result.data || {});
  if (action === 'file_info') renderComputerFileInfo(result.data || {});
  if (action === 'system_info' && result.data) { const target = $('companionResult'); renderSystemInfo(target, result.data); }
  if (result.data && Object.keys(result.data).length && !['file_search', 'file_info', 'system_info'].includes(action)) $('companionResult').textContent += `\n${JSON.stringify(result.data, null, 2)}`;
  return result;
}
function renderComputerFileResults(data) {
  const host = $('computerFileResults'); if (!host) return; host.replaceChildren();
  const summary = document.createElement('div'); summary.className = 'file-search-summary';
  summary.textContent = `${data.count || 0} matching file(s) ${data.cached ? `from saved index · captured ${data.captured_at ? new Date(data.captured_at).toLocaleString() : 'at an unknown time'}` : 'found'}${data.truncated ? ' · results limited for speed' : ''}.`;
  host.append(summary);
  if (!Array.isArray(data.files) || !data.files.length) { const empty = document.createElement('p'); empty.className = 'small-note'; empty.textContent = 'No matching files were found in the approved folders.'; host.append(empty); return; }
  data.files.forEach(file => {
    const row = document.createElement('div'); row.className = 'computer-file-row'; const info = document.createElement('div'); info.className = 'computer-file-info';
    const name = document.createElement('b'); name.textContent = file.name; const meta = document.createElement('small'); meta.textContent = `${file.folder} · ${file.match_type === 'contents' ? 'content match' : 'filename match'} · ${file.extension} · ${Number(file.size_bytes || 0).toLocaleString()} bytes · modified ${file.modified || 'unknown'}`; info.append(name, meta); if (file.snippet) { const snippet = document.createElement('small'); snippet.className = 'file-match-snippet'; snippet.textContent = file.snippet; info.append(snippet); }
    const inspect = document.createElement('button'); inspect.type = 'button'; inspect.className = 'secondary'; inspect.textContent = data.cached && !selectedDeviceOnline ? 'PC offline' : 'Inspect'; inspect.disabled = Boolean(data.cached && !selectedDeviceOnline); inspect.onclick = async () => { inspect.disabled = true; inspect.textContent = 'Waiting…'; try { await requestCompanionAction('file_info', { path: file.path }); } catch (error) { $('companionResult').textContent = error.message; } finally { inspect.disabled = Boolean(data.cached && !selectedDeviceOnline); inspect.textContent = data.cached && !selectedDeviceOnline ? 'PC offline' : 'Inspect'; } };
    row.append(info, inspect); host.append(row);
  });
}
function renderComputerFileInfo(data) {
  const host = $('computerFileResults'); if (!host) return; host.replaceChildren();
  const card = document.createElement('div'); card.className = 'computer-file-detail'; const title = document.createElement('b'); title.textContent = data.name || 'File information';
  const meta = document.createElement('small'); meta.textContent = `${data.extension || ''} · ${Number(data.size_bytes || 0).toLocaleString()} bytes · Modified ${data.modified || 'unknown'}`;
  const path = document.createElement('code'); path.textContent = data.path || ''; card.append(title, meta, path);
  if (data.preview) { const pre = document.createElement('pre'); pre.textContent = data.preview; card.append(pre); }
  if (data.content_preview_available && data.preview) { const ask = document.createElement('button'); ask.type = 'button'; ask.className = 'primary'; ask.textContent = 'Ask JARVIS to summarise this file'; ask.onclick = () => { setPanel('chat'); const excerpt = String(data.preview).slice(0, 7000); sendMessage(`Please summarise and explain this local file. File: ${data.name}\n\nFile preview (provided by me):\n\n${excerpt}`); }; card.append(ask); }
  host.append(card);
}
$('searchFilesBtn').onclick = async () => {
  const query = $('fileSearchInput').value.trim(); if (!query) { showToast('Enter a filename or search term first.'); return; }
  const button = $('searchFilesBtn'); button.disabled = true; button.textContent = 'Searching…'; $('computerFileResults').textContent = 'Searching…';
  try {
    const folder = $('fileSearchFolder').value;
    if (!selectedDeviceOnline) {
      if ($('searchFileContents').checked) showToast('Offline cached search only checks filenames; content search needs the PC online.');
      if (!currentSnapshot || currentSnapshotDeviceId !== selectedDeviceId) await loadCachedSnapshot();
      const snapshot = currentSnapshot;
      if (!snapshot) throw new Error('No saved file index is available. Start the companion while the laptop is on and connected once.');
      const needle = query.toLocaleLowerCase();
      const files = (snapshot.files || []).filter(file => (folder === 'all' || String(file.folder).toLowerCase() === folder) && String(file.name || '').toLocaleLowerCase().includes(needle)).slice(0, 100).map(file => ({ ...file, match_type: 'filename' }));
      renderComputerFileResults({ files, count: files.length, truncated: Boolean(snapshot.file_index_truncated), cached: true, captured_at: snapshot.captured_at });
    } else {
      await requestCompanionAction('file_search', { query, folder, search_contents: $('searchFileContents').checked });
    }
  } catch (error) { $('computerFileResults').textContent = error.message; }
  finally { button.disabled = false; button.textContent = 'Search files'; }
};
$('fileSearchInput').addEventListener('keydown', event => { if (event.key === 'Enter') $('searchFilesBtn').click(); });
document.querySelectorAll('.action-card').forEach(button => button.onclick = async () => { const action = button.dataset.action; const params = button.dataset.app ? { app: button.dataset.app } : {}; try { await requestCompanionAction(action, params); } catch (error) { $('companionResult').textContent = error.message; } });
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
  chart.values.forEach((value, index) => { const row = document.createElement('div'); row.className = 'bar-row'; const label = document.createElement('span'); label.className = 'bar-label'; label.textContent = chart.labels[index]; const track = document.createElement('div'); track.className = 'bar-track'; const bar = document.createElement('div'); bar.className = 'bar-fill'; bar.style.width = `${Math.max(2, value / max * 100)}%`; track.append(bar); const amount = document.createElement('b'); amount.textContent = String(value); row.append(label, track, amount); bars.append(row); });
  card.append(bars); return card;
}
function renderAnalysis(data) {
  const out = $('analysisResult'); out.replaceChildren(); latestAnalysis = data;
  const summary = document.createElement('div'); summary.className = 'analysis-summary'; const title = document.createElement('h3'); title.textContent = `${data.filename} · ${data.rows.toLocaleString()} rows · ${data.columns} columns`;
  const metrics = document.createElement('div'); metrics.className = 'system-grid'; addMetric(metrics, 'Rows', data.rows.toLocaleString()); addMetric(metrics, 'Columns', data.columns); addMetric(metrics, 'Duplicate rows', data.duplicate_rows); addMetric(metrics, 'Columns with missing data', Object.values(data.missing_values).filter(value => value > 0).length); summary.append(title, metrics); out.append(summary);
  const insights = document.createElement('div'); insights.className = 'result-box'; const insightTitle = document.createElement('h3'); insightTitle.textContent = 'Data-quality and statistical findings'; const list = document.createElement('ul'); list.className = 'insight-list'; (data.insights || []).forEach(text => { const item = document.createElement('li'); item.textContent = text; list.append(item); }); insights.append(insightTitle, list);
  if (data.ai_insights) { const aiTitle = document.createElement('h3'); aiTitle.textContent = 'Groq commentary · aggregate statistics only'; const aiText = document.createElement('p'); aiText.textContent = data.ai_insights; insights.append(aiTitle, aiText); } out.append(insights);
  const numeric = data.numeric_summary || {}; const numericColumns = Object.keys(numeric);
  if (numericColumns.length) { const statsWrap = document.createElement('div'); statsWrap.className = 'result-box table-wrap'; const statsTitle = document.createElement('h3'); statsTitle.textContent = 'Descriptive statistics'; const statsTable = document.createElement('table'); const statsHead = document.createElement('thead'); const statsHeadRow = document.createElement('tr'); const firstHead = document.createElement('th'); firstHead.textContent = 'Measure'; statsHeadRow.append(firstHead); numericColumns.forEach(column => { const th = document.createElement('th'); th.textContent = column; statsHeadRow.append(th); }); statsHead.append(statsHeadRow); statsTable.append(statsHead); const statsBody = document.createElement('tbody');
    ['count', 'mean', 'std', 'min', '25%', '50%', '75%', 'max'].forEach(measure => { const tr = document.createElement('tr'); const nameCell = document.createElement('td'); nameCell.textContent = measure; tr.append(nameCell); numericColumns.forEach(column => { const td = document.createElement('td'); const value = numeric[column][measure]; td.textContent = value == null ? '—' : String(value); tr.append(td); }); statsBody.append(tr); }); statsTable.append(statsBody); statsWrap.append(statsTitle, statsTable); out.append(statsWrap); }
  if (Array.isArray(data.charts) && data.charts.length) { const charts = document.createElement('div'); charts.className = 'charts-grid'; data.charts.forEach(chart => charts.append(renderChart(chart))); out.append(charts); }
  const tableWrap = document.createElement('div'); tableWrap.className = 'result-box table-wrap'; const tableTitle = document.createElement('h3'); tableTitle.textContent = 'Preview · first 10 rows'; const table = document.createElement('table'); const columns = data.column_names || []; const thead = document.createElement('thead'); const header = document.createElement('tr'); columns.forEach(column => { const th = document.createElement('th'); th.textContent = column; header.append(th); }); thead.append(header); table.append(thead); const tbody = document.createElement('tbody'); (data.preview || []).forEach(row => { const tr = document.createElement('tr'); columns.forEach(column => { const td = document.createElement('td'); td.textContent = row[column] == null ? '—' : String(row[column]); tr.append(td); }); tbody.append(tr); }); table.append(tbody); tableWrap.append(tableTitle, table); out.append(tableWrap);
  const download = document.createElement('button'); download.className = 'secondary download-report'; download.textContent = 'Download analysis report (JSON)'; download.onclick = () => downloadBlob(JSON.stringify(data, null, 2), `${safeFileName(data.filename || 'jarvis-analysis')}.analysis.json`, 'application/json'); out.append(download);
}
$('dataFile').onchange = async event => { const file = event.target.files[0]; if (!file) return; const out = $('analysisResult'); out.textContent = 'Analyzing dataset…'; const form = new FormData(); form.append('file', file); form.append('include_ai_insights', $('aiInsightsOptIn').checked ? 'true' : 'false'); try { renderAnalysis(await api('/api/analyze', { method: 'POST', body: form })); } catch (error) { out.textContent = error.message; } finally { event.target.value = ''; } };

async function loadFiles() {
  const list = $('fileList'); try { const data = await api('/api/files'); list.replaceChildren(); if (!data.files.length) { list.textContent = 'No files yet. Create a note above.'; return; }
    data.files.forEach(file => { const row = document.createElement('div'); row.className = 'file-item'; const icon = document.createElement('span'); icon.textContent = '▤'; const info = document.createElement('div'); const name = document.createElement('b'); name.textContent = file.name; const size = document.createElement('small'); size.textContent = `${file.size.toLocaleString()} bytes`; info.append(name, size); const preview = document.createElement('button'); preview.className = 'secondary'; preview.textContent = 'Preview'; preview.onclick = () => previewFile(file.name); const download = document.createElement('button'); download.className = 'secondary'; download.textContent = 'Download'; download.onclick = async () => { try { const item = await api(`/api/files/${encodeURIComponent(file.name)}`); downloadBlob(item.content, safeFileName(file.name), 'text/plain'); } catch (error) { showToast(error.message); } }; row.append(icon, info, preview, download); list.append(row); });
  } catch (error) { list.textContent = error.message; }
}
async function previewFile(name) {
  const pane = $('filePreview'); pane.hidden = false; pane.textContent = 'Loading preview…';
  try { const data = await api(`/api/files/${encodeURIComponent(name)}`); pane.replaceChildren(); const head = document.createElement('div'); head.className = 'file-preview-head'; const title = document.createElement('b'); title.textContent = data.name; const close = document.createElement('button'); close.className = 'secondary'; close.textContent = 'Close'; close.onclick = () => pane.hidden = true; const pre = document.createElement('pre'); pre.textContent = data.content; head.append(title, close); pane.append(head, pre); }
  catch (error) { pane.textContent = error.message; }
}
$('createFile').onclick = async () => { try { await api('/api/files', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: $('fileName').value, content: $('fileContent').value }) }); $('fileName').value = ''; $('fileContent').value = ''; await loadFiles(); showToast('Workspace file created.'); } catch (error) { showToast(error.message); } };
$('refreshFiles').onclick = loadFiles;
async function loadSystem() {
  const grid = $('systemGrid'); grid.textContent = 'Loading server metrics…';
  try { const data = await api('/api/system'); grid.replaceChildren(); [['Runtime OS', data.os], ['CPU usage', `${data.cpu_percent}%`], ['Memory used', `${data.ram_percent}%`], ['Installed RAM', `${data.ram_total_gb} GB`], ['Disk used', `${data.disk_percent}%`], ['Host', data.hostname]].forEach(([label, value]) => addMetric(grid, label, value)); }
  catch (error) { grid.textContent = error.message; }
}
$('refreshSystem').onclick = loadSystem;
$('groqCheckBtn').onclick = async () => {
  const button = $('groqCheckBtn'); button.disabled = true; button.textContent = 'Testing Groq…'; $('groqDiagLed').className = 'diag-led'; $('groqDiagTitle').textContent = 'Testing provider'; $('groqDiagText').textContent = 'Sending a short authenticated request to Groq.'; $('groqStatusResult').textContent = 'Waiting for Groq response…';
  try { const data = await api('/api/ai/check', { method: 'POST' }); $('groqDiagLed').className = 'diag-led good'; $('groqDiagTitle').textContent = 'Groq connection successful'; $('groqDiagText').textContent = `${data.model} responded in ${data.latency_ms.toLocaleString()} ms.`; $('groqStatusResult').textContent = `Provider: ${data.provider}\nModel: ${data.model}\nRound-trip: ${data.latency_ms} ms`; showToast('Groq connection is working.'); }
  catch (error) { $('groqDiagLed').className = 'diag-led bad'; $('groqDiagTitle').textContent = 'Groq connection failed'; $('groqDiagText').textContent = error.message; $('groqStatusResult').textContent = error.message; }
  finally { button.disabled = false; button.textContent = 'Test Groq connection ↗'; }
};
async function loadAudit() {
  const list = $('auditList'); list.textContent = 'Loading activity…';
  try { const data = await api('/api/audit'); list.replaceChildren(); if (!data.events.length) { list.textContent = 'No activity recorded yet.'; return; }
    data.events.forEach(event => { const row = document.createElement('div'); row.className = 'audit-row'; const info = document.createElement('div'); const title = document.createElement('b'); title.textContent = String(event.event || 'event').replaceAll('_', ' '); const detail = document.createElement('small'); detail.textContent = event.detail || ''; info.append(title, detail); const time = document.createElement('time'); time.textContent = event.time ? new Date(event.time).toLocaleString() : ''; const state = document.createElement('span'); state.className = `audit-status ${event.status === 'success' || event.status === 'online' ? 'good' : event.status === 'denied' || event.status === 'error' ? 'bad' : ''}`; state.textContent = event.status || 'info'; row.append(info, state, time); list.append(row); });
  } catch (error) { list.textContent = error.message; }
}
$('refreshAudit').onclick = loadAudit;
rawApi('/api/health').then(data => { if (!data.auth_configured) $('loginError').textContent = 'Owner setup required: set JARVIS_ADMIN_PASSWORD and JARVIS_SECRET_KEY in your hosting environment.'; }).catch(() => {});
renderHistoryList();
