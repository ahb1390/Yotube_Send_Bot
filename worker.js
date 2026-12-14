// ═══════════════════════════════════════════════════════════════
// ربات اطلاع‌رسانی یوتیوب به بله - نسخه Enterprise (Chat-Only, Free Plan Optimized)
// ═══════════════════════════════════════════════════════════════

const CONFIG = {
  BATCH_SIZE: 15,         // کاهش کمی نسبت به قبل برای ایمنی بیشتر در برابر محدودیت subrequest
  MAX_ADD_BATCH: 20,      // حداکثر تعداد کانال قابل افزودن در یک دستور /add
  FETCH_TIMEOUT: 8000,    // تایم‌اوت درخواست‌ها (میلی‌ثانیه)
  STATE_KEY: 'bot_state', // کلید ذخیره وضعیت در KV
  BACKUP_VERSION: 2,      // نسخه فرمت بکاپ (برای سازگاری آینده)
};

export default {
  // ───────────────────────────────────────────────────────────
  // ۱. مدیریت درخواست‌های HTTP (فقط Webhook بله)
  // ───────────────────────────────────────────────────────────
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    
    // فقط POST به مسیر اصلی یا /webhook پذیرفته می‌شود
    if (request.method === 'POST' && (url.pathname === '/webhook' || url.pathname === '/')) {
      try {
        const update = await request.json();
        
        // بررسی اینکه آیا پیام از طرف یک کاربر است
        if (!update.message) return new Response('OK', { status: 200 });

        const chatId = String(update.message.chat.id);
        const text = (update.message.text || '').trim();
        const document = update.message.document; // برای ریستور بکاپ
        
        // --- منطق ادمین ---
        const isAdmin = await checkAdminStatus(env, chatId);

        // ۱. ورود ادمین با رمز
        if (!isAdmin && text === env.ADMIN_PASS) {
          await setAdminStatus(env, chatId, true);
          await sendToBale(env.BALE_TOKEN, chatId, 
            '👑 خوش آمدید ادمین!\n' +
            '━━━━━━━━━━━━━━━━━━━━\n' +
            'دستورات موجود:\n' +
            '/add <آدرس> : افزودن کانال\n' +
            '/list : نمایش کانال‌ها\n' +
            '/del <ID> : حذف کانال\n' +
            '/backup : گرفتن بکاپ (JSON)\n' +
            '/restore : بازیابی بکاپ (ارسال فایل)\n' +
            '/notify on/off : روشن/خاموش کردن اعلان‌ها\n' +
            '/logout : خروج از حالت ادمین\n' +
            '/help : راهنما'
          );
          return new Response('OK', { status: 200 });
        }

        // ۲. دستورات عمومی (برای همه کاربران)
        if (text === '/start') {
          const state = await getState(env);
          if (!state.subscribers.includes(chatId)) {
            state.subscribers.push(chatId);
            await saveState(env, state);
          }
          await sendToBale(env.BALE_TOKEN, chatId,
            '✅ ربات با موفقیت فعال شد!\n' +
            'به محض انتشار ویدیو جدید در کانال‌های ثبت‌شده، به شما اطلاع خواهیم داد.'
          );
          return new Response('OK', { status: 200 });
        }

        if (text === '/help') {
          await sendToBale(env.BALE_TOKEN, chatId,
            'ℹ️ راهنمای ربات:\n' +
            '• /start : فعال‌سازی ربات\n' +
            '• اگر ادمین هستید، رمز عبور را وارد کنید.\n' +
            '• برای دریافت بکاپ یا مدیریت، نیاز به دسترسی ادمین دارید.'
          );
          return new Response('OK', { status: 200 });
        }

        // ۳. دستورات خاص ادمین
        if (isAdmin) {
          if (text === '/logout') {
            await setAdminStatus(env, chatId, false);
            await sendToBale(env.BALE_TOKEN, chatId, '🚪 از حالت ادمین خارج شدید.');
            return new Response('OK', { status: 200 });
          }

          if (text.startsWith('/add')) {
            await handleAddChannels(env, chatId, text);
            return new Response('OK', { status: 200 });
          }

          if (text === '/list') {
            await handleListChannels(env, chatId);
            return new Response('OK', { status: 200 });
          }

          if (text.startsWith('/del')) {
            await handleDeleteChannel(env, chatId, text);
            return new Response('OK', { status: 200 });
          }

          if (text === '/backup') {
            await handleBackup(env, chatId);
            return new Response('OK', { status: 200 });
          }

          if (text === '/restore' && document) {
             // اگر کاربر فایل را با کپشن /restore فرستاد
             await handleRestore(env, chatId, document.file_id);
             return new Response('OK', { status: 200 });
          }
          
          // پشتیبانی از Reply روی فایل برای ریستور
          if (text === '/restore' && !document && update.message.reply_to_message?.document) {
             await handleRestore(env, chatId, update.message.reply_to_message.document.file_id);
             return new Response('OK', { status: 200 });
          }

          if (text === '/restore' && !document && !update.message.reply_to_message?.document) {
             await sendToBale(env.BALE_TOKEN, chatId, '❌ لطفاً فایل بکاپ را ارسال کنید یا روی آن Reply نموده و /restore را بزنید.');
             return new Response('OK', { status: 200 });
          }

          if (text === '/notify on') {
            const state = await getState(env);
            state.notificationsEnabled = true;
            await saveState(env, state);
            await sendToBale(env.BALE_TOKEN, chatId, '🔔 اعلان‌ها روشن شدند.');
            return new Response('OK', { status: 200 });
          }

          if (text === '/notify off') {
            const state = await getState(env);
            state.notificationsEnabled = false;
            await saveState(env, state);
            await sendToBale(env.BALE_TOKEN, chatId, '🔕 اعلان‌ها خاموش شدند.');
            return new Response('OK', { status: 200 });
          }
        }

        return new Response('OK', { status: 200 });

      } catch (e) {
        console.error('[WEBHOOK ERROR]', e);
        return new Response('OK', { status: 200 });
      }
    }

    // پاسخ به درخواست‌های GET (برای تست سلامت یا مرورگر)
    return new Response('Bot is running via Bale Webhook. Use Chat Commands.', { status: 200 });
  },

  // ───────────────────────────────────────────────────────────
  // ۲. کرون جاب (بررسی ویدیوها و ارسال اعلان)
  // ───────────────────────────────────────────────────────────
  async scheduled(event, env, ctx) {
    const state = await getState(env);
    
    // اگر اعلان‌ها خاموش هستند، هیچ کاری نکن
    if (state.notificationsEnabled === false) return;

    if (!state.channels.length || !state.subscribers.length) return;

    const startIdx = state.lastCheckedIndex || 0;
    const endIdx = Math.min(startIdx + CONFIG.BATCH_SIZE, state.channels.length);
    const batch = state.channels.slice(startIdx, endIdx);

    let stateChanged = false;
    let subrequestsUsed = 1; // 1 for reading state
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

        // ویدیو جدید پیدا شد!
        const videoUrl = `https://youtu.be/${info.last_vid}`;
        const thumbnailUrl = `https://img.youtube.com/vi/${info.last_vid}/hqdefault.jpg`;
        
        const captionText = buildCaption(channel.name, info, channel.yt_id);

        // تلاش برای ارسال عکس + کپشن
        let photoSent = false;
        for (const chatId of state.subscribers) {
          if (subrequestsUsed >= 48) break; 
          if (invalidSubs.has(chatId)) continue;

          try {
            // ابتدا سعی می‌کنیم عکس را با کپشن بفرستیم
            await sendBalePhotoWithCaption(env.BALE_TOKEN, chatId, thumbnailUrl, captionText);
            subrequestsUsed++;
            photoSent = true;
          } catch (photoErr) {
            // اگر ارسال عکس خطا داد (مثلاً لینک عکس خراب بود یا API محدودیت داشت)
            // fallback به ارسال متن ساده
            try {
              await sendToBale(env.BALE_TOKEN, chatId, captionText);
              subrequestsUsed++;
            } catch (textErr) {
              subrequestsUsed++;
              if (textErr.permanent) invalidSubs.add(chatId);
            }
          }
        }

        channel.last_vid = info.last_vid;
        channel.lastPublishedTs = info.publishedTs || Date.now();
        stateChanged = true;
      } catch (e) {
        console.error(`[CRON] Error in channel ${channel.yt_id}:`, e);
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
// توابع کمکی ادمین و وضعیت
// ═══════════════════════════════════════════════════════════════

async function checkAdminStatus(env, chatId) {
  const key = `admin_${chatId}`;
  const val = await env.YOUTUBE_BALE_DB.get(key);
  return val === 'true';
}

async function setAdminStatus(env, chatId, isAdmin) {
  const key = `admin_${chatId}`;
  if (isAdmin) {
    await env.YOUTUBE_BALE_DB.put(key, 'true');
  } else {
    await env.YOUTUBE_BALE_DB.delete(key);
  }
}

// ═══════════════════════════════════════════════════════════════
// توابع مدیریت دیتابیس (Single JSON State)
// ═══════════════════════════════════════════════════════════════

async function getState(env) {
  const raw = await env.YOUTUBE_BALE_DB.get(CONFIG.STATE_KEY);
  if (!raw) return { channels: [], subscribers: [], lastCheckedIndex: 0, notificationsEnabled: true };
  try { 
    const parsed = JSON.parse(raw);
    // اطمینان از وجود فیلدهای جدید برای backward compatibility
    if (parsed.notificationsEnabled === undefined) parsed.notificationsEnabled = true;
    return parsed; 
  } catch { 
    return { channels: [], subscribers: [], lastCheckedIndex: 0, notificationsEnabled: true }; 
  }
}

async function saveState(env, state) {
  await env.YOUTUBE_BALE_DB.put(CONFIG.STATE_KEY, JSON.stringify(state));
}

// ═══════════════════════════════════════════════════════════════
// دستورات ادمین (Handler Functions)
// ═══════════════════════════════════════════════════════════════

async function handleAddChannels(env, chatId, text) {
  const args = text.replace('/add', '').trim();
  if (!args) {
    await sendToBale(env.BALE_TOKEN, chatId, '❌ فرمت اشتباه.\nمثال: /add https://youtube.com/@MrBeast');
    return;
  }

  const inputs = args.split('\n').map(s => s.trim()).filter(s => s);
  if (inputs.length > CONFIG.MAX_ADD_BATCH) {
    await sendToBale(env.BALE_TOKEN, chatId, `⚠️ حداکثر ${CONFIG.MAX_ADD_BATCH} کانال مجاز است.`);
    return;
  }

  await sendToBale(env.BALE_TOKEN, chatId, '⏳ در حال پردازش...');

  const state = await getState(env);
  const results = [];

  for (const input of inputs) {
    try {
      const channelId = await resolveChannelId(input);
      if (!channelId) {
        results.push({ input, status: 'error', msg: 'یافت نشد' });
        continue;
      }
      if (state.channels.find(c => c.yt_id === channelId)) {
        results.push({ input, status: 'duplicate', msg: 'تکراری' });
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
      results.push({ input, status: 'success', msg: 'اضافه شد' });
    } catch (e) {
      results.push({ input, status: 'error', msg: e.message });
    }
  }

  await saveState(env, state);
  
  const successCount = results.filter(r => r.status === 'success').length;
  const report = results.map(r => `${r.status === 'success' ? '✅' : r.status === 'duplicate' ? '⚠️' : '❌'} ${r.input}: ${r.msg}`).join('\n');
  
  await sendToBale(env.BALE_TOKEN, chatId, `📊 نتیجه:\n${report}\n\nکل موفق: ${successCount}`);
}

async function handleListChannels(env, chatId) {
  const state = await getState(env);
  if (!state.channels.length) {
    await sendToBale(env.BALE_TOKEN, chatId, '📭 لیست کانال‌ها خالی است.');
    return;
  }

  const list = state.channels.map((c, index) => 
    `${index + 1}. ${c.name}\n   ID: ${c.yt_id}\n   Last Vid: ${c.last_vid || 'None'}`
  ).join('\n\n');

  await sendToBale(env.BALE_TOKEN, chatId, `📋 کانال‌های تحت نظر (${state.channels.length}):\n\n${list}\n\n💡 برای حذف: /del <ID>`);
}

async function handleDeleteChannel(env, chatId, text) {
  const id = text.replace('/del', '').trim();
  if (!id) {
    await sendToBale(env.BALE_TOKEN, chatId, '❌ آیدی کانال را وارد کنید.\nمثال: /del UCxxxxx');
    return;
  }

  const state = await getState(env);
  const exists = state.channels.find(c => c.yt_id === id);
  if (!exists) {
    await sendToBale(env.BALE_TOKEN, chatId, '❌ کانالی با این آیدی یافت نشد.');
    return;
  }

  state.channels = state.channels.filter(c => c.yt_id !== id);
  await saveState(env, state);
  await sendToBale(env.BALE_TOKEN, chatId, `✅ کانال "${exists.name}" حذف شد.`);
}

async function handleBackup(env, chatId) {
  await sendToBale(env.BALE_TOKEN, chatId, '⏳ در حال تهیه بکاپ...');
  try {
    const state = await getState(env);
    const backupData = {
      version: CONFIG.BACKUP_VERSION,
      timestamp: new Date().toISOString(),
      data: state
    };
    
    const jsonStr = JSON.stringify(backupData, null, 2);
    const fileName = `youtube-bale-backup-${Date.now()}.json`;
    
    // ساخت Blob برای ارسال به عنوان Document
    const blob = new Blob([jsonStr], { type: 'application/json' });
    
    // استفاده از FormData برای آپلود فایل به API بله
    const formData = new FormData();
    formData.append('chat_id', chatId);
    formData.append('caption', '📦 بکاپ ربات یوتیوب\nبرای بازیابی: فایل را ارسال کنید و /restore را بزنید.');
    formData.append('document', blob, fileName);

    const res = await fetchWithTimeout(`https://tapi.bale.ai/bot${env.BALE_TOKEN}/sendDocument`, {
      method: 'POST',
      body: formData
    });

    if (!res.ok) throw new Error('Failed to send document');
    
    await sendToBale(env.BALE_TOKEN, chatId, '✅ بکاپ با موفقیت ارسال شد.');
  } catch (e) {
    console.error(e);
    await sendToBale(env.BALE_TOKEN, chatId, `❌ خطا در بکاپ: ${e.message}`);
  }
}

async function handleRestore(env, chatId, fileId) {
  await sendToBale(env.BALE_TOKEN, chatId, '⏳ در حال بازیابی بکاپ...');
  try {
    // ۱. دریافت مسیر فایل
    const fileRes = await fetchWithTimeout(`https://tapi.bale.ai/bot${env.BALE_TOKEN}/getFile?file_id=${fileId}`);
    if (!fileRes.ok) throw new Error('GetFile failed');
    const fileData = await fileRes.json();
    const filePath = fileData.result?.file_path;
    if (!filePath) throw new Error('No file path');

    // ۲. دانلود محتوا
    const downloadRes = await fetchWithTimeout(`https://tapi.bale.ai/file/bot${env.BALE_TOKEN}/${filePath}`);
    if (!downloadRes.ok) throw new Error('Download failed');
    const content = await downloadRes.text();

    // ۳. پارس و اعتبارسنجی
    const backup = JSON.parse(content);
    if (!backup.data || !Array.isArray(backup.data.channels)) {
      throw new Error('Invalid backup structure');
    }

    // ۴. ذخیره در KV
    await saveState(env, backup.data);
    
    await sendToBale(env.BALE_TOKEN, chatId, 
      `✅ بکاپ با موفقیت بازیابی شد.\n` +
      `📅 تاریخ بکاپ: ${new Date(backup.timestamp).toLocaleString('fa-IR')}\n` +
      `📺 تعداد کانال‌ها: ${backup.data.channels.length}\n` +
      `👥 تعداد کاربران: ${backup.data.subscribers.length}`
    );
  } catch (e) {
    console.error(e);
    await sendToBale(env.BALE_TOKEN, chatId, `❌ خطا در بازیابی: ${e.message}`);
  }
}

// ═══════════════════════════════════════════════════════════════
// توابع یوتیوب (بدون تغییر اساسی)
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
  throw new Error('Channel ID not found');
}

async function fetchChannelInfo(channelId) {
  const rssUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`;
  const res = await fetchWithTimeout(rssUrl);
  if (!res.ok) throw new Error(`RSS HTTP ${res.status}`);
  const xml = await res.text();

  const nameMatch = xml.match(/<name>(.*?)<\/name>/);
  const name = nameMatch ? nameMatch[1] : 'Unknown';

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
// توابع ارسال به بله (بهبود یافته برای عکس و متن)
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

// تابع جدید: ارسال عکس با کپشن
async function sendBalePhotoWithCaption(token, chatId, photoUrl, caption) {
  const url = `https://tapi.bale.ai/bot${token}/sendPhoto`;
  const res = await fetchWithTimeout(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      photo: photoUrl, // بله از URL عکس پشتیبانی می‌کند
      caption: caption,
      parse_mode: 'Markdown' // اختیاری، اگر می‌خواهید متن بوتولد باشد
    }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.description || 'Photo Send Failed');
  }
  return true;
}

function buildCaption(channelName, videoInfo, channelId) {
  const { title, published, last_vid } = videoInfo;
  const dateStr = published ? new Date(published).toLocaleDateString('fa-IR', { year: 'numeric', month: 'long', day: 'numeric' }) : '';
  
  return [
    '🎬 *ویدیو جدید در یوتیوب*',
    '━━━━━━━━━━━━━━━━━━━━',
    `📺 کانال: ${channelName}`,
    `🎥 عنوان: ${title || 'بدون عنوان'}`,
    dateStr ? `📅 انتشار: ${dateStr}` : null,
    `🔗 لینک: https://youtu.be/${last_vid}`,
    `👤 کانال: https://youtube.com/channel/${channelId}`,
  ].filter(Boolean).join('\n');
}
