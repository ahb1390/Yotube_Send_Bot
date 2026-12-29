import { beginOAuthLogin, OAuthError } from '../../_oauth.js';

export async function onRequestGet({ request, env }) {
  try {
    return await beginOAuthLogin(request, env);
  } catch (error) {
    const status = error instanceof OAuthError ? error.status : 500;
    const message = error instanceof OAuthError ? error.message : 'شروع ورود Cloudflare ناموفق بود.';
    const target = new URL('/', request.url);
    target.searchParams.set('oauth_error', message);
    return Response.redirect(target.toString(), 303);
  }
}
