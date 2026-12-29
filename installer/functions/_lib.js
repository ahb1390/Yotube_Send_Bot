const CF_API = 'https://api.cloudflare.com/client/v4';
const WORKER_COMMIT = '15657b68b53ca46dee875da952ac132dfe5936d4';
const WORKER_BLOB_SHA = '7c291c39ddc3a3f7c168f0e0e0d4226f09571bcd';
const WORKER_SOURCE_URL = 'https://raw.githubusercontent.com/ahb1390/Yotube_Send_Bot/' + WORKER_COMMIT + '/worker.js';
const BOT_VERSION = '4.0.0';
const COMPATIBILITY_DATE = '2026-12-29';
const CRON = '*/5 * * * *';

export class InstallerError extends Error {
  constructor(message, status = 400, code = 'INSTALLER_ERROR', publicData = null) {
    super(message);
    this.name = 'InstallerError';
    this.status = status;
    this.code = code;
    this.publicData = publicData;
  }
}

export function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, private',
      'Pragma': 'no-cache',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}

export function assertSameOrigin(request) {
  const origin = request.headers.get('Origin');
  let ownOrigin;
  try { ownOrigin = new URL(request.url).origin; }
  catch { throw new InstallerError('نشانی درخواست معتبر نیست.', 400); }

  if (!origin || origin !== ownOrigin) {
    throw new InstallerError('درخواست فقط از صفحه اصلی نصب‌کننده پذیرفته می‌شود.', 403, 'BAD_ORIGIN');
  }
  if (request.method !== 'POST') {
    throw new InstallerError('روش درخواست پشتیبانی نمی‌شود.', 405, 'METHOD_NOT_ALLOWED');
  }
}

export async function readInstallerInput(request, { requireAdminPass = true } = {}) {
  if (!(request.headers.get('Content-Type') || '').toLowerCase().includes('application/json')) {
    throw new InstallerError('فرمت درخواست معتبر نیست.', 415);
  }
  const size = Number(request.headers.get('Content-Length') || 0);
  if (size > 12000) throw new InstallerError('حجم اطلاعات ارسالی بیش از حد مجاز است.', 413);

  let raw;
  try { raw = await request.json(); }
  catch { throw new InstallerError('اطلاعات فرم قابل خواندن نیست.', 400); }
  return validateInstallerInput(raw, requireAdminPass);
}

export function validateInstallerInput(raw, requireAdminPass = true) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new InstallerError('اطلاعات فرم معتبر نیست.', 400);
  }
  const accountId = String(raw.accountId || '').trim();
  const cloudflareToken = String(raw.cloudflareToken || '').trim();
  const baleToken = String(raw.baleToken || '').trim();
  const adminPass = String(raw.adminPass || '');

  if (!/^[a-f0-9]{32}$/i.test(accountId)) {
    throw new InstallerError('Account ID باید یک شناسه ۳۲ رقمی هگزادسیمال باشد.', 400, 'INVALID_ACCOUNT_ID');
  }
  if (cloudflareToken.length < 20 || cloudflareToken.length > 512 || /\s/.test(cloudflareToken)) {
    throw new InstallerError('Cloudflare API Token خالی یا نامعتبر است.', 400, 'INVALID_CF_TOKEN');
  }
  if (!/^[A-Za-z0-9:_-]{8,512}$/.test(baleToken)) {
    throw new InstallerError('توکن بله خالی یا دارای نویسه نامعتبر است.', 400, 'INVALID_BALE_TOKEN');
  }
  if (requireAdminPass && (adminPass.length < 10 || adminPass.length > 128 || /[\u0000-\u001f\u007f]/.test(adminPass))) {
    throw new InstallerError('رمز مدیر باید بین ۱۰ تا ۱۲۸ نویسه و بدون نویسه کنترلی باشد.', 400, 'INVALID_ADMIN_PASS');
  }
  return { accountId, cloudflareToken, baleToken, adminPass };
}

function cloudflareErrorMessage(status, errors) {
  if (status === 401) return 'Cloudflare توکن را نپذیرفت؛ فعال‌بودن و درست‌بودن API Token را بررسی کنید.';
  if (status === 403) return 'توکن Cloudflare مجوز کافی ندارد. این دو دسترسی را روی Account فعال کنید: Workers Scripts Write و Workers KV Storage Write.';
  if (status === 404) return 'منبع موردنظر در Cloudflare پیدا نشد؛ Account ID و تنظیمات حساب را بررسی کنید.';
  if (status === 429) return 'Cloudflare موقتاً تعداد درخواست‌ها را محدود کرده است؛ کمی بعد دوباره تلاش کنید.';
  if (status >= 500) return 'سرویس Cloudflare موقتاً پاسخ‌گو نیست؛ بعداً دوباره تلاش کنید.';
  const codes = Array.isArray(errors) ? errors.map((item) => item && item.code).filter(Boolean) : [];
  if (codes.includes(10000)) return 'Cloudflare توکن را نپذیرفت؛ توکن یا تاریخ انقضای آن را بررسی کنید.';
  return 'Cloudflare درخواست را نپذیرفت. Account ID، دسترسی‌ها و وضعیت حساب را بررسی کنید.';
}

