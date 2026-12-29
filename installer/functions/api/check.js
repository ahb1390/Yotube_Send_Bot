import {
  assertSameOrigin,
  inspectCredentials,
  jsonResponse,
  readInstallerInput,
  InstallerError
} from '../_lib.js';

export async function onRequestPost({ request }) {
  try {
    assertSameOrigin(request);
    const input = await readInstallerInput(request, { requireAdminPass: false });
    const result = await inspectCredentials(input);
    const warnings = [];

    if (!result.workersSubdomain) {
      warnings.push('برای این Account هنوز workers.dev ساخته نشده است؛ نصب‌کننده تلاش می‌کند آن را ایجاد کند.');
    }
    if (result.webhookConfigured) {
      warnings.push('این بازوی بله Webhook فعالی دارد. برای جلوگیری از جایگزینی سرویس قبلی، نصب ادامه پیدا نمی‌کند.');
    }
    if (!result.tokenExpiresOn) {
      warnings.push('Cloudflare تاریخ انقضای توکن را اعلام نکرد؛ پس از نصب، توکن را بررسی و در صورت نیاز لغو کنید.');
    }

    return jsonResponse({
      ok: true,
      checks: {
        cloudflareToken: 'active',
        accountAccess: 'available',
        workersSubdomain: result.workersSubdomain ? 'ready' : 'will-create',
        baleBot: result.bot,
        webhookConfigured: result.webhookConfigured
      },
      tokenExpiresOn: result.tokenExpiresOn,
      warnings
    });
  } catch (error) {
    const known = error instanceof InstallerError;
    return jsonResponse({
      ok: false,
      error: known ? error.message : 'بررسی اتصال‌ها با خطای غیرمنتظره روبه‌رو شد.'
    }, known ? error.status : 500);
  }
}
