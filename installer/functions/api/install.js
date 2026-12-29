import {
  assertSameOrigin,
  jsonResponse,
  readInstallerInput,
  runInstallation,
  InstallerError
} from '../_lib.js';

export async function onRequestPost({ request }) {
  let input;
  try {
    assertSameOrigin(request);
    input = await readInstallerInput(request);
  } catch (error) {
    const known = error instanceof InstallerError;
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
        const result = await runInstallation(input, (message) => send({ type: 'progress', message }));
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