export async function cloudflareRequest(token, path, options = {}) {
  const headers = new Headers(options.headers || {});
  headers.set('Authorization', 'Bearer ' + token);
  headers.set('Accept', 'application/json');

  let body = options.body;
  if (options.jsonBody !== undefined) {
    headers.set('Content-Type', 'application/json');
    body = JSON.stringify(options.jsonBody);
  }

  let response;
  try {
    response = await fetch(CF_API + path, { method: options.method || 'GET', headers, body });
  } catch {
    throw new InstallerError('ارتباط با API کلودفلر برقرار نشد.', 502, 'CLOUDFLARE_NETWORK');
  }

  let payload;
  try { payload = await response.json(); }
  catch { throw new InstallerError('پاسخ API کلودفلر قابل خواندن نبود.', 502, 'CLOUDFLARE_RESPONSE'); }

  if (!response.ok || payload.success !== true) {
    const firstError = Array.isArray(payload.errors) ? payload.errors[0] : null;
    throw new InstallerError(
      cloudflareErrorMessage(response.status, payload.errors),
      response.status >= 400 && response.status < 500 ? 400 : 502,
      'CLOUDFLARE_API_' + response.status,
      { cloudflareStatus: response.status, cloudflareCode: firstError && firstError.code }
    );
  }
  return payload.result;
}

async function verifyCloudflareToken(token, accountId) {
  try {
    const result = await cloudflareRequest(token, '/user/tokens/verify');
    if (!result || result.status !== 'active') {
      throw new InstallerError('Cloudflare API Token فعال نیست یا منقضی شده است.', 400, 'CF_TOKEN_INACTIVE');
    }
    return result;
  } catch (userTokenError) {
    try {
      const result = await cloudflareRequest(token, '/accounts/' + accountId + '/tokens/verify');
      if (!result || result.status !== 'active') throw new Error('inactive');
      return result;
    } catch {
      if (userTokenError instanceof InstallerError && userTokenError.code === 'CF_TOKEN_INACTIVE') throw userTokenError;
      throw new InstallerError('Cloudflare API Token معتبر یا فعال نیست. توکن کوتاه‌مدت را دوباره بررسی کنید.', 400, 'CF_TOKEN_INVALID');
    }
  }
}

export async function getWorkersSubdomain(token, accountId) {
  try {
    const result = await cloudflareRequest(token, '/accounts/' + accountId + '/workers/subdomain');
    return result && result.subdomain ? result.subdomain : null;
  } catch (error) {
    if (error && error.publicData &&
        (error.publicData.cloudflareStatus === 404 || error.publicData.cloudflareCode === 7003)) return null;
    throw error;
  }
}

async function ensureWorkersSubdomain(token, accountId) {
  let subdomain = await getWorkersSubdomain(token, accountId);
  if (subdomain) return subdomain;

  const requested = 'ytsb-' + randomSuffix();
  try {
    await cloudflareRequest(token, '/accounts/' + accountId + '/workers/subdomain', {
      method: 'PUT',
      jsonBody: { subdomain: requested }
    });
  } catch {
    throw new InstallerError(
      'برای این Account هنوز workers.dev فعال نیست و ساخت خودکار آن موفق نشد. یک‌بار در داشبورد Cloudflare از بخش Workers & Pages زیردامنه workers.dev را فعال کنید و دوباره نصب را اجرا کنید.',
      400,
      'WORKERS_SUBDOMAIN_SETUP'
    );
  }
  subdomain = await getWorkersSubdomain(token, accountId);
  if (!subdomain) throw new InstallerError('زیردامنه workers.dev ساخته شد اما قابل تأیید نیست.', 502, 'WORKERS_SUBDOMAIN_VERIFY');
  return subdomain;
}

function randomSuffix() {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
}

async function baleRequest(token, method, body = undefined) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  let response;
  try {
    response = await fetch('https://tapi.bale.ai/bot' + token + '/' + method, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal
    });
  } catch {
    throw new InstallerError('ارتباط با Bot API بله برقرار نشد؛ اتصال اینترنت یا وضعیت سرویس را بررسی کنید.', 502, 'BALE_NETWORK');
  } finally { clearTimeout(timeout); }

  let payload;
  try { payload = await response.json(); }
  catch { throw new InstallerError('پاسخ Bot API بله قابل خواندن نبود.', 502, 'BALE_RESPONSE'); }

  if (!response.ok || payload.ok !== true) {
    if (method === 'getMe') throw new InstallerError('توکن بله معتبر نیست یا Bot API آن را نپذیرفته است.', 400, 'BALE_TOKEN_INVALID');
    throw new InstallerError('بله درخواست را نپذیرفت. وضعیت ربات و تنظیمات وبهوک را بررسی کنید.', 502, 'BALE_API_ERROR');
  }
  return payload.result || {};
}

