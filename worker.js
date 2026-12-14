// ═══════════════════════════════════════════════════════════════
// ربات اطلاع‌رسانی یوتیوب به بله - نسخه Enterprise (Chat-Only, Free Plan Optimized)
// ═══════════════════════════════════════════════════════════════

const CONFIG = {
  BATCH_SIZE: 15,
  MAX_ADD_BATCH: 20,
  FETCH_TIMEOUT: 8000,
  STATE_KEY: 'bot_state',
  BACKUP_VERSION: 2,
  SESSION_TTL: 300,
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    
    if (request.method === 'POST' && (url.pathname === '/webhook' || url.pathname === '/')) {
      try {
        const update = await request.json();
        
        // Callback query handler
        if (update.callback_query) {
          await handleCallbackQuery(env, update.callback_query);
          return new Response('OK', { status: 200 });
        }
        
        if (!update.message) return new Response('OK', { status: 200 });
        
        const chatId = String(update.message.chat.id);
        const text = (update.message.text || '').trim();
        const document = update.message.document;
        
        // Check session
        const session = await getSession(env, chatId);
        if (session) {
          if (session.action === 'waiting_channels') {
            await handleAddChannels(env, chatId, text);
            await clearSession(env, chatId);
            return new Response('OK', { status: 200 });
          }
        }
        
        const isAdmin = await checkAdminStatus(env, chatId);
        
        // Admin login
        if (!isAdmin && text === env.ADMIN_PASS) {
          await setAdminStatus(env, chatId, true);
          await showAdminMenu(env, chatId);
          return new Response('OK', { status: 200 });
        }
        
        // Public commands
        if (text === '/start') {
          await handleStart(env, chatId);
          return new Response('OK', { status: 200 });
        }
        
        // Admin commands
        if (isAdmin) {
          if (text === '/menu' || text === '/admin') {
            await showAdminMenu(env, chatId);
            return new Response('OK', { status: 200 });
          }
          
          if (text === '/status') {
            await handleStatus(env, chatId);
            return new Response('OK', { status: 200 });
          }
          
          if (text === '/add') {
            await handleAddMode(env, chatId);
            return new Response('OK', { status: 200 });
          }
          
          if (text.startsWith('/add ')) {
            await handleAddChannels(env, chatId, text);
            return new Response('OK', { status: 200 });
          }
          
          if (text === '/list') {
            await handleListChannels(env, chatId);
            return new Response('OK', { status: 200 });
          }
          
          if (text.startsWith('/del ')) {
            await handleDeleteChannel(env, chatId, text);
            return new Response('OK', { status: 200 });
          }
          
          if (text === '/backup') {
            await handleBackup(env, chatId);
            return new Response('OK', { status: 200 });
          }
          
          if (text === '/restore') {
            const targetDoc = document || update.message.reply_to_message?.document;
            if (targetDoc) {
              await handleRestore(env, chatId, targetDoc.file_id);
            } else {
              await sendToBale(env.BALE_TOKEN, chatId, '❌ لطفاً فایل بکاپ را ارسال کنید یا روی آن Reply زده و /restore بزنید.');
            }
            return new Response('OK', { status: 200 });
          }
          
          if (text === '/notify on' || text === '/notify off') {
            await handleNotifyToggle(env, chatId, text);
            return new Response('OK', { status: 200 });
          }
          
          if (text === '/logout') {
            await setAdminStatus(env, chatId, false);
            await sendToBale(env.BALE_TOKEN, chatId, '🚪 از حالت ادمین خارج شدید.');
            return new Response('OK', { status: 200 });
          }
        }
        
        return new Response('OK', { status: 200 });
      } catch (e) {
        console.error('[WEBHOOK ERROR]', e);
        return new Response('OK', { status: 200 });
      }
    }
    
    return new Response('Bot is running.', { status: 200 });
  },
  
  async scheduled(event, env, ctx) {
    const state = await getState(env);
    if (state.notificationsEnabled === false) return;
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
        
        const thumbnailUrl = info.thumbnail || `https://img.youtube.com/vi/${info.last_vid}/hqdefault.jpg`;
        const captionText = buildVideoCaption(channel.name, info, channel.yt_id);
        
        for (const chatId of state.subscribers) {
          if (subrequestsUsed >= 48) break;
          if (invalidSubs.has(chatId)) continue;
          
          try {
            await sendPhotoToBale(env.BALE_TOKEN, chatId, thumbnailUrl, captionText);
            subrequestsUsed++;
          } catch (photoErr) {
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
        console.error(`[CRON] Error in ${channel.yt_id}:`, e);
      }
    }
    
    if (invalidSubs.size > 0) {
      state.subscribers = state.subscribers.filter(id => !invalidSubs.has(id));
      stateChanged = true;
    }
    
    state.lastCheckedIndex = endIdx >= state.channels.length ? 0 : endIdx;
    state.lastCronRun = Date.now();
    stateChanged = true;
    
    if (stateChanged) {
      await saveState(env, state);
    }
  }
};

