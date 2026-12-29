(() => {
  const form = document.getElementById('installer-form');
  const loginButton = document.getElementById('login-button');
  const logoutButton = document.getElementById('logout-button');
  const authStatus = document.getElementById('auth-status');
  const accountPanel = document.getElementById('account-panel');
  const accountSelect = document.getElementById('account-select');
  const accountIdDisplay = document.getElementById('account-id-display');
  const sessionExpiry = document.getElementById('session-expiry');
  const checkButton = document.getElementById('check-button');
  const installButton = document.getElementById('install-button');
  const checkResult = document.getElementById('check-result');
  const consent = document.getElementById('consent');
  const progressCard = document.getElementById('progress-card');
  const progressList = document.getElementById('progress-list');
  const progressState = document.getElementById('progress-state');
  const finalResult = document.getElementById('final-result');
  const baleToken = document.getElementById('bale-token');
  const adminPass = document.getElementById('admin-pass');

  let authenticated = false;
  let checked = false;
  let busy = false;

  function payload(includeAdminPass) {
    const result = {
      accountId: accountSelect.value,
      baleToken: baleToken.value
    };
    if (includeAdminPass) result.adminPass = adminPass.value;
    return result;
  }

  function showNotice(message, kind) {
    checkResult.textContent = message;
    checkResult.className = 'notice ' + kind;
  }

  function clearBotSecrets() {
    baleToken.value = '';
    adminPass.value = '';
  }

  function resetCheck() {
    checked = false;
    installButton.disabled = true;
    checkResult.className = 'notice hidden';
  }

  function setBusy(value) {
    busy = value;
    checkButton.disabled = value;
    installButton.disabled = value || !checked || !consent.checked;
  }

  function updateAccountId() {
    accountIdDisplay.value = accountSelect.value || '';
    resetCheck();
  }

  function showLoginState(message, error) {
    authenticated = false;
    authStatus.textContent = message;
    authStatus.className = error ? 'auth-status error-text' : 'auth-status';
    loginButton.classList.remove('hidden');
    accountPanel.classList.add('hidden');
    form.classList.add('hidden');
    resetCheck();
  }

  function showAuthenticated(accounts, expiresAt) {
    if (!Array.isArray(accounts) || accounts.length === 0) {
      showLoginState('ورود انجام شد، اما هیچ حساب Cloudflare برای این برنامه مجاز نشده است.', true);
      return;
    }
    authenticated = true;
    authStatus.textContent = 'اتصال به Cloudflare برقرار است.';
    authStatus.className = 'auth-status success-text';
    loginButton.classList.add('hidden');
    accountPanel.classList.remove('hidden');
    form.classList.remove('hidden');
    accountSelect.replaceChildren();

    for (const account of accounts) {
      const option = document.createElement('option');
      option.value = account.id;
      option.textContent = account.name + ' — ' + account.id;
      accountSelect.appendChild(option);
    }

    accountSelect.addEventListener('change', updateAccountId);
    updateAccountId();
    if (expiresAt) {
      const date = new Date(expiresAt);
      sessionExpiry.textContent = 'اعتبار نشست تا ' + date.toLocaleTimeString('fa-IR');
    }
  }

  async function loadSession() {
    try {
      const response = await fetch('/api/session', { cache: 'no-store', credentials: 'same-origin' });
      const result = await response.json();
      if (!result.configured) {
        showLoginState(result.message || 'ورود Cloudflare هنوز توسط مدیر سایت تنظیم نشده است.', true);
        loginButton.classList.add('hidden');
        return;
      }
      if (!result.authenticated) {
        showLoginState(result.message || 'برای شروع، با حساب Cloudflare وارد شوید.', false);
        return;
      }
      showAuthenticated(result.accounts, result.expiresAt);
      const params = new URLSearchParams(window.location.search);
      if (params.has('cloudflare')) {
        window.history.replaceState({}, document.title, window.location.pathname);
      }
    } catch {
      showLoginState('بررسی نشست انجام نشد. صفحه را دوباره بارگذاری کنید.', true);
    }
  }

  async function logout() {
    if (busy) return;
    logoutButton.disabled = true;
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: '{}'
      });
    } catch {
      // Reload still clears the local user interface; server-side cookie expires on response if available.
    }
    window.location.replace('/');
  }

  async function checkConnections() {
    if (busy || !authenticated || !form.reportValidity()) return false;
    resetCheck();
    setBusy(true);
    checkButton.querySelector('span').textContent = 'در حال بررسی…';

    try {
      const response = await fetch('/api/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        credentials: 'same-origin',
        cache: 'no-store',
        body: JSON.stringify(payload(false))
      });
      const result = await response.json();
      if (!response.ok || !result.ok) {
        showNotice(result.error || 'بررسی اتصال‌ها موفق نبود.', 'error');
        if (response.status === 401) showLoginState('نشست Cloudflare منقضی شده است؛ دوباره وارد شوید.', true);
        return false;
      }

      checked = !result.checks.webhookConfigured;
      let message = 'حساب Cloudflare تأیید شد: ' + result.checks.cloudflareAccount + '. ربات بله شناسایی شد: ' +
        (result.checks.baleBot.username ? result.checks.baleBot.name + ' (@' + result.checks.baleBot.username + ')' : result.checks.baleBot.name) + '.';
      if (result.warnings && result.warnings.length) message += '\n' + result.warnings.join('\n');
      showNotice(message, result.warnings && result.warnings.length ? 'warning' : 'success');
      installButton.disabled = !checked || !consent.checked;
      return checked;
    } catch {
      showNotice('ارتباط با نصب‌کننده برقرار نشد. اتصال اینترنت را بررسی کنید.', 'error');
      return false;
    } finally {
      checkButton.querySelector('span').textContent = 'بررسی اتصال‌ها';
      setBusy(false);
    }
  }

  function addProgress(message) {
    const item = document.createElement('li');
    item.textContent = message;
    const previous = progressList.querySelector('li.active');
    if (previous) previous.className = 'complete';
    item.className = 'active';
    progressList.appendChild(item);
    progressCard.classList.remove('hidden');
    item.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  function showFinalResult(result) {
    progressState.textContent = 'نصب کامل شد';
    progressState.className = 'state-chip done';
    const title = document.createElement('h3');
    title.textContent = 'ربات آماده استفاده است';
    const intro = document.createElement('p');
    intro.textContent = 'Worker ساخته شد، Cron و Secretها تنظیم شدند و Webhook بله تأیید شد.';
    const urlWrap = document.createElement('div');
    urlWrap.className = 'result-url';
    const link = document.createElement('a');
    link.href = result.workerUrl;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = result.workerUrl;
    urlWrap.appendChild(link);
    const details = document.createElement('div');
    details.className = 'result-meta';
    details.textContent = 'Worker: ' + result.scriptName + ' | KV: ' + result.namespaceTitle + ' | Cron: ' + result.cron + ' | نسخه: ' + result.botVersion;
    const next = document.createElement('p');
    next.textContent = 'اکنون در بله گفت‌وگوی خصوصی ربات را باز کن و رمز مدیر اصلی را به‌صورت یک پیام مستقل بفرست تا Owner ثبت شود.';
    finalResult.replaceChildren(title, intro, urlWrap, details, next);
    finalResult.classList.remove('hidden');
    clearBotSecrets();
    checked = false;
    installButton.disabled = true;
  }

  function showInstallError(message, details) {
    progressState.textContent = 'نصب کامل نشد';
    progressState.className = 'state-chip failed';
    const title = document.createElement('h3');
    title.textContent = 'نصب به پایان نرسید';
    const paragraph = document.createElement('p');
    paragraph.textContent = message;
    finalResult.replaceChildren(title, paragraph);
    if (details && details.workerUrl) {
      const note = document.createElement('p');
      note.textContent = 'منابع ساخته شده‌اند و ممکن است نیاز به بررسی دستی داشته باشند: ' + details.workerUrl;
      finalResult.appendChild(note);
    }
    finalResult.classList.remove('hidden');
  }

  async function consumeInstallStream(response) {
    if (!response.ok || !response.body) {
      let data = {};
      try { data = await response.json(); } catch {}
      throw new Error(data.error || 'پاسخ نصب‌کننده معتبر نیست.');
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finished = false;

    async function processLine(line) {
      if (!line.trim()) return;
      let event;
      try { event = JSON.parse(line); } catch { return; }
      if (event.type === 'progress') addProgress(event.message);
      if (event.type === 'done') {
        finished = true;
        showFinalResult(event.result);
      }
      if (event.type === 'error') {
        finished = true;
        showInstallError(event.message, event.details);
      }
    }

    while (true) {
      const chunk = await reader.read();
      buffer += decoder.decode(chunk.value || new Uint8Array(), { stream: !chunk.done });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) await processLine(line);
      if (chunk.done) break;
    }
    if (buffer.trim()) await processLine(buffer);
    if (!finished) throw new Error('ارتباط هنگام دریافت نتیجه نهایی قطع شد.');
  }

  async function startInstall(event) {
    event.preventDefault();
    if (busy || !authenticated || !checked || !consent.checked || !form.reportValidity()) return;
    setBusy(true);
    progressList.replaceChildren();
    finalResult.classList.add('hidden');
    progressCard.classList.remove('hidden');
    progressState.textContent = 'در حال اجرا';
    progressState.className = 'state-chip';
    addProgress('درخواست نصب ارسال شد…');

    try {
      const response = await fetch('/api/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/x-ndjson' },
        credentials: 'same-origin',
        cache: 'no-store',
        body: JSON.stringify(payload(true))
      });
      await consumeInstallStream(response);
    } catch (error) {
      showInstallError(error && error.message ? error.message : 'ارتباط هنگام نصب قطع شد.', null);
    } finally {
      setBusy(false);
      if (!checked) installButton.disabled = true;
    }
  }

  checkButton.addEventListener('click', checkConnections);
  logoutButton.addEventListener('click', logout);
  form.addEventListener('submit', startInstall);
  consent.addEventListener('change', () => {
    installButton.disabled = busy || !checked || !consent.checked;
  });
  baleToken.addEventListener('input', resetCheck);
  adminPass.addEventListener('input', resetCheck);
  accountSelect.addEventListener('change', updateAccountId);

  const params = new URLSearchParams(window.location.search);
  if (params.has('oauth_error')) {
    showLoginState(params.get('oauth_error') || 'ورود Cloudflare کامل نشد.', true);
    window.history.replaceState({}, document.title, window.location.pathname);
  }
  loadSession();
  window.addEventListener('pagehide', clearBotSecrets);
})();
