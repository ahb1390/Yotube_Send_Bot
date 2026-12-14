// ═══════════════════════════════════════════════════════════════
// ربات اطلاع‌رسانی یوتیوب به بله - نسخه Enterprise (پلن رایگان)
// ═══════════════════════════════════════════════════════════════
const CONFIG = {
  BATCH_SIZE: 20,
  MAX_ADD_BATCH: 20,
  FETCH_TIMEOUT: 8000,
  STATE_KEY: 'bot_state',
  BACKUP_VERSION: 1,
};

export default {
  // ───────────────────────────────────────────────────────────
  // ۱. مدیریت درخواست‌های HTTP (Webhook، UI، API)
  // ───────────────────────────────────────────────────────────
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    // ── وب‌هوک بله ──
    if (request.method === 'POST' && (path === '/webhook' || path === '/')) {
      try {
        const update = await request.json();
        const text = update?.message?.text || update?.message?.caption || '';
        const document = update?.message?.document;
        const chatId = update?.message?.chat?.id ? String(update.message.chat.id) : null;

        if (!chatId) return new Response('OK', { status: 200 });

        // ── دستور /start ──
        if (text.trim() === '/start') {
          const state = await getState(env);
          if (!state.subscribers.includes(chatId)) {
            state.subscribers.push(chatId);
            await saveState(env, state);
          }
          await sendToBale(env.BALE_TOKEN, chatId,
            '✅ ربات با موفقیت فعال شد!\nبه محض انتشار ویدیو جدید در کانال‌های ثبت‌شده، به شما اطلاع خواهیم داد.'
          );
          return new Response('OK', { status: 200 });
        }

        // ── دستور /backup ──
        if (text.trim() === '/backup') {
          await sendToBale(env.BALE_TOKEN, chatId, '⏳ در حال تهیه بکاپ...');
          try {
            const state = await getState(env);
            await sendBackupToBale(env.BALE_TOKEN, chatId, state);
          } catch (e) {
            console.error('[BACKUP ERROR]', e);
            await sendToBale(env.BALE_TOKEN, chatId, `❌ خطا در تهیه بکاپ: ${e.message}`);
          }
          return new Response('OK', { status: 200 });
        }

        // ── دستور /restore ──
        if (text.trim() === '/restore') {
          const targetDoc = document || update.message.reply_to_message?.document;
          if (targetDoc) {
            await handleRestore(env, chatId, targetDoc.file_id);
          } else {
            await sendToBale(env.BALE_TOKEN, chatId,
              '🔄 بازیابی بکاپ\n' +
              '━━━━━━━━━━━━━━━━━━━━\n' +
              'برای بازیابی، یکی از روش‌های زیر را انجام دهید:\n\n' +
              '۱) روی فایل بکاپ Reply کنید و سپس /restore را بفرستید\n' +
              '۲) فایل بکاپ را همراه با کپشن /restore ارسال کنید\n\n' +
              '⚠️ توجه: این عملیات، state فعلی را کاملاً بازنویسی می‌کند.'
            );
          }
          return new Response('OK', { status: 200 });
        }

        return new Response('OK', { status: 200 });
      } catch (e) {
        console.error('[WEBHOOK ERROR]', e);
        return new Response('OK', { status: 200 });
      }
    }

    // ── صفحات UI (لاگین و داشبورد) ──
    if (path === '/' || path === '/admin') {
      const token = getCookie(request, 'token');
      if (token && (await verifyJWT(token, env.JWT_SECRET))) {
        return new Response(getDashboardHTML(), {
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      }
      return new Response(getLoginHTML(), {
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }

    // ── API: لاگین ──
    if (path === '/api/login' && request.method === 'POST') {
      try {
        const { pass } = await request.json();
        if (pass !== env.ADMIN_PASS) return json({ error: 'رمز عبور اشتباه است' }, 401);
        const token = await createJWT({ role: 'admin' }, env.JWT_SECRET);
        return json({ token }, 200, {
          'Set-Cookie': `token=${token}; HttpOnly; Path=/; Max-Age=86400; SameSite=Strict`,
        });
      } catch (e) {
        return json({ error: 'خطا در ورود' }, 500);
      }
    }

    // ── APIهای محافظت‌شده ──
    if (path.startsWith('/api/')) {
      const auth = await authenticate(request, env.JWT_SECRET);
      if (!auth) return json({ error: 'دسترسی غیرمجاز' }, 401);

      // افزودن کانال‌ها
      if (path === '/api/channels' && request.method === 'POST') {
        try {
          const { inputs } = await request.json();
          if (!inputs || !Array.isArray(inputs) || inputs.length === 0) {
            return json({ error: 'لیست خالی است' }, 400);
          }
          if (inputs.length > CONFIG.MAX_ADD_BATCH) {
            return json({ error: `حداکثر ${CONFIG.MAX_ADD_BATCH} کانال در هر درخواست مجاز است (محدودیت پلن رایگان)` }, 400);
          }
          const state = await getState(env);
          const results = [];
          for (const input of inputs) {
            const trimmed = input.trim();
            if (!trimmed) continue;
            try {
              const channelId = await resolveChannelId(trimmed);
              if (!channelId) {
                results.push({ input: trimmed, status: 'error', message: 'آیدی کانال یافت نشد' });
                continue;
              }
              if (state.channels.find(c => c.yt_id === channelId)) {
                results.push({ input: trimmed, channelId, status: 'duplicate', message: 'تکراری است' });
                continue;
              }
              const info = await fetchChannelInfo(channelId).catch(() => null);
              state.channels.push({
                yt_id: channelId,
                name: info?.name || 'نامشخص',
                last_vid: info?.last_vid || '',
                lastPublishedTs: info?.publishedTs || Date.now(),
                added_at: Date.now()
              });
              results.push({ input: trimmed, channelId, name: info?.name, status: 'success', message: 'اضافه شد' });
            } catch (e) {
              results.push({ input: trimmed, status: 'error', message: e.message });
            }
          }
          await saveState(env, state);
          const successCount = results.filter(r => r.status === 'success').length;
          return json({ message: `${successCount} کانال با موفقیت اضافه شد`, results });
        } catch (e) {
          return json({ error: 'خطا: ' + e.message }, 500);
        }
      }

      // لیست کانال‌ها
      if (path === '/api/channels' && request.method === 'GET') {
        const state = await getState(env);
        return json({ channels: state.channels, subscriberCount: state.subscribers.length });
      }

      // حذف کانال
      if (path === '/api/channels' && request.method === 'DELETE') {
        const yt_id = url.searchParams.get('yt_id');
        if (!yt_id) return json({ error: 'آیدی الزامی است' }, 400);
        const state = await getState(env);
        state.channels = state.channels.filter(c => c.yt_id !== yt_id);
        await saveState(env, state);
        return json({ message: 'حذف شد' });
      }
    }

    return new Response('Not Found', { status: 404 });
  },

  // ───────────────────────────────────────────────────────────
  // ۲. کرون جاب (بهینه‌شده برای محدودیت 50 Subrequest)
  // ───────────────────────────────────────────────────────────
  async scheduled(event, env, ctx) {
    const state = await getState(env);
    if (!state.channels.length || !state.subscribers.length) return;

    const startIdx = state.lastCheckedIndex || 0;
    const endIdx = Math.min(startIdx + CONFIG.BATCH_SIZE, state.channels.length);
    const batch = state.channels.slice(startIdx, endIdx);

    let stateChanged = false;
    let subrequestsUsed = 1;
    const invalidSubs = new Set();

    for (const channel of batch) {
      if (subrequestsUsed >= 45) break;
      try {
        const info = await fetchChannelInfo(channel.yt_id);
        subrequestsUsed++;
        if (!info.last_vid) continue;

        const isNew = info.last_vid !== channel.last_vid &&
                      (info.publishedTs || 0) > (channel.lastPublishedTs || 0);
        if (!isNew) continue;

        const text = buildMessage(channel.name, info, channel.yt_id);
        for (const chatId of state.subscribers) {
          if (subrequestsUsed >= 48) break;
          if (invalidSubs.has(chatId)) continue;
          try {
            await sendToBale(env.BALE_TOKEN, chatId, text);
            subrequestsUsed++;
          } catch (e) {
            subrequestsUsed++;
            if (e.permanent) invalidSubs.add(chatId);
          }
        }

        channel.last_vid = info.last_vid;
        channel.lastPublishedTs = info.publishedTs || Date.now();
        stateChanged = true;
      } catch (e) {
        console.error(`[CRON] خطا در کانال ${channel.yt_id}:`, e);
      }
    }

    if (invalidSubs.size > 0) {
      state.subscribers = state.subscribers.filter(id => !invalidSubs.has(id));
      stateChanged = true;
    }

    state.lastCheckedIndex = endIdx >= state.channels.length ? 0 : endIdx;
    stateChanged = true;

    if (stateChanged) {
      await saveState(env, state);
    }
  }
};

// ═══════════════════════════════════════════════════════════════
// توابع مدیریت دیتابیس (Single JSON State)
// ═══════════════════════════════════════════════════════════════
async function getState(env) {
  const raw = await env.YOUTUBE_BALE_DB.get(CONFIG.STATE_KEY);
  if (!raw) return { channels: [], subscribers: [], lastCheckedIndex: 0 };
  try { return JSON.parse(raw); } catch { return { channels: [], subscribers: [], lastCheckedIndex: 0 }; }
}

async function saveState(env, state) {
  await env.YOUTUBE_BALE_DB.put(CONFIG.STATE_KEY, JSON.stringify(state));
}

// ═══════════════════════════════════════════════════════════════
// توابع بکاپ و ریستور (جدید)
// ═══════════════════════════════════════════════════════════════
async function sendBackupToBale(token, chatId, state) {
  const backup = {
    version: CONFIG.BACKUP_VERSION,
    exported_at: new Date().toISOString(),
    exported_at_fa: new Date().toLocaleDateString('fa-IR', {
      year: 'numeric', month: 'long', day: 'numeric',
      hour: '2-digit', minute: '2-digit'
    }),
    stats: {
      channels: state.channels.length,
      subscribers: state.subscribers.length
    },
    state: {
      channels: state.channels,
      subscribers: state.subscribers,
      lastCheckedIndex: state.lastCheckedIndex || 0
    }
  };

  const jsonStr = JSON.stringify(backup, null, 2);
  const fileName = `youtube-bale-backup-${Date.now()}.json`;
  const caption =
    `📦 بکاپ ربات یوتیوب\n` +
    `━━━━━━━━━━━━━━━━━━━━\n` +
    `📅 ${backup.exported_at_fa}\n` +
    `📺 ${backup.stats.channels} کانال\n` +
    `👥 ${backup.stats.subscribers} کاربر\n\n` +
    `💡 برای بازیابی: روی این فایل Reply کنید و /restore را بفرستید.`;

  const formData = new FormData();
  formData.append('chat_id', chatId);
  formData.append('caption', caption);
  const blob = new Blob([jsonStr], { type: 'application/json' });
  formData.append('document', blob, fileName);

  const res = await fetchWithTimeout(`https://tapi.bale.ai/bot${token}/sendDocument`, {
    method: 'POST',
    body: formData
  });

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.description || 'Backup send failed');
  }
  return true;
}

async function handleRestore(env, chatId, fileId) {
  try {
    // ۱) دریافت مسیر فایل از بله
    const fileRes = await fetchWithTimeout(
      `https://tapi.bale.ai/bot${env.BALE_TOKEN}/getFile?file_id=${fileId}`
    );
    if (!fileRes.ok) throw new Error('getFile failed');
    const fileData = await fileRes.json();
    const filePath = fileData.result?.file_path;
    if (!filePath) throw new Error('file_path not found');

    // ۲) دانلود محتوای فایل
    const downloadRes = await fetchWithTimeout(
      `https://tapi.bale.ai/file/bot${env.BALE_TOKEN}/${filePath}`
    );
    if (!downloadRes.ok) throw new Error('download failed');
    const content = await downloadRes.text();

    // ۳) parse و اعتبارسنجی ساختار
    let backup;
    try {
      backup = JSON.parse(content);
    } catch {
      await sendToBale(env.BALE_TOKEN, chatId, '❌ فایل JSON معتبر نیست یا قابل خواندن نیست.');
      return;
    }

    if (!backup || typeof backup !== 'object') {
      await sendToBale(env.BALE_TOKEN, chatId, '❌ ساختار فایل نامعتبر است.');
      return;
    }
    if (!backup.state || !Array.isArray(backup.state.channels)) {
      await sendToBale(env.BALE_TOKEN, chatId, '❌ ساختار بکاپ نامعتبر است (state.channels یافت نشد).');
      return;
    }

    // ۴) ساخت state جدید
    const newState = {
      channels: Array.isArray(backup.state.channels) ? backup.state.channels : [],
      subscribers: Array.isArray(backup.state.subscribers) ? backup.state.subscribers : [],
      lastCheckedIndex: 0
    };

    // ادمین فعلی حتماً باید در لیست subscribers باشد
    if (!newState.subscribers.includes(chatId)) {
      newState.subscribers.push(chatId);
    }

    const oldState = await getState(env);
    await saveState(env, newState);

    const backupDate = backup.exported_at_fa || (backup.exported_at ? new Date(backup.exported_at).toLocaleDateString('fa-IR') : 'نامشخص');

    await sendToBale(env.BALE_TOKEN, chatId,
      `✅ بکاپ با موفقیت بازیابی شد\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `📅 تاریخ بکاپ: ${backupDate}\n` +
      `📺 کانال‌ها: ${newState.channels.length}\n` +
      `👥 کاربران: ${newState.subscribers.length}\n\n` +
      `🔄 وضعیت قبلی:\n` +
      `• کانال: ${oldState.channels.length} → ${newState.channels.length}\n` +
      `• کاربر: ${oldState.subscribers.length} → ${newState.subscribers.length}\n\n` +
      `⚠️ در صورت نیاز، می‌توانید از state قبلی هم بکاپ گرفته بودید.`
    );
  } catch (e) {
    console.error('[RESTORE ERROR]', e);
    await sendToBale(env.BALE_TOKEN, chatId, `❌ خطا در بازیابی: ${e.message}`);
  }
}

// ═══════════════════════════════════════════════════════════════
// توابع یوتیوب
// ═══════════════════════════════════════════════════════════════
async function resolveChannelId(input) {
  if (/^UC[a-zA-Z0-9_-]{22}$/.test(input)) return input;
  let url = input;
  if (url.startsWith('@')) url = `https://www.youtube.com/${url}`;
  else if (!url.startsWith('http')) url = `https://www.youtube.com/${url}`;

  const channelMatch = url.match(/\/channel\/(UC[a-zA-Z0-9_-]{22})/);
  if (channelMatch) return channelMatch[1];

  const res = await fetchWithTimeout(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
    redirect: 'follow'
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const html = await res.text();

  const patterns = [
    /"channelId":"(UC[a-zA-Z0-9_-]{22})"/,
    /"externalId":"(UC[a-zA-Z0-9_-]{22})"/,
    /"browseId":"(UC[a-zA-Z0-9_-]{22})"/
  ];
  for (const p of patterns) {
    const m = html.match(p);
    if (m) return m[1];
  }
  throw new Error('آیدی کانال یافت نشد');
}

async function fetchChannelInfo(channelId) {
  const rssUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`;
  const res = await fetchWithTimeout(rssUrl);
  if (!res.ok) throw new Error(`RSS HTTP ${res.status}`);
  const xml = await res.text();

  const nameMatch = xml.match(/<name>(.*?)<\/name>/);
  const name = nameMatch ? nameMatch[1] : 'نامشخص';

  const entries = [];
  const entryRe = /<entry>([\s\S]*?)<\/entry>/g;
  let match;
  while ((match = entryRe.exec(xml)) !== null) {
    const entry = match[1];
    const videoId = entry.match(/<yt:videoId>(.*?)<\/yt:videoId>/)?.[1];
    const title = entry.match(/<title>(.*?)<\/title>/)?.[1] || '';
    const published = entry.match(/<published>(.*?)<\/published>/)?.[1] || '';
    const publishedTs = published ? Date.parse(published) : 0;
    if (videoId) {
      entries.push({ videoId, title, published, publishedTs });
    }
  }

  entries.sort((a, b) => b.publishedTs - a.publishedTs);
  const latest = entries[0] || null;

  return {
    name,
    last_vid: latest?.videoId || null,
    title: latest?.title || null,
    published: latest?.published || null,
    publishedTs: latest?.publishedTs || 0
  };
}

async function fetchWithTimeout(url, options = {}, timeout = CONFIG.FETCH_TIMEOUT) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// ═══════════════════════════════════════════════════════════════
// ارسال به بله و ساخت پیام
// ═══════════════════════════════════════════════════════════════
async function sendToBale(token, chatId, text) {
  const url = `https://tapi.bale.ai/bot${token}/sendMessage`;
  const res = await fetchWithTimeout(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const err = new Error(data.description || 'Send failed');
    err.permanent = /chat not found|user not found|forbidden|blocked|invalid chat/i.test(data.description || '');
    throw err;
  }
  return true;
}

function buildMessage(channelName, videoInfo, channelId) {
  const { title, published, last_vid } = videoInfo;
  const dateStr = published ? new Date(published).toLocaleDateString('fa-IR', { year: 'numeric', month: 'long', day: 'numeric' }) : '';
  return [
    '🎬 ویدیو جدید در یوتیوب',
    '━━━━━━━━━━━━━━━━━━━━',
    `📺 کانال: ${channelName}`,
    `🎥 عنوان: ${title || 'بدون عنوان'}`,
    dateStr ? `📅 انتشار: ${dateStr}` : null,
    `🔗 لینک: https://youtu.be/${last_vid}`,
    `👤 مشاهده کانال: https://youtube.com/channel/${channelId}`,
  ].filter(Boolean).join('\n');
}

// ═══════════════════════════════════════════════════════════════
// JWT و Auth
// ═══════════════════════════════════════════════════════════════
async function createJWT(payload, secret) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const h = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).replace(/=+$/, '');
  const p = btoa(JSON.stringify({ ...payload, iat: Math.floor(Date.now() / 1000) })).replace(/=+$/, '');
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(`${h}.${p}`));
  const s = btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${h}.${p}.${s}`;
}

async function verifyJWT(token, secret) {
  try {
    const [h, p, s] = token.split('.');
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    const sig = Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
    return await crypto.subtle.verify('HMAC', key, sig, enc.encode(`${h}.${p}`));
  } catch { return false; }
}

async function authenticate(request, secret) {
  const token = getCookie(request, 'token');
  return token ? verifyJWT(token, secret) : false;
}

function getCookie(request, name) {
  const cookies = request.headers.get('Cookie') || '';
  const match = cookies.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...extra } });
}

// ═══════════════════════════════════════════════════════════════
// رابط کاربری (UI) - بدون تغییر
// ═══════════════════════════════════════════════════════════════
const GLOBAL_STYLES = `
@import url('https://cdn.jsdelivr.net/gh/rastikerdar/vazirmatn@v33.003/Vazirmatn-font-face.css');
:root {
  --bg: #f8fafc;
  --surface: #ffffff;
  --text: #0f172a;
  --text-muted: #64748b;
  --primary: #2563eb;
  --primary-hover: #1d4ed8;
  --border: #e2e8f0;
  --danger: #ef4444;
  --success: #10b981;
  --warning: #f59e0b;
  --shadow: 0 4px 6px -1px rgb(0 0 0 / 0.1), 0 2px 4px -2px rgb(0 0 0 / 0.1);
}
[data-theme="dark"] {
  --bg: #0f172a;
  --surface: #1e293b;
  --text: #f1f5f9;
  --text-muted: #94a3b8;
  --primary: #3b82f6;
  --primary-hover: #2563eb;
  --border: #334155;
  --danger: #f87171;
  --success: #34d399;
  --warning: #fbbf24;
  --shadow: 0 4px 6px -1px rgb(0 0 0 / 0.5), 0 2px 4px -2px rgb(0 0 0 / 0.5);
}
* { box-sizing: border-box; margin: 0; padding: 0; }
body {
  font-family: 'Vazirmatn', system-ui, -apple-system, sans-serif;
  background-color: var(--bg);
  color: var(--text);
  line-height: 1.6;
  transition: background-color 0.3s ease, color 0.3s ease;
  min-height: 100vh;
  display: flex;
  flex-direction: column;
}
.container { width: 100%; max-width: 900px; margin: 0 auto; padding: 2rem 1rem; }
.header {
  display: flex; justify-content: space-between; align-items: center;
  margin-bottom: 2rem; padding-bottom: 1rem; border-bottom: 1px solid var(--border);
}
.header h1 { font-size: 1.5rem; font-weight: 700; display: flex; align-items: center; gap: 0.75rem; }
.icon { width: 20px; height: 20px; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; fill: none; }
.icon-lg { width: 24px; height: 24px; }
.theme-toggle {
  background: var(--surface); border: 1px solid var(--border); color: var(--text);
  padding: 0.5rem; border-radius: 0.5rem; cursor: pointer;
  display: flex; align-items: center; justify-content: center; transition: all 0.2s ease;
}
.theme-toggle:hover { background: var(--border); }
.card {
  background: var(--surface); border: 1px solid var(--border); border-radius: 0.75rem;
  padding: 1.5rem; margin-bottom: 1.5rem; box-shadow: var(--shadow);
  transition: background-color 0.3s ease, border-color 0.3s ease;
}
.card-title { font-size: 1.1rem; font-weight: 600; margin-bottom: 1rem; display: flex; align-items: center; gap: 0.5rem; }
.form-group { margin-bottom: 1rem; }
textarea, input[type="password"] {
  width: 100%; background: var(--bg); border: 1px solid var(--border); color: var(--text);
  border-radius: 0.5rem; padding: 0.75rem; font-family: 'Vazirmatn', monospace; font-size: 0.95rem;
  transition: border-color 0.2s ease, box-shadow 0.2s ease;
}
textarea:focus, input[type="password"]:focus { outline: none; border-color: var(--primary); box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.1); }
textarea { min-height: 160px; direction: ltr; text-align: left; resize: vertical; }
.btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 0.5rem;
  background: var(--primary); color: white; border: none; padding: 0.75rem 1.5rem;
  border-radius: 0.5rem; font-weight: 500; font-family: inherit; cursor: pointer;
  transition: background-color 0.2s ease; width: 100%;
}
.btn:hover { background: var(--primary-hover); }
.btn:disabled { opacity: 0.6; cursor: not-allowed; }
.btn-outline { background: transparent; border: 1px solid var(--border); color: var(--text); }
.btn-outline:hover { background: var(--border); }
.btn-danger {
  background: transparent; color: var(--danger); border: 1px solid var(--danger);
  padding: 0.4rem 0.8rem; font-size: 0.85rem; width: auto;
}
.btn-danger:hover { background: var(--danger); color: white; }
.stats-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 1rem; margin-bottom: 1.5rem; }
.stat-item {
  background: var(--surface); border: 1px solid var(--border); border-radius: 0.75rem;
  padding: 1rem; display: flex; align-items: center; gap: 1rem;
}
.stat-icon {
  width: 40px; height: 40px; border-radius: 0.5rem;
  background: rgba(37, 99, 235, 0.1); color: var(--primary);
  display: flex; align-items: center; justify-content: center;
}
.stat-value { font-size: 1.5rem; font-weight: 700; }
.stat-label { font-size: 0.85rem; color: var(--text-muted); }
.channel-list { display: flex; flex-direction: column; gap: 0.75rem; }
.channel-item {
  background: var(--surface); border: 1px solid var(--border); border-radius: 0.75rem;
  padding: 1rem; display: flex; justify-content: space-between; align-items: center;
  transition: border-color 0.2s ease;
}
.channel-item:hover { border-color: var(--primary); }
.channel-info { display: flex; flex-direction: column; gap: 0.25rem; }
.channel-name { font-weight: 600; font-size: 1rem; }
.channel-id {
  font-family: monospace; font-size: 0.8rem; color: var(--text-muted);
  direction: ltr; text-align: left; background: var(--bg);
  padding: 0.2rem 0.5rem; border-radius: 0.25rem; display: inline-block; width: fit-content;
}
.channel-last { font-size: 0.8rem; color: var(--text-muted); margin-top: 0.25rem; }
.res-item { padding: 0.75rem; border-radius: 0.5rem; margin-top: 0.5rem; display: flex; align-items: center; gap: 0.5rem; font-size: 0.9rem; }
.res-item.success { background: rgba(16, 185, 129, 0.1); color: var(--success); border: 1px solid rgba(16, 185, 129, 0.2); }
.res-item.duplicate { background: rgba(245, 158, 11, 0.1); color: var(--warning); border: 1px solid rgba(245, 158, 11, 0.2); }
.res-item.error { background: rgba(239, 68, 68, 0.1); color: var(--danger); border: 1px solid rgba(239, 68, 68, 0.2); }
.loader { display: none; text-align: center; padding: 2rem; }
.loader.on { display: block; }
.spinner {
  width: 36px; height: 36px; border: 3px solid var(--border);
  border-top-color: var(--primary); border-radius: 50%;
  animation: spin 0.8s linear infinite; margin: 0 auto 1rem;
}
@keyframes spin { to { transform: rotate(360deg); } }
.toast {
  position: fixed; bottom: 2rem; left: 50%;
  transform: translateX(-50%) translateY(100px);
  background: var(--surface); color: var(--text); border: 1px solid var(--border);
  padding: 0.75rem 1.5rem; border-radius: 0.5rem;
  box-shadow: 0 10px 15px -3px rgb(0 0 0 / 0.1);
  display: flex; align-items: center; gap: 0.5rem; opacity: 0;
  transition: all 0.3s cubic-bezier(0.68, -0.55, 0.265, 1.55); z-index: 1000;
}
.toast.show { transform: translateX(-50%) translateY(0); opacity: 1; }
.toast.err { border-color: var(--danger); color: var(--danger); }
.hint { font-size: 0.85rem; color: var(--text-muted); margin-top: 0.5rem; padding-right: 0.5rem; border-right: 2px solid var(--primary); }
.hint ul { margin-top: 0.5rem; padding-right: 1.2rem; }
.hint li { margin-bottom: 0.25rem; }
.hint code { background: var(--bg); padding: 0.1rem 0.3rem; border-radius: 0.25rem; font-family: monospace; direction: ltr; display: inline-block; }
.empty-state { text-align: center; padding: 2rem; color: var(--text-muted); }
`;

function getLoginHTML() {
  return `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>ورود به پنل مدیریت</title>
