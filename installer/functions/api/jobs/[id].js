import { readCloudflareSession } from '../../_oauth.js';

function jsonError(message, status = 400) {
  return new Response(JSON.stringify({ ok: false, error: message }), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, private',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}

export async function onRequestGet({ request, env, params }) {
  if (!env.INSTALL_JOBS) return jsonError('سرویس پردازش نصب متصل نیست.', 503);

  const session = await readCloudflareSession(request, env);
  if (!session) return jsonError('نشست Cloudflare منقضی شده است. دوباره وارد شوید تا وضعیت نصب را ببینید.', 401);

  const jobId = String(params && params.id || '');
  if (!/^[a-f0-9]{32}$/i.test(jobId)) return jsonError('شناسه کار نصب معتبر نیست.', 400);

  const after = Math.max(0, Math.min(10000, Number(new URL(request.url).searchParams.get('after') || 0)));
  const stub = env.INSTALL_JOBS.get(env.INSTALL_JOBS.idFromName(jobId));
  try {
    const response = await stub.fetch('https://install-job/status?after=' + after);
    const body = await response.text();
    return new Response(body, {
      status: response.status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store, private',
        'X-Content-Type-Options': 'nosniff'
      }
    });
  } catch {
    return jsonError('دریافت وضعیت کار نصب ممکن نشد. چند لحظه دیگر تلاش کنید.', 502);
  }
}
