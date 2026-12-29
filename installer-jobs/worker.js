import { InstallerError, runInstallation } from '../installer/functions/_lib.js';

const RETENTION_MS = 24 * 60 * 60 * 1000;
const MAX_EVENTS = 300;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

function toBase64Url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}
function fromBase64Url(value) {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - normalized.length % 4) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
async function getJobKey(env) {
  const secret = String(env.JOB_ENCRYPTION_KEY || '');
  if (secret.length < 32) throw new Error('JOB_ENCRYPTION_KEY is missing or too short');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}
async function encryptPayload(value, env) {
  const key = await getJobKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const clear = new TextEncoder().encode(JSON.stringify(value));
  const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, clear));
  const packed = new Uint8Array(iv.length + encrypted.length);
  packed.set(iv);
  packed.set(encrypted, iv.length);
  return toBase64Url(packed);
}
async function decryptPayload(value, env) {
  const packed = fromBase64Url(value);
  if (packed.length < 30) throw new Error('Invalid encrypted job payload');
  const key = await getJobKey(env);
  const iv = packed.slice(0, 12);
  const encrypted = packed.slice(12);
  const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, encrypted);
  return JSON.parse(new TextDecoder().decode(clear));
}
function validPayload(value) {
  return Boolean(
    value && typeof value === 'object' &&
    /^[a-f0-9]{32}$/i.test(String(value.accountId || '')) &&
    /^[A-Za-z0-9:_-]{8,512}$/.test(String(value.baleToken || '')) &&
    String(value.adminPass || '').length >= 10 &&
    String(value.adminPass || '').length <= 128 &&
    String(value.cloudflareAccessToken || '').length >= 20 &&
    String(value.cloudflareAccessToken || '').length <= 4096
  );
}

export class InstallJob {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/start' && request.method === 'POST') {
      const current = await this.ctx.storage.get('job');
      if (current) return json({ ok: false, error: 'این کار نصب قبلاً شروع شده است.' }, 409);

      let payload;
      try { payload = await request.json(); }
      catch { return json({ ok: false, error: 'بدنه درخواست معتبر نیست.' }, 400); }
      if (!validPayload(payload)) return json({ ok: false, error: 'اطلاعات لازم برای نصب معتبر نیست.' }, 400);

      let encryptedPayload;
      try { encryptedPayload = await encryptPayload(payload, this.env); }
      catch { return json({ ok: false, error: 'کلید رمزگذاری کارهای نصب تنظیم نشده است.' }, 503); }

