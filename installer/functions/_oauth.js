const AUTHORIZE_URL = 'https://dash.cloudflare.com/oauth2/auth';
const TOKEN_URL = 'https://dash.cloudflare.com/oauth2/token';
const REVOKE_URL = 'https://dash.cloudflare.com/oauth2/revoke';
const API_URL = 'https://api.cloudflare.com/client/v4';
const STATE_COOKIE = '__Host-ytsb_oauth';
const SESSION_COOKIE = '__Host-ytsb_session';
const REQUIRED_SCOPES = 'account.read workers-platform.write';

export class OAuthError extends Error {
  constructor(message, status = 400, code = 'OAUTH_ERROR') {
    super(message);
    this.name = 'OAuthError';
    this.status = status;
    this.code = code;
  }
}

export function oauthConfigured(env) {
  return Boolean(
    env && env.CF_OAUTH_CLIENT_ID && env.CF_OAUTH_CLIENT_SECRET &&
    env.CF_OAUTH_REDIRECT_URI && env.SESSION_SECRET &&
    String(env.SESSION_SECRET).length >= 32
  );
}

function oauthConfig(env) {
  if (!oauthConfigured(env)) {
    throw new OAuthError(
      'ورود Cloudflare هنوز پیکربندی نشده است. Client ID، Client Secret، Redirect URI و SESSION_SECRET را در Pages تنظیم کنید.',
      503,
      'OAUTH_NOT_CONFIGURED'
    );
  }
  const redirect = new URL(env.CF_OAUTH_REDIRECT_URI);
  if (redirect.protocol !== 'https:' || redirect.pathname !== '/api/auth/callback' ||
      redirect.search || redirect.hash) {
    throw new OAuthError('Redirect URI باید HTTPS و دقیقاً مسیر /api/auth/callback باشد.', 500, 'OAUTH_REDIRECT_CONFIG');
  }
  return {
    clientId: String(env.CF_OAUTH_CLIENT_ID),
    clientSecret: String(env.CF_OAUTH_CLIENT_SECRET),
    redirectUri: redirect.toString()
  };
}

function getCookie(request, name) {
  const header = request.headers.get('Cookie') || '';
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return null;
}

function encodeBase64Url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function decodeBase64Url(value) {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - normalized.length % 4) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function encryptionKey(env) {
  const secret = String(env && env.SESSION_SECRET || '');
  if (secret.length < 32) throw new OAuthError('SESSION_SECRET در Pages تنظیم نشده یا کوتاه است.', 500, 'SESSION_SECRET_MISSING');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

async function seal(value, env) {
  const key = await encryptionKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const clear = new TextEncoder().encode(JSON.stringify(value));
  const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, clear));
  const packed = new Uint8Array(iv.length + encrypted.length);
  packed.set(iv, 0);
  packed.set(encrypted, iv.length);
  return encodeBase64Url(packed);
}

async function unseal(value, env) {
  try {
    if (!value || value.length > 3900) return null;
    const packed = decodeBase64Url(value);
    if (packed.length < 30) return null;
    const iv = packed.slice(0, 12);
    const ciphertext = packed.slice(12);
    const key = await encryptionKey(env);
    const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
    return JSON.parse(new TextDecoder().decode(clear));
  } catch {
    return null;
  }
}

function cookieHeader(name, value, maxAge) {
  return name + '=' + value + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' + String(maxAge);
}

function expiredCookie(name) {
  return name + '=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0';
}

function appendCookies(headers, values) {
  for (const value of values) headers.append('Set-Cookie', value);
}

function randomBytes(length) {
  return crypto.getRandomValues(new Uint8Array(length));
}

async function makePkceChallenge(verifier) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return encodeBase64Url(new Uint8Array(digest));
}

