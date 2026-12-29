(() => {
  const form = document.getElementById('installer-form');
  const checkButton = document.getElementById('check-button');
  const installButton = document.getElementById('install-button');
  const checkResult = document.getElementById('check-result');
  const consent = document.getElementById('consent');
  const progressCard = document.getElementById('progress-card');
  const progressList = document.getElementById('progress-list');
  const progressState = document.getElementById('progress-state');
  const finalResult = document.getElementById('final-result');
  const fields = {
    accountId: document.getElementById('account-id'),
    cloudflareToken: document.getElementById('cloudflare-token'),
    baleToken: document.getElementById('bale-token'),
    adminPass: document.getElementById('admin-pass')
  };
  let checked = false;
  let busy = false;

  function payload() {
    return {
      accountId: fields.accountId.value,
      cloudflareToken: fields.cloudflareToken.value,
      baleToken: fields.baleToken.value,
      adminPass: fields.adminPass.value
    };
  }
  function checkPayload() {
    return {
      accountId: fields.accountId.value,
      cloudflareToken: fields.cloudflareToken.value,
      baleToken: fields.baleToken.value
    };
  }
  function showNotice(message, kind) {
    checkResult.textContent = message;
    checkResult.className = 'notice ' + kind;
  }
  function clearSecrets() {
    fields.cloudflareToken.value = '';
    fields.baleToken.value = '';
    fields.adminPass.value = '';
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

  async function checkConnections() {
    if (busy || !form.reportValidity()) return false;
    resetCheck();
    setBusy(true);
    checkButton.querySelector('span').textContent = 'در حال بررسی…';
    try {
      const response = await fetch('/api/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify(checkPayload())
      });
      const result = await response.json();
      if (!response.ok || !result.ok) {
        showNotice(result.error || 'بررسی اتصال‌ها موفق نبود.', 'error');
        return false;
      }
      checked = !result.checks.webhookConfigured;
      const botName = result.checks.baleBot.username
        ? result.checks.baleBot.name + ' (@' + result.checks.baleBot.username + ')'
        : result.checks.baleBot.name;
      let message = 'اتصال Cloudflare فعال است. ربات بله شناسایی شد: ' + botName + '.';
      if (result.tokenExpiresOn) message += '\nانقضای توکن Cloudflare: ' + result.tokenExpiresOn;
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
    clearSecrets();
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
    if (busy || !checked || !consent.checked || !form.reportValidity()) return;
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
        cache: 'no-store',
        body: JSON.stringify(payload())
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
  form.addEventListener('submit', startInstall);
  consent.addEventListener('change', () => { installButton.disabled = busy || !checked || !consent.checked; });
  Object.values(fields).forEach((field) => field.addEventListener('input', resetCheck));
  window.addEventListener('pagehide', clearSecrets);
})();
