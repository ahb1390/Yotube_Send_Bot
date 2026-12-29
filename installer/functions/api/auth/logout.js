import { assertSameOrigin, jsonResponse } from '../../_lib.js';
import {
  clearOAuthCookies,
  readCloudflareSession,
  revokeOAuthToken
} from '../../_oauth.js';

export async function onRequestPost({ request, env }) {
  try {
    assertSameOrigin(request);
    const session = await readCloudflareSession(request, env);
    if (session) await revokeOAuthToken(session.accessToken, env);
    return clearOAuthCookies(jsonResponse({ ok: true }));
  } catch {
    return clearOAuthCookies(jsonResponse({ ok: true }));
  }
}