export async function beginOAuthLogin(request, env) {
  const config = oauthConfig(env);
  const ownOrigin = new URL(request.url).origin;
  if (new URL(config.redirectUri).origin !== ownOrigin) {
    throw new OAuthError('دامنه Redirect URI با دامنه فعلی سایت برابر نیست. CF_OAUTH_REDIRECT_URI را اصلاح کنید.', 500, 'OAUTH_ORIGIN_MISMATCH');
  }

  const state = encodeBase64Url(randomBytes(32));
  const verifier = encodeBase64Url(randomBytes(48));
  const challenge = await makePkceChallenge(verifier);
  const statePayload = await seal({ state, verifier, createdAt: Date.now() }, env);

  const authorize = new URL(AUTHORIZE_URL);
  authorize.searchParams.set('response_type', 'code');
  authorize.searchParams.set('client_id', config.clientId);
  authorize.searchParams.set('redirect_uri', config.redirectUri);
  authorize.searchParams.set('scope', REQUIRED_SCOPES);
  authorize.searchParams.set('state', state);
  authorize.searchParams.set('code_challenge', challenge);
  authorize.searchParams.set('code_challenge_method', 'S256');

  const headers = new Headers({
    Location: authorize.toString(),
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer'
  });
  appendCookies(headers, [
    cookieHeader(STATE_COOKIE, statePayload, 600),
    expiredCookie(SESSION_COOKIE)
  ]);
  return new Response(null, { status: 303, headers });
}

function basicAuth(clientId, clientSecret) {
  const credentials = encodeURIComponent(clientId) + ':' + encodeURIComponent(clientSecret);
  return 'Basic ' + btoa(credentials);
}

async function exchangeCode(code, verifier, config) {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: config.redirectUri,
    code_verifier: verifier
  });

  let response;
  try {
    response = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: {
        Authorization: basicAuth(config.clientId, config.clientSecret),
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json'
      },
      body: body.toString()
    });
  } catch {
    throw new OAuthError('ارتباط با سرویس ورود Cloudflare برقرار نشد.', 502, 'OAUTH_TOKEN_NETWORK');
  }

  let payload;
  try { payload = await response.json(); }
  catch { throw new OAuthError('پاسخ سرویس ورود Cloudflare قابل خواندن نبود.', 502, 'OAUTH_TOKEN_RESPONSE'); }

  if (!response.ok || !payload.access_token || String(payload.token_type || '').toLowerCase() !== 'bearer') {
    throw new OAuthError('Cloudflare نتوانست ورود را کامل کند. دوباره وارد شوید و مجوزها را تأیید کنید.', 401, 'OAUTH_TOKEN_REJECTED');
  }
  const expiresIn = Math.max(60, Math.min(Number(payload.expires_in) || 3600, 86400));
  return {
    accessToken: String(payload.access_token),
    expiresAt: Date.now() + expiresIn * 1000
  };
}

export async function completeOAuthLogin(request, env) {
  const config = oauthConfig(env);
  const url = new URL(request.url);
  if (url.origin + url.pathname !== config.redirectUri) {
    throw new OAuthError('نشانی بازگشت OAuth با تنظیمات ثبت‌شده برابر نیست.', 400, 'OAUTH_CALLBACK_MISMATCH');
  }
  const state = url.searchParams.get('state') || '';
  const code = url.searchParams.get('code') || '';
  const issuer = url.searchParams.get('iss');
  const storedState = await unseal(getCookie(request, STATE_COOKIE), env);

  if (!storedState || !storedState.state || storedState.state !== state ||
      Date.now() - Number(storedState.createdAt || 0) > 10 * 60 * 1000) {
    throw new OAuthError('درخواست ورود منقضی یا نامعتبر است. دوباره ورود را شروع کنید.', 400, 'OAUTH_STATE_INVALID');
  }
  if (issuer && issuer !== 'https://dash.cloudflare.com') {
    throw new OAuthError('مبدأ پاسخ OAuth معتبر نیست.', 400, 'OAUTH_ISSUER_INVALID');
  }
  if (url.searchParams.has('error')) {
    throw new OAuthError('ورود یا اجازه دسترسی در Cloudflare لغو شد.', 400, 'OAUTH_USER_DENIED');
  }
  if (!code) throw new OAuthError('Cloudflare کد ورود را برنگرداند.', 400, 'OAUTH_CODE_MISSING');

  const token = await exchangeCode(code, storedState.verifier, config);
  const sessionValue = await seal({
    accessToken: token.accessToken,
    expiresAt: token.expiresAt,
    issuedAt: Date.now()
  }, env);

  if (sessionValue.length > 3900) {
    throw new OAuthError('اندازه نشست OAuth بیش از حد مجاز است.', 500, 'OAUTH_SESSION_TOO_LARGE');
  }

  const maxAge = Math.max(60, Math.floor((token.expiresAt - Date.now()) / 1000));
  const headers = new Headers({
    Location: new URL('/?cloudflare=connected', config.redirectUri).toString(),
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer'
  });
  appendCookies(headers, [
    cookieHeader(SESSION_COOKIE, sessionValue, maxAge),
    expiredCookie(STATE_COOKIE)
  ]);
  return new Response(null, { status: 303, headers });
}

