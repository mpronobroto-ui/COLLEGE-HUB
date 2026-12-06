(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const user = window.COLLEGE_HUB_USER || {};
  const isDepartmentAdmin = user.role === 'department';
  const offlineKey = `college-hub-sahayak-offline-${String(user.collegeCode || 'unknown').toUpperCase()}-${String(user.department || 'unknown').toUpperCase()}`;
  let latestContacts = null;
  let lastAnswer = '';
  let recognition = null;
  let busy = false;

  const elements = {
    launcher: $('#sahayakLauncher'), panel: $('#sahayakChatPanel'), close: $('#sahayakClose'),
    messages: $('#sahayakMessages'), form: $('#sahayakChatForm'), question: $('#sahayakQuestion'),
    language: $('#sahayakLanguage'), send: $('#sahayakSend'), mic: $('#sahayakMic'), speak: $('#sahayakSpeakLast'),
    online: $('#sahayakOnlineIndicator'), offline: $('#sahayakOfflineBadge'),
    admin: $('#sahayakAdminPanel'), uploadForm: $('#sahayakUploadForm'), uploadFile: $('#sahayakDocument'),
    uploadButton: $('#sahayakUploadButton'), uploadStatus: $('#sahayakUploadStatus'),
    contactsForm: $('#sahayakContactsForm'), contactsStatus: $('#sahayakContactsStatus'),
    studentDocs: $('#sahayakStudentDocs'), adminDocs: $('#sahayakAdminDocs'),
    publicContacts: $('#sahayakPublicContacts'), contactStatus: $('#sahayakContactStatus'),
    queryCount: $('#sahayakQueryCount'), unansweredCount: $('#sahayakUnansweredCount'),
    emergencyCount: $('#sahayakEmergencyCount'), topicCounts: $('#sahayakTopicCounts'),
    unansweredList: $('#sahayakUnansweredList')
  };

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  }

  async function api(url, options = {}) {
    const response = await fetch(url, {
      credentials: 'same-origin',
      ...options,
      headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) }
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'The request could not be completed.');
    return result;
  }

  function openPanel() {
    elements.panel.hidden = false;
    elements.panel.setAttribute('aria-hidden', 'false');
    elements.close.focus();
    refreshConnectivity();
    elements.messages.scrollTop = elements.messages.scrollHeight;
  }

  function closePanel() {
    elements.panel.hidden = true;
    elements.panel.setAttribute('aria-hidden', 'true');
    elements.launcher.focus();
  }

  function refreshConnectivity() {
    const online = navigator.onLine;
    elements.online.textContent = online ? 'Online' : 'Offline';
    elements.online.classList.toggle('offline', !online);
    elements.offline.hidden = online;
  }

  function resetWelcome() {
    if (elements.messages.querySelectorAll('.sahayak-message').length) return;
    const welcome = document.createElement('div');
    welcome.className = 'sahayak-welcome';
    welcome.innerHTML = '<div class="sahayak-welcome-icon" aria-hidden="true">✦</div><strong>Namaste! I’m CampusSahayak.</strong><p>Ask about college rules, academics, hostel, fees, scholarships, exams or campus facilities. I answer from your department’s uploaded official documents.</p>';
    elements.messages.appendChild(welcome);
  }

  function addMessage(role, text, sources = [], meta = '') {
    const welcome = elements.messages.querySelector('.sahayak-welcome');
    if (welcome) welcome.remove();
    const message = document.createElement('div');
    message.className = `sahayak-message ${role}`;
    const body = document.createElement('div');
    body.textContent = text;
    message.appendChild(body);
    if (meta) {
      const metaEl = document.createElement('div');
      metaEl.className = 'sahayak-message-meta';
      metaEl.textContent = meta;
      message.appendChild(metaEl);
    }
    if (sources.length) {
      const sourceList = document.createElement('div');
      sourceList.className = 'sahayak-source-list';
      sources.forEach((source, index) => {
        const card = document.createElement('div');
        card.className = 'sahayak-source';
        const header = document.createElement('div');
        header.className = 'sahayak-source-head';
        const documentName = document.createElement('span');
        documentName.textContent = `[S${index + 1}] ${source.documentName || 'Official document'}`;
        const page = document.createElement('span');
        page.className = 'sahayak-source-page';
        page.textContent = source.pageLabel || (source.page ? `Page ${source.page}` : 'Page not available');
        header.append(documentName, page);
        const excerpt = document.createElement('mark');
        excerpt.textContent = source.excerpt || '';
        card.append(header, excerpt);
        sourceList.appendChild(card);
      });
      message.appendChild(sourceList);
      const verify = document.createElement('div');
      verify.className = 'sahayak-verification-note';
      verify.textContent = 'Sources are from the official documents uploaded for your department.';
      message.appendChild(verify);
    }
    elements.messages.appendChild(message);
    elements.messages.scrollTop = elements.messages.scrollHeight;
    return message;
  }

  function contactTitle(key) {
    return ({ emergency: 'Emergency contact', security: 'Campus security', warden: 'Hostel warden', medical: 'Medical room', counselling: 'Counselling support' })[key] || key;
  }

  function renderEmergencyPanel(data, offline = false) {
    const important = data.mode === 'important';
    const card = document.createElement('div');
    card.className = `sahayak-emergency-card${important ? ' important' : ''}`;
    const heading = document.createElement('h3');
    heading.textContent = important ? 'Important campus issue' : 'Emergency support';
    const description = document.createElement('p');
    description.textContent = data.answer || 'Please contact an appropriate campus staff member.';
    card.append(heading, description);
    const keysByType = data.urgency === 'mental-health' ? ['counselling', 'emergency', 'medical', 'warden']
      : data.urgency === 'fire' ? ['emergency', 'security', 'medical']
      : data.urgency === 'medical' ? ['medical', 'emergency', 'security']
      : data.urgency === 'lost-id' ? ['security', 'warden']
      : data.urgency === 'general-emergency' ? ['emergency', 'security', 'medical', 'warden']
      : ['emergency', 'security', 'warden', 'medical'];
    const contactData = data.contacts || latestContacts || {};
    const rows = document.createElement('div');
    rows.className = 'sahayak-emergency-contacts';
    let displayed = 0;
    keysByType.forEach(key => {
      const contact = contactData[key];
      if (!contact || !(contact.name || contact.phone)) return;
      displayed += 1;
      const row = document.createElement('div');
      row.className = 'sahayak-emergency-contact';
      const text = document.createElement('span');
      text.textContent = `${contactTitle(key)}: ${contact.name || 'College contact'}${contact.phone ? ` · ${contact.phone}` : ''}`;
      row.appendChild(text);
      if (contact.phone) {
        const call = document.createElement('a');
        call.className = 'sahayak-call';
        call.href = `tel:${String(contact.tel || contact.phone).replace(/[^+0-9*#;,]/g, '')}`;
        call.textContent = 'Call now';
        call.setAttribute('aria-label', `Call ${contactTitle(key)}`);
        row.appendChild(call);
      }
      rows.appendChild(row);
    });
    if (!displayed) {
      const missing = document.createElement('div');
      missing.className = 'sahayak-contact-missing';
      missing.textContent = offline
        ? 'No verified campus phone numbers are saved on this device. Contact local emergency services or a trusted college staff member.'
        : 'Campus contacts have not been configured by the department. Contact your college office or local emergency services.';
      rows.appendChild(missing);
    }
    card.appendChild(rows);
    const mapUrl = data.mapUrl || contactData.mapUrl || '';
    if (mapUrl && /^https:\/\/(www\.)?google\.com\/maps|^https:\/\/maps\.google\.com|^https:\/\/goo\.gl\//i.test(mapUrl)) {
      const map = document.createElement('a');
      map.href = mapUrl;
      map.target = '_blank';
      map.rel = 'noopener noreferrer';
      map.className = 'sahayak-map-link';
      map.textContent = 'Open campus location in Google Maps ↗';
      card.appendChild(map);
    }
    const safetyNote = data.safetyNote || contactData.safetyNote;
    if (safetyNote) {
      const note = document.createElement('p');
      note.textContent = `College instruction: ${safetyNote}`;
      note.style.marginTop = '9px';
      card.appendChild(note);
    }
    if (offline) {
      const note = document.createElement('p');
      note.textContent = 'Offline pack: contact details shown are the last values saved on this device.';
      note.style.marginTop = '7px';
      card.appendChild(note);
    }
    elements.messages.appendChild(card);
    elements.messages.scrollTop = elements.messages.scrollHeight;
  }

  function renderDocuments(documents = []) {
    $('#sahayakDocCount').textContent = `${documents.length} document${documents.length === 1 ? '' : 's'}`;
    const empty = '<div class="empty"><b>No official documents indexed yet</b>Department staff can upload approved PDFs, DOCX and TXT files.</div>';
    elements.studentDocs.innerHTML = documents.length ? documents.map(doc => `
      <div class="sahayak-doc-row"><div class="sahayak-doc-symbol" aria-hidden="true">${doc.type === 'application/pdf' ? 'PDF' : doc.type === 'text/plain' ? 'TXT' : 'DOC'}</div>
      <div><strong>${escapeHtml(doc.name)}</strong><small>${Number(doc.chunkCount || 0)} searchable sections · ${new Date(doc.uploadedAt).toLocaleDateString()}</small></div></div>`).join('') : empty;
    if (isDepartmentAdmin) {
      elements.adminDocs.innerHTML = documents.length ? documents.map(doc => `
        <div class="sahayak-doc-row"><div class="sahayak-doc-symbol" aria-hidden="true">${doc.type === 'application/pdf' ? 'PDF' : doc.type === 'text/plain' ? 'TXT' : 'DOC'}</div>
        <div><strong>${escapeHtml(doc.name)}</strong><small>${Number(doc.chunkCount || 0)} chunks · embeddings: ${escapeHtml(doc.embeddingStatus || 'not set')}</small></div>
        <div class="sahayak-doc-actions"><button type="button" data-replace-doc="${escapeHtml(doc.id)}">Replace</button><button type="button" class="danger" data-delete-doc="${escapeHtml(doc.id)}">Delete</button></div></div>`).join('') : empty;
    }
  }

  function renderContacts(contacts = {}) {
    latestContacts = contacts;
    try { localStorage.setItem(offlineKey, JSON.stringify({ contacts, savedAt: new Date().toISOString() })); } catch {}
    const keys = ['emergency', 'security', 'warden', 'medical', 'counselling'];
    const rows = keys.filter(key => contacts[key] && (contacts[key].name || contacts[key].phone)).map(key => {
      const contact = contacts[key];
      const phone = String(contact.phone || '').replace(/[^+0-9*#;,]/g, '');
      return `<div class="sahayak-contact-row"><div><strong>${escapeHtml(contactTitle(key))}</strong><small>${escapeHtml(contact.name || 'College-provided contact')}</small></div>${phone ? `<a href="tel:${escapeHtml(phone)}">Call ${escapeHtml(phone)}</a>` : '<small>Phone not provided</small>'}</div>`;
    });
    elements.publicContacts.innerHTML = rows.length ? rows.join('') : '<div class="empty"><b>Contacts not configured</b>Ask your department office to add verified contact details.</div>';
    const configured = rows.length > 0;
    elements.contactStatus.textContent = configured ? 'Configured' : 'Not configured';
    elements.contactStatus.classList.toggle('green', configured);
    if (contacts.mapUrl && /^https:\/\/(www\.)?google\.com\/maps|^https:\/\/maps\.google\.com|^https:\/\/goo\.gl\//i.test(contacts.mapUrl)) {
      elements.publicContacts.insertAdjacentHTML('beforeend', `<a class="sahayak-map-link" href="${escapeHtml(contacts.mapUrl)}" target="_blank" rel="noopener noreferrer">Campus map ↗</a>`);
    }
    if (isDepartmentAdmin) {
      const mapping = { emergency: ['contactEmergencyName', 'contactEmergencyPhone'], security: ['contactSecurityName', 'contactSecurityPhone'], warden: ['contactWardenName', 'contactWardenPhone'], medical: ['contactMedicalName', 'contactMedicalPhone'], counselling: ['contactCounsellingName', 'contactCounsellingPhone'] };
      Object.entries(mapping).forEach(([key, ids]) => { $( '#' + ids[0]).value = contacts[key]?.name || ''; $('#' + ids[1]).value = contacts[key]?.phone || ''; });
      $('#contactMapUrl').value = contacts.mapUrl || '';
      $('#contactSafetyNote').value = contacts.safetyNote || '';
      $('#contactOfflineRules').value = contacts.offlineRules || '';
    }
  }

  async function loadKnowledge() {
    const result = await api('/api/campus-sahayak/documents');
    renderDocuments(result.documents || []);
  }

  async function loadContacts() {
    const result = await api('/api/campus-sahayak/contacts');
    renderContacts(result.contacts || {});
  }

  async function loadAnalytics() {
    if (!isDepartmentAdmin) return;
    const result = await api('/api/campus-sahayak/analytics');
    const data = result.analytics || {};
    elements.queryCount.textContent = Number(data.queries || 0);
    elements.unansweredCount.textContent = Array.isArray(data.unanswered) ? data.unanswered.length : 0;
    elements.emergencyCount.textContent = Number(data.emergencyAlerts || 0);
    const topics = Object.entries(data.topicCounts || {}).sort((a, b) => b[1] - a[1]);
    elements.topicCounts.innerHTML = topics.length ? topics.map(([key, count]) => `<span class="sahayak-topic-chip">${escapeHtml(key)} · ${Number(count)}</span>`).join('') : '<span class="sahayak-muted">No topic data yet.</span>';
    const unanswered = Array.isArray(data.unanswered) ? data.unanswered : [];
    elements.unansweredList.innerHTML = unanswered.length ? '<b style="font-size:10px;color:#4c5c7a">Questions needing a document update</b>' + unanswered.slice(0, 8).map(item => `<p>${escapeHtml(item.question)} <span style="color:#9aa4b6">· ${new Date(item.at).toLocaleDateString()}</span></p>`).join('') : '<p>No unanswered questions recorded.</p>';
  }

  async function loadOfflinePack() {
    try {
      const result = await api('/api/campus-sahayak/offline-pack');
      renderContacts(result.contacts || {});
    } catch {
      try {
        const cached = JSON.parse(localStorage.getItem(offlineKey) || 'null');
        if (cached?.contacts) { latestContacts = cached.contacts; renderContacts(cached.contacts); }
      } catch {}
    }
  }

  function fillOfflineFromCache() {
    try {
      const cached = JSON.parse(localStorage.getItem(offlineKey) || 'null');
      latestContacts = cached?.contacts || latestContacts || {};
      return latestContacts;
    } catch { return latestContacts || {}; }
  }

  function detectOfflineUrgency(question) {
    const q = String(question || '').toLowerCase();
    const patterns = [
      ['fire', /\b(fire|smoke|आग|धुआं|aag lag)\b/],
      ['medical', /\b(medical emergency|medical help|ambulance|injured|unconscious|accident|behosh|चोट|दुर्घटना|चिकित्सा सहायता)\b/],
      ['security', /\b(threat|danger|unsafe|harassment|stalking|assault|धमकी|खतरा|छेड़छाड़)\b/],
      ['mental-health', /\b(mental health crisis|panic attack|can't cope|cannot cope|suicid|self harm|khud ko nuksan|मानसिक संकट|खुद को नुकसान)\b/],
      ['general-emergency', /\b(emergency|urgent help|need help right now)\b|आपातकाल|तुरंत मदद/],
      ['lost-id', /\b(lost (my )?(college )?(id|identity) card|id card kho|आईडी कार्ड खो)\b/]
    ];
    const match = patterns.find(([, pattern]) => pattern.test(q));
    return match ? { type: match[0], level: match[0] === 'lost-id' ? 'important' : 'emergency' } : null;
  }

  function offlineEmergencyAnswer(type, language) {
    const hi = language === 'hi';
    if (type === 'mental-health') return hi ? 'आपको यह अकेले संभालने की जरूरत नहीं है। अभी किसी भरोसेमंद व्यक्ति या कैंपस काउंसलर के पास जाएँ। तुरंत खतरा हो तो स्थानीय आपातकालीन सेवा से संपर्क करें।' : 'You do not have to handle this alone. Reach a trusted person or campus counsellor now. If there is immediate danger, contact local emergency services.';
    if (type === 'fire') return hi ? 'आग या धुएँ से दूर सुरक्षित स्थान पर जाएँ। लिफ्ट का उपयोग न करें और आधिकारिक निकासी निर्देशों का पालन करें।' : 'Move away from fire or smoke. Do not use elevators; follow marked exits and campus evacuation instructions.';
    if (type === 'medical') return hi ? 'तुरंत कैंपस मेडिकल रूम या प्रशिक्षित स्वास्थ्यकर्मी से सहायता लें। गंभीर स्थिति में स्थानीय आपातकालीन सेवा को कॉल करें।' : 'Get help from the campus medical room or a trained health professional. For a serious situation, call local emergency services.';
    if (type === 'lost-id') return hi ? 'अपने विभाग कार्यालय या छात्र अनुभाग से संपर्क करें और जरूरत पड़ने पर कार्ड ब्लॉक करवाएँ।' : 'Contact your department office or student section and ask to block the card if needed.';
    return hi ? 'यदि सुरक्षित हो तो सार्वजनिक सुरक्षित स्थान पर जाएँ और कैंपस सुरक्षा या स्थानीय आपातकालीन सेवा से संपर्क करें।' : 'Move to a safe public place if possible and contact campus security or local emergency services.';
  }

  async function submitQuestion(question) {
    const clean = String(question || '').trim();
    if (!clean || busy) return;
    busy = true;
    addMessage('user', clean);
    elements.question.value = '';
    elements.send.disabled = true;
    elements.send.textContent = '…';
    const loading = addMessage('assistant', 'Checking your department’s official documents…');
    try {
      if (!navigator.onLine) throw new Error('offline');
      const result = await api('/api/campus-sahayak/chat', {
        method: 'POST', body: JSON.stringify({ question: clean, language: elements.language.value })
      });
      loading.remove();
      lastAnswer = result.answer || 'I cannot verify this from official college sources.';
      addMessage('assistant', lastAnswer, result.sources || [], result.aiAvailable === false && result.sources?.length ? 'Showing retrieved official excerpts; AI summary is not configured.' : 'CampusSahayak · department document search');
      if (result.mode === 'emergency' || result.mode === 'important') renderEmergencyPanel(result, false);
      if (result.verified === false && result.sources?.length === 0) addMessage('assistant', 'Try asking the department office to upload the relevant official rule, notice or handbook.');
    } catch (error) {
      loading.remove();
      if (!navigator.onLine || error.message === 'offline' || error instanceof TypeError) {
        const urgency = detectOfflineUrgency(clean);
        if (urgency) {
          const contacts = fillOfflineFromCache();
          const language = elements.language.value === 'auto' ? (/[^\x00-\x7F]/.test(clean) ? 'hi' : (/\b(kya|kaise|hai|hain|ke|liye|mujhe|batao)\b/i.test(clean) ? 'hinglish' : 'en')) : elements.language.value;
          const data = { mode: urgency.level, urgency: urgency.type, answer: offlineEmergencyAnswer(urgency.type, language), contacts, mapUrl: contacts.mapUrl || '', safetyNote: contacts.safetyNote || '' };
          addMessage('assistant', 'Offline emergency guidance is available from the saved campus pack.');
          renderEmergencyPanel(data, true);
        } else {
          const cachedPack = fillOfflineFromCache();
          const rules = String(cachedPack.offlineRules || '').trim();
          const tokens = clean.split(/\s+/).filter(token => token.length > 3).map(token => token.toLowerCase());
          const matchedRules = rules && tokens.some(token => rules.toLowerCase().includes(token));
          if (matchedRules) {
            lastAnswer = rules;
            addMessage('assistant', rules, [{ documentName: 'Department-approved offline critical notes', pageLabel: 'Offline pack · no page number', excerpt: rules.slice(0, 300) }], 'Offline cached information');
          } else {
            addMessage('assistant', 'You are offline. CampusSahayak cannot search uploaded college documents right now. Previously saved emergency contacts and critical offline notes remain available.');
          }
        }
      } else {
        addMessage('assistant', `CampusSahayak could not complete the request: ${error.message}`);
      }
    } finally {
      busy = false;
      elements.send.disabled = false;
      elements.send.textContent = 'Send ↑';
      elements.question.focus();
    }
  }

  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Could not read the selected file.'));
      reader.readAsDataURL(file);
    });
  }

  async function uploadKnowledgeFile(file, existingId = null) {
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) throw new Error('Choose a file smaller than 8 MB.');
    const extension = file.name.split('.').pop().toLowerCase();
    if (!['pdf', 'docx', 'txt'].includes(extension)) throw new Error('Only PDF, DOCX and TXT files are supported.');
    const body = { name: file.name, type: extension === 'pdf' ? 'application/pdf' : extension === 'docx' ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : 'text/plain', dataUrl: await fileToDataUrl(file) };
    return api(existingId ? `/api/campus-sahayak/documents/${encodeURIComponent(existingId)}` : '/api/campus-sahayak/documents', { method: existingId ? 'PUT' : 'POST', body: JSON.stringify(body) });
  }

  function configureVoice() {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      elements.mic.disabled = true;
      elements.mic.title = 'Speech recognition is not supported in this browser.';
      return;
    }
    recognition = new SpeechRecognition();
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    recognition.onresult = event => {
      const transcript = event.results?.[0]?.[0]?.transcript || '';
      elements.question.value = `${elements.question.value}${elements.question.value ? ' ' : ''}${transcript}`.trim();
      elements.question.focus();
    };
    recognition.onerror = () => { elements.mic.textContent = '🎙'; elements.mic.setAttribute('aria-label', 'Use voice input'); };
    recognition.onend = () => { elements.mic.textContent = '🎙'; elements.mic.setAttribute('aria-label', 'Use voice input'); };
    elements.mic.addEventListener('click', () => {
      if (!recognition) return;
      const language = elements.language.value;
      recognition.lang = language === 'hi' ? 'hi-IN' : language === 'hinglish' ? 'hi-IN' : 'en-IN';
      try { recognition.start(); elements.mic.textContent = '●'; elements.mic.setAttribute('aria-label', 'Listening'); }
      catch { elements.mic.textContent = '🎙'; }
    });
  }

  function readLastAnswer() {
    if (!lastAnswer) return;
    if (!('speechSynthesis' in window)) { elements.speak.title = 'Text-to-speech is not supported in this browser.'; return; }
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(lastAnswer);
    const language = elements.language.value;
    utterance.lang = language === 'hi' ? 'hi-IN' : language === 'hinglish' ? 'hi-IN' : 'en-IN';
    window.speechSynthesis.speak(utterance);
  }

  function bindAdminControls() {
    if (!isDepartmentAdmin) { elements.admin.hidden = true; return; }
    elements.admin.hidden = false;
    elements.uploadForm.addEventListener('submit', async event => {
      event.preventDefault();
      const file = elements.uploadFile.files?.[0];
      if (!file) return;
      elements.uploadButton.disabled = true;
      elements.uploadButton.textContent = 'Uploading & indexing…';
      elements.uploadStatus.textContent = 'Extracting official document text and preparing searchable chunks…';
      try {
        const result = await uploadKnowledgeFile(file);
        elements.uploadStatus.textContent = `Indexed ${result.document.name} with ${result.document.chunkCount} searchable sections.`;
        elements.uploadFile.value = '';
        await loadKnowledge();
        await loadAnalytics();
      } catch (error) { elements.uploadStatus.textContent = error.message; }
      finally { elements.uploadButton.disabled = false; elements.uploadButton.textContent = 'Upload & index document'; }
    });

    elements.adminDocs.addEventListener('click', async event => {
      const replaceButton = event.target.closest('[data-replace-doc]');
      const deleteButton = event.target.closest('[data-delete-doc]');
      if (replaceButton) {
        const id = replaceButton.dataset.replaceDoc;
        const input = document.createElement('input');
        input.type = 'file'; input.accept = '.pdf,.docx,.txt'; input.className = 'sr-only';
        document.body.appendChild(input);
        input.addEventListener('change', async () => {
          try { if (input.files?.[0]) { replaceButton.disabled = true; await uploadKnowledgeFile(input.files[0], id); await loadKnowledge(); elements.uploadStatus.textContent = 'Document replaced and re-indexed.'; } }
          catch (error) { elements.uploadStatus.textContent = error.message; }
          finally { input.remove(); }
        }, { once: true });
        input.click();
      }
      if (deleteButton) {
        const id = deleteButton.dataset.deleteDoc;
        if (!confirm('Delete this official document and remove it from CampusSahayak search?')) return;
        deleteButton.disabled = true;
        try { await api(`/api/campus-sahayak/documents/${encodeURIComponent(id)}`, { method: 'DELETE' }); await loadKnowledge(); await loadAnalytics(); }
        catch (error) { alert(error.message); deleteButton.disabled = false; }
      }
    });

    elements.contactsForm.addEventListener('submit', async event => {
      event.preventDefault();
      const value = id => $('#' + id).value.trim();
      const contacts = {
        emergency: { name: value('contactEmergencyName'), phone: value('contactEmergencyPhone') },
        security: { name: value('contactSecurityName'), phone: value('contactSecurityPhone') },
        warden: { name: value('contactWardenName'), phone: value('contactWardenPhone') },
        medical: { name: value('contactMedicalName'), phone: value('contactMedicalPhone') },
        counselling: { name: value('contactCounsellingName'), phone: value('contactCounsellingPhone') },
        mapUrl: value('contactMapUrl'), safetyNote: value('contactSafetyNote'), offlineRules: value('contactOfflineRules')
      };
      $('#sahayakContactsSave').disabled = true;
      elements.contactsStatus.textContent = 'Saving verified contact details…';
      try {
        const result = await api('/api/campus-sahayak/contacts', { method: 'PUT', body: JSON.stringify({ contacts }) });
        renderContacts(result.contacts);
        elements.contactsStatus.textContent = 'Verified contact settings saved and refreshed in this device’s offline pack.';
      } catch (error) { elements.contactsStatus.textContent = error.message; }
      finally { $('#sahayakContactsSave').disabled = false; }
    });

    $('#refreshSahayakAnalytics').addEventListener('click', () => loadAnalytics().catch(error => alert(error.message)));
  }

  function setUpEvents() {
    elements.launcher.addEventListener('click', openPanel);
    elements.close.addEventListener('click', closePanel);
    $('#openSahayakFromPage').addEventListener('click', openPanel);
    elements.form.addEventListener('submit', event => { event.preventDefault(); submitQuestion(elements.question.value); });
    $('#sahayakQuickPrompts').addEventListener('click', event => {
      const prompt = event.target.closest('[data-sahayak-prompt]');
      if (prompt) submitQuestion(prompt.dataset.sahayakPrompt);
    });
    elements.speak.addEventListener('click', readLastAnswer);
    document.addEventListener('keydown', event => { if (event.key === 'Escape' && !elements.panel.hidden) closePanel(); });
    window.addEventListener('online', refreshConnectivity);
    window.addEventListener('offline', refreshConnectivity);
    window.addEventListener('storage', event => { if (event.key === offlineKey) fillOfflineFromCache(); });
  }

  function init() {
    setUpEvents();
    configureVoice();
    bindAdminControls();
    refreshConnectivity();
    loadKnowledge().catch(() => { elements.studentDocs.innerHTML = '<div class="empty"><b>Could not load the document library</b>Check your connection and sign-in session.</div>'; });
    loadContacts().catch(() => fillOfflineFromCache());
    if (isDepartmentAdmin) loadAnalytics().catch(() => {});
    resetWelcome();
  }

  init();
})();
