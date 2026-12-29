import {
  assertSameOrigin,
  inspectCredentials,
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
  try {
    assertSameOrigin(request);
    const session = await readCloudflareSession(request, env);
    if (!session) {
      return jsonResponse({ ok: false, error: 'برای ادامه ابتدا با Cloudflare وارد شوید.' }, 401);
    }

    const input = await readInstallerInput(request, { requireAdminPass: false });
    const accounts = await listAuthorizedAccounts(session.accessToken);
    if (!accounts.some((account) => account.id === input.accountId)) {
      throw new InstallerError('حساب انتخاب‌شده در مجوز Cloudflare این نشست نیست. دوباره وارد شوید و حساب را انتخاب کنید.', 403, 'ACCOUNT_NOT_AUTHORIZED');
    }

    const result = await inspectCredentials({
      ...input,
      cloudflareAccessToken: session.accessToken
    });
    const warnings = [];
    if (!result.workersSubdomain) {
      warnings.push('برای این حساب هنوز workers.dev فعال نیست؛ نصب‌کننده تلاش می‌کند آن را ایجاد کند.');
    }
    if (result.webhookConfigured) {
      warnings.push('این بازوی بله Webhook فعالی دارد. برای جلوگیری از قطع سرویس قبلی، نصب ادامه پیدا نمی‌کند.');
    }

    return jsonResponse({
      ok: true,
      checks: {
        cloudflareAccount: result.accountName,
        workersSubdomain: result.workersSubdomain ? 'ready' : 'will-create',
        baleBot: result.bot,
        webhookConfigured: result.webhookConfigured
      },
      warnings
    });
  } catch (error) {
    const known = error instanceof InstallerError || error instanceof OAuthError;
    return jsonResponse({
      ok: false,
      error: known ? error.message : 'بررسی اتصال‌ها با خطای غیرمنتظره روبه‌رو شد.'
    }, known ? error.status : 500);
  }
}
