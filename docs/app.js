(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const form = $('installer-form');
  const cfToken = $('cloudflare-token');
  const accountId = $('account-id');
  const baleToken = $('bale-token');
  const adminPass = $('admin-pass');
  const installButton = $('install-button');
  const formMessage = $('form-message');
  const progressCard = $('progress-card');
  const resultCard = $('result-card');
  const accountChoiceWrap = $('account-choice-wrap');
  const accountChoice = $('account-choice');

  let busy = false;
  let serviceReady = false;
  let lastResult = null;

  function apiBase() {
    return String(window.YTSB_INSTALLER_API || '').trim().replace(/\/+$/, '');
  }

  function showMessage(message, type) {
    formMessage.textContent = message;
    formMessage.className = 'message ' + (type || 'info');
    formMessage.classList.remove('hidden');
  }

  function clearCloudflareToken() {
    cfToken.value = '';
  }

  function setBusy(value) {
    busy = value;
    installButton.disabled = value || !serviceReady;
    $('install-spinner').classList.toggle('hidden', !value);
    $('install-label').textContent = value ? 'در حال نصب…' : 'شروع نصب خودکار';
    document.querySelectorAll('#installer-form input').forEach((input) => { input.disabled = value; });
    $('create-token-button').classList.toggle('disabled-link', value);
  }

  function checkReady() {
    const dot = $('service-dot');
    if (!apiBase()) {
      serviceReady = false;
      dot.className = 'service-dot warning';
      $('service-status-text').textContent = 'نشانی سرویس پردازش تنظیم نشده است';
      installButton.disabled = true;
      showMessage('مدیر سایت باید نشانی Worker پردازشگر را در فایل docs/config.js وارد کند.', 'warning');
      return;
    }

    fetch(apiBase() + '/health', { method: 'GET', cache: 'no-store', mode: 'cors' })
      .then((response) => response.json())
      .then((data) => {
        serviceReady = Boolean(data && data.ok);
        dot.className = serviceReady ? 'service-dot online' : 'service-dot warning';
        $('service-status-text').textContent = serviceReady ? 'سرویس نصب آماده است' : 'سرویس پردازش پاسخ معتبر نداد';
        installButton.disabled = !serviceReady;
      })
      .catch(() => {
        serviceReady = false;
        dot.className = 'service-dot warning';
        $('service-status-text').textContent = 'ارتباط با سرویس پردازش برقرار نشد';
        installButton.disabled = true;
      });
  }

  function showMultipleAccounts(accounts) {
    accountChoice.replaceChildren();
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'یک حساب را انتخاب کن…';
    placeholder.disabled = true;
    placeholder.selected = true;
    accountChoice.appendChild(placeholder);
    for (const account of accounts || []) {
      const option = document.createElement('option');
      option.value = account.id;
      option.textContent = account.name + ' — ' + account.id;
      accountChoice.appendChild(option);
    }
    accountChoiceWrap.classList.remove('hidden');
    accountId.value = '';
    showMessage('چند حساب Cloudflare پیدا شد. یکی را از فهرست انتخاب کن یا شناسه آن را در کادر Account ID بگذار و دوباره نصب را بزن.', 'warning');
  }

  function showProgress() {
    formMessage.classList.add('hidden');
    resultCard.classList.add('hidden');
    progressCard.classList.remove('hidden');
    $('progress-title').textContent = 'در حال نصب ربات…';
    $('progress-detail').textContent = 'اعتبارسنجی توکن، ساخت KV و Worker، تنظیم Cron و ثبت Webhook.';
  }

  function diagnosticSummary(data) {
    const entries = [];
    const items = data.diagnostic ? [data.diagnostic] : (Array.isArray(data.diagnostics) ? data.diagnostics : []);
    for (const item of items) {
      if (!item) continue;
      if (item.stage) entries.push('مرحله: ' + item.stage);
      if (item.endpoint) entries.push('درخواست: ' + item.endpoint);
      if (item.httpStatus) entries.push('HTTP: ' + item.httpStatus);
      if (item.cloudflareCode) entries.push('کد Cloudflare: ' + item.cloudflareCode);
      if (item.cloudflareMessage) entries.push('پیام Cloudflare: ' + item.cloudflareMessage);
    }
    return entries.join(' · ');
  }

  function showFailure(data) {
    progressCard.classList.add('hidden');
    resultCard.classList.remove('hidden');
    resultCard.classList.add('failed');
    $('result-icon').textContent = '!';
    $('result-title').textContent = 'نصب کامل نشد';
    $('result-message').textContent = data.error || 'خطای نامشخصی رخ داد.';
    $('result-worker-row').classList.toggle('hidden', !data.workerUrl);
    if (data.workerUrl) {
      $('worker-url').href = data.workerUrl;
      $('worker-url').textContent = data.workerUrl;
    }
    const meta = [];
    if (data.errorCode) meta.push('کد خطا: ' + data.errorCode);
    const diagnostic = diagnosticSummary(data);
    if (diagnostic) meta.push(diagnostic);
    if (data.health) {
      meta.push('تست سلامت: ' + (data.health.attempts || 0) + ' تلاش در ' + Math.round((data.health.elapsedMs || 0) / 1000) + ' ثانیه');
      if (data.health.httpStatus) meta.push('HTTP: ' + data.health.httpStatus);
      if (data.health.responseBody) meta.push('پاسخ: ' + data.health.responseBody);
      if (data.health.networkError) meta.push('خطای شبکه: ' + data.health.networkError);
    }
    $('result-meta').textContent = meta.join(' · ');
    $('owner-hint').classList.add('hidden');
  }

  function showSuccess(data) {
    lastResult = data;
    progressCard.classList.add('hidden');
    resultCard.classList.remove('hidden', 'failed');
    $('result-icon').textContent = '✓';
    $('result-title').textContent = 'ربات با موفقیت نصب شد';
    $('result-message').textContent = data.previousWebhookReplaced
      ? 'Worker منتشر شد، فضای KV و Secretها تنظیم شدند، Cron فعال شد و Webhook قبلی بله با نشانی جدید جایگزین و تأیید شد.'
      : 'Worker منتشر شد، فضای KV و Secretها تنظیم شدند، Cron فعال شد و Webhook بله تأیید شد.';
    $('result-worker-row').classList.remove('hidden');
    $('worker-url').href = data.workerUrl;
    $('worker-url').textContent = data.workerUrl;
    const bot = data.botUsername ? 'ربات: @' + data.botUsername : data.botName;
    $('result-meta').textContent =
      'حساب: ' + data.accountName +
      ' · ' + bot +
      ' · Worker: ' + data.workerName +
      ' · KV: ' + data.namespaceTitle +
      ' · Cron: ' + data.cron;
    $('owner-hint').classList.remove('hidden');
    $('owner-hint').textContent = 'برای ثبت Owner، گفت‌وگوی خصوصی ' +
      (data.botUsername ? '@' + data.botUsername : 'ربات بله') +
      ' را باز کن و همان رمز مدیر اصلی را به‌صورت یک پیام مستقل بفرست.';
    clearCloudflareToken();
    baleToken.value = '';
    accountChoiceWrap.classList.add('hidden');
  }

  async function submitInstall(event) {
    event.preventDefault();
    if (busy || !serviceReady) return;
    if (!form.reportValidity()) return;

    const token = cfToken.value.trim();
    const account = accountId.value.trim();
    const bale = baleToken.value.trim();
    const password = adminPass.value;

    if (!token) return showMessage('توکن Cloudflare را وارد کن.', 'error');
    if (account && !/^[a-f0-9]{32}$/i.test(account)) return showMessage('Account ID باید ۳۲ نویسه هگزادسیمال باشد.', 'error');
    if (!bale) return showMessage('توکن ربات بله را وارد کن.', 'error');
    if (password.length < 10) return showMessage('رمز مدیر باید حداقل ۱۰ نویسه باشد.', 'error');

    accountChoiceWrap.classList.add('hidden');
    showProgress();
    setBusy(true);
    let keepTokenForAccountChoice = false;

    try {
      const response = await fetch(apiBase() + '/install', {
        method: 'POST',
        mode: 'cors',
        cache: 'no-store',
        headers: {
          'Authorization': 'Bearer ' + token,
          'Content-Type': 'application/json',
          'Accept': 'application/json'
        },
        body: JSON.stringify({
          accountId: account,
          baleToken: bale,
          adminPass: password
        })
      });

      let data;
      try { data = await response.json(); }
      catch { throw new Error('پاسخ سرویس پردازش قابل خواندن نبود.'); }

      if (response.status === 409 && Array.isArray(data.accounts) && data.accounts.length) {
        keepTokenForAccountChoice = true;
        progressCard.classList.add('hidden');
        showMultipleAccounts(data.accounts);
        return;
      }
      if (response.status === 409 && data.errorCode === 'ACCOUNT_ID_REQUIRED') {
        keepTokenForAccountChoice = true;
        progressCard.classList.add('hidden');
        const diagnostic = diagnosticSummary(data);
        showMessage(
          (data.error || 'حساب به‌صورت خودکار تشخیص داده نشد. Account ID را وارد کن.') +
          (diagnostic ? '\\nجزئیات: ' + diagnostic : ''),
          'warning'
        );
        accountId.focus();
        return;
      }
      if (!response.ok || !data.ok) {
        if (data.workerUrl) data.workerUrl = String(data.workerUrl);
        showFailure(data);
        return;
      }
      showSuccess(data);
    } catch (error) {
      showFailure({ error: error && error.message ? error.message : 'ارتباط با سرویس پردازش قطع شد.' });
    } finally {
      setBusy(false);
      // Preserve the token only when the user must select one of several accounts.
      if (!keepTokenForAccountChoice) clearCloudflareToken();
    }
  }

  async function copyWorkerUrl() {
    if (!lastResult || !lastResult.workerUrl) return;
    try {
      await navigator.clipboard.writeText(lastResult.workerUrl);
      $('copy-worker').textContent = 'کپی شد';
    } catch {
      $('copy-worker').textContent = 'کپی نشد';
    }
    setTimeout(() => { $('copy-worker').textContent = 'کپی'; }, 1800);
  }

  function resetForm() {
    lastResult = null;
    cfToken.value = '';
    accountId.value = '';
    baleToken.value = '';
    adminPass.value = '';
    accountChoiceWrap.classList.add('hidden');
    resultCard.classList.add('hidden');
    progressCard.classList.add('hidden');
    formMessage.classList.add('hidden');
    $('owner-hint').classList.remove('hidden');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  $('show-token').addEventListener('click', () => {
    const visible = cfToken.type === 'text';
    cfToken.type = visible ? 'password' : 'text';
    $('show-token').textContent = visible ? 'نمایش' : 'پنهان';
  });
  form.addEventListener('submit', submitInstall);
  $('copy-worker').addEventListener('click', copyWorkerUrl);
  $('reset-form').addEventListener('click', resetForm);
  accountChoice.addEventListener('change', () => { accountId.value = accountChoice.value; });

  checkReady();
})();
