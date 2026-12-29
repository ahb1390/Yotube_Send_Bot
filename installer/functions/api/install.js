import {
  assertSameOrigin,
  jsonResponse,
  readInstallerInput,
  InstallerError
} from '../_lib.js';
import { OAuthError } from '../_oauth.js';
import {
  listAuthorizedAccounts,
  readCloudflareSession
} from '../_oauth.js';

export async function onRequestPost({ request, env }) {
  let input;
  let session;
  try {
    assertSameOrigin(request);
    if (!env.INSTALL_JOBS) {
      return jsonResponse({
        ok: false,
        error: 'سرویس پردازش پایدار نصب هنوز متصل نشده است. Worker پردازشگر و Binding آن را طبق راهنمای نصب‌کننده تنظیم کنید.'
      }, 503);
    }

    session = await readCloudflareSession(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'نشست Cloudflare منقضی شده است؛ دوباره وارد شوید.' }, 401);
    }

    input = await readInstallerInput(request);
    const accounts = await listAuthorizedAccounts(session.accessToken);
    if (!accounts.some((account) => account.id === input.accountId)) {
      throw new InstallerError('حساب انتخاب‌شده در مجوز Cloudflare این نشست نیست. دوباره وارد شوید.', 403, 'ACCOUNT_NOT_AUTHORIZED');
    }
  } catch (error) {
    const known = error instanceof InstallerError || error instanceof OAuthError;
    return jsonResponse({
      ok: false,
      error: known ? error.message : 'درخواست نصب معتبر نیست.'
    }, known ? error.status : 500);
  }

  const jobId = crypto.randomUUID().replace(/-/g, '');
  const stub = env.INSTALL_JOBS.get(env.INSTALL_JOBS.idFromName(jobId));
  let response;
  try {
    response = await stub.fetch('https://install-job/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accountId: input.accountId,
        baleToken: input.baleToken,
        adminPass: input.adminPass,
        cloudflareAccessToken: session.accessToken
      })
    });
  } catch {
    return jsonResponse({ ok: false, error: 'اتصال به سرویس پردازش نصب برقرار نشد. تنظیمات Durable Object را بررسی کنید.' }, 502);
  }

  let payload;
  try { payload = await response.json(); }
  catch { return jsonResponse({ ok: false, error: 'پاسخ سرویس پردازش قابل خواندن نبود.' }, 502); }

  if (!response.ok || !payload.ok) {
    return jsonResponse({
      ok: false,
      error: payload.error || 'ساخت کار نصب ناموفق بود.'
    }, response.status >= 400 && response.status < 500 ? response.status : 502);
  }

  return jsonResponse({ ok: true, jobId, status: payload.status || 'queued' }, 202);
}
