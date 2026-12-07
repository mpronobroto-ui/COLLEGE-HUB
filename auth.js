(() => {
  const $ = selector => document.querySelector(selector);
  const authScreen = $('#authScreen');
  const appShell = $('#appShell');
  const loginForm = $('#loginForm');
  const tabs = Array.from(document.querySelectorAll('[data-portal]'));
  let portal = 'student';

  function showError(target, message) { $(target).textContent = message || ''; }
  function toggleForms() {
    showError('#loginError', '');
  }
  function setPortal(next) {
    portal = next;
    tabs.forEach(tab => {
      const active = tab.dataset.portal === next;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', String(active));
    });
    $('#loginTitle').textContent = next === 'student' ? 'Student workspace' : 'Department workspace';
    $('#loginSub').textContent = next === 'student' ? 'Sign in with your department-issued student account.' : 'Sign in to manage your department space.';
    $('#departmentLoginField').classList.remove('hidden');
    $('#loginSubmit').textContent = next === 'student' ? 'Sign in as student' : 'Sign in to department';
    toggleForms();
  }
  async function api(url, options = {}) {
    const response = await fetch(url, {
      credentials: 'same-origin',
      ...options,
      headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) }
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'Unable to complete the request.');
    return result;
  }
  async function fillDepartments() {
    try {
      const { departments } = await api('/api/departments');
      const options = departments.map(item => `<option value="${item.id}">${item.name} (${item.id})</option>`).join('');
      $('#loginDepartment').innerHTML = '<option value="">Select department</option>' + options;
    } catch {
      showError('#loginError', 'Could not connect to the College Hub server. Start it with npm start, then refresh this page.');
    }
  }
  function loadApplication(user) {
    window.COLLEGE_HUB_USER = user;
    authScreen.style.display = 'none';
    appShell.style.display = '';
    document.body.classList.toggle('student-view', user.role === 'student');
    document.body.classList.toggle('department-view', user.role === 'department');
    const script = document.createElement('script');
    script.src = './app.js';
    script.onerror = () => {
      appShell.style.display = 'none';
      authScreen.style.display = 'grid';
      showError('#loginError', 'The College Hub application files could not be loaded. Check the project folder.');
    };
    script.onload = () => {
      if (!document.querySelector('script[data-campus-sahayak]')) {
        const assistant = document.createElement('script');
        assistant.src = './campus-sahayak.js';
        assistant.dataset.campusSahayak = 'true';
        assistant.onerror = () => console.error('CampusSahayak could not be loaded.');
        document.body.appendChild(assistant);
      }
    };
    document.body.appendChild(script);
  }
  async function signIn(email, password, selectedPortal, department) {
    return api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password, portal: selectedPortal, department })
    });
  }

  tabs.forEach(tab => tab.addEventListener('click', () => setPortal(tab.dataset.portal)));

  loginForm.addEventListener('submit', async event => {
    event.preventDefault();
    showError('#loginError', '');
    const button = $('#loginSubmit');
    button.disabled = true;
    button.textContent = 'Signing in…';
    try {
      const result = await signIn(
        $('#loginEmail').value.trim(),
        $('#loginPassword').value,
        portal,
        $('#loginDepartment').value
      );
      loadApplication(result.user);
    } catch (error) {
      showError('#loginError', error.message);
      button.textContent = portal === 'student' ? 'Sign in as student' : 'Sign in to department';
      button.disabled = false;
    }
  });



  fillDepartments();
  api('/api/auth/me').then(result => {
    if (result.user) loadApplication(result.user);
  }).catch(() => {
    showError('#loginError', 'The College Hub server is unavailable. Start it with npm start, then refresh this page.');
  });
})();