export async function inspectCredentials(input) {
  const tokenInfo = await verifyCloudflareToken(input.cloudflareToken, input.accountId);
  const workersSubdomain = await getWorkersSubdomain(input.cloudflareToken, input.accountId);
  const botInfo = await baleRequest(input.baleToken, 'getMe');
  const webhookInfo = await baleRequest(input.baleToken, 'getWebhookInfo');
  return {
    tokenExpiresOn: tokenInfo.expires_on || null,
    workersSubdomain,
    bot: {
      name: botInfo.first_name || botInfo.username || 'ربات بله',
      username: botInfo.username || null
    },
    webhookConfigured: Boolean(webhookInfo.url)
  };
}

async function downloadPinnedWorkerSource() {
  let response;
  try { response = await fetch(WORKER_SOURCE_URL, { headers: { 'Accept': 'text/plain' } }); }
  catch { throw new InstallerError('دریافت نسخه ثابت worker.js از GitHub ممکن نشد.', 502, 'WORKER_SOURCE_NETWORK'); }

  if (!response.ok) throw new InstallerError('نسخه ثابت worker.js از GitHub در دسترس نیست.', 502, 'WORKER_SOURCE_HTTP');
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength < 1000 || bytes.byteLength > 1024 * 1024) {
    throw new InstallerError('اندازه فایل worker.js با نسخه مورد انتظار سازگار نیست.', 502, 'WORKER_SOURCE_SIZE');
  }

  const prefix = new TextEncoder().encode('blob ' + bytes.byteLength + String.fromCharCode(0));
  const content = new Uint8Array(prefix.length + bytes.length);
  content.set(prefix, 0);
  content.set(bytes, prefix.length);
  const digest = await crypto.subtle.digest('SHA-1', content);
  const actualHash = Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('');
  if (actualHash !== WORKER_BLOB_SHA) {
    throw new InstallerError('SHA فایل worker.js با نسخه تأییدشده برابر نیست؛ نصب برای جلوگیری از انتشار کد متفاوت متوقف شد.', 502, 'WORKER_SOURCE_HASH');
  }

  const source = new TextDecoder().decode(bytes);
  if (!source.includes('export default') || !source.includes('YOUTUBE_BALE_DB')) {
    throw new InstallerError('ساختار فایل Worker با نسخه مورد انتظار سازگار نیست.', 502, 'WORKER_SOURCE_CONTENT');
  }
  return source;
}

async function waitForWorker(url) {
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      const response = await fetch(url, { method: 'GET', headers: { 'Cache-Control': 'no-cache' } });
      if (response.ok && (await response.text()).includes('Bot is running')) return true;
    } catch { /* The new workers.dev route may still be propagating. */ }
    await new Promise((resolve) => setTimeout(resolve, 750));
  }
  return false;
}

async function bestEffortCleanup(token, accountId, scriptName, uploadAttempted, namespaceId) {
  if (uploadAttempted && scriptName) {
    try { await cloudflareRequest(token, '/accounts/' + accountId + '/workers/scripts/' + scriptName, { method: 'DELETE' }); }
    catch { /* Best effort only. */ }
  }
  if (namespaceId) {
    try { await cloudflareRequest(token, '/accounts/' + accountId + '/storage/kv/namespaces/' + namespaceId, { method: 'DELETE' }); }
    catch { /* Best effort only. */ }
  }
}

