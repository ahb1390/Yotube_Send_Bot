import { jsonResponse } from '../_lib.js';
import {
  listAuthorizedAccounts,
  oauthConfigured,
  readCloudflareSession
} from '../_oauth.js';

export async function onRequestGet({ request, env }) {
  if (!oauthConfigured(env)) {
    return jsonResponse({
      configured: false,
      authenticated: false,
      message: 'ورود Cloudflare هنوز توسط مدیر سایت تنظیم نشده است.'
    }, 503);
  }

  try {
    const session = await readCloudflareSession(request, env);
    if (!session) {
      return jsonResponse({ configured: true, authenticated: false });
    }

    const accounts = await listAuthorizedAccounts(session.accessToken);
    if (!accounts.length) {
      return jsonResponse({
        configured: true,
        authenticated: true,
        accounts: [],
        message: 'این نشست به هیچ حساب Cloudflare دسترسی ندارد. هنگام ورود، یک حساب را انتخاب کنید.'
      });
    }

    return jsonResponse({
      configured: true,
      authenticated: true,
      expiresAt: session.expiresAt,
      accounts
    });
  } catch (error) {
    return jsonResponse({
      configured: true,
      authenticated: false,
      message: error && error.message ? error.message : 'نشست Cloudflare قابل بررسی نیست.'
    }, error && error.status ? error.status : 502);
  }
}