// ═══════════════════════════════════════════════════════════════
// State Management
// ═══════════════════════════════════════════════════════════════

async function getState(env) {
  const raw = await env.YOUTUBE_BALE_DB.get(CONFIG.STATE_KEY);
  if (!raw) return { 
    channels: [], 
    subscribers: [], 
    lastCheckedIndex: 0, 
    notificationsEnabled: true,
    lastCronRun: 0
  };
  try { 
    const parsed = JSON.parse(raw);
    if (parsed.notificationsEnabled === undefined) parsed.notificationsEnabled = true;
    if (parsed.lastCronRun === undefined) parsed.lastCronRun = 0;
    return parsed; 
  } catch { 
    return { 
      channels: [], 
      subscribers: [], 
      lastCheckedIndex: 0, 
      notificationsEnabled: true,
      lastCronRun: 0
    }; 
  }
}

async function saveState(env, state) {
  await env.YOUTUBE_BALE_DB.put(CONFIG.STATE_KEY, JSON.stringify(state));
}

// ═══════════════════════════════════════════════════════════════
// Session Management
// ═══════════════════════════════════════════════════════════════

async function getSession(env, chatId) {
  const key = `session_${chatId}`;
  const val = await env.YOUTUBE_BALE_DB.get(key);
  if (!val) return null;
  try {
    return JSON.parse(val);
  } catch {
    return null;
  }
}

async function setSession(env, chatId, action) {
  const key = `session_${chatId}`;
  await env.YOUTUBE_BALE_DB.put(key, JSON.stringify({ action }), { 
    expirationTtl: CONFIG.SESSION_TTL 
  });
}

async function clearSession(env, chatId) {
  const key = `session_${chatId}`;
  await env.YOUTUBE_BALE_DB.delete(key);
}

// ═══════════════════════════════════════════════════════════════
// Admin Status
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
// Callback Query Handler
// ═══════════════════════════════════════════════════════════════

async function handleCallbackQuery(env, callbackQuery) {
  const chatId = String(callbackQuery.message.chat.id);
  const messageId = callbackQuery.message.message_id;
  const data = callbackQuery.data;
  
  const isAdmin = await checkAdminStatus(env, chatId);
  if (!isAdmin) {
    await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id, '❌ دسترسی ندارید');
    return;
  }
  
  try {
    if (data === 'menu:main') {
      await showAdminMenu(env, chatId, messageId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id);
    } else if (data === 'menu:status') {
      await handleStatus(env, chatId, messageId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id);
    } else if (data === 'menu:add') {
      await handleAddMode(env, chatId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id, '📝 آدرس کانال‌ها را ارسال کنید');
    } else if (data === 'menu:list') {
      await handleListChannels(env, chatId, messageId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id);
    } else if (data.startsWith('del:')) {
      const channelId = data.substring(4);
      await handleDeleteChannel(env, chatId, `/del ${channelId}`, messageId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id, '✅ حذف شد');
    } else if (data === 'menu:backup') {
      await handleBackup(env, chatId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id, '📦 در حال ارسال بکاپ...');
    } else if (data === 'notify:on' || data === 'notify:off') {
      await handleNotifyToggle(env, chatId, `/notify ${data.split(':')[1]}`, messageId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id);
    } else if (data === 'menu:logout') {
      await setAdminStatus(env, chatId, false);
      await editMessage(env.BALE_TOKEN, chatId, messageId, '🚪 از حالت ادمین خارج شدید.');
      await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id);
    }
  } catch (e) {
    console.error('[CALLBACK ERROR]', e);
    await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id, '❌ خطا');
  }
}

