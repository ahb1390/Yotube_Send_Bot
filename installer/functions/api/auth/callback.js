import { completeOAuthLogin, OAuthError } from '../../_oauth.js';

export async function onRequestGet({ request, env }) {
  try {
    return await completeOAuthLogin(request, env);
  } catch (error) {
    const target = new URL('/', request.url);
    target.searchParams.set(
      'oauth_error',
      error instanceof OAuthError ? error.message : 'ورود Cloudflare کامل نشد. دوباره تلاش کنید.'
    );
    const headers = new Headers({
      Location: target.toString(),
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer'
    });
    headers.append('Set-Cookie', '__Host-ytsb_oauth=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0');
    return new Response(null, { status: 303, headers });
  }
}