      const now = Date.now();
      await this.ctx.storage.put('job', {
        status: 'queued',
        encryptedPayload,
        createdAt: now,
        updatedAt: now,
        result: null,
        error: null,
        canRetry: false
      });
      await this.ctx.storage.put('events', []);
      await this.ctx.storage.setAlarm(now + 250);
      return json({ ok: true, status: 'queued' }, 202);
    }

    if (url.pathname === '/status' && request.method === 'GET') {
      const job = await this.ctx.storage.get('job');
      if (!job) return json({ ok: false, error: 'کار نصب پیدا نشد یا منقضی شده است.' }, 404);
      const events = await this.ctx.storage.get('events') || [];
      const after = Math.max(0, Number(url.searchParams.get('after') || 0));
      return json({
        ok: true,
        status: job.status,
        events: events.slice(after),
        cursor: events.length,
        result: job.result || null,
        error: job.error || null,
        canRetry: Boolean(job.canRetry),
        createdAt: job.createdAt,
        updatedAt: job.updatedAt
      });
    }

    return json({ ok: false, error: 'not_found' }, 404);
  }

  async alarm() {
    const job = await this.ctx.storage.get('job');
    if (!job) return;

    if (job.status === 'running') {
      await this.finishFailure(
        job,
        'اجرای نصب پیش از ثبت نتیجه قطع شد. برای جلوگیری از ساخت منابع تکراری، نصب خودکار دوباره شروع نشد. وضعیت Worker و Webhook را در Cloudflare و بله بررسی کنید.',
        'JOB_INTERRUPTED',
        null,
        false
      );
      await this.ctx.storage.setAlarm(Date.now() + RETENTION_MS);
      return;
    }

    if (job.status !== 'queued' || !job.encryptedPayload) {
      const finishedAt = Number(job.finishedAt || 0);
      if (finishedAt && Date.now() >= finishedAt + RETENTION_MS) {
        await this.ctx.storage.deleteAll();
      } else if (finishedAt) {
        await this.ctx.storage.setAlarm(finishedAt + RETENTION_MS);
      }
      return;
    }

    await this.ctx.storage.put('job', {
      ...job,
      status: 'running',
      updatedAt: Date.now(),
      startedAt: Date.now()
    });
    // If the alarm execution is interrupted, the next alarm marks the job as
    // ambiguous instead of running the deployment a second time.
    await this.ctx.storage.setAlarm(Date.now() + 10 * 60 * 1000);

    const events = await this.ctx.storage.get('events') || [];
    const push = async (event) => {
      const currentEvents = await this.ctx.storage.get('events') || [];
      currentEvents.push({
        type: 'progress',
        step: String(event && event.step || 'working'),
        percent: Math.max(0, Math.min(100, Number(event && event.percent) || 0)),
        message: String(event && event.message || 'در حال پردازش…').slice(0, 300),
        at: Date.now()
      });
      if (currentEvents.length > MAX_EVENTS) currentEvents.splice(0, currentEvents.length - MAX_EVENTS);
      await this.ctx.storage.put('events', currentEvents);
      const current = await this.ctx.storage.get('job');
      if (current) await this.ctx.storage.put('job', { ...current, updatedAt: Date.now() });
    };

    let payload;
    try {
      payload = await decryptPayload(job.encryptedPayload, this.env);
      const result = await runInstallation(payload, push);
      const latest = await this.ctx.storage.get('job');
      await this.ctx.storage.put('job', {
        ...latest,
        status: 'completed',
        encryptedPayload: null,
        result,
        error: null,
        canRetry: false,
        updatedAt: Date.now(),
        finishedAt: Date.now()
      });
      await push({ step: 'complete', percent: 100, message: 'نصب با موفقیت کامل شد.' });
    } catch (error) {
      const latest = await this.ctx.storage.get('job');
      const known = error instanceof InstallerError;
      const details = known ? error.publicData : null;
      const canRetry = !(details && details.workerUrl);
      await this.finishFailure(
        latest || job,
        known ? error.message : 'نصب با خطای غیرمنتظره متوقف شد.',
        known ? error.code : 'INSTALL_FAILED',
        details,
        canRetry
      );
    } finally {
      const latest = await this.ctx.storage.get('job');
      if (latest) {
        await this.ctx.storage.put('job', {
          ...latest,
          encryptedPayload: null,
          updatedAt: Date.now(),
          finishedAt: latest.finishedAt || Date.now()
        });
      }
      await this.ctx.storage.setAlarm(Date.now() + RETENTION_MS);
    }
  }

  async finishFailure(job, message, code, details, canRetry) {
    const safeDetails = details && typeof details === 'object'
      ? { workerUrl: details.workerUrl || null, scriptName: details.scriptName || null, namespaceTitle: details.namespaceTitle || null }
      : null;
    await this.ctx.storage.put('job', {
      ...job,
      status: 'failed',
      encryptedPayload: null,
      result: null,
      error: { message: String(message).slice(0, 1200), code: String(code || 'FAILED'), details: safeDetails },
      canRetry: Boolean(canRetry),
      updatedAt: Date.now(),
      finishedAt: Date.now()
    });
  }
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/health' && request.method === 'GET') {
      return json({ ok: true, service: 'ytsb-installer-jobs', version: '1.0.0' });
    }
    return json({ ok: false, error: 'not_found' }, 404);
  }
};