// ═══════════════════════════════════════════════════════════════
// Admin Commands
// ═══════════════════════════════════════════════════════════════

async function handleStart(env, chatId) {
  const state = await getState(env);
  if (!state.subscribers.includes(chatId)) {
    state.subscribers.push(chatId);
    await saveState(env, state);
  }
  
  const text = 
    '✅ *ربات با موفقیت فعال شد!*\n\n' +
    'به محض انتشار ویدیو جدید در کانال‌های ثبت‌شده، به شما اطلاع خواهیم داد.\n\n' +
    '🎬 *ویژگی‌ها:*\n' +
    '• ارسال تامنیل ویدیو\n' +
    '• نمایش مدت زمان ویدیو\n' +
    '• اطلاع‌رسانی فوری\n\n' +
    '💡 اگر ادمین هستید، رمز عبور را ارسال کنید.';
  
  await sendToBale(env.BALE_TOKEN, chatId, text);
}

async function showAdminMenu(env, chatId, messageId = null) {
  const state = await getState(env);
  const text = 
    '👑 *پنل مدیریت*\n' +
    '━━━━━━━━━━━━━━━━━━━━\n' +
    `📺 کانال‌ها: ${state.channels.length}\n` +
    `👥 کاربران: ${state.subscribers.length}\n` +
    `🔔 اعلان‌ها: ${state.notificationsEnabled ? '✅ روشن' : '❌ خاموش'}\n\n` +
    'یکی از گزینه‌ها را انتخاب کنید:';
  
  const keyboard = {
    inline_keyboard: [
      [
        { text: '📊 وضعیت سلامت', callback_data: 'menu:status' },
        { text: '➕ افزودن کانال', callback_data: 'menu:add' }
      ],
      [
        { text: '📋 لیست کانال‌ها', callback_data: 'menu:list' },
        { text: '📦 بکاپ', callback_data: 'menu:backup' }
      ],
      [
        { text: state.notificationsEnabled ? '🔕 خاموش کردن اعلان' : '🔔 روشن کردن اعلان', 
          callback_data: state.notificationsEnabled ? 'notify:off' : 'notify:on' }
      ],
      [
        { text: '🚪 خروج از ادمین', callback_data: 'menu:logout' }
      ]
    ]
  };
  
  if (messageId) {
    await editMessage(env.BALE_TOKEN, chatId, messageId, text, keyboard);
  } else {
    await sendToBale(env.BALE_TOKEN, chatId, text, keyboard);
  }
}

async function handleStatus(env, chatId, messageId = null) {
  const state = await getState(env);
  
  let kvStatus = '✅ متصل';
  try {
    await env.YOUTUBE_BALE_DB.get('health_check');
  } catch (e) {
    kvStatus = '❌ خطا';
  }
  
  let webhookStatus = '❌ نامشخص';
  let webhookUrl = 'نامشخص';
  try {
    const webhookInfo = await getWebhookInfo(env.BALE_TOKEN);
    webhookUrl = webhookInfo.url || 'تنظیم نشده';
    webhookStatus = webhookInfo.url ? '✅ فعال' : '❌ تنظیم نشده';
  } catch (e) {
    webhookStatus = '❌ خطا';
  }
  
  const lastCron = state.lastCronRun ? 
    new Date(state.lastCronRun).toLocaleString('fa-IR') : 
    'هنوز اجرا نشده';
  
  const text = 
    '📊 *وضعیت سلامت ربات*\n' +
    '━━━━━━━━━━━━━━━━━━━━\n\n' +
    `💾 وضعیت KV: ${kvStatus}\n` +
    `🔗 وضعیت Webhook: ${webhookStatus}\n` +
    `🌐 آدرس Webhook:\n\`${webhookUrl}\`\n\n` +
    `📺 تعداد کانال‌ها: ${state.channels.length}\n` +
    `👥 تعداد کاربران: ${state.subscribers.length}\n` +
    `🔔 اعلان‌ها: ${state.notificationsEnabled ? '✅ روشن' : '❌ خاموش'}\n\n` +
    `⏰ آخرین اجرای Cron:\n${lastCron}\n\n` +
    `📍 ایندکس فعلی: ${state.lastCheckedIndex || 0}`;
  
  const keyboard = {
    inline_keyboard: [
      [{ text: '🔄 بروزرسانی', callback_data: 'menu:status' }],
      [{ text: '🔙 بازگشت به منو', callback_data: 'menu:main' }]
    ]
  };
  
  if (messageId) {
    await editMessage(env.BALE_TOKEN, chatId, messageId, text, keyboard);
  } else {
    await sendToBale(env.BALE_TOKEN, chatId, text, keyboard);
  }
}

