import { oauthConfigured } from '../_oauth.js';

export async function onRequestGet({ env }) {
  const jobsReady = Boolean(env.INSTALL_JOBS);
  const oauthReady = oauthConfigured(env);
  return new Response(JSON.stringify({
    ok: true,
    service: 'Yotube Send Bot Installer',
    version: '1.1.0',
    ready: jobsReady && oauthReady,
    components: {
      oauth: oauthReady ? 'configured' : 'missing_configuration',
      durableJobs: jobsReady ? 'connected' : 'missing_binding'
    }
  }), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, private',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}
