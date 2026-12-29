import {
  assertSameOrigin,
  jsonResponse,
  readInstallerInput,
  runInstallation,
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

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event) => {
        try { controller.enqueue(encoder.encode(JSON.stringify(event) + '\n')); }
        catch { /* The browser may have closed the page. */ }
      };

      try {
        const result = await runInstallation({
          ...input,
          cloudflareAccessToken: session.accessToken
        }, (message) => send({ type: 'progress', message }));
        send({ type: 'done', result });
      } catch (error) {
        const known = error instanceof InstallerError;
        send({
          type: 'error',
          message: known ? error.message : 'نصب با خطای غیرمنتظره متوقف شد.',
          details: known ? error.publicData : null
        });
      } finally {
        try { controller.close(); } catch { /* Ignore a closed stream. */ }
      }
    }
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store, private',
      'X-Content-Type-Options': 'nosniff',
      'X-Accel-Buffering': 'no'
    }
  });
}