async function handleAddMode(env, chatId) {
  await setSession(env, chatId, 'waiting_channels');
  
  const text = 
    '📝 *افزودن کانال*\n' +
    '━━━━━━━━━━━━━━━━━━━━\n\n' +
    'آدرس کانال‌ها را ارسال کنید (هر کدام در یک خط).\n\n' +
    '*فرمت‌های قابل قبول:*\n' +
    '• `@ChannelName`\n' +
    '• `https://youtube.com/@ChannelName`\n' +
    '• `https://youtube.com/channel/UC...`\n' +
    '• `UC...` (Channel ID مستقیم)\n\n' +
    '⏳ منتظر ارسال شما هستم...';
  
  const keyboard = {
    inline_keyboard: [
      [{ text: '❌ لغو', callback_data: 'menu:main' }]
    ]
  };
  
  await sendToBale(env.BALE_TOKEN, chatId, text, keyboard);
}

async function handleAddChannels(env, chatId, text) {
  const args = text.replace('/add', '').trim();
  if (!args) {
    await sendToBale(env.BALE_TOKEN, chatId, '❌ فرمت اشتباه.');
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
      results.push({ input, status: 'success', msg: 'اضافه شد', name: info?.name });
    } catch (e) {
      results.push({ input, status: 'error', msg: e.message });
    }
  }
  
  await saveState(env, state);
  
  const successCount = results.filter(r => r.status === 'success').length;
  const report = results.map(r => {
    if (r.status === 'success') return `✅ ${r.input} → ${r.name}`;
    if (r.status === 'duplicate') return `⚠️ ${r.input} (تکراری)`;
    return `❌ ${r.input}: ${r.msg}`;
  }).join('\n');
  
  const keyboard = {
    inline_keyboard: [
      [{ text: '📋 لیست کانال‌ها', callback_data: 'menu:list' }],
      [{ text: '🔙 بازگشت به منو', callback_data: 'menu:main' }]
    ]
  };
  
  await sendToBale(env.BALE_TOKEN, chatId, `📊 *نتیجه:*\n${report}\n\n*کل موفق:* ${successCount}`, keyboard);
}

async function handleListChannels(env, chatId, messageId = null) {
  const state = await getState(env);
  
  if (!state.channels.length) {
    const text = '📭 لیست کانال‌ها خالی است.';
    const keyboard = {
      inline_keyboard: [
        [{ text: '➕ افزودن کانال', callback_data: 'menu:add' }],
        [{ text: '🔙 بازگشت به منو', callback_data: 'menu:main' }]
      ]
    };
    
    if (messageId) {
      await editMessage(env.BALE_TOKEN, chatId, messageId, text, keyboard);
    } else {
      await sendToBale(env.BALE_TOKEN, chatId, text, keyboard);
    }
    return;
  }
  
  const text = `📋 *کانال‌های تحت نظر* (${state.channels.length}):\n\n` +
    state.channels.map((c, i) => 
      `${i + 1}. *${c.name}*\n\`${c.yt_id}\``
    ).join('\n\n');
  
  const buttons = state.channels.slice(0, 50).map(c => [
    { text: `❌ حذف ${c.name.substring(0, 20)}`, callback_data: `del:${c.yt_id}` }
  ]);
  
  buttons.push([{ text: '🔙 بازگشت به منو', callback_data: 'menu:main' }]);
  
  const keyboard = { inline_keyboard: buttons };
  
  if (messageId) {
    await editMessage(env.BALE_TOKEN, chatId, messageId, text, keyboard);
  } else {
    await sendToBale(env.BALE_TOKEN, chatId, text, keyboard);
  }
}

