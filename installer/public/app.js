(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const form = $('installer-form');
  const loginButton = $('login-button');
  const logoutButton = $('logout-button');
  const authStatus = $('auth-status');
  const accountPanel = $('account-panel');
  const accountSelect = $('account-select');
  const accountIdDisplay = $('account-id-display');
  const sessionExpiry = $('session-expiry');
  const botGate = $('bot-gate');
  const baleToken = $('bale-token');
  const adminPass = $('admin-pass');
  const checkButton = $('check-button');
  const installButton = $('install-button');
  const checkResult = $('check-result');
  const consent = $('consent');
  const progressCard = $('progress-card');
  const progressLabel = $('progress-label');
  const progressPercent = $('progress-percent');
  const progressFill = $('progress-fill');
  const elapsedTime = $('elapsed-time');
  const logOutput = $('log-output');
  const logCount = $('log-count');
  const errorPanel = $('error-panel');
  const successPanel = $('success-panel');
  const retryButton = $('retry-button');
  const healthWarning = $('health-warning');

  const STEP_NAMES = {
    authenticate: 'اتصال Cloudflare و بررسی بله',
    subdomain: 'آماده‌سازی نشانی Worker',
    source: 'دریافت نسخه ربات',
    kv: 'ساخت فضای KV',
    upload: 'انتشار Worker و Secretها',
    public: 'فعال‌سازی نشانی عمومی',
    cron: 'تنظیم Cron',
    health: 'آزمایش Worker',
    webhook: 'ثبت Webhook',
    verify: 'تأیید نهایی',
    complete: 'تکمیل نصب'
  };

  let authenticated = false;
  let serviceReady = false;
  let checked = false;
  let busy = false;
  let activeJobId = '';
  let cursor = 0;
  let pollTimer = null;
  let elapsedTimer = null;
  let startedAt = 0;
  let lastError = null;
  let installResult = null;
  let logs = [];

  function jsonPayload(includePassword) {
    const data = {
      accountId: accountSelect.value,
      baleToken: baleToken.value
    };
    if (includePassword) data.adminPass = adminPass.value;
    return data;
  }

  function showNotice(message, type) {
    checkResult.textContent = message;
    checkResult.className = 'notice ' + type;
  }

  function updateButtons() {
    checkButton.disabled = busy || !authenticated || !serviceReady;
    installButton.disabled = busy || !authenticated || !serviceReady || !checked || !consent.checked;
  }

  function resetCheck() {
    checked = false;
    checkResult.className = 'notice hidden';
    updateButtons();
  }

  function setBusy(value) {
    busy = value;
    checkButton.querySelector('.btn-label').textContent = value ? 'در حال پردازش…' : 'بررسی اتصال‌ها';
    updateButtons();
    if (logoutButton) logoutButton.disabled = value;
  }

  function clearBotSecrets() {
    baleToken.value = '';
    adminPass.value = '';
  }

  function logLine(message, at) {
    const timestamp = new Date(at || Date.now()).toLocaleTimeString('fa-IR', { hour12: false });
    logs.push('[' + timestamp + '] ' + String(message));
    if (logs.length > 300) logs = logs.slice(-300);
    logOutput.textContent = logs.join('\n');
    logCount.textContent = logs.length.toLocaleString('fa-IR') + ' رویداد';
    logOutput.scrollTop = logOutput.scrollHeight;
  }

  function showProgress() {
    progressCard.classList.remove('hidden');
    errorPanel.classList.add('hidden');
    successPanel.classList.add('hidden');
  }

  function updateTimer() {
    if (!startedAt) return;
    const total = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
    const mm = String(Math.floor(total / 60)).padStart(2, '0');
    const ss = String(total % 60).padStart(2, '0');
    elapsedTime.textContent = mm + ':' + ss;
  }

  function startTimer() {
    if (!startedAt) startedAt = Date.now();
    sessionStorage.setItem('ytsb-install-started', String(startedAt));
    if (elapsedTimer) clearInterval(elapsedTimer);
    updateTimer();
    elapsedTimer = setInterval(updateTimer, 1000);
  }

  function stopTimer() {
    if (elapsedTimer) clearInterval(elapsedTimer);
    elapsedTimer = null;
  }

  function setProgress(step, percent, message) {
    const value = Math.max(0, Math.min(100, Number(percent) || 0));
    progressPercent.textContent = value.toLocaleString('fa-IR') + '%';
    progressFill.style.width = value + '%';
    progressLabel.textContent = message || STEP_NAMES[step] || 'در حال اجرا…';

    if (step) {
      const currentIndex = Object.keys(STEP_NAMES).indexOf(step);
      document.querySelectorAll('#step-list li').forEach((item) => {
        const index = Object.keys(STEP_NAMES).indexOf(item.dataset.step);
        item.classList.toggle('complete', index < currentIndex);
        item.classList.toggle('active', item.dataset.step === step);
        if (item.dataset.step === step) item.querySelector('b').textContent = 'در حال اجرا';
        else if (index < currentIndex) item.querySelector('b').textContent = 'انجام شد';
      });
    }
  }

  function completeProgress() {
    setProgress('complete', 100, 'نصب با موفقیت تکمیل شد.');
    document.querySelectorAll('#step-list li').forEach((item) => {
      item.classList.remove('active');
      item.classList.add('complete');
      item.querySelector('b').textContent = 'انجام شد';
    });
    stopTimer();
  }

  function showAuthState(message, isError) {
    authenticated = false;
    authStatus.textContent = message;
    authStatus.className = 'auth-status' + (isError ? ' error-text' : '');
    loginButton.classList.remove('hidden');
    accountPanel.classList.add('hidden');
    botGate.classList.remove('hidden');
    form.classList.add('hidden');
    resetCheck();
  }

  function showAuthenticated(accounts, expiresAt) {
    if (!Array.isArray(accounts) || accounts.length === 0) {
      showAuthState('ورود انجام شد، اما هیچ حساب Cloudflare برای این برنامه مجاز نشده است.', true);
      return;
    }
    authenticated = true;
    authStatus.textContent = 'اتصال به Cloudflare برقرار است.';
    authStatus.className = 'auth-status success-text';
    loginButton.classList.add('hidden');
    accountPanel.classList.remove('hidden');
    botGate.classList.add('hidden');
    form.classList.remove('hidden');

    accountSelect.replaceChildren();
    for (const account of accounts) {
      const option = document.createElement('option');
      option.value = account.id;
      option.textContent = account.name + ' — ' + account.id;
      accountSelect.appendChild(option);
    }
    updateAccountId();
    if (expiresAt) {
      sessionExpiry.textContent = 'نشست تا ' + new Date(expiresAt).toLocaleTimeString('fa-IR');
    }
    updateButtons();
  }

  function updateAccountId() {
    accountIdDisplay.value = accountSelect.value || '';
    resetCheck();
  }

  async function loadHealth() {
    const dot = document.querySelector('#service-status .service-dot');
    try {
      const response = await fetch('/api/health', { cache: 'no-store' });
      const result = await response.json();
      serviceReady = Boolean(response.ok && result.ready);
      if (serviceReady) {
        dot.className = 'service-dot online';
        $('service-status-text').textContent = 'سرویس نصب آماده است';
        $('service-status-meta').textContent = 'OAuth و پردازش پایدار متصل هستند';
        healthWarning.classList.add('hidden');
      } else {
        dot.className = 'service-dot warning';
        $('service-status-text').textContent = 'پیکربندی سرویس نصب کامل نیست';
        const missing = [];
        if (result.components && result.components.oauth !== 'configured') missing.push('Cloudflare OAuth Secrets');
        if (result.components && result.components.durableJobs !== 'connected') missing.push('Durable Object Binding');
        $('service-status-meta').textContent = missing.join(' · ');
        $('health-warning-text').textContent = 'این نصب‌کننده هنوز برای انتشار نهایی آماده نیست. مدیر سایت باید ' + missing.join(' و ') + ' را تنظیم و Pages را دوباره Deploy کند.';
        healthWarning.classList.remove('hidden');
      }
    } catch {
      serviceReady = false;
      dot.className = 'service-dot warning';
      $('service-status-text').textContent = 'وضعیت سرویس قابل دریافت نیست';
      $('service-status-meta').textContent = 'خطای ارتباط با Pages Functions';
      $('health-warning-text').textContent = 'مسیرهای API نصب‌کننده در دسترس نیستند. Deploy مربوط به Pages Functions را بررسی کنید.';
      healthWarning.classList.remove('hidden');
    }
    updateButtons();
  }

  async function loadSession() {
    try {
      const response = await fetch('/api/session', { cache: 'no-store', credentials: 'same-origin' });
      const result = await response.json();
      if (!result.configured) {
        showAuthState(result.message || 'ورود Cloudflare هنوز توسط مدیر سایت تنظیم نشده است.', true);
        loginButton.classList.add('hidden');
        return;
      }
      if (!result.authenticated) {
        showAuthState(result.message || 'برای شروع، با حساب Cloudflare وارد شو.', false);
        return;
      }
      showAuthenticated(result.accounts, result.expiresAt);
      const params = new URLSearchParams(location.search);
      if (params.has('cloudflare')) history.replaceState({}, document.title, location.pathname);

      const savedJob = sessionStorage.getItem('ytsb-install-job');
      if (savedJob && /^[a-f0-9]{32}$/i.test(savedJob)) {
        const savedStarted = Number(sessionStorage.getItem('ytsb-install-started')) || Date.now();
        resumeJob(savedJob, savedStarted);
      }
    } catch {
      showAuthState('بررسی نشست انجام نشد. صفحه را دوباره بارگذاری کن.', true);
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
    } catch {}
    sessionStorage.removeItem('ytsb-install-job');
    sessionStorage.removeItem('ytsb-install-started');
    location.replace('/');
  }

  async function checkConnections() {
    if (busy || !authenticated || !serviceReady || !form.reportValidity()) return false;
    resetCheck();
    setBusy(true);
    try {
      const response = await fetch('/api/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        credentials: 'same-origin',
        cache: 'no-store',
        body: JSON.stringify(jsonPayload(false))
      });
      const result = await response.json();
      if (!response.ok || !result.ok) {
        showNotice(result.error || 'بررسی اتصال‌ها موفق نبود.', 'error');
        if (response.status === 401) showAuthState('نشست Cloudflare منقضی شده است؛ دوباره وارد شو.', true);
        return false;
      }

      checked = !result.checks.webhookConfigured;
      let message = 'حساب Cloudflare تأیید شد: ' + result.checks.cloudflareAccount + '. ربات بله شناسایی شد: ' +
        (result.checks.baleBot.username ? result.checks.baleBot.name + ' (@' + result.checks.baleBot.username + ')' : result.checks.baleBot.name) + '.';
      if (result.warnings && result.warnings.length) message += '\n' + result.warnings.join('\n');
      showNotice(message, result.warnings && result.warnings.length ? 'warning' : 'success');
      updateButtons();
      return checked;
    } catch {
      showNotice('ارتباط با نصب‌کننده برقرار نشد. اتصال اینترنت را بررسی کن.', 'error');
      return false;
    } finally {
      setBusy(false);
    }
  }

  function renderEvent(event) {
    if (!event || event.type !== 'progress') return;
    setProgress(event.step, event.percent, event.message);
    logLine(event.message, event.at);
  }

  function showFailure(error, canRetry, jobId) {
    lastError = { ...error, canRetry, jobId };
    errorPanel.classList.remove('hidden');
    successPanel.classList.add('hidden');
    $('error-message').textContent = error.message || 'نصب با خطای نامشخص متوقف شد.';
    $('error-code').textContent = error.code ? 'کد خطا: ' + error.code : '';
    const details = error.details;
    if (details && details.workerUrl) {
      $('error-details').textContent = 'یک Worker ساخته شده و ممکن است نیاز به بررسی دستی داشته باشد: ' + details.workerUrl;
      $('error-details').classList.remove('hidden');
    } else {
      $('error-details').classList.add('hidden');
    }
    retryButton.classList.toggle('hidden', !canRetry);
    $('retry-note').textContent = canRetry
      ? 'منابع ایجادشده در مرحله‌های قبل برای پاک‌سازی خودکار بررسی شده‌اند. پیش از تلاش دوباره، گزارش خطا را بخوان.'
      : 'برای جلوگیری از ساخت منابع تکراری، تلاش خودکار دوباره غیرفعال است. وضعیت Worker و Webhook را بررسی کن.';
    stopTimer();
    logLine('نصب متوقف شد: ' + (error.message || 'خطای نامشخص'));
    clearActiveJob();
  }

  function showSuccess(result) {
    installResult = result;
    errorPanel.classList.add('hidden');
    successPanel.classList.remove('hidden');
    $('worker-url').href = result.workerUrl;
    $('worker-url').textContent = result.workerUrl;
    $('open-worker-link').href = result.workerUrl;
    $('success-meta').textContent =
      'حساب: ' + (result.accountName || 'Cloudflare') +
      ' · نام Worker: ' + result.scriptName +
      ' · KV: ' + result.namespaceTitle +
      ' · زمان‌بندی: ' + result.cron +
      ' · نسخه: ' + result.botVersion;
    completeProgress();
    logLine('Webhook بله با نشانی Worker تأیید شد.');
    clearActiveJob();
    clearBotSecrets();
  }

  function clearActiveJob() {
    activeJobId = '';
    sessionStorage.removeItem('ytsb-install-job');
    sessionStorage.removeItem('ytsb-install-started');
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = null;
  }

  async function pollJob(jobId) {
    if (!jobId || activeJobId !== jobId) return;
    let response;
    try {
      response = await fetch('/api/jobs/' + jobId + '?after=' + cursor, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store'
      });
    } catch {
      logLine('ارتباط با گزارش نصب قطع شد؛ تلاش برای اتصال دوباره…');
      pollTimer = setTimeout(() => pollJob(jobId), 2500);
      return;
    }

    if (response.status === 401) {
      logLine('برای مشاهده وضعیت، نشست Cloudflare را دوباره فعال کن.');
      authStatus.textContent = 'نشست منقضی شده؛ پس از ورود دوباره می‌توانی گزارش همین نصب را ادامه بدهی.';
      authStatus.className = 'auth-status error-text';
      showAuthState('نشست Cloudflare منقضی شده است. دوباره وارد شو؛ نصب در پس‌زمینه ادامه دارد.', true);
      return;
    }

    let result;
    try { result = await response.json(); }
    catch {
      logLine('پاسخ وضعیت معتبر نبود؛ تلاش دوباره…');
      pollTimer = setTimeout(() => pollJob(jobId), 2500);
      return;
    }

    if (!response.ok || !result.ok) {
      showFailure({ message: result.error || 'دریافت وضعیت نصب ممکن نشد.', code: 'JOB_STATUS_ERROR' }, false, jobId);
      return;
    }

    for (const event of result.events || []) renderEvent(event);
    cursor = Number(result.cursor) || cursor;

    if (result.status === 'completed' && result.result) {
      showSuccess(result.result);
      setBusy(false);
      return;
    }
    if (result.status === 'failed') {
      showFailure(result.error || { message: 'نصب ناموفق بود.' }, Boolean(result.canRetry), jobId);
      setBusy(false);
      return;
    }

    progressLabel.textContent = result.status === 'queued' ? 'در صف اجرا…' : (progressLabel.textContent || 'در حال نصب…');
    setBusy(true);
    pollTimer = setTimeout(() => pollJob(jobId), 1500);
  }

  function resumeJob(jobId, savedStarted) {
    activeJobId = jobId;
    cursor = 0;
    startedAt = savedStarted;
    logs = [];
    logOutput.textContent = '';
    showProgress();
    startTimer();
    logLine('اتصال مجدد به کار نصب قبلی…');
    setBusy(true);
    pollJob(jobId);
  }

  async function launchInstall() {
    if (busy || !authenticated || !checked || !consent.checked || !form.reportValidity()) return;
    lastError = null;
    installResult = null;
    setBusy(true);
    showProgress();
    logs = [];
    cursor = 0;
    logOutput.textContent = '';
    progressFill.style.width = '0%';
    progressPercent.textContent = '۰٪';
    progressLabel.textContent = 'در حال ایجاد کار نصب…';
    document.querySelectorAll('#step-list li').forEach((item) => {
      item.className = '';
      item.querySelector('b').textContent = 'در انتظار';
    });
    startedAt = Date.now();
    startTimer();
    logLine('درخواست نصب ثبت شد.');

    try {
      const response = await fetch('/api/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        credentials: 'same-origin',
        cache: 'no-store',
        body: JSON.stringify(jsonPayload(true))
      });
      const result = await response.json();
      if (!response.ok || !result.ok || !result.jobId) {
        showFailure({ message: result.error || 'ساخت کار نصب ممکن نشد.' }, true, '');
        setBusy(false);
        return;
      }
      activeJobId = result.jobId;
      sessionStorage.setItem('ytsb-install-job', activeJobId);
      sessionStorage.setItem('ytsb-install-started', String(startedAt));
      checked = false;
      updateButtons();
      logLine('کار نصب در سرویس پایدار ثبت شد: ' + activeJobId);
      pollJob(activeJobId);
    } catch {
      showFailure({ message: 'درخواست نصب ارسال شد اما پاسخ سرور دریافت نشد. وضعیت Jobs را بررسی کن.' }, false, '');
      setBusy(false);
    }
  }

  async function retryInstall() {
    if (!lastError || !lastError.canRetry || busy) return;
    resetCheck();
    const okay = await checkConnections();
    if (okay && consent.checked) await launchInstall();
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {}
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const okay = document.execCommand('copy');
    area.remove();
    return okay;
  }

  function makeReport() {
    return {
      app: 'Yotube Send Bot Installer',
      jobId: activeJobId || (lastError && lastError.jobId) || null,
      accountId: accountSelect.value || null,
      createdAt: startedAt ? new Date(startedAt).toISOString() : null,
      status: lastError ? 'failed' : installResult ? 'completed' : 'in_progress',
      error: lastError,
      log: logs
    };
  }

  async function newInstall() {
    clearBotSecrets();
    consent.checked = false;
    resetCheck();
    installResult = null;
    lastError = null;
    progressCard.classList.add('hidden');
    progressFill.style.width = '0%';
    startedAt = 0;
    if (elapsedTimer) stopTimer();
    accountSelect.focus();
    await loadHealth();
  }

  async function shareInstall() {
    if (!installResult) return;
    const summary = [
      'Yotube Send Bot',
      'Worker: ' + installResult.workerUrl,
      'Webhook: ' + installResult.webhookUrl,
      'نسخه: ' + installResult.botVersion
    ].join('\n');
    if (navigator.share) {
      try { await navigator.share({ title: 'Yotube Send Bot نصب شد', text: summary, url: installResult.workerUrl }); return; }
      catch {}
    }
    await copyText(summary);
  }

  checkButton.addEventListener('click', checkConnections);
  logoutButton.addEventListener('click', logout);
  form.addEventListener('submit', (event) => { event.preventDefault(); launchInstall(); });
  retryButton.addEventListener('click', retryInstall);
  $('copy-log-button').addEventListener('click', () => copyText(logs.join('\n')));
  $('copy-error-button').addEventListener('click', () => copyText(JSON.stringify(lastError || {}, null, 2)));
  $('copy-report-button').addEventListener('click', () => copyText(JSON.stringify(makeReport(), null, 2)));
  $('copy-worker-button').addEventListener('click', () => installResult && copyText(installResult.workerUrl));
  $('copy-summary-button').addEventListener('click', () => installResult && copyText(JSON.stringify(installResult, null, 2)));
  $('share-button').addEventListener('click', shareInstall);
  $('new-install-button').addEventListener('click', newInstall);
  accountSelect.addEventListener('change', updateAccountId);
  consent.addEventListener('change', updateButtons);
  baleToken.addEventListener('input', resetCheck);
  adminPass.addEventListener('input', resetCheck);

  const params = new URLSearchParams(location.search);
  if (params.has('oauth_error')) {
    showAuthState(params.get('oauth_error') || 'ورود Cloudflare کامل نشد.', true);
    history.replaceState({}, document.title, location.pathname);
  }

  async function boot() {
    await loadHealth();
    await loadSession();
  }
  boot();
  window.addEventListener('pagehide', () => {
    // The durable job continues on the server. Only sensitive form fields are cleared.
    clearBotSecrets();
  });
})();
