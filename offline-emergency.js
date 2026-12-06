(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const openButton = $('openOfflinePack');
  const closeButton = $('closeOfflinePack');
  const viewer = $('offlineEmergencyViewer');
  const collegeSelect = $('offlineCollege');
  const branchSelect = $('offlineEmergencyDepartment');
  const content = $('offlineEmergencyContent');
  if (!openButton || !viewer || !collegeSelect || !branchSelect || !content) return;

  const labels = {
    emergency: 'Emergency desk', security: 'Campus security', warden: 'Hostel warden',
    medical: 'Medical room', counselling: 'Counselling support'
  };
  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[character]));
  const validMapsUrl = value => {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && ['google.com', 'www.google.com', 'maps.google.com', 'goo.gl'].includes(url.hostname.toLowerCase()) && /maps|goo\.gl/.test(url.hostname + url.pathname);
    } catch { return false; }
  };
  function readJson(key, fallback = []) {
    try { const value = JSON.parse(localStorage.getItem(key) || 'null'); return value ?? fallback; } catch { return fallback; }
  }
  function fillColleges() {
    const colleges = readJson('college-hub-offline-colleges');
    const selected = collegeSelect.value;
    collegeSelect.innerHTML = '<option value="">Choose college</option>' + colleges.map(item => `<option value="${escapeHtml(item.code)}">${escapeHtml(item.name)}</option>`).join('');
    if (selected && colleges.some(item => item.code === selected)) collegeSelect.value = selected;
    else if (colleges.length === 1) collegeSelect.value = colleges[0].code;
    fillBranches();
  }
  function fillBranches() {
    const code = collegeSelect.value;
    const branches = code ? readJson(`college-hub-offline-branches-${code}`) : [];
    const selected = branchSelect.value;
    branchSelect.innerHTML = '<option value="">Choose branch</option>' + branches.map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`).join('');
    if (selected && branches.some(item => item.id === selected)) branchSelect.value = selected;
    else if (branches.length === 1) branchSelect.value = branches[0].id;
    renderPack();
  }
  function cacheKey() { return `college-hub-sahayak-offline-${String(collegeSelect.value || '').toUpperCase()}-${String(branchSelect.value || '').toUpperCase()}`; }
  function renderPack() {
    const cached = readJson(cacheKey(), null);
    const contacts = cached?.contacts || {};
    const contactCards = Object.entries(labels).filter(([key]) => contacts[key]?.name || contacts[key]?.phone).map(([key, label]) => {
      const contact = contacts[key] || {};
      const phone = String(contact.phone || '').replace(/[^+0-9*#;,]/g, '');
      return `<div class="offline-contact-row"><div><strong>${label}</strong><small>${escapeHtml(contact.name || 'College contact')}</small></div>${phone ? `<a href="tel:${escapeHtml(phone)}">Call ${escapeHtml(phone)}</a>` : '<small>Phone not provided</small>'}</div>`;
    }).join('');
    const cachedAt = cached?.savedAt ? new Date(cached.savedAt).toLocaleString() : '';
    const safeNote = String(contacts.safetyNote || '').trim();
    const offlineRules = String(contacts.offlineRules || '').trim();
    const map = validMapsUrl(contacts.mapUrl) ? `<a class="offline-map-link" href="${escapeHtml(contacts.mapUrl)}" target="_blank" rel="noopener noreferrer">Open saved campus map ↗</a>` : '';
    const selected = collegeSelect.value && branchSelect.value;
    content.innerHTML = `
      ${!selected ? '<div class="offline-empty">Choose a college and branch to view its saved emergency pack.</div>' : ''}
      ${selected ? `<div class="offline-emergency-alert"><strong>For immediate danger</strong><p>Move to a safer place if possible. Contact the verified campus team below or your local emergency service. This page does not contact responders automatically.</p></div>` : ''}
      ${selected && contactCards ? `<div class="offline-contact-list">${contactCards}</div>` : selected ? '<div class="offline-empty">No emergency contacts have been saved for this college and branch on this device. Connect to College Hub, sign in and open CampusSahayak while online so its latest verified contacts can be cached.</div>' : ''}
      ${safeNote ? `<section class="offline-note"><strong>College-approved safety note</strong><p>${escapeHtml(safeNote)}</p></section>` : ''}
      ${offlineRules ? `<section class="offline-note"><strong>Critical offline instructions</strong><p>${escapeHtml(offlineRules)}</p></section>` : ''}
      ${map}
      <small class="offline-pack-timestamp">${cachedAt ? `Last saved on this device: ${escapeHtml(cachedAt)}` : 'No saved offline pack found.'} · Offline information may be out of date. Verify it when connected.</small>`;
  }
  async function refreshIndexes() {
    if (!navigator.onLine) return;
    try {
      const response = await fetch('/api/colleges', { credentials: 'same-origin' });
      if (!response.ok) return;
      const body = await response.json();
      const colleges = body.colleges || [];
      localStorage.setItem('college-hub-offline-colleges', JSON.stringify(colleges));
      for (const college of colleges) {
        try {
          const branchResponse = await fetch(`/api/departments?collegeCode=${encodeURIComponent(college.code)}`, { credentials: 'same-origin' });
          if (branchResponse.ok) {
            const branchBody = await branchResponse.json();
            localStorage.setItem(`college-hub-offline-branches-${college.code}`, JSON.stringify(branchBody.departments || []));
          }
        } catch {}
      }
      fillColleges();
    } catch {}
  }
  openButton.addEventListener('click', () => {
    viewer.hidden = false;
    fillColleges();
    renderPack();
    collegeSelect.focus();
    refreshIndexes();
  });
  closeButton?.addEventListener('click', () => { viewer.hidden = true; openButton.focus(); });
  collegeSelect.addEventListener('change', fillBranches);
  branchSelect.addEventListener('change', renderPack);
  if (!navigator.onLine) openButton.textContent = 'Open offline emergency pack · Offline';
  window.addEventListener('offline', () => { openButton.textContent = 'Open offline emergency pack · Offline'; });
  window.addEventListener('online', () => { openButton.textContent = 'Open saved emergency pack'; if (!viewer.hidden) refreshIndexes(); });
})();