async function handleDeleteChannel(env, chatId, text, messageId = null) {
  const id = text.replace('/del', '').trim();
  if (!id) {
    await sendToBale(env.BALE_TOKEN, chatId, '❌ آیدی کانال را وارد کنید.');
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
  
  if (messageId) {
    await handleListChannels(env, chatId, messageId);
  } else {
    await sendToBale(env.BALE_TOKEN, chatId, `✅ کانال "${exists.name}" حذف شد.`);
  }
}

async function handleNotifyToggle(env, chatId, text, messageId = null) {
  const state = await getState(env);
  const enable = text.includes('on');
  state.notificationsEnabled = enable;
  await saveState(env, state);
  
  if (messageId) {
    await showAdminMenu(env, chatId, messageId);
  } else {
    const statusText = enable ? '🔔 اعلان‌ها روشن شدند' : '🔕 اعلان‌ها خاموش شدند';
    await sendToBale(env.BALE_TOKEN, chatId, statusText);
  }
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
    
    const blob = new Blob([jsonStr], { type: 'application/json' });
    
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
    const fileRes = await fetchWithTimeout(`https://tapi.bale.ai/bot${env.BALE_TOKEN}/getFile?file_id=${fileId}`);
    if (!fileRes.ok) throw new Error('GetFile failed');
    const fileData = await fileRes.json();
    const filePath = fileData.result?.file_path;
    if (!filePath) throw new Error('No file path');
    
    const downloadRes = await fetchWithTimeout(`https://tapi.bale.ai/file/bot${env.BALE_TOKEN}/${filePath}`);
    if (!downloadRes.ok) throw new Error('Download failed');
    const content = await downloadRes.text();
    
    const backup = JSON.parse(content);
    if (!backup.data || !Array.isArray(backup.data.channels)) {
      throw new Error('Invalid backup structure');
    }
    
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
// YouTube Functions
// ═══════════════════════════════════════════════════════════════

async function resolveChannelId(input) {
  if (/^UC[a-zA-Z0-9_-]{22}$/.test(input)) return input;
  
  let url = input;
  if (url.startsWith('@')) url = `https://www.youtube.com/${url}`;
  else if (!url.startsWith('http')) url = `https://www.youtube.com/${url}`;
  
  const channelMatch = url.match(/\/channel\/(UC[a-zA-Z0-9_-]{22})/);
  if (channelMatch) return channelMatch[1];
  
  const res = await fetchWithTimeout(url, {
    headers: { 
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Accept-Language': 'en-US,en;q=0.9'
    },
    redirect: 'follow'
  });
  
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  
  const finalUrl = res.url;
  const finalMatch = finalUrl.match(/\/channel\/(UC[a-zA-Z0-9_-]{22})/);
  if (finalMatch) return finalMatch[1];
  
  const html = await res.text();
  
  const patterns = [
    /"channelId":"(UC[a-zA-Z0-9_-]{22})"/,
    /"externalId":"(UC[a-zA-Z0-9_-]{22})"/,
    /"browseId":"(UC[a-zA-Z0-9_-]{22})"/,
    /canonicalBaseUrl":"\/channel\/(UC[a-zA-Z0-9_-]{22})"/,
    /<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[a-zA-Z0-9_-]{22})"/,
    /<meta itemprop="channelId" content="(UC[a-zA-Z0-9_-]{22})"/,
    /"vanityChannelUrl":".*?\/channel\/(UC[a-zA-Z0-9_-]{22})"/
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
    
    const thumbnailMatch = entry.match(/<media:thumbnail url="(.*?)"/);
    const thumbnail = thumbnailMatch ? thumbnailMatch[1] : null;
    
    const durationMatch = entry.match(/yt:duration="(\d+)"/);
    const duration = durationMatch ? parseInt(durationMatch[1]) : null;
    
    if (videoId) {
      entries.push({ videoId, title, published, publishedTs, thumbnail, duration });
    }
  }
  
  entries.sort((a, b) => b.publishedTs - a.publishedTs);
  const latest = entries[0] || null;
  
  return {
    name,
    last_vid: latest?.videoId || null,
    title: latest?.title || null,
    published: latest?.published || null,
    publishedTs: latest?.publishedTs || 0,
    thumbnail: latest?.thumbnail || null,
    duration: latest?.duration || null
  };
}

function buildVideoCaption(channelName, videoInfo, channelId) {
  const { title, published, last_vid, duration } = videoInfo;
  const dateStr = published ? new Date(published).toLocaleDateString('fa-IR', { 
    year: 'numeric', month: 'long', day: 'numeric' 
  }) : '';
  
  const durationStr = duration ? formatDuration(duration) : '';
  
  return [
    '🎬 *ویدیو جدید در یوتیوب*',
    '━━━━━━━━━━━━━━━━━━━━',
    `📺 کانال: ${channelName}`,
    `🎥 عنوان: ${title || 'بدون عنوان'}`,
    dateStr ? `📅 انتشار: ${dateStr}` : null,
    durationStr ? `⏱ مدت: ${durationStr}` : null,
    '',
    `🔗 https://youtu.be/${last_vid}`,
    `👤 https://youtube.com/channel/${channelId}`,
  ].filter(Boolean).join('\n');
}

function formatDuration(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  
  if (h > 0) {
    return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  }
  return `${m}:${s.toString().padStart(2, '0')}`;
}

// ═══════════════════════════════════════════════════════════════
// Bale API Functions
// ═══════════════════════════════════════════════════════════════

async function sendToBale(token, chatId, text, keyboard = null) {
  const url = `https://tapi.bale.ai/bot${token}/sendMessage`;
  const body = {
    chat_id: chatId,
    text: text,
    parse_mode: 'Markdown'
  };
  
  if (keyboard) {
    body.reply_markup = keyboard;
  }
  
  const res = await fetchWithTimeout(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const err = new Error(data.description || 'Send failed');
    err.permanent = /chat not found|user not found|forbidden|blocked|invalid chat/i.test(data.description || '');
    throw err;
  }
  
  return true;
}

async function sendPhotoToBale(token, chatId, photoUrl, caption, keyboard = null) {
  const url = `https://tapi.bale.ai/bot${token}/sendPhoto`;
  const body = {
    chat_id: chatId,
    photo: photoUrl,
    caption: caption,
    parse_mode: 'Markdown'
  };
  
  if (keyboard) {
    body.reply_markup = keyboard;
  }
  
  const res = await fetchWithTimeout(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.description || 'Photo Send Failed');
  }
  
  return true;
}

async function editMessage(token, chatId, messageId, text, keyboard = null) {
  const url = `https://tapi.bale.ai/bot${token}/editMessageText`;
  const body = {
    chat_id: chatId,
    message_id: messageId,
    text: text,
    parse_mode: 'Markdown'
  };
  
  if (keyboard) {
    body.reply_markup = keyboard;
  }
  
  const res = await fetchWithTimeout(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.description || 'Edit Failed');
  }
  
  return true;
}

async function answerCallbackQuery(token, callbackQueryId, text = null) {
  const url = `https://tapi.bale.ai/bot${token}/answerCallbackQuery`;
  const body = { callback_query_id: callbackQueryId };
  
  if (text) {
    body.text = text;
  }
  
  const res = await fetchWithTimeout(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  
  if (!res.ok) {
    console.error('Failed to answer callback query');
  }
  
  return true;
}

async function getWebhookInfo(token) {
  const url = `https://tapi.bale.ai/bot${token}/getWebhookInfo`;
  const res = await fetchWithTimeout(url);
  if (!res.ok) throw new Error('Failed to get webhook info');
  const data = await res.json();
  return data.result;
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