export async function readCloudflareSession(request, env) {
  const value = await unseal(getCookie(request, SESSION_COOKIE), env);
  if (!value || !value.accessToken || !Number.isFinite(Number(value.expiresAt)) ||
      Number(value.expiresAt) <= Date.now() + 15000) return null;
  return { accessToken: String(value.accessToken), expiresAt: Number(value.expiresAt) };
}

export async function listAuthorizedAccounts(accessToken) {
  const accounts = [];
  for (let page = 1; page <= 10; page++) {
    let response;
    try {
      response = await fetch(API_URL + '/accounts?page=' + page + '&per_page=50', {
        headers: { Authorization: 'Bearer ' + accessToken, Accept: 'application/json' }
      });
    } catch {
      throw new OAuthError('دریافت فهرست حساب‌های Cloudflare ناموفق بود.', 502, 'ACCOUNT_LIST_NETWORK');
    }

    let payload;
    try { payload = await response.json(); }
    catch { throw new OAuthError('پاسخ فهرست حساب‌های Cloudflare قابل خواندن نبود.', 502, 'ACCOUNT_LIST_RESPONSE'); }

    if (!response.ok || payload.success !== true || !Array.isArray(payload.result)) {
      if (response.status === 401) throw new OAuthError('نشست Cloudflare منقضی شده است؛ دوباره وارد شوید.', 401, 'OAUTH_SESSION_EXPIRED');
      if (response.status === 403) throw new OAuthError('Cloudflare دسترسی فهرست حساب‌ها را نداد. Scope مربوط به account.read را بررسی کنید.', 403, 'OAUTH_ACCOUNT_SCOPE');
      throw new OAuthError('Cloudflare نتوانست فهرست حساب‌ها را برگرداند.', 502, 'ACCOUNT_LIST_FAILED');
    }

    for (const account of payload.result) {
      if (account && /^[a-f0-9]{32}$/i.test(String(account.id || ''))) {
        accounts.push({ id: String(account.id), name: String(account.name || 'Cloudflare Account') });
      }
    }

    const totalPages = Number(payload.result_info && payload.result_info.total_pages) || 1;
    if (page >= totalPages || payload.result.length === 0) break;
  }
  return accounts;
}

export async function revokeOAuthToken(accessToken, env) {
  try {
    const config = oauthConfig(env);
    const body = new URLSearchParams({ token: accessToken, token_type_hint: 'access_token' });
    await fetch(REVOKE_URL, {
      method: 'POST',
      headers: {
        Authorization: basicAuth(config.clientId, config.clientSecret),
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: body.toString()
    });
  } catch {
    // Local logout still proceeds if revocation is unavailable.
  }
}

export function clearOAuthCookies(response) {
  const headers = new Headers(response.headers);
  appendCookies(headers, [expiredCookie(SESSION_COOKIE), expiredCookie(STATE_COOKIE)]);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