<style>${GLOBAL_STYLES}</style>
<script>
const savedTheme = localStorage.getItem('theme') || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
document.documentElement.setAttribute('data-theme', savedTheme);
</script>
</head>
<body>
<div class="container" style="max-width: 400px; margin-top: 10vh;">
<div class="card">
<div style="text-align: center; margin-bottom: 1.5rem;">
<svg class="icon icon-lg" style="width: 48px; height: 48px; color: var(--primary); margin-bottom: 0.5rem;" viewBox="0 0 24 24">
<rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect>
<path d="M7 11V7a5 5 0 0 1 10 0v4"></path>
</svg>
<h1 style="font-size: 1.25rem;">ورود ادمین</h1>
</div>
<form id="loginForm">
<div class="form-group">
<input type="password" id="password" placeholder="رمز عبور را وارد کنید" required autocomplete="current-password">
</div>
<button type="submit" class="btn">
<svg class="icon" viewBox="0 0 24 24"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"></path><polyline points="10 17 15 12 10 7"></polyline><line x1="15" y1="12" x2="3" y2="12"></line></svg>
ورود به پنل
</button>
</form>
<p id="errorMsg" style="color: var(--danger); text-align: center; margin-top: 1rem; font-size: 0.9rem; display: none;"></p>
</div>
<button class="theme-toggle" id="themeToggle" style="margin: 0 auto;" aria-label="تغییر تم">
<svg class="icon sun-icon" viewBox="0 0 24 24"><circle cx="12" cy="12" r="5"></circle><line x1="12" y1="1" x2="12" y2="3"></line><line x1="12" y1="21" x2="12" y2="23"></line><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line><line x1="1" y1="12" x2="3" y2="12"></line><line x1="21" y1="12" x2="23" y2="12"></line><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line></svg>
<svg class="icon moon-icon" viewBox="0 0 24 24" style="display: none;"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg>
</button>
</div>
<script>
const themeToggle = document.getElementById('themeToggle');
const sunIcon = themeToggle.querySelector('.sun-icon');
const moonIcon = themeToggle.querySelector('.moon-icon');
function updateThemeIcon(theme) {
  if (theme === 'dark') { sunIcon.style.display = 'none'; moonIcon.style.display = 'block'; }
  else { sunIcon.style.display = 'block'; moonIcon.style.display = 'none'; }
}
const currentTheme = document.documentElement.getAttribute('data-theme');
updateThemeIcon(currentTheme);
themeToggle.addEventListener('click', () => {
  const newTheme = currentTheme === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', newTheme);
  localStorage.setItem('theme', newTheme);
  updateThemeIcon(newTheme);
});
document.getElementById('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const pass = document.getElementById('password').value;
  const errorMsg = document.getElementById('errorMsg');
  try {
    const res = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pass })
    });
    if (res.ok) { window.location.href = '/admin'; }
    else {
      const data = await res.json();
      errorMsg.textContent = data.error || 'خطا در ورود';
      errorMsg.style.display = 'block';
    }
  } catch (err) {
    errorMsg.textContent = 'خطای شبکه';
    errorMsg.style.display = 'block';
  }
});
</script>
</body>
</html>`;
}

function getDashboardHTML() {
  return `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>پنل مدیریت ربات یوتیوب</title>
