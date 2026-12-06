(() => {
  const $ = selector => document.querySelector(selector);
  const authScreen = $('#authScreen');
  const appShell = $('#appShell');
  const loginForm = $('#loginForm');
  const scopeStep = $('#teacherScopeStep');
  const tabs = Array.from(document.querySelectorAll('[data-portal]'));
  let portal = 'student';
  let pendingScopes = [];

  function showError(target, message) { $(target).textContent = message || ''; }
  function escapeHtml(value) { return String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])); }
  function setPortal(next) {
    portal = next;
    tabs.forEach(tab => {
      const active = tab.dataset.portal === next;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', String(active));
    });
    $('#loginTitle').textContent = next === 'student' ? 'Student workspace' : 'Teacher / staff workspace';
    $('#loginSub').textContent = next === 'student' ? 'Use the unique student login ID issued by your college.' : 'Use your unique staff login ID and password. You will choose an assigned branch and section next.';
    $('#loginSubmit').textContent = next === 'student' ? 'Sign in as student' : 'Verify teacher / staff login';
    showError('#loginError', '');
  }
  async function api(url, options = {}) {
    const response = await fetch(url, {
      credentials: 'same-origin', ...options,
      headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) }
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'Unable to complete the request.');
    return result;
  }
  async function fillColleges() {
    try {
      const { colleges } = await api('/api/colleges');
      $('#loginCollege').innerHTML = '<option value="">Choose your college</option>' + (colleges || []).map(item => `<option value="${escapeHtml(item.code)}">${escapeHtml(item.name)}</option>`).join('');
      try { localStorage.setItem('college-hub-offline-colleges', JSON.stringify(colleges || [])); } catch {}
      for (const college of colleges || []) {
        try {
          const response = await api(`/api/departments?collegeCode=${encodeURIComponent(college.code)}`);
          localStorage.setItem(`college-hub-offline-branches-${college.code}`, JSON.stringify(response.departments || []));
        } catch {}
      }
      if (colleges?.length === 1) $('#loginCollege').value = colleges[0].code;
    } catch {
      $('#loginCollege').innerHTML = '<option value="">Colleges unavailable</option>';
      showError('#loginError', 'Could not load colleges. Refresh the page or contact the platform administrator.');
    }
  }
  function loadApplication(user) {
    window.COLLEGE_HUB_USER = user;
    scopeStep.hidden = true;
    loginForm.hidden = true;
    authScreen.style.display = 'none';
    appShell.style.display = '';
    document.body.classList.toggle('student-view', user.role === 'student');
    document.body.classList.toggle('department-view', user.role === 'department');
    const script = document.createElement('script');
    script.src = './app.js';
    script.onerror = () => {
      appShell.style.display = 'none'; authScreen.style.display = 'grid'; loginForm.hidden = false;
      showError('#loginError', 'The College Hub application files could not be loaded. Check the project folder.');
    };
    script.onload = () => {
      if (!document.querySelector('script[data-campus-sahayak]')) {
        const assistant = document.createElement('script');
        assistant.src = './campus-sahayak.js'; assistant.dataset.campusSahayak = 'true';
        assistant.onerror = () => console.error('CampusSahayak could not be loaded.');
        document.body.appendChild(assistant);
      }
    };
    document.body.appendChild(script);
  }
  async function signIn(username, password, selectedPortal, collegeCode) {
    return api('/api/auth/login', { method: 'POST', body: JSON.stringify({ username, password, portal: selectedPortal, collegeCode }) });
  }
  tabs.forEach(tab => tab.addEventListener('click', () => setPortal(tab.dataset.portal)));
  loginForm.addEventListener('submit', async event => {
    event.preventDefault(); showError('#loginError', '');
    const button = $('#loginSubmit'); button.disabled = true; button.textContent = 'Checking credentials…';
    try {
      const result = await signIn($('#loginUsername').value.trim(), $('#loginPassword').value, portal, $('#loginCollege').value);
      if (result.requiresScope) {
        pendingScopes = result.scopes || [];
        $('#teacherScope').innerHTML = pendingScopes.map(scope => `<option value="${escapeHtml(scope.id)}">${escapeHtml(scope.label)}</option>`).join('');
        $('#teacherScopeSub').textContent = `${result.teacherName || 'Teacher'} — choose one of your assigned teaching workspaces.`;
        loginForm.hidden = true; scopeStep.hidden = false; $('#teacherScopeContinue').disabled = false;
      } else if (result.user) loadApplication(result.user);
      else throw new Error('The login response was incomplete. Please try again.');
    } catch (error) {
      showError('#loginError', error.message);
      button.textContent = portal === 'student' ? 'Sign in as student' : 'Verify teacher / staff login';
      button.disabled = false;
    }
  });
  $('#teacherScopeContinue').addEventListener('click', async () => {
    showError('#teacherScopeError', '');
    const button = $('#teacherScopeContinue'); button.disabled = true; button.textContent = 'Opening workspace…';
    try {
      const result = await api('/api/auth/select-scope', { method: 'POST', body: JSON.stringify({ scopeId: $('#teacherScope').value }) });
      loadApplication(result.user);
    } catch (error) {
      showError('#teacherScopeError', error.message); button.disabled = false; button.textContent = 'Continue to workspace';
    }
  });
  $('#teacherScopeBack').addEventListener('click', async () => {
    try { await api('/api/auth/logout', { method: 'POST' }); } catch {}
    pendingScopes = []; scopeStep.hidden = true; loginForm.hidden = false;
    $('#loginPassword').value = ''; $('#loginSubmit').disabled = false;
    $('#loginSubmit').textContent = portal === 'student' ? 'Sign in as student' : 'Verify teacher / staff login';
  });
  fillColleges();
  api('/api/auth/me').then(result => { if (result.user) loadApplication(result.user); }).catch(() => {
    showError('#loginError', 'The College Hub server is unavailable. Refresh the page and try again.');
  });
})();
