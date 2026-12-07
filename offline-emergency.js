(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const openButton = $('openOfflinePack');
  const closeButton = $('closeOfflinePack');
  const viewer = $('offlineEmergencyViewer');
  const departmentSelect = $('offlineEmergencyDepartment');
  const content = $('offlineEmergencyContent');
  if (!openButton || !viewer || !departmentSelect || !content) return;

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
  function renderPack() {
    const department = departmentSelect.value;
    let cached = null;
    try { cached = JSON.parse(localStorage.getItem(`college-hub-sahayak-offline-${department}`) || 'null'); } catch {}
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
    content.innerHTML = `
      <div class="offline-emergency-alert"><strong>For immediate danger</strong><p>Move to a safer place if possible. Contact the verified campus team below or your local emergency service. This page does not contact responders automatically.</p></div>
      ${contactCards ? `<div class="offline-contact-list">${contactCards}</div>` : '<div class="offline-empty">No emergency contacts have been saved for this department on this device. Connect to the College Hub, sign in, and open CampusSahayak while online so the latest verified contacts can be cached.</div>'}
      ${safeNote ? `<section class="offline-note"><strong>College-approved safety note</strong><p>${escapeHtml(safeNote)}</p></section>` : ''}
      ${offlineRules ? `<section class="offline-note"><strong>Critical offline instructions</strong><p>${escapeHtml(offlineRules)}</p></section>` : ''}
      ${map}
      <small class="offline-pack-timestamp">${cachedAt ? `Last saved on this device: ${escapeHtml(cachedAt)}` : 'No saved offline pack found.'} · Offline information may be out of date. Verify it when connected.</small>`;
  }

  openButton.addEventListener('click', () => {
    viewer.hidden = false;
    renderPack();
    departmentSelect.focus();
  });
  closeButton?.addEventListener('click', () => { viewer.hidden = true; openButton.focus(); });
  departmentSelect.addEventListener('change', renderPack);
  if (!navigator.onLine) openButton.textContent = 'Open offline emergency pack · Offline';
  window.addEventListener('offline', () => { openButton.textContent = 'Open offline emergency pack · Offline'; });
  window.addEventListener('online', () => { openButton.textContent = 'Open saved emergency pack'; });
})();