<style>${GLOBAL_STYLES}</style>
<script>
const savedTheme = localStorage.getItem('theme') || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
document.documentElement.setAttribute('data-theme', savedTheme);
</script>
</head>
<body>
<div class="container">
<div class="header">
<h1>
<svg class="icon icon-lg" viewBox="0 0 24 24" style="color: var(--danger);">
<path d="M22.54 6.42a2.78 2.78 0 0 0-1.94-2C18.88 4 12 4 12 4s-6.88 0-8.6.46a2.78 2.78 0 0 0-1.94 2A29 29 0 0 0 1 11.75a29 29 0 0 0 .46 5.33A2.78 2.78 0 0 0 3.4 19c1.72.46 8.6.46 8.6.46s6.88 0 8.6-.46a2.78 2.78 0 0 0 1.94-2 29 29 0 0 0 .46-5.25 29 29 0 0 0-.46-5.33z"></path>
<polygon points="9.75 15.02 15.5 11.75 9.75 8.48 9.75 15.02" fill="currentColor" stroke="none"></polygon>
</svg>
مدیریت ربات یوتیوب به بله
</h1>
<button class="theme-toggle" id="themeToggle" aria-label="تغییر تم">
<svg class="icon sun-icon" viewBox="0 0 24 24"><circle cx="12" cy="12" r="5"></circle><line x1="12" y1="1" x2="12" y2="3"></line><line x1="12" y1="21" x2="12" y2="23"></line><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line><line x1="1" y1="12" x2="3" y2="12"></line><line x1="21" y1="12" x2="23" y2="12"></line><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line></svg>
<svg class="icon moon-icon" viewBox="0 0 24 24" style="display: none;"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg>
</button>
</div>
<div class="stats-grid">
<div class="stat-item">
<div class="stat-icon">
<svg class="icon" viewBox="0 0 24 24"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><path d="M23 21v-2a4 4 0 0 0-3-3.87"></path><path d="M16 3.13a4 4 0 0 1 0 7.75"></path></svg>
</div>
<div>
<div class="stat-value" id="subCount">0</div>
<div class="stat-label">کاربران فعال</div>
</div>
</div>
<div class="stat-item">
<div class="stat-icon" style="background: rgba(239, 68, 68, 0.1); color: var(--danger);">
<svg class="icon" viewBox="0 0 24 24"><rect x="2" y="2" width="20" height="20" rx="2.18" ry="2.18"></rect><line x1="7" y1="2" x2="7" y2="22"></line><line x1="17" y1="2" x2="17" y2="22"></line><line x1="2" y1="12" x2="22" y2="12"></line><line x1="2" y1="7" x2="7" y2="7"></line><line x1="2" y1="17" x2="7" y2="17"></line><line x1="17" y1="17" x2="22" y2="17"></line><line x1="17" y1="7" x2="22" y2="7"></line></svg>
</div>
<div>
<div class="stat-value" id="channelCount">0</div>
<div class="stat-label">کانال‌های تحت نظر</div>
</div>
</div>
</div>
<div class="card">
<div class="card-title">
<svg class="icon" viewBox="0 0 24 24" style="color: var(--success);"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
افزودن کانال یوتیوب
</div>
<div class="hint">
آدرس کانال‌ها را وارد کنید (هر کدام در یک خط). فرمت‌های قابل قبول:
<ul>
<li><code>@ChannelName</code></li>
<li><code>https://youtube.com/@ChannelName</code></li>
<li><code>https://youtube.com/channel/UC...</code></li>
<li><code>UC...</code> (Channel ID مستقیم)</li>
</ul>
</div>
<div class="form-group" style="margin-top: 1rem;">
<textarea id="channelInputs" placeholder="@MrBeast&#10;https://www.youtube.com/@PewDiePie&#10;UCq-Fj5jknLsUf-MWSy4_brA"></textarea>
</div>
<button id="addBtn" class="btn">
<svg class="icon" viewBox="0 0 24 24"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
پردازش و افزودن (حداکثر ۲۰ کانال)
</button>
<div class="loader" id="loader">
<div class="spinner"></div>
<p style="color: var(--text-muted);">در حال دریافت اطلاعات کانال‌ها...</p>
</div>
<div id="resultsArea"></div>
</div>
<div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 1rem;">
<h2 style="font-size: 1.1rem; font-weight: 600;">کانال‌های فعال</h2>
<button id="refreshBtn" class="btn btn-outline" style="width: auto; padding: 0.5rem 1rem;">
<svg class="icon" viewBox="0 0 24 24"><polyline points="23 4 23 10 17 10"></polyline><polyline points="1 20 1 14 7 14"></polyline><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path></svg>
بروزرسانی
</button>
</div>
<div id="channelList" class="channel-list"></div>
</div>
<div id="toast" class="toast">
<svg class="icon" id="toastIcon" viewBox="0 0 24 24"></svg>
<span id="toastMsg"></span>
</div>
<script>
const themeToggle = document.getElementById('themeToggle');
const sunIcon = themeToggle.querySelector('.sun-icon');
const moonIcon = themeToggle.querySelector('.moon-icon');
function updateThemeIcon(theme) {
  if (theme === 'dark') { sunIcon.style.display = 'none'; moonIcon.style.display = 'block'; }
  else { sunIcon.style.display = 'block'; moonIcon.style.display = 'none'; }
}
const currentTheme = document.documentElement.getAttribute('data-theme');
updateThemeIcon(currentTheme);
themeToggle.addEventListener('click', () => {
  const newTheme = currentTheme === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', newTheme);
  localStorage.setItem('theme', newTheme);
  updateThemeIcon(newTheme);
});
async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'خطای ناشناخته');
  return data;
}
function esc(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}
function showToast(msg, isError = false) {
  const toast = document.getElementById('toast');
  const toastMsg = document.getElementById('toastMsg');
  const toastIcon = document.getElementById('toastIcon');
  toastMsg.textContent = msg;
  toast.className = 'toast show' + (isError ? ' err' : '');
  if (isError) {
    toastIcon.innerHTML = '<circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line>';
    toastIcon.style.color = 'var(--danger)';
  } else {
    toastIcon.innerHTML = '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline>';
    toastIcon.style.color = 'var(--success)';
  }
  setTimeout(() => { toast.classList.remove('show'); }, 4000);
}
async function loadData() {
  try {
    const data = await api('GET', '/api/channels');
    document.getElementById('subCount').textContent = data.subscriberCount;
    document.getElementById('channelCount').textContent = data.channels.length;
    const listEl = document.getElementById('channelList');
    if (data.channels.length === 0) {
      listEl.innerHTML = '<div class="empty-state">هیچ کانالی ثبت نشده است.</div>';
      return;
    }
    listEl.innerHTML = data.channels.map(c => \`
      <div class="channel-item">
        <div class="channel-info">
          <div class="channel-name">\${esc(c.name || 'نامشخص')}</div>
          <div class="channel-id">\${c.yt_id}</div>
          <div class="channel-last">آخرین ویدیو: \${c.last_vid || '—'}</div>
        </div>
        <button class="btn btn-danger" data-id="\${c.yt_id}" data-name="\${esc(c.name || '')}">
          <svg class="icon" viewBox="0 0 24 24" style="width:16px;height:16px;"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
          حذف
        </button>
      </div>
    \`).join('');
    document.querySelectorAll('.btn-danger').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!confirm(\`آیا از حذف کانال "\${btn.dataset.name}" اطمینان دارید؟\`)) return;
        try {
          await api('DELETE', \`/api/channels?yt_id=\${btn.dataset.id}\`);
          showToast('کانال با موفقیت حذف شد');
          loadData();
        } catch (e) {
          showToast(e.message, true);
        }
      });
    });
  } catch (e) {
    showToast(e.message, true);
  }
}
document.getElementById('addBtn').addEventListener('click', async () => {
  const raw = document.getElementById('channelInputs').value;
  const inputs = raw.split('\\n').map(s => s.trim()).filter(s => s);
  if (inputs.length === 0) { showToast('حداقل یک آدرس وارد کنید', true); return; }
  if (inputs.length > 20) { showToast('حداکثر ۲۰ کانال در هر درخواست مجاز است', true); return; }
  const loader = document.getElementById('loader');
  const addBtn = document.getElementById('addBtn');
  const resultsArea = document.getElementById('resultsArea');
  loader.classList.add('on');
  addBtn.disabled = true;
  resultsArea.innerHTML = '';
  try {
    const data = await api('POST', '/api/channels', { inputs });
    showToast(data.message);
    resultsArea.innerHTML = data.results.map(r => {
      let icon = '';
      if (r.status === 'success') {
        icon = '<svg class="icon" viewBox="0 0 24 24" style="color:var(--success)"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg>';
      } else if (r.status === 'duplicate') {
        icon = '<svg class="icon" viewBox="0 0 24 24" style="color:var(--warning)"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>';
      } else {
        icon = '<svg class="icon" viewBox="0 0 24 24" style="color:var(--danger)"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg>';
      }
      return \`
        <div class="res-item \${r.status}">
          \${icon}
          <div>
            <strong>\${esc(r.input)}</strong>
            \${r.name ? \`<span style="color:var(--text-muted)"> → \${esc(r.name)}</span>\` : ''}
            <span style="font-size:0.85rem; opacity:0.8">(\${r.message})</span>
          </div>
        </div>
      \`;
    }).join('');
    document.getElementById('channelInputs').value = '';
    loadData();
  } catch (e) {
    showToast(e.message, true);
  } finally {
    loader.classList.remove('on');
    addBtn.disabled = false;
  }
});
document.getElementById('refreshBtn').addEventListener('click', loadData);
loadData();
</script>
</body>
</html>`;
}