export async function runInstallation(input, emit) {
  const accountPath = '/accounts/' + input.accountId;
  const suffix = randomSuffix();
  const scriptName = 'youtube-bale-bot-' + suffix;
  const namespaceTitle = 'YOUTUBE_BALE_DB_' + suffix.toUpperCase();
  let namespaceId = null;
  let uploadAttempted = false;
  let webhookAttempted = false;
  let workerUrl = null;

  try {
    emit('در حال بررسی توکن Cloudflare و ربات بله…');
    const inspected = await inspectCredentials(input);
    if (inspected.webhookConfigured) {
      throw new InstallerError(
        'این بازوی بله از قبل Webhook فعال دارد. برای جلوگیری از قطع سرویس قبلی، نصب‌کننده آن را جایگزین نمی‌کند. از یک بازوی تازه استفاده کنید یا وبهوک قبلی را خودتان حذف کنید.',
        409,
        'BALE_WEBHOOK_EXISTS'
      );
    }

    emit('در حال آماده‌سازی زیردامنه workers.dev…');
    const workersSubdomain = inspected.workersSubdomain ||
      await ensureWorkersSubdomain(input.cloudflareToken, input.accountId);

    emit('در حال دریافت و کنترل یکپارچگی نسخه ربات…');
    const workerSource = await downloadPinnedWorkerSource();

    emit('در حال ساخت فضای ذخیره‌سازی KV…');
    const namespace = await cloudflareRequest(input.cloudflareToken, accountPath + '/storage/kv/namespaces', {
      method: 'POST',
      jsonBody: { title: namespaceTitle }
    });
    namespaceId = namespace && namespace.id;
    if (!namespaceId) throw new InstallerError('Cloudflare فضای KV را ساخت اما شناسه آن را برنگرداند.', 502, 'KV_CREATE_NO_ID');

    emit('در حال انتشار Worker و ثبت Bindingها و Secretها…');
    const form = new FormData();
    const metadata = {
      main_module: 'worker.mjs',
      compatibility_date: COMPATIBILITY_DATE,
      bindings: [
        { type: 'kv_namespace', name: 'YOUTUBE_BALE_DB', namespace_id: namespaceId },
        { type: 'secret_text', name: 'BALE_TOKEN', text: input.baleToken },
        { type: 'secret_text', name: 'ADMIN_PASS', text: input.adminPass }
      ],
      workers_dev: true
    };
    form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }), 'metadata.json');
    form.append('worker.mjs', new Blob([workerSource], { type: 'application/javascript+module' }), 'worker.mjs');
    uploadAttempted = true;
    await cloudflareRequest(input.cloudflareToken, accountPath + '/workers/scripts/' + scriptName, {
      method: 'PUT',
      body: form
    });

    emit('در حال فعال‌کردن نشانی عمومی Worker…');
    await cloudflareRequest(input.cloudflareToken, accountPath + '/workers/scripts/' + scriptName + '/subdomain', {
      method: 'POST',
      jsonBody: { enabled: true, previews_enabled: false }
    });

    emit('در حال تنظیم Cron پنج‌دقیقه‌ای…');
    await cloudflareRequest(input.cloudflareToken, accountPath + '/workers/scripts/' + scriptName + '/schedules', {
      method: 'PUT',
      jsonBody: [{ cron: CRON }]
    });

    workerUrl = 'https://' + scriptName + '.' + workersSubdomain + '.workers.dev';
    emit('در حال آزمایش Worker منتشرشده…');
    if (!await waitForWorker(workerUrl + '/')) {
      throw new InstallerError(
        'Worker منتشر شد اما آزمایش پاسخ آن موفق نبود. ممکن است انتشار هنوز در حال تکمیل باشد؛ آدرس را در داشبورد بررسی کنید.',
        502,
        'WORKER_HEALTH_FAILED',
        { workerUrl, scriptName, namespaceTitle }
      );
    }

    emit('در حال ثبت Webhook بله…');
    webhookAttempted = true;
    await baleRequest(input.baleToken, 'setWebhook', { url: workerUrl + '/webhook' });

    emit('در حال تأیید Webhook ثبت‌شده…');
    const finalWebhook = await baleRequest(input.baleToken, 'getWebhookInfo');
    if (finalWebhook.url !== workerUrl + '/webhook') {
      throw new InstallerError(
        'Webhook درخواست شد اما نشانی نهایی با Worker برابر نیست. Worker ساخته شده و باید وضعیت Webhook را در بله بررسی کنید.',
        502,
        'WEBHOOK_VERIFY_FAILED',
        { workerUrl, scriptName, namespaceTitle }
      );
    }

    return {
      workerUrl,
      webhookUrl: workerUrl + '/webhook',
      scriptName,
      namespaceTitle,
      namespaceId,
      cron: CRON,
      botName: inspected.bot.name,
      botUsername: inspected.bot.username,
      botVersion: BOT_VERSION,
      workerCommit: WORKER_COMMIT,
      tokenExpiresOn: inspected.tokenExpiresOn
    };
  } catch (error) {
    if (!webhookAttempted) {
      await bestEffortCleanup(input.cloudflareToken, input.accountId, scriptName, uploadAttempted, namespaceId);
    }
    if (error instanceof InstallerError) throw error;
    throw new InstallerError(
      webhookAttempted
        ? 'پس از تلاش برای ثبت Webhook خطای پیش‌بینی‌نشده رخ داد. Worker ساخته شده؛ وضعیت Webhook را بررسی کنید.'
        : 'نصب با خطای غیرمنتظره متوقف شد. نصب‌کننده برای پاک‌سازی منابع ایجادشده تلاش کرد.',
      502,
      'UNEXPECTED_INSTALL_ERROR',
      webhookAttempted && workerUrl ? { workerUrl, scriptName, namespaceTitle } : null
    );
  }
}
