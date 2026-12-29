// ═══════════════════════════════════════════════════════════════
// Yotube_Send_Bot - Multi-Plan Edition (v4)
// Plans: Channel, Friends, Admins
// ═══════════════════════════════════════════════════════════════

const CONFIG = {
  BATCH_SIZE: 15,
  FETCH_TIMEOUT: 8000,
  SESSION_TTL: 300,
  ADMIN_SESSION_TTL: 86400,
  DELIVERY_BATCH_SIZE: 5,
  MAX_SUBREQUESTS: 45,
  CRON_INTERVAL: 300000,
  PAGE_SIZE: 10,
};

const KV_KEYS = {
  CONFIG: 'config',
  OWNER: 'owner',
  ADMIN: (id) => `admin:${id}`,
  ADMIN_SESSION: (id) => `admin_session:${id}`,
  ADMIN_REQUEST: (id) => `admin_request:${id}`,
  FRIEND: (id) => `friend:${id}`,
  YT_CHANNEL: (id) => `yt_channel:${id}`,
  YT_CHANNELS_LIST: 'yt_channels_list',
  DELIVERY_JOB: (id) => `delivery_job:${id}`,
  DELIVERY_JOBS_LIST: 'delivery_jobs_list',
  USER_SESSION: (id) => `user_session:${id}`,
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    
    if (request.method === 'POST' && (url.pathname === '/webhook' || url.pathname === '/')) {
      try {
        const update = await request.json();
        
        if (update.callback_query) {
          await handleCallbackQuery(env, update.callback_query);
          return new Response('OK', { status: 200 });
        }
        
        if (!update.message) return new Response('OK', { status: 200 });
        
        const message = update.message;
        const chatId = String(message.chat.id);
        const chatType = message.chat.type;
        const text = (message.text || '').trim();
        const document = message.document;
        
        await routeMessage(env, chatId, chatType, text, document, message);
        
        return new Response('OK', { status: 200 });
      } catch (e) {
        console.error('[WEBHOOK ERROR]', e);
        return new Response('OK', { status: 200 });
      }
    }
    
    return new Response('Bot is running.', { status: 200 });
  },

  async scheduled(event, env, ctx) {
    await runCron(env);
  }
};

// ═══════════════════════════════════════════════════════════════
// Migration from v3 (bot_state) to v4 (multi-plan)
// ═══════════════════════════════════════════════════════════════
async function migrateIfNeeded(env) {
  const oldState = await env.YOUTUBE_BALE_DB.get('bot_state');
  if (!oldState) return;
  
  try {
    const parsed = JSON.parse(oldState);
    
    const existingOwner = await env.YOUTUBE_BALE_DB.get(KV_KEYS.OWNER);
    const existingConfig = await env.YOUTUBE_BALE_DB.get(KV_KEYS.CONFIG);
    if (existingOwner && existingConfig) {
      await env.YOUTUBE_BALE_DB.delete('bot_state');
      return;
    }
    
    if (parsed.adminChatId) {
      await env.YOUTUBE_BALE_DB.put(KV_KEYS.OWNER, JSON.stringify({
        chatId: parsed.adminChatId,
        createdAt: Date.now()
      }));
    }
    
    if (parsed.channels && Array.isArray(parsed.channels)) {
      const channelIds = [];
      for (const ch of parsed.channels) {
        await env.YOUTUBE_BALE_DB.put(
          KV_KEYS.YT_CHANNEL(ch.yt_id),
          JSON.stringify({
            yt_id: ch.yt_id,
            name: ch.name || 'نامشخص',
            last_vid: ch.last_vid || '',
            lastPublishedTs: ch.lastPublishedTs || Date.now(),
            added_at: ch.added_at || Date.now()
          })
        );
        channelIds.push(ch.yt_id);
      }
      await env.YOUTUBE_BALE_DB.put(KV_KEYS.YT_CHANNELS_LIST, JSON.stringify(channelIds));
    }
    
    const config = {
      plan: 'admins',
      notificationsEnabled: parsed.notificationsEnabled !== false,
      lastCronRun: parsed.lastCronRun || 0,
      lastCheckedIndex: parsed.lastCheckedIndex || 0,
      channelDestination: null,
      createdAt: Date.now()
    };
    
    await env.YOUTUBE_BALE_DB.put(KV_KEYS.CONFIG, JSON.stringify(config));
    await env.YOUTUBE_BALE_DB.delete('bot_state');
    
  } catch (e) {
    console.error('[MIGRATION ERROR]', e);
  }
}

// ═══════════════════════════════════════════════════════════════
// Config Management
// ═══════════════════════════════════════════════════════════════
async function getConfig(env) {
  await migrateIfNeeded(env);
  const raw = await env.YOUTUBE_BALE_DB.get(KV_KEYS.CONFIG);
  if (!raw) {
    const defaultConfig = {
      plan: 'friends',
      notificationsEnabled: true,
      lastCronRun: 0,
      lastCheckedIndex: 0,
      channelDestination: null,
      createdAt: Date.now()
    };
    await env.YOUTUBE_BALE_DB.put(KV_KEYS.CONFIG, JSON.stringify(defaultConfig));
    return defaultConfig;
  }
  return JSON.parse(raw);
}

async function saveConfig(env, config) {
  await env.YOUTUBE_BALE_DB.put(KV_KEYS.CONFIG, JSON.stringify(config));
}

// ═══════════════════════════════════════════════════════════════
// Owner Management
// ═══════════════════════════════════════════════════════════════
async function getOwner(env) {
  const raw = await env.YOUTUBE_BALE_DB.get(KV_KEYS.OWNER);
  return raw ? JSON.parse(raw) : null;
}

async function setOwner(env, chatId) {
  await env.YOUTUBE_BALE_DB.put(KV_KEYS.OWNER, JSON.stringify({
    chatId,
    createdAt: Date.now()
  }));
}

// ═══════════════════════════════════════════════════════════════
// Admin Management
// ═══════════════════════════════════════════════════════════════
async function getAdmin(env, chatId) {
  const raw = await env.YOUTUBE_BALE_DB.get(KV_KEYS.ADMIN(chatId));
  return raw ? JSON.parse(raw) : null;
}

async function saveAdmin(env, chatId, admin) {
  await env.YOUTUBE_BALE_DB.put(KV_KEYS.ADMIN(chatId), JSON.stringify(admin));
}

async function deleteAdmin(env, chatId) {
  await env.YOUTUBE_BALE_DB.delete(KV_KEYS.ADMIN(chatId));
  await env.YOUTUBE_BALE_DB.delete(KV_KEYS.ADMIN_SESSION(chatId));
}

async function listAdmins(env) {
  const admins = [];
  let cursor = null;
  
  do {
    const list = await env.YOUTUBE_BALE_DB.list({ prefix: 'admin:', cursor, limit: 100 });
    for (const key of list.keys) {
      const raw = await env.YOUTUBE_BALE_DB.get(key.name);
      if (raw) admins.push(JSON.parse(raw));
    }
    cursor = list.cursor;
  } while (cursor);
  
  return admins;
}

// ═══════════════════════════════════════════════════════════════
// Session Management
// ═══════════════════════════════════════════════════════════════
async function getAdminSession(env, chatId) {
  const raw = await env.YOUTUBE_BALE_DB.get(KV_KEYS.ADMIN_SESSION(chatId));
  return raw ? JSON.parse(raw) : null;
}

async function setAdminSession(env, chatId) {
  await env.YOUTUBE_BALE_DB.put(KV_KEYS.ADMIN_SESSION(chatId), JSON.stringify({
    loginAt: Date.now()
  }), { expirationTtl: CONFIG.ADMIN_SESSION_TTL });
}

async function clearAdminSession(env, chatId) {
  await env.YOUTUBE_BALE_DB.delete(KV_KEYS.ADMIN_SESSION(chatId));
}

async function getAdminRequest(env, chatId) {
  const raw = await env.YOUTUBE_BALE_DB.get(KV_KEYS.ADMIN_REQUEST(chatId));
  return raw ? JSON.parse(raw) : null;
}

async function saveAdminRequest(env, chatId, request) {
  await env.YOUTUBE_BALE_DB.put(KV_KEYS.ADMIN_REQUEST(chatId), JSON.stringify(request));
}

async function deleteAdminRequest(env, chatId) {
  await env.YOUTUBE_BALE_DB.delete(KV_KEYS.ADMIN_REQUEST(chatId));
}

async function listAdminRequests(env) {
  const requests = [];
  let cursor = null;
  
  do {
    const list = await env.YOUTUBE_BALE_DB.list({ prefix: 'admin_request:', cursor, limit: 100 });
    for (const key of list.keys) {
      const raw = await env.YOUTUBE_BALE_DB.get(key.name);
      if (raw) requests.push(JSON.parse(raw));
    }
    cursor = list.cursor;
  } while (cursor);
  
  return requests;
}

// ═══════════════════════════════════════════════════════════════
// Friend Management
// ═══════════════════════════════════════════════════════════════
async function getFriend(env, chatId) {
  const raw = await env.YOUTUBE_BALE_DB.get(KV_KEYS.FRIEND(chatId));
  return raw ? JSON.parse(raw) : null;
}

async function saveFriend(env, chatId, friend) {
  await env.YOUTUBE_BALE_DB.put(KV_KEYS.FRIEND(chatId), JSON.stringify(friend));
}

async function deleteFriend(env, chatId) {
  await env.YOUTUBE_BALE_DB.delete(KV_KEYS.FRIEND(chatId));
}

async function listFriends(env) {
  const friends = [];
  let cursor = null;
  
  do {
    const list = await env.YOUTUBE_BALE_DB.list({ prefix: 'friend:', cursor, limit: 100 });
    for (const key of list.keys) {
      const raw = await env.YOUTUBE_BALE_DB.get(key.name);
      if (raw) friends.push(JSON.parse(raw));
    }
    cursor = list.cursor;
  } while (cursor);
  
  return friends;
}

// ═══════════════════════════════════════════════════════════════
// YouTube Channel Management
// ═══════════════════════════════════════════════════════════════
async function getYTChannel(env, ytId) {
  const raw = await env.YOUTUBE_BALE_DB.get(KV_KEYS.YT_CHANNEL(ytId));
  return raw ? JSON.parse(raw) : null;
}

async function saveYTChannel(env, ytId, channel) {
  await env.YOUTUBE_BALE_DB.put(KV_KEYS.YT_CHANNEL(ytId), JSON.stringify(channel));
}

async function deleteYTChannel(env, ytId) {
  await env.YOUTUBE_BALE_DB.delete(KV_KEYS.YT_CHANNEL(ytId));
  
  const listRaw = await env.YOUTUBE_BALE_DB.get(KV_KEYS.YT_CHANNELS_LIST);
  if (listRaw) {
    const list = JSON.parse(listRaw);
    const newList = list.filter(id => id !== ytId);
    await env.YOUTUBE_BALE_DB.put(KV_KEYS.YT_CHANNELS_LIST, JSON.stringify(newList));
  }
}

async function addYTChannelToList(env, ytId) {
  const listRaw = await env.YOUTUBE_BALE_DB.get(KV_KEYS.YT_CHANNELS_LIST);
  const list = listRaw ? JSON.parse(listRaw) : [];
  if (!list.includes(ytId)) {
    list.push(ytId);
    await env.YOUTUBE_BALE_DB.put(KV_KEYS.YT_CHANNELS_LIST, JSON.stringify(list));
  }
}

async function getYTChannelsList(env) {
  const raw = await env.YOUTUBE_BALE_DB.get(KV_KEYS.YT_CHANNELS_LIST);
  return raw ? JSON.parse(raw) : [];
}

async function getYTChannelBatch(env, ytIds) {
  const channels = [];
  for (const ytId of ytIds) {
    const ch = await getYTChannel(env, ytId);
    if (ch) channels.push(ch);
  }
  return channels;
}

// ═══════════════════════════════════════════════════════════════
// Delivery Job Management
// ═══════════════════════════════════════════════════════════════
async function getDeliveryJob(env, jobId) {
  const raw = await env.YOUTUBE_BALE_DB.get(KV_KEYS.DELIVERY_JOB(jobId));
  return raw ? JSON.parse(raw) : null;
}

async function saveDeliveryJob(env, jobId, job) {
  await env.YOUTUBE_BALE_DB.put(KV_KEYS.DELIVERY_JOB(jobId), JSON.stringify(job));
}

async function deleteDeliveryJob(env, jobId) {
  await env.YOUTUBE_BALE_DB.delete(KV_KEYS.DELIVERY_JOB(jobId));
}

async function getDeliveryJobsList(env) {
  const raw = await env.YOUTUBE_BALE_DB.get(KV_KEYS.DELIVERY_JOBS_LIST);
  return raw ? JSON.parse(raw) : [];
}

async function addDeliveryJobToList(env, jobId) {
  const listRaw = await env.YOUTUBE_BALE_DB.get(KV_KEYS.DELIVERY_JOBS_LIST);
  const list = listRaw ? JSON.parse(listRaw) : [];
  if (!list.includes(jobId)) {
    list.push(jobId);
    await env.YOUTUBE_BALE_DB.put(KV_KEYS.DELIVERY_JOBS_LIST, JSON.stringify(list));
  }
}

async function removeDeliveryJobFromList(env, jobId) {
  const listRaw = await env.YOUTUBE_BALE_DB.get(KV_KEYS.DELIVERY_JOBS_LIST);
  if (listRaw) {
    const list = JSON.parse(listRaw);
    const newList = list.filter(id => id !== jobId);
    await env.YOUTUBE_BALE_DB.put(KV_KEYS.DELIVERY_JOBS_LIST, JSON.stringify(newList));
  }
}

// ═══════════════════════════════════════════════════════════════
// User Session Management
// ═══════════════════════════════════════════════════════════════
async function getUserSession(env, chatId) {
  const raw = await env.YOUTUBE_BALE_DB.get(KV_KEYS.USER_SESSION(chatId));
  return raw ? JSON.parse(raw) : null;
}

async function setUserSession(env, chatId, action, data = {}) {
  await env.YOUTUBE_BALE_DB.put(KV_KEYS.USER_SESSION(chatId), JSON.stringify({ action, data, createdAt: Date.now() }), {
    expirationTtl: CONFIG.SESSION_TTL
  });
}

async function clearUserSession(env, chatId) {
  await env.YOUTUBE_BALE_DB.delete(KV_KEYS.USER_SESSION(chatId));
}

// ═══════════════════════════════════════════════════════════════
// Authentication & Authorization
// ═══════════════════════════════════════════════════════════════
async function checkAuth(env, chatId) {
  const owner = await getOwner(env);
  
  if (owner && owner.chatId === chatId) {
    const session = await getAdminSession(env, chatId);
    return { 
      role: 'owner', 
      chatId, 
      hasSession: !!session,
      session
    };
  }
  
  const admin = await getAdmin(env, chatId);
  if (admin && admin.status === 'active') {
    const session = await getAdminSession(env, chatId);
    return { 
      role: 'admin', 
      chatId, 
      hasSession: !!session,
      session,
      admin
    };
  }
  
  return { role: 'user', chatId, hasSession: false };
}

async function requireActiveAdmin(env, chatId) {
  const auth = await checkAuth(env, chatId);
  return (auth.role === 'owner' || auth.role === 'admin') && auth.hasSession;
}

async function requireOwner(env, chatId) {
  const auth = await checkAuth(env, chatId);
  return auth.role === 'owner' && auth.hasSession;
}

async function requireOwnerAccount(env, chatId) {
  const auth = await checkAuth(env, chatId);
  return auth.role === 'owner';
}

// ═══════════════════════════════════════════════════════════════
// Message Router
// ═══════════════════════════════════════════════════════════════
async function routeMessage(env, chatId, chatType, text, document, message) {
  const auth = await checkAuth(env, chatId);
  const isPrivate = chatType === 'private';
  
  const userSession = await getUserSession(env, chatId);
  if (userSession) {
    if (userSession.action === 'waiting_channels') {
      if (!await requireActiveAdmin(env, chatId)) {
        await sendToBale(env.BALE_TOKEN, chatId, '❌ دسترسی ندارید.');
        await clearUserSession(env, chatId);
        return;
      }
      await handleAddChannels(env, chatId, text);
      await clearUserSession(env, chatId);
      return;
    }
    
    if (userSession.action === 'waiting_channel_dest') {
      if (!await requireActiveAdmin(env, chatId)) {
        await sendToBale(env.BALE_TOKEN, chatId, '❌ دسترسی ندارید.');
        await clearUserSession(env, chatId);
        return;
      }
      await handleChannelDestination(env, chatId, text);
      await clearUserSession(env, chatId);
      return;
    }
    
    if (userSession.action === 'waiting_login_password') {
      await handleLoginPassword(env, chatId, text, auth);
      await clearUserSession(env, chatId);
      return;
    }
  }
  
  if (text === '/start') {
    await handleStart(env, chatId, auth, isPrivate);
    return;
  }
  
  if (text === '/stop') {
    await handleStop(env, chatId, auth);
    return;
  }
  
  if (text === '/help') {
    await handleHelp(env, chatId, auth);
    return;
  }
  
  if (isPrivate && !text.startsWith('/') && auth.role === 'user') {
    if (text === env.ADMIN_PASS) {
      await handlePasswordEntry(env, chatId);
      return;
    }
  }
  
  if (text === '/login' && isPrivate) {
    await handleLogin(env, chatId, auth);
    return;
  }
  
  if (text === '/logout' && isPrivate) {
    await handleLogout(env, chatId, auth);
    return;
  }
  
  if (auth.hasSession) {
    if (text === '📊 داشبورد') {
      await showDashboard(env, chatId);
      return;
    }
    
    if (text === '📺 کانال‌های یوتیوب') {
      await showChannelsMenu(env, chatId);
      return;
    }
    
    if (text === '🎯 پلن انتشار') {
      await showPlanMenu(env, chatId);
      return;
    }
    
    if (text === '👥 مدیریت مدیران' && auth.role === 'owner') {
      await showAdminsMenu(env, chatId);
      return;
    }
    
    if (text === '👤 مشترکان') {
      await showFriendsMenu(env, chatId);
      return;
    }
    
    if (text === '🔔 تنظیمات اعلان') {
      await showNotifyMenu(env, chatId);
      return;
    }
    
    if (text === '📦 بکاپ و بازیابی') {
      await showBackupMenu(env, chatId);
      return;
    }
    
    if (text === '🩺 سلامت ربات') {
      await handleStatus(env, chatId);
      return;
    }
    
    if (text === '🔐 حساب کاربری') {
      await showAccountMenu(env, chatId, auth);
      return;
    }
    
    if (text === '🚪 خروج') {
      await handleLogout(env, chatId, auth);
      return;
    }
    
    if (text === '/menu' || text === '/panel') {
      await showAdminPanel(env, chatId);
      return;
    }
    
    if (text === '/status') {
      await handleStatus(env, chatId);
      return;
    }
    
    if (text === '/add') {
      await handleAddMode(env, chatId);
      return;
    }
    
    if (text.startsWith('/add ')) {
      await handleAddChannels(env, chatId, text);
      return;
    }
    
    if (text === '/list') {
      await showChannelsMenu(env, chatId);
      return;
    }
    
    if (text.startsWith('/del ')) {
      await handleDeleteChannelCmd(env, chatId, text);
      return;
    }
    
    if (text === '/backup') {
      await handleBackup(env, chatId);
      return;
    }
    
    if (text === '/restore') {
      const targetDoc = document || message.reply_to_message?.document;
      if (targetDoc) {
        await handleRestore(env, chatId, targetDoc.file_id);
      } else {
        await sendToBale(env.BALE_TOKEN, chatId, '❌ لطفاً فایل بکاپ را ارسال کنید یا روی آن Reply زده و /restore را بزنید.');
      }
      return;
    }
    
    if (text === '/notify on' || text === '/notify off') {
      await handleNotifyToggle(env, chatId, text);
      return;
    }
  }
  
  if (auth.role === 'user') {
    if (text === '🔔 وضعیت اشتراک') {
      await handleFriendStatus(env, chatId);
      return;
    }
    
    if (text === '🔕 لغو اشتراک') {
      await handleStop(env, chatId, auth);
      return;
    }
    
    if (text === 'ℹ️ راهنما') {
      await handleHelp(env, chatId, auth);
      return;
    }
  }
}

// ═══════════════════════════════════════════════════════════════
// User Commands
// ═══════════════════════════════════════════════════════════════
async function handleStart(env, chatId, auth, isPrivate) {
  const config = await getConfig(env);
  
  if (auth.role === 'owner' || auth.role === 'admin') {
    if (auth.hasSession) {
      await sendToBale(env.BALE_TOKEN, chatId, '✅ خوش آمدید!\nبرای دسترسی به پنل مدیریت، از منوی زیر استفاده کنید.');
      await sendAdminKeyboard(env, chatId, auth);
    } else {
      await sendToBale(env.BALE_TOKEN, chatId, '✅ خوش آمدید!\nبرای ورود به پنل مدیریت، /login را بزنید.');
    }
    return;
  }
  
  if (config.plan === 'friends' && isPrivate) {
    const friend = await getFriend(env, chatId);
    if (!friend) {
      await saveFriend(env, chatId, {
        chatId,
        subscribedAt: Date.now(),
        active: true
      });
      await sendToBale(env.BALE_TOKEN, chatId, '✅ اشتراک شما فعال شد!\nاز این پس اعلان‌های ویدیوهای جدید را دریافت خواهید کرد.');
    } else if (!friend.active) {
      friend.active = true;
      await saveFriend(env, chatId, friend);
      await sendToBale(env.BALE_TOKEN, chatId, '✅ اشتراک شما دوباره فعال شد.');
    } else {
      await sendToBale(env.BALE_TOKEN, chatId, '✅ شما قبلاً مشترک هستید.');
    }
    
    const keyboard = {
      keyboard: [
        [{ text: '🔔 وضعیت اشتراک' }, { text: '🔕 لغو اشتراک' }],
        [{ text: 'ℹ️ راهنما' }]
      ],
      resize_keyboard: true
    };
    
    await sendToBale(env.BALE_TOKEN, chatId, 'از منوی زیر استفاده کنید:', keyboard);
  } else {
    await sendToBale(env.BALE_TOKEN, chatId, '❌ در حال حاضر اشتراک عمومی فعال نیست.');
  }
}

async function handleStop(env, chatId, auth) {
  if (auth.role !== 'user') {
    await sendToBale(env.BALE_TOKEN, chatId, '❌ این دستور فقط برای کاربران عادی است.');
    return;
  }
  
  const friend = await getFriend(env, chatId);
  if (friend && friend.active) {
    friend.active = false;
    await saveFriend(env, chatId, friend);
    await sendToBale(env.BALE_TOKEN, chatId, '✅ اشتراک شما لغو شد.');
  } else {
    await sendToBale(env.BALE_TOKEN, chatId, '❌ شما مشترک نیستید.');
  }
}

async function handleHelp(env, chatId, auth) {
  let text = '📖 *راهنمای ربات*\n\n';
  
  if (auth.hasSession) {
    text += '🔹 *دستورات مدیران:*\n' +
      '• `/menu` - پنل مدیریت\n' +
      '• `/status` - وضعیت سلامت ربات\n' +
      '• `/login` - ورود به حساب مدیریتی\n' +
      '• `/logout` - خروج از حساب مدیریتی\n' +
      '• `/add` - افزودن کانال یوتیوب\n' +
      '• `/list` - فهرست کانال‌ها\n' +
      '• `/del <id>` - حذف کانال\n' +
      '• `/backup` - تهیه بکاپ\n' +
      '• `/restore` - بازیابی بکاپ\n' +
      '• `/notify on|off` - تنظیم اعلان‌ها\n\n';
  }
  
  text += '🔹 *دستورات کاربران:*\n' +
    '• `/start` - شروع و فعال‌سازی اشتراک\n' +
    '• `/stop` - لغو اشتراک\n' +
    '• `/help` - نمایش این راهنما';
  
  await sendToBale(env.BALE_TOKEN, chatId, text);
}

async function handleFriendStatus(env, chatId) {
  const friend = await getFriend(env, chatId);
  if (!friend) {
    await sendToBale(env.BALE_TOKEN, chatId, '❌ شما مشترک نیستید.\nبرای فعال‌سازی، /start را بزنید.');
    return;
  }
  
  const status = friend.active ? '✅ فعال' : '❌ غیرفعال';
  const date = new Date(friend.subscribedAt).toLocaleDateString('fa-IR');
  
  await sendToBale(env.BALE_TOKEN, chatId, 
    `🔔 *وضعیت اشتراک*\n` +
    `━━━━━━━━━━━━━━━━━━━━\n\n` +
    `وضعیت: ${status}\n` +
    `تاریخ اشتراک: ${date}\n\n` +
    (friend.active ? '✅ شما اعلان‌های ویدیوهای جدید را دریافت می‌کنید.' : '❌ برای فعال‌سازی مجدد، /start را بزنید.')
  );
}

// ═══════════════════════════════════════════════════════════════
// Admin Authentication
// ═══════════════════════════════════════════════════════════════
async function handlePasswordEntry(env, chatId) {
  const owner = await getOwner(env);
  
  if (!owner) {
    await setOwner(env, chatId);
    await setAdminSession(env, chatId);
    await sendToBale(env.BALE_TOKEN, chatId, '✅ شما به‌عنوان Owner ثبت شدید.\nبرای دسترسی به پنل، از منوی زیر استفاده کنید.');
    await sendAdminKeyboard(env, chatId, { role: 'owner', hasSession: true });
    return;
  }
  
  const admin = await getAdmin(env, chatId);
  if (admin && admin.status === 'active') {
    await sendToBale(env.BALE_TOKEN, chatId, '✅ شما قبلاً مدیر هستید.\nبرای ورود، /login را بزنید.');
    return;
  }
  
  const existingRequest = await getAdminRequest(env, chatId);
  if (existingRequest) {
    await sendToBale(env.BALE_TOKEN, chatId, '⏳ درخواست شما قبلاً ثبت شده است.\nمنتظر تأیید Owner باشید.');
    return;
  }
  
  await saveAdminRequest(env, chatId, {
    chatId,
    requestedAt: Date.now(),
    status: 'pending'
  });
  
  await sendToBale(env.BALE_TOKEN, chatId, '⏳ درخواست شما برای عضویت مدیریتی ثبت شد.\nمنتظر تأیید Owner باشید.');
  
  await sendToBale(env.BALE_TOKEN, owner.chatId, 
    `🔔 *درخواست مدیر جدید*\n` +
    `━━━━━━━━━━━━━━━━━━━━\n\n` +
    `شناسه: \`${chatId}\`\n\n` +
    `برای بررسی به پنل مدیریت → 👥 مدیریت مدیران مراجعه کنید.`
  );
}

async function handleLogin(env, chatId, auth) {
  if (auth.hasSession) {
    await sendToBale(env.BALE_TOKEN, chatId, '✅ شما قبلاً وارد شده‌اید.');
    return;
  }
  
  if (auth.role === 'user') {
    await sendToBale(env.BALE_TOKEN, chatId, '❌ شما مدیر نیستید.\nبرای درخواست عضویت، رمز عبور را در گفت‌وگوی خصوصی ارسال کنید.');
    return;
  }
  
  await setUserSession(env, chatId, 'waiting_login_password');
  await sendToBale(env.BALE_TOKEN, chatId, '🔐 لطفاً رمز عبور را ارسال کنید:');
}

async function handleLoginPassword(env, chatId, text, auth) {
  if (text !== env.ADMIN_PASS) {
    await sendToBale(env.BALE_TOKEN, chatId, '❌ رمز اشتباه است.');
    return;
  }
  
  if (auth.role === 'user') {
    await sendToBale(env.BALE_TOKEN, chatId, '❌ شما مدیر نیستید.');
    return;
  }
  
  await setAdminSession(env, chatId);
  await sendToBale(env.BALE_TOKEN, chatId, '✅ ورود موفق.\nبرای دسترسی به پنل، از منوی زیر استفاده کنید.');
  await sendAdminKeyboard(env, chatId, auth);
}

async function handleLogout(env, chatId, auth) {
  if (!auth.hasSession) {
    await sendToBale(env.BALE_TOKEN, chatId, '❌ شما وارد نشده‌اید.');
    return;
  }
  
  await clearAdminSession(env, chatId);
  await sendToBale(env.BALE_TOKEN, chatId, '✅ با موفقیت خارج شدید.');
  
  const removeKeyboard = { remove_keyboard: true };
  await sendToBale(env.BALE_TOKEN, chatId, 'برای ورود مجدد، /login را بزنید.', removeKeyboard);
}

// ═══════════════════════════════════════════════════════════════
// Admin Panel & Keyboard
// ═══════════════════════════════════════════════════════════════
async function sendAdminKeyboard(env, chatId, auth) {
  const buttons = [
    [{ text: '📊 داشبورد' }, { text: '📺 کانال‌های یوتیوب' }],
    [{ text: '🎯 پلن انتشار' }, { text: '👤 مشترکان' }],
    [{ text: '🔔 تنظیمات اعلان' }, { text: '📦 بکاپ و بازیابی' }],
    [{ text: '🩺 سلامت ربات' }, { text: '🔐 حساب کاربری' }],
    [{ text: '🚪 خروج' }]
  ];
  
  if (auth.role === 'owner') {
    buttons[1] = [{ text: '🎯 پلن انتشار' }, { text: '👥 مدیریت مدیران' }];
    buttons.splice(2, 0, [{ text: '👤 مشترکان' }, { text: '🔔 تنظیمات اعلان' }]);
  }
  
  const keyboard = {
    keyboard: buttons,
    resize_keyboard: true
  };
  
  await sendToBale(env.BALE_TOKEN, chatId, '📋 منوی مدیریت:', keyboard);
}

async function showAdminPanel(env, chatId) {
  await showDashboard(env, chatId);
}

async function showDashboard(env, chatId, messageId = null) {
  const config = await getConfig(env);
  const owner = await getOwner(env);
  const admins = await listAdmins(env);
  const friends = await listFriends(env);
  const channelIds = await getYTChannelsList(env);
  const jobsList = await getDeliveryJobsList(env);
  
  let activeSessions = 0;
  if (owner) {
    const ownerSession = await getAdminSession(env, owner.chatId);
    if (ownerSession) activeSessions++;
  }
  for (const admin of admins) {
    if (admin.status === 'active') {
      const session = await getAdminSession(env, admin.chatId);
      if (session) activeSessions++;
    }
  }
  
  const planNames = {
    'channel': '📢 کانال بله',
    'friends': '👥 دوستان',
    'admins': '👔 مدیران'
  };
  
  let text = 
    '📊 *داشبورد*\n' +
    '━━━━━━━━━━━━━━━━━━━━\n\n' +
    `🎯 پلن فعال: *${planNames[config.plan] || 'نامشخص'}*\n` +
    `🔔 اعلان‌ها: ${config.notificationsEnabled ? '✅ روشن' : '❌ خاموش'}\n` +
    `📺 کانال‌های یوتیوب: *${channelIds.length}*\n` +
    `👔 مدیران: *${admins.length}* (Owner: ${owner ? '✅' : '❌'})\n` +
    `🟢 مدیران واردشده: *${activeSessions}*\n` +
    `👥 مشترکان فعال: *${friends.filter(f => f.active).length}*\n`;
  
  if (config.plan === 'channel' && config.channelDestination) {
    text += `📢 مقصد کانال: \`${config.channelDestination}\`\n`;
  }
  
  if (jobsList.length > 0) {
    text += `\n⏳ صف اعلان‌ها: *${jobsList.length}* کار معوق\n`;
  }
  
  const keyboard = {
    inline_keyboard: [
      [
        { text: '🔄 بروزرسانی', callback_data: 'dashboard:refresh' },
        { text: '📊 وضعیت سلامت', callback_data: 'menu:status' }
      ]
    ]
  };
  
  if (messageId) {
    await editMessage(env.BALE_TOKEN, chatId, messageId, text, keyboard);
  } else {
    await sendToBale(env.BALE_TOKEN, chatId, text, keyboard);
  }
}
// ═══════════════════════════════════════════════════════════════
// Plan Management
// ═══════════════════════════════════════════════════════════════
async function showPlanMenu(env, chatId, messageId = null) {
  const config = await getConfig(env);
  
  const planNames = {
    'channel': '📢 کانال بله',
    'friends': '👥 دوستان',
    'admins': '👔 مدیران'
  };
  
  const planDescriptions = {
    'channel': '• اعلان در یک کانال عمومی بله\n• نیاز به تنظیم مقصد و مجوز انتشار',
    'friends': '• اعلان خصوصی به همه مشترکان\n• هر کاربر با /start مشترک می‌شود',
    'admins': '• اعلان خصوصی فقط به مدیران تأییدشده\n• نیاز به Login فعال'
  };
  
  let text = 
    '🎯 *انتخاب پلن انتشار*\n' +
    '━━━━━━━━━━━━━━━━━━━━\n\n' +
    `🔹 پلن فعلی: *${planNames[config.plan]}*\n\n`;
  
  for (const [key, name] of Object.entries(planNames)) {
    const marker = config.plan === key ? '✅' : '○';
    text += `${marker} *${name}*\n${planDescriptions[key]}\n\n`;
  }
  
  const keyboard = {
    inline_keyboard: [
      [
        { text: '📢 کانال بله', callback_data: 'plan:channel' },
        { text: '👥 دوستان', callback_data: 'plan:friends' }
      ],
      [
        { text: '👔 مدیران', callback_data: 'plan:admins' }
      ],
      [
        { text: '🔙 بازگشت', callback_data: 'menu:main' }
      ]
    ]
  };
  
  if (messageId) {
    await editMessage(env.BALE_TOKEN, chatId, messageId, text, keyboard);
  } else {
    await sendToBale(env.BALE_TOKEN, chatId, text, keyboard);
  }
}

async function handlePlanChange(env, chatId, newPlan, messageId) {
  const config = await getConfig(env);
  
  if (newPlan === 'channel') {
    await setUserSession(env, chatId, 'waiting_channel_dest');
    const text = 
      '📢 *تنظیم مقصد کانال*\n' +
      '━━━━━━━━━━━━━━━━━━━━\n\n' +
      'شناسه کانال یا @username را ارسال کنید:\n\n' +
      'مثال:\n' +
      '• `@MyChannel`\n' +
      '• `-1001234567890`\n\n' +
      '⏳ منتظر ارسال شما هستم...';
    
    const keyboard = {
      inline_keyboard: [
        [{ text: '❌ لغو', callback_data: 'plan:cancel' }]
      ]
    };
    
    if (messageId) {
      await editMessage(env.BALE_TOKEN, chatId, messageId, text, keyboard);
    } else {
      await sendToBale(env.BALE_TOKEN, chatId, text, keyboard);
    }
    return;
  }
  
  config.plan = newPlan;
  await saveConfig(env, config);
  
  const planNames = {
    'channel': '📢 کانال بله',
    'friends': '👥 دوستان',
    'admins': '👔 مدیران'
  };
  
  await sendToBale(env.BALE_TOKEN, chatId, `✅ پلن به *${planNames[newPlan]}* تغییر کرد.`);
  await showPlanMenu(env, chatId);
}

async function handleChannelDestination(env, chatId, text) {
  const config = await getConfig(env);
  
  await sendToBale(env.BALE_TOKEN, chatId, '⏳ در حال بررسی مقصد...');
  
  try {
    const botInfo = await getMe(env.BALE_TOKEN);
    const botId = botInfo.id;
    
    let chatInfo;
    try {
      chatInfo = await getChat(env.BALE_TOKEN, text);
    } catch (e) {
      if (e.message.includes('chat not found')) {
        await sendToBale(env.BALE_TOKEN, chatId, '❌ کانال پیدا نشد.\nلطفاً شناسه یا @username صحیح را وارد کنید.');
        return;
      }
      throw e;
    }
    
    if (chatInfo.type !== 'channel') {
      await sendToBale(env.BALE_TOKEN, chatId, '❌ مقصد نامعتبر است.\nفقط کانال‌ها قابل استفاده هستند.');
      return;
    }
    
    let memberInfo;
    try {
      memberInfo = await getChatMember(env.BALE_TOKEN, chatInfo.id, botId);
    } catch (e) {
      await sendToBale(env.BALE_TOKEN, chatId, '❌ ربات عضو این کانال نیست.\nلطفاً ربات را به کانال اضافه کنید.');
      return;
    }
    
    if (memberInfo.status === 'creator') {
      config.channelDestination = String(chatInfo.id);
      config.plan = 'channel';
      await saveConfig(env, config);
      await clearUserSession(env, chatId);
      await sendToBale(env.BALE_TOKEN, chatId, 
        `✅ مقصد تنظیم شد:\n\`${chatInfo.title}\`\n\n` +
        `پلن به *کانال بله* تغییر کرد.`
      );
      await showPlanMenu(env, chatId);
      return;
    }
    
    if (memberInfo.status === 'administrator') {
      if (memberInfo.can_post_messages === true) {
        config.channelDestination = String(chatInfo.id);
        config.plan = 'channel';
        await saveConfig(env, config);
        await clearUserSession(env, chatId);
        await sendToBale(env.BALE_TOKEN, chatId, 
          `✅ مقصد تنظیم شد:\n\`${chatInfo.title}\`\n\n` +
          `پلن به *کانال بله* تغییر کرد.`
        );
        await showPlanMenu(env, chatId);
        return;
      } else {
        await sendToBale(env.BALE_TOKEN, chatId, 
          '❌ ربات مجوز انتشار پیام در این کانال را ندارد.\n' +
          'لطفاً مجوز "ارسال پیام" را به ربات بدهید.'
        );
        return;
      }
    }
    
    await sendToBale(env.BALE_TOKEN, chatId, 
      '❌ ربات در این کانال مدیر نیست.\n' +
      'لطفاً ربات را به‌عنوان ادمین با مجوز انتشار اضافه کنید.'
    );
    
  } catch (e) {
    console.error('[CHANNEL_DEST_ERROR]', e);
    await sendToBale(env.BALE_TOKEN, chatId, `❌ خطا در بررسی مقصد:\n${e.message}`);
  }
}

// ═══════════════════════════════════════════════════════════════
// Admin Management
// ═══════════════════════════════════════════════════════════════
async function showAdminsMenu(env, chatId, page = 0, messageId = null) {
  const isOwner = await requireOwnerAccount(env, chatId);
  if (!isOwner) {
    await sendToBale(env.BALE_TOKEN, chatId, '❌ فقط Owner می‌تواند مدیران را مدیریت کند.');
    return;
  }
  
  const owner = await getOwner(env);
  const admins = await listAdmins(env);
  const requests = await listAdminRequests(env);
  
  const pageSize = CONFIG.PAGE_SIZE;
  const totalPages = Math.ceil(admins.length / pageSize);
  const currentPage = Math.min(page, Math.max(0, totalPages - 1));
  const startIdx = currentPage * pageSize;
  const pageAdmins = admins.slice(startIdx, startIdx + pageSize);
  
  let text = 
    '👔 *مدیریت مدیران*\n' +
    '━━━━━━━━━━━━━━━━━━━━\n\n';
  
  text += `👑 *Owner:*\n\`${owner.chatId}\`\n\n`;
  
  text += `📊 *آمار:*\n`;
  text += `• کل مدیران: *${admins.length}*\n`;
  text += `• درخواست‌های معلق: *${requests.length}*\n\n`;
  
  if (pageAdmins.length > 0) {
    text += `👥 *مدیران (صفحه ${currentPage + 1} از ${totalPages}):*\n\n`;
    
    for (const admin of pageAdmins) {
      const session = await getAdminSession(env, admin.chatId);
      const sessionStatus = session ? '🟢 واردشده' : '⚪ خارج‌شده';
      const date = new Date(admin.createdAt).toLocaleDateString('fa-IR');
      
      text += `🆔 \`${admin.chatId}\`\n`;
      text += `   وضعیت: ${sessionStatus}\n`;
      text += `   تاریخ: ${date}\n\n`;
    }
  } else {
    text += '📭 هیچ مدیری ثبت نشده است.\n\n';
  }
  
  const buttons = [];
  
  if (requests.length > 0) {
    buttons.push([{ text: `⏳ درخواست‌های معلق (${requests.length})`, callback_data: 'admin:requests' }]);
  }
  
  for (const admin of pageAdmins) {
    buttons.push([
      { text: `🗑 حذف ${admin.chatId}`, callback_data: `admin:confirm_remove:${admin.chatId}` }
    ]);
  }
  
  const navButtons = [];
  if (currentPage > 0) {
    navButtons.push({ text: '◀️ قبلی', callback_data: `admin:list:${currentPage - 1}` });
  }
  if (currentPage < totalPages - 1) {
    navButtons.push({ text: 'بعدی ▶️', callback_data: `admin:list:${currentPage + 1}` });
  }
  if (navButtons.length > 0) {
    buttons.push(navButtons);
  }
  
  buttons.push([{ text: '🔙 بازگشت', callback_data: 'menu:main' }]);
  
  const keyboard = { inline_keyboard: buttons };
  
  if (messageId) {
    await editMessage(env.BALE_TOKEN, chatId, messageId, text, keyboard);
  } else {
    await sendToBale(env.BALE_TOKEN, chatId, text, keyboard);
  }
}

async function showAdminRequests(env, chatId, page = 0, messageId = null) {
  const isOwner = await requireOwnerAccount(env, chatId);
  if (!isOwner) {
    await sendToBale(env.BALE_TOKEN, chatId, '❌ فقط Owner');
    return;
  }
  
  const requests = await listAdminRequests(env);
  const pageSize = CONFIG.PAGE_SIZE;
  const totalPages = Math.ceil(requests.length / pageSize);
  const currentPage = Math.min(page, Math.max(0, totalPages - 1));
  const startIdx = currentPage * pageSize;
  const pageRequests = requests.slice(startIdx, startIdx + pageSize);
  
  let text = 
    '⏳ *درخواست‌های مدیریتی*\n' +
    '━━━━━━━━━━━━━━━━━━━━\n\n';
  
  if (pageRequests.length === 0) {
    text += '📭 هیچ درخواست معلق وجود ندارد.\n';
  } else {
    text += `📊 صفحه ${currentPage + 1} از ${totalPages}\n\n`;
    
    for (const req of pageRequests) {
      const date = new Date(req.requestedAt).toLocaleString('fa-IR');
      text += `🆔 \`${req.chatId}\`\n`;
      text += `   تاریخ: ${date}\n\n`;
    }
  }
  
  const buttons = [];
  
  for (const req of pageRequests) {
    buttons.push([
      { text: `✅ تأیید ${req.chatId}`, callback_data: `admin:approve:${req.chatId}` },
      { text: `❌ رد ${req.chatId}`, callback_data: `admin:reject:${req.chatId}` }
    ]);
  }
  
  const navButtons = [];
  if (currentPage > 0) {
    navButtons.push({ text: '◀️ قبلی', callback_data: `admin:requests:${currentPage - 1}` });
  }
  if (currentPage < totalPages - 1) {
    navButtons.push({ text: 'بعدی ▶️', callback_data: `admin:requests:${currentPage + 1}` });
  }
  if (navButtons.length > 0) {
    buttons.push(navButtons);
  }
  
  buttons.push([{ text: '🔙 بازگشت', callback_data: 'menu:admins' }]);
  
  const keyboard = { inline_keyboard: buttons };
  
  if (messageId) {
    await editMessage(env.BALE_TOKEN, chatId, messageId, text, keyboard);
  } else {
    await sendToBale(env.BALE_TOKEN, chatId, text, keyboard);
  }
}

async function handleAdminAction(env, chatId, action, targetId, messageId) {
  const isOwner = await requireOwnerAccount(env, chatId);
  if (!isOwner) {
    await answerCallbackQuery(env.BALE_TOKEN, chatId, '❌ فقط Owner');
    return;
  }
  
  if (action === 'approve') {
    const request = await getAdminRequest(env, targetId);
    if (!request) {
      await answerCallbackQuery(env.BALE_TOKEN, chatId, '❌ درخواست یافت نشد');
      return;
    }
    
    await saveAdmin(env, targetId, {
      chatId: targetId,
      status: 'active',
      createdAt: Date.now()
    });
    await deleteAdminRequest(env, targetId);
    
    await sendToBale(env.BALE_TOKEN, targetId, 
      '✅ درخواست شما تأیید شد.\n' +
      'شما اکنون مدیر هستید.\n' +
      'برای ورود، /login را بزنید و رمز عبور را وارد کنید.'
    );
    await answerCallbackQuery(env.BALE_TOKEN, chatId, '✅ تأیید شد');
    await showAdminRequests(env, chatId, 0, messageId);
    
  } else if (action === 'reject') {
    await deleteAdminRequest(env, targetId);
    await sendToBale(env.BALE_TOKEN, targetId, '❌ درخواست شما رد شد.');
    await answerCallbackQuery(env.BALE_TOKEN, chatId, '❌ رد شد');
    await showAdminRequests(env, chatId, 0, messageId);
    
  } else if (action === 'confirm_remove') {
    const text = 
      '⚠️ *تأیید حذف مدیر*\n' +
      '━━━━━━━━━━━━━━━━━━━━\n\n' +
      `آیا از حذف مدیر \`${targetId}\` مطمئن هستید؟\n\n` +
      'این عمل قابل بازگشت نیست.';
    
    const keyboard = {
      inline_keyboard: [
        [
          { text: '✅ بله، حذف کن', callback_data: `admin:remove:${targetId}` },
          { text: '❌ انصراف', callback_data: 'menu:admins' }
        ]
      ]
    };
    
    if (messageId) {
      await editMessage(env.BALE_TOKEN, chatId, messageId, text, keyboard);
    } else {
      await sendToBale(env.BALE_TOKEN, chatId, text, keyboard);
    }
    await answerCallbackQuery(env.BALE_TOKEN, chatId);
    
  } else if (action === 'remove') {
    const admin = await getAdmin(env, targetId);
    if (!admin) {
      await answerCallbackQuery(env.BALE_TOKEN, chatId, '❌ مدیر یافت نشد');
      return;
    }
    
    await deleteAdmin(env, targetId);
    await sendToBale(env.BALE_TOKEN, targetId, '❌ دسترسی مدیریتی شما حذف شد.');
    await answerCallbackQuery(env.BALE_TOKEN, chatId, '🗑 حذف شد');
    await showAdminsMenu(env, chatId, 0, messageId);
  }
}

// ═══════════════════════════════════════════════════════════════
// Friends Management
// ═══════════════════════════════════════════════════════════════
async function showFriendsMenu(env, chatId, page = 0, messageId = null) {
  const friends = await listFriends(env);
  const activeFriends = friends.filter(f => f.active);
  
  const pageSize = CONFIG.PAGE_SIZE;
  const totalPages = Math.ceil(friends.length / pageSize);
  const currentPage = Math.min(page, Math.max(0, totalPages - 1));
  const startIdx = currentPage * pageSize;
  const pageFriends = friends.slice(startIdx, startIdx + pageSize);
  
  let text = 
    '👥 *مدیریت مشترکان*\n' +
    '━━━━━━━━━━━━━━━━━━━━\n\n' +
    `📊 *آمار:*\n` +
    `• کل مشترکان: *${friends.length}*\n` +
    `• مشترکان فعال: *${activeFriends.length}*\n\n`;
  
  if (pageFriends.length > 0) {
    text += `👥 *مشترکان (صفحه ${currentPage + 1} از ${totalPages}):*\n\n`;
    
    for (const friend of pageFriends) {
      const status = friend.active ? '✅ فعال' : '❌ غیرفعال';
      const date = new Date(friend.subscribedAt).toLocaleDateString('fa-IR');
      text += `🆔 \`${friend.chatId}\`\n`;
      text += `   وضعیت: ${status}\n`;
      text += `   تاریخ: ${date}\n\n`;
    }
  } else {
    text += '📭 هیچ مشترکی ثبت نشده است.\n';
  }
  
  const buttons = [];
  const navButtons = [];
  
  if (currentPage > 0) {
    navButtons.push({ text: '◀️ قبلی', callback_data: `friends:list:${currentPage - 1}` });
  }
  if (currentPage < totalPages - 1) {
    navButtons.push({ text: 'بعدی ▶️', callback_data: `friends:list:${currentPage + 1}` });
  }
  if (navButtons.length > 0) {
    buttons.push(navButtons);
  }
  
  buttons.push([{ text: '🔙 بازگشت', callback_data: 'menu:main' }]);
  
  const keyboard = { inline_keyboard: buttons };
  
  if (messageId) {
    await editMessage(env.BALE_TOKEN, chatId, messageId, text, keyboard);
  } else {
    await sendToBale(env.BALE_TOKEN, chatId, text, keyboard);
  }
}

// ═══════════════════════════════════════════════════════════════
// YouTube Channel Management
// ═══════════════════════════════════════════════════════════════
async function showChannelsMenu(env, chatId, page = 0, messageId = null) {
  const channelIds = await getYTChannelsList(env);
  
  if (channelIds.length === 0) {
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
  
  const pageSize = CONFIG.PAGE_SIZE;
  const totalPages = Math.ceil(channelIds.length / pageSize);
  const currentPage = Math.min(page, Math.max(0, totalPages - 1));
  const startIdx = currentPage * pageSize;
  const pageIds = channelIds.slice(startIdx, startIdx + pageSize);
  const channels = await getYTChannelBatch(env, pageIds);
  
  let text = 
    '📺 *کانال‌های یوتیوب*\n' +
    '━━━━━━━━━━━━━━━━━━━━\n\n' +
    `📊 کل کانال‌ها: *${channelIds.length}*\n` +
    `📄 صفحه ${currentPage + 1} از ${totalPages}\n\n`;
  
  for (const ch of channels) {
    text += `🎬 *${ch.name}*\n`;
    text += `\`${ch.yt_id}\`\n\n`;
  }
  
  const buttons = [];
  
  for (const ch of channels) {
    buttons.push([
      { text: `❌ حذف ${ch.name.substring(0, 20)}`, callback_data: `channel:confirm_del:${ch.yt_id}` }
    ]);
  }
  
  buttons.push([{ text: '➕ افزودن کانال', callback_data: 'menu:add' }]);
  
  const navButtons = [];
  if (currentPage > 0) {
    navButtons.push({ text: '◀️ قبلی', callback_data: `channels:list:${currentPage - 1}` });
  }
  if (currentPage < totalPages - 1) {
    navButtons.push({ text: 'بعدی ▶️', callback_data: `channels:list:${currentPage + 1}` });
  }
  if (navButtons.length > 0) {
    buttons.push(navButtons);
  }
  
  buttons.push([{ text: '🔙 بازگشت به منو', callback_data: 'menu:main' }]);
  
  const keyboard = { inline_keyboard: buttons };
  
  if (messageId) {
    await editMessage(env.BALE_TOKEN, chatId, messageId, text, keyboard);
  } else {
    await sendToBale(env.BALE_TOKEN, chatId, text, keyboard);
  }
}

async function handleAddMode(env, chatId) {
  await setUserSession(env, chatId, 'waiting_channels');
  
  const text = 
    '📝 *افزودن کانال یوتیوب*\n' +
    '━━━━━━━━━━━━━━━━━━━━\n\n' +
    'آدرس کانال‌ها را ارسال کنید (هر کدام در یک خط).\n\n' +
    'فرمت‌های قابل قبول:\n' +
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
  
  await sendToBale(env.BALE_TOKEN, chatId, `⏳ در حال پردازش ${inputs.length} کانال...`);
  
  const results = [];
  
  for (const input of inputs) {
    try {
      const channelId = await resolveChannelId(input);
      
      if (!channelId) {
        results.push({ input, status: 'error', msg: 'یافت نشد' });
        continue;
      }
      
      const existing = await getYTChannel(env, channelId);
      if (existing) {
        results.push({ input, status: 'duplicate', msg: 'تکراری' });
        continue;
      }
      
      const info = await fetchChannelInfo(channelId).catch(() => null);
      
      await saveYTChannel(env, channelId, {
        yt_id: channelId,
        name: info?.name || 'نامشخص',
        last_vid: info?.last_vid || '',
        lastPublishedTs: info?.publishedTs || Date.now(),
        added_at: Date.now()
      });
      
      await addYTChannelToList(env, channelId);
      
      results.push({ input, status: 'success', msg: 'اضافه شد', name: info?.name });
      
    } catch (e) {
      results.push({ input, status: 'error', msg: e.message });
    }
  }
  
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

async function handleDeleteChannelConfirm(env, chatId, ytId, messageId) {
  const channel = await getYTChannel(env, ytId);
  
  if (!channel) {
    await answerCallbackQuery(env.BALE_TOKEN, chatId, '❌ کانال یافت نشد');
    return;
  }
  
  const text = 
    '⚠️ *تأیید حذف کانال*\n' +
    '━━━━━━━━━━━━━━━━━━━━\n\n' +
    `آیا از حذف کانال زیر مطمئن هستید؟\n\n` +
    `🎬 *${channel.name}*\n` +
    `\`${channel.yt_id}\`\n\n` +
    'این عمل قابل بازگشت نیست.';
  
  const keyboard = {
    inline_keyboard: [
      [
        { text: '✅ بله، حذف کن', callback_data: `channel:del:${ytId}` },
        { text: '❌ انصراف', callback_data: 'menu:list' }
      ]
    ]
  };
  
  if (messageId) {
    await editMessage(env.BALE_TOKEN, chatId, messageId, text, keyboard);
  } else {
    await sendToBale(env.BALE_TOKEN, chatId, text, keyboard);
  }
  
  await answerCallbackQuery(env.BALE_TOKEN, chatId);
}

async function handleDeleteChannel(env, chatId, ytId, messageId) {
  const channel = await getYTChannel(env, ytId);
  
  if (!channel) {
    await answerCallbackQuery(env.BALE_TOKEN, chatId, '❌ کانال یافت نشد');
    return;
  }
  
  await deleteYTChannel(env, ytId);
  await answerCallbackQuery(env.BALE_TOKEN, chatId, `✅ ${channel.name} حذف شد`);
  await showChannelsMenu(env, chatId, 0, messageId);
}

async function handleDeleteChannelCmd(env, chatId, text) {
  const id = text.replace('/del', '').trim();
  
  if (!id) {
    await sendToBale(env.BALE_TOKEN, chatId, '❌ آیدی کانال را وارد کنید.');
    return;
  }
  
  const channel = await getYTChannel(env, id);
  
  if (!channel) {
    await sendToBale(env.BALE_TOKEN, chatId, '❌ کانالی با این آیدی یافت نشد.');
    return;
  }
  
  await deleteYTChannel(env, id);
  await sendToBale(env.BALE_TOKEN, chatId, `✅ کانال "${channel.name}" حذف شد.`);
}

// ═══════════════════════════════════════════════════════════════
// Notification Settings
// ═══════════════════════════════════════════════════════════════
async function showNotifyMenu(env, chatId, messageId = null) {
  const config = await getConfig(env);
  
  const text = 
    '🔔 *تنظیمات اعلان*\n' +
    '━━━━━━━━━━━━━━━━━━━━\n\n' +
    `وضعیت فعلی: ${config.notificationsEnabled ? '✅ *روشن*' : '❌ *خاموش*'}\n\n` +
    'وقتی اعلان‌ها خاموش باشند، هیچ ویدیوی جدیدی ارسال نمی‌شود.';
  
  const keyboard = {
    inline_keyboard: [
      [
        { 
          text: config.notificationsEnabled ? '🔕 خاموش کردن' : '🔔 روشن کردن',
          callback_data: config.notificationsEnabled ? 'notify:off' : 'notify:on'
        }
      ],
      [{ text: '🔙 بازگشت', callback_data: 'menu:main' }]
    ]
  };
  
  if (messageId) {
    await editMessage(env.BALE_TOKEN, chatId, messageId, text, keyboard);
  } else {
    await sendToBale(env.BALE_TOKEN, chatId, text, keyboard);
  }
}

async function handleNotifyToggle(env, chatId, text) {
  const config = await getConfig(env);
  const enable = text.includes('on');
  
  if (config.notificationsEnabled === enable) {
    await sendToBale(env.BALE_TOKEN, chatId, `ℹ️ اعلان‌ها قبلاً ${enable ? 'روشن' : 'خاموش'} هستند.`);
    return;
  }
  
  config.notificationsEnabled = enable;
  await saveConfig(env, config);
  
  const statusText = enable ? '🔔 اعلان‌ها روشن شدند' : '🔕 اعلان‌ها خاموش شدند';
  await sendToBale(env.BALE_TOKEN, chatId, statusText);
}

// ═══════════════════════════════════════════════════════════════
// Account Menu
// ═══════════════════════════════════════════════════════════════
async function showAccountMenu(env, chatId, auth, messageId = null) {
  const roleText = auth.role === 'owner' ? '👑 Owner' : '👔 مدیر';
  const sessionText = auth.hasSession ? '🟢 واردشده' : '⚪ خارج‌شده';
  
  let sessionInfo = '';
  if (auth.session) {
    const loginTime = new Date(auth.session.loginAt).toLocaleString('fa-IR');
    const expiresAt = new Date(auth.session.loginAt + CONFIG.ADMIN_SESSION_TTL * 1000).toLocaleString('fa-IR');
    sessionInfo = `\nزمان ورود: ${loginTime}\nانقضا: ${expiresAt}`;
  }
  
  const text = 
    '🔐 *حساب کاربری*\n' +
    '━━━━━━━━━━━━━━━━━━━━\n\n' +
    `👤 نقش: ${roleText}\n` +
    `🆔 شناسه: \`${chatId}\`\n` +
    `🔑 وضعیت: ${sessionText}\n` +
    sessionInfo;
  
  const buttons = [];
  
  if (!auth.hasSession) {
    buttons.push([{ text: '🔓 ورود', callback_data: 'account:login' }]);
  } else {
    buttons.push([{ text: '🚪 خروج', callback_data: 'account:logout' }]);
  }
  
  buttons.push([{ text: '🔙 بازگشت', callback_data: 'menu:main' }]);
  
  const keyboard = { inline_keyboard: buttons };
  
  if (messageId) {
    await editMessage(env.BALE_TOKEN, chatId, messageId, text, keyboard);
  } else {
    await sendToBale(env.BALE_TOKEN, chatId, text, keyboard);
  }
}

// ═══════════════════════════════════════════════════════════════
// Status & Health Check
// ═══════════════════════════════════════════════════════════════
async function handleStatus(env, chatId, messageId = null) {
  const config = await getConfig(env);
  const owner = await getOwner(env);
  const admins = await listAdmins(env);
  const friends = await listFriends(env);
  const channelIds = await getYTChannelsList(env);
  const jobsList = await getDeliveryJobsList(env);
  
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
  
  const lastCron = config.lastCronRun ?
    new Date(config.lastCronRun).toLocaleString('fa-IR') :
    'هنوز اجرا نشده';
  
  const planNames = {
    'channel': '📢 کانال بله',
    'friends': '👥 دوستان',
    'admins': '👔 مدیران'
  };
  
  const text =
    '📊 *وضعیت سلامت ربات*\n' +
    '━━━━━━━━━━━━━━━━━━━━\n\n' +
    `💾 وضعیت KV: ${kvStatus}\n` +
    `🔗 وضعیت Webhook: ${webhookStatus}\n` +
    `🌐 آدرس Webhook:\n\`${webhookUrl}\`\n\n` +
    `🎯 پلن فعال: *${planNames[config.plan]}*\n` +
    `📺 کانال‌ها: *${channelIds.length}*\n` +
    `👔 مدیران: *${admins.length}*\n` +
    `👥 مشترکان: *${friends.filter(f => f.active).length}*\n` +
    `🔔 اعلان‌ها: ${config.notificationsEnabled ? '✅ روشن' : '❌ خاموش'}\n` +
    (config.plan === 'channel' && config.channelDestination 
      ? `📢 مقصد: \`${config.channelDestination}\`\n` 
      : '') +
    (jobsList.length > 0 ? `\n⏳ صف اعلان‌ها: *${jobsList.length}* کار معوق\n` : '') +
    `\n⏰ آخرین اجرای Cron:\n${lastCron}\n\n` +
    `📍 ایندکس فعلی: ${config.lastCheckedIndex || 0}`;
  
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

// ═══════════════════════════════════════════════════════════════
// Backup & Restore
// ═══════════════════════════════════════════════════════════════
async function showBackupMenu(env, chatId, messageId = null) {
  const text = 
    '📦 *بکاپ و بازیابی*\n' +
    '━━━━━━━━━━━━━━━━━━━━\n\n' +
    '• بکاپ شامل تمام تنظیمات، مدیران، مشترکان و کانال‌ها است\n' +
    '• رمز عبور و نشست‌ها در بکاپ ذخیره نمی‌شوند\n' +
    '• برای بازیابی، فایل بکاپ را ارسال کنید';
  
  const keyboard = {
    inline_keyboard: [
      [{ text: '📥 تهیه بکاپ', callback_data: 'backup:create' }],
      [{ text: '🔙 بازگشت', callback_data: 'menu:main' }]
    ]
  };
  
  if (messageId) {
    await editMessage(env.BALE_TOKEN, chatId, messageId, text, keyboard);
  } else {
    await sendToBale(env.BALE_TOKEN, chatId, text, keyboard);
  }
}

async function handleBackup(env, chatId) {
  await sendToBale(env.BALE_TOKEN, chatId, '⏳ در حال تهیه بکاپ...');
  
  try {
    const config = await getConfig(env);
    const owner = await getOwner(env);
    const admins = await listAdmins(env);
    const requests = await listAdminRequests(env);
    const friends = await listFriends(env);
    const channelIds = await getYTChannelsList(env);
    const channels = await getYTChannelBatch(env, channelIds);
    
    const backupData = {
      version: 4,
      timestamp: new Date().toISOString(),
      config,
      owner,
      admins,
      requests,
      friends,
      channels
    };
    
    const jsonStr = JSON.stringify(backupData, null, 2);
    const fileName = `youtube-bale-backup-${Date.now()}.json`;
    const blob = new Blob([jsonStr], { type: 'application/json' });
    
    const formData = new FormData();
    formData.append('chat_id', chatId);
    formData.append('caption', '📦 بکاپ ربات یوتیوب - نسخه ۴\nبرای بازیابی: فایل را ارسال کنید و /restore را بزنید.');
    formData.append('document', blob, fileName);
    
    const res = await fetchWithTimeout(`https://tapi.bale.ai/bot${env.BALE_TOKEN}/sendDocument`, {
      method: 'POST',
      body: formData
    });
    
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.description || 'Failed to send document');
    
    await sendToBale(env.BALE_TOKEN, chatId, '✅ بکاپ با موفقیت ارسال شد.');
    
  } catch (e) {
    console.error('[BACKUP ERROR]', e);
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
    
    if (!backup.data && !backup.config) {
      throw new Error('Invalid backup structure');
    }
    
    // Support old format (version 3) and new format (version 4)
    if (backup.version === 3 || backup.data) {
      const oldState = backup.data || backup;
      
      if (oldState.adminChatId) {
        const existingOwner = await getOwner(env);
        if (!existingOwner) {
          await setOwner(env, oldState.adminChatId);
        }
      }
      
      if (Array.isArray(oldState.channels)) {
        const channelIds = [];
        for (const ch of oldState.channels) {
          await saveYTChannel(env, ch.yt_id, {
            yt_id: ch.yt_id,
            name: ch.name || 'نامشخص',
            last_vid: ch.last_vid || '',
            lastPublishedTs: ch.lastPublishedTs || Date.now(),
            added_at: ch.added_at || Date.now()
          });
          channelIds.push(ch.yt_id);
        }
        await env.YOUTUBE_BALE_DB.put(KV_KEYS.YT_CHANNELS_LIST, JSON.stringify(channelIds));
      }
      
      const config = await getConfig(env);
      config.notificationsEnabled = oldState.notificationsEnabled !== false;
      await saveConfig(env, config);
      
    } else if (backup.version === 4) {
      if (backup.owner && !await getOwner(env)) {
        await setOwner(env, backup.owner.chatId);
      }
      
      if (backup.config) {
        await saveConfig(env, backup.config);
      }
      
      if (Array.isArray(backup.admins)) {
        for (const admin of backup.admins) {
          await saveAdmin(env, admin.chatId, admin);
        }
      }
      
      if (Array.isArray(backup.requests)) {
        for (const req of backup.requests) {
          await saveAdminRequest(env, req.chatId, req);
        }
      }
      
      if (Array.isArray(backup.friends)) {
        for (const friend of backup.friends) {
          await saveFriend(env, friend.chatId, friend);
        }
      }
      
      if (Array.isArray(backup.channels)) {
        const channelIds = [];
        for (const ch of backup.channels) {
          await saveYTChannel(env, ch.yt_id, ch);
          channelIds.push(ch.yt_id);
        }
        await env.YOUTUBE_BALE_DB.put(KV_KEYS.YT_CHANNELS_LIST, JSON.stringify(channelIds));
      }
    }
    
    await sendToBale(env.BALE_TOKEN, chatId,
      `✅ بکاپ با موفقیت بازیابی شد.\n` +
      `📅 تاریخ بکاپ: ${new Date(backup.timestamp).toLocaleString('fa-IR')}\n` +
      `📺 کانال‌ها: ${(backup.channels || backup.data?.channels || []).length}\n` +
      `👥 مشترکان: ${(backup.friends || []).length}\n` +
      `👔 مدیران: ${(backup.admins || []).length}`
    );
    
  } catch (e) {
    console.error('[RESTORE ERROR]', e);
    await sendToBale(env.BALE_TOKEN, chatId, `❌ خطا در بازیابی: ${e.message}`);
  }
}


// ═══════════════════════════════════════════════════════════════
// Cron Job & Notification Delivery (Optimized for CF Free)
// ═══════════════════════════════════════════════════════════════
async function runCron(env) {
  const config = await getConfig(env);
  
  if (config.notificationsEnabled === false) return;
  
  const owner = await getOwner(env);
  if (!owner) return;
  
  const channelIds = await getYTChannelsList(env);
  if (channelIds.length === 0) return;
  
  // Process pending delivery jobs first (using index list, not KV.list)
  await processPendingJobs(env, config, owner);
  
  // Check YouTube channels for new videos
  const startIdx = config.lastCheckedIndex || 0;
  const endIdx = Math.min(startIdx + CONFIG.BATCH_SIZE, channelIds.length);
  const batchIds = channelIds.slice(startIdx, endIdx);
  
  let subrequestsUsed = 0;
  const newVideos = [];
  let stateChanged = false;
  let actualEndIdx = startIdx;
  
  for (let i = 0; i < batchIds.length; i++) {
    if (subrequestsUsed >= CONFIG.MAX_SUBREQUESTS) {
      // Stop here, don't advance cursor past unprocessed channels
      actualEndIdx = startIdx + i;
      break;
    }
    
    const ytId = batchIds[i];
    const channel = await getYTChannel(env, ytId);
    if (!channel) {
      actualEndIdx = startIdx + i + 1;
      continue;
    }
    
    try {
      const info = await fetchChannelInfo(channel.yt_id);
      subrequestsUsed++;
      
      if (!info.last_vid) {
        actualEndIdx = startIdx + i + 1;
        continue;
      }
      
      const isNew = info.last_vid !== channel.last_vid &&
                    (info.publishedTs || 0) > (channel.lastPublishedTs || 0);
      
      if (!isNew) {
        actualEndIdx = startIdx + i + 1;
        continue;
      }
      
      newVideos.push({ channel, info });
      actualEndIdx = startIdx + i + 1;
      
    } catch (e) {
      console.error(`[CRON] Error in ${channel.yt_id}:`, e);
      actualEndIdx = startIdx + i + 1;
    }
  }
  
  // Deliver new videos
  for (const { channel, info } of newVideos) {
    try {
      await deliverVideo(env, config, owner, channel, info);
      
      // Only mark as delivered AFTER successful job creation
      channel.last_vid = info.last_vid;
      channel.lastPublishedTs = info.publishedTs || Date.now();
      await saveYTChannel(env, channel.yt_id, channel);
      stateChanged = true;
      
    } catch (e) {
      console.error('[DELIVERY ERROR]', e);
      // Don't update last_vid - will retry next cron
    }
  }
  
  // Update config only if needed
  const newLastIdx = actualEndIdx >= channelIds.length ? 0 : actualEndIdx;
  if (newLastIdx !== (config.lastCheckedIndex || 0) || stateChanged) {
    config.lastCheckedIndex = newLastIdx;
    config.lastCronRun = Date.now();
    await saveConfig(env, config);
  }
}

async function processPendingJobs(env, config, owner) {
  const jobsList = await getDeliveryJobsList(env);
  if (jobsList.length === 0) return;
  
  for (const jobId of jobsList) {
    const job = await getDeliveryJob(env, jobId);
    if (!job) {
      await removeDeliveryJobFromList(env, jobId);
      continue;
    }
    
    if (job.status === 'completed') {
      await deleteDeliveryJob(env, jobId);
      await removeDeliveryJobFromList(env, jobId);
      continue;
    }
    
    await processDeliveryJob(env, config, owner, job);
  }
}

async function deliverVideo(env, config, owner, channel, info) {
  const thumbnailUrl = info.thumbnail || `https://img.youtube.com/vi/${info.last_vid}/hqdefault.jpg`;
  const captionText = buildVideoCaption(channel.name, info, channel.yt_id);
  const videoUrl = `https://youtu.be/${info.last_vid}`;
  
  const job = {
    id: info.last_vid,
    videoId: info.last_vid,
    plan: config.plan,
    thumbnailUrl,
    captionText,
    videoUrl,
    channelName: channel.name,
    channelId: channel.yt_id,
    status: 'pending',
    createdAt: Date.now()
  };
  
  if (config.plan === 'channel') {
    if (!config.channelDestination) {
      throw new Error('Channel destination not set');
    }
    job.recipients = [config.channelDestination];
    job.mode = 'channel';
    
  } else if (config.plan === 'friends') {
    // Don't load all friends into job.recipients
    // Instead, use cursor-based iteration during processing
    job.mode = 'friends';
    job.cursor = null; // KV cursor for friend: prefix
    
  } else if (config.plan === 'admins') {
    // Load admin IDs with active sessions
    const recipients = [];
    
    // Include owner if has session
    const ownerSession = await getAdminSession(env, owner.chatId);
    if (ownerSession) {
      recipients.push(owner.chatId);
    }
    
    // Include active admins with sessions
    const admins = await listAdmins(env);
    for (const admin of admins) {
      if (admin.status === 'active') {
        const session = await getAdminSession(env, admin.chatId);
        if (session) {
          recipients.push(admin.chatId);
        }
      }
    }
    
    if (recipients.length === 0) {
      // No active sessions - don't create job
      return;
    }
    
    job.recipients = recipients;
    job.cursor = 0;
    job.mode = 'admins';
  }
  
  await saveDeliveryJob(env, job.id, job);
  await addDeliveryJobToList(env, job.id);
  await processDeliveryJob(env, config, owner, job);
}

async function processDeliveryJob(env, config, owner, job) {
  let subrequestsUsed = 0;
  
  if (job.mode === 'channel') {
    // Single recipient - channel
    const recipientId = job.recipients[0];
    try {
      await sendVideoToChannel(env, recipientId, job.thumbnailUrl, job.captionText, job.videoUrl, job.videoId);
      subrequestsUsed++;
      job.status = 'completed';
      await saveDeliveryJob(env, job.id, job);
      await removeDeliveryJobFromList(env, job.id);
      await deleteDeliveryJob(env, job.id);
    } catch (e) {
      console.error('[CHANNEL_DELIVERY_ERROR]', e);
      // Don't mark as completed - will retry
      // Notify owner
      try {
        await sendToBale(env.BALE_TOKEN, owner.chatId, 
          `❌ خطا در ارسال به کانال:\n${e.message}\n\nویدیو: ${job.videoUrl}`
        );
        subrequestsUsed++;
      } catch {}
    }
    return;
  }
  
  if (job.mode === 'admins') {
    // Fixed recipients list
    const batchSize = CONFIG.DELIVERY_BATCH_SIZE;
    let cursor = job.cursor || 0;
    
    while (cursor < job.recipients.length && subrequestsUsed < CONFIG.MAX_SUBREQUESTS) {
      const recipientId = job.recipients[cursor];
      
      try {
        await sendVideoToUser(env, recipientId, job.thumbnailUrl, job.captionText, job.videoUrl, job.videoId);
        subrequestsUsed++;
        cursor++;
      } catch (e) {
        console.error(`[DELIVERY] Error to ${recipientId}:`, e);
        
        if (e.permanent) {
          // Remove permanent failures
          job.recipients = job.recipients.filter(r => r !== recipientId);
          // Don't advance cursor - next recipient shifts into position
        } else {
          // Temporary failure - stop here, retry next invocation
          break;
        }
      }
      
      // Save progress every batch
      if (cursor % batchSize === 0 || cursor >= job.recipients.length) {
        job.cursor = cursor;
        job.status = cursor >= job.recipients.length ? 'completed' : 'pending';
        await saveDeliveryJob(env, job.id, job);
      }
    }
    
    if (cursor >= job.recipients.length) {
      job.status = 'completed';
      await saveDeliveryJob(env, job.id, job);
      await removeDeliveryJobFromList(env, job.id);
      await deleteDeliveryJob(env, job.id);
    }
    return;
  }
  
  if (job.mode === 'friends') {
    // Cursor-based iteration through friend: prefix
    const batchSize = CONFIG.DELIVERY_BATCH_SIZE;
    let kvCursor = job.cursor;
    let processed = 0;
    
    while (subrequestsUsed < CONFIG.MAX_SUBREQUESTS) {
      // Fetch next batch of friends from KV
      let listResult;
      try {
        listResult = await env.YOUTUBE_BALE_DB.list({ 
          prefix: 'friend:', 
          cursor: kvCursor || undefined, 
          limit: batchSize 
        });
        subrequestsUsed++;
      } catch (e) {
        console.error('[FRIENDS_LIST_ERROR]', e);
        break;
      }
      
      if (listResult.keys.length === 0) {
        // No more friends
        job.status = 'completed';
        await saveDeliveryJob(env, job.id, job);
        await removeDeliveryJobFromList(env, job.id);
        await deleteDeliveryJob(env, job.id);
        return;
      }
      
      for (const key of listResult.keys) {
        if (subrequestsUsed >= CONFIG.MAX_SUBREQUESTS) break;
        
        let friend;
        try {
          const raw = await env.YOUTUBE_BALE_DB.get(key.name);
          subrequestsUsed++;
          if (!raw) continue;
          friend = JSON.parse(raw);
        } catch (e) {
          continue;
        }
        
        if (!friend.active) continue;
        
        try {
          await sendVideoToUser(env, friend.chatId, job.thumbnailUrl, job.captionText, job.videoUrl, job.videoId);
          subrequestsUsed++;
          processed++;
        } catch (e) {
          console.error(`[DELIVERY] Error to friend ${friend.chatId}:`, e);
          if (e.permanent) {
            // Mark friend as inactive
            friend.active = false;
            try {
              await saveFriend(env, friend.chatId, friend);
              subrequestsUsed++;
            } catch {}
          } else {
            // Temporary failure - save progress and stop
            job.cursor = kvCursor;
            job.status = 'pending';
            await saveDeliveryJob(env, job.id, job);
            return;
          }
        }
      }
      
      kvCursor = listResult.cursor;
      
      // Save progress
      job.cursor = kvCursor;
      job.status = listResult.list_complete ? 'completed' : 'pending';
      await saveDeliveryJob(env, job.id, job);
      
      if (listResult.list_complete) {
        await removeDeliveryJobFromList(env, job.id);
        await deleteDeliveryJob(env, job.id);
        return;
      }
    }
  }
}

async function sendVideoToChannel(env, chatId, thumbnailUrl, captionText, videoUrl, videoId) {
  // Channel plan: 2 buttons only (Watch + Copy)
  const keyboard = {
    inline_keyboard: [
      [
        { text: '▶️ تماشا', url: videoUrl },
        { text: '📋 کپی لینک', copy_text: { text: videoUrl } }
      ]
    ]
  };
  
  try {
    await sendPhotoToBale(env.BALE_TOKEN, chatId, thumbnailUrl, captionText, keyboard);
  } catch (photoErr) {
    // Fallback to text message
    await sendToBale(env.BALE_TOKEN, chatId, captionText, keyboard);
  }
}

async function sendVideoToUser(env, chatId, thumbnailUrl, captionText, videoUrl, videoId) {
  // Friends/Admins plan: 4 buttons
  const keyboard = {
    inline_keyboard: [
      [
        { text: '✅ تماشاش شد', callback_data: `watched:${videoId}` },
        { text: '❌ علاقه ندارم', callback_data: `dislike:${videoId}` }
      ],
      [
        { text: '▶️ تماشا', url: videoUrl },
        { text: '📋 کپی لینک', copy_text: { text: videoUrl } }
      ]
    ]
  };
  
  try {
    await sendPhotoToBale(env.BALE_TOKEN, chatId, thumbnailUrl, captionText, keyboard);
  } catch (photoErr) {
    // Fallback to text message
    await sendToBale(env.BALE_TOKEN, chatId, captionText, keyboard);
  }
}

// ═══════════════════════════════════════════════════════════════
// Callback Query Handler
// ═══════════════════════════════════════════════════════════════
async function handleCallbackQuery(env, callbackQuery) {
  const chatId = callbackQuery.message?.chat?.id ? String(callbackQuery.message.chat.id) : null;
  const messageId = callbackQuery.message?.message_id;
  const data = callbackQuery.data || '';
  const callbackId = callbackQuery.id;
  const fromId = String(callbackQuery.from?.id || '');
  
  if (!chatId || !messageId) {
    if (callbackId) {
      await answerCallbackQuery(env.BALE_TOKEN, callbackId, '❌ خطا');
    }
    return;
  }
  
  try {
    // ═══ FAST PATH: Feedback (Watched/Dislike) - ZERO KV ═══
    // Must be processed BEFORE any auth check to avoid KV reads
    if (data.startsWith('watched:') || data.startsWith('dislike:')) {
      // Security: must be private chat
      if (callbackQuery.message.chat.type !== 'private') {
        await answerCallbackQuery(env.BALE_TOKEN, callbackId, '❌ فقط در پیام خصوصی');
        return;
      }
      
      // Security: user ID must match message chat ID
      if (fromId !== chatId) {
        await answerCallbackQuery(env.BALE_TOKEN, callbackId, '❌ دسترسی ندارید');
        return;
      }
      
      const parts = data.split(':');
      const action = parts[0];
      const videoId = parts[1];
      const status = action === 'watched' ? 'watched' : 'dislike';
      
      // Build status text
      const statusText = status === 'watched'
        ? '\n\n✅ *این ویدیو را تماشا کردم*'
        : '\n\n❌ *علاقه‌ای به تماشای این ویدیو نداشتم*';
      
      // Clean previous status markers
      const originalText = callbackQuery.message?.caption ?? callbackQuery.message?.text ?? '';
      const cleanText = originalText
        .replace(/\n\n❌ \*علاقه‌ای به تماشای این ویدیو نداشتم\*/g, '')
        .replace(/\n\n✅ \*این ویدیو را تماشا کردم\*/g, '');
      
      const newCaption = cleanText + statusText;
      
      // Build remaining keyboard (URL + Copy only)
      const videoUrl = `https://youtu.be/${videoId}`;
      const remainingKeyboard = {
        inline_keyboard: [
          [
            { text: '▶️ تماشا', url: videoUrl },
            { text: '📋 کپی لینک', copy_text: { text: videoUrl } }
          ]
        ]
      };
      
      // Detect message type
      const isPhotoMessage = !!(callbackQuery.message?.photo || callbackQuery.message?.caption !== undefined);
      
      try {
        if (isPhotoMessage) {
          await editMessageCaption(env.BALE_TOKEN, chatId, messageId, newCaption, remainingKeyboard);
        } else {
          await editMessage(env.BALE_TOKEN, chatId, messageId, newCaption, remainingKeyboard);
        }
      } catch (editErr) {
        console.error('[EDIT ERROR]', editErr.message);
      }
      
      // NO KV Write - feedback is not stored
      await answerCallbackQuery(env.BALE_TOKEN, callbackId,
        status === 'watched' ? '✅ ثبت شد' : '❌ ثبت شد'
      );
      return;
    }
    
    // ═══ All other callbacks require active admin session ═══
    const auth = await checkAuth(env, chatId);
    
    if (!auth.hasSession) {
      await answerCallbackQuery(env.BALE_TOKEN, callbackId, '❌ ابتدا وارد شوید');
      return;
    }
    
    // ── Dashboard ──
    if (data === 'dashboard:refresh' || data === 'menu:main') {
      await showDashboard(env, chatId, messageId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackId);
      
    // ── Status ──
    } else if (data === 'menu:status') {
      await handleStatus(env, chatId, messageId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackId);
      
    // ── Plan Menu ──
    } else if (data === 'menu:plan') {
      await showPlanMenu(env, chatId, messageId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackId);
      
    } else if (data.startsWith('plan:')) {
      const newPlan = data.substring(5);
      if (newPlan === 'cancel') {
        await clearUserSession(env, chatId);
        await showPlanMenu(env, chatId, messageId);
        await answerCallbackQuery(env.BALE_TOKEN, callbackId);
      } else if (['channel', 'friends', 'admins'].includes(newPlan)) {
        await handlePlanChange(env, chatId, newPlan, messageId);
        await answerCallbackQuery(env.BALE_TOKEN, callbackId);
      } else {
        await answerCallbackQuery(env.BALE_TOKEN, callbackId, '❌ پلن نامعتبر');
      }
      
    // ── Channels List ──
    } else if (data === 'menu:list' || data === 'menu:channels') {
      await showChannelsMenu(env, chatId, 0, messageId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackId);
      
    } else if (data.startsWith('channels:list:')) {
      const page = parseInt(data.substring(14));
      await showChannelsMenu(env, chatId, page, messageId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackId);
      
    } else if (data === 'menu:add') {
      await handleAddMode(env, chatId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackId, '📝 آدرس کانال‌ها را ارسال کنید');
      
    } else if (data.startsWith('channel:confirm_del:')) {
      const ytId = data.substring(20);
      await handleDeleteChannelConfirm(env, chatId, ytId, messageId);
      
    } else if (data.startsWith('channel:del:')) {
      const ytId = data.substring(12);
      await handleDeleteChannel(env, chatId, ytId, messageId);
      
    // ── Admins Management (Owner only) ──
    } else if (data === 'menu:admins') {
      if (auth.role !== 'owner') {
        await answerCallbackQuery(env.BALE_TOKEN, callbackId, '❌ فقط Owner');
        return;
      }
      await showAdminsMenu(env, chatId, 0, messageId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackId);
      
    } else if (data.startsWith('admin:list:')) {
      if (auth.role !== 'owner') {
        await answerCallbackQuery(env.BALE_TOKEN, callbackId, '❌ فقط Owner');
        return;
      }
      const page = parseInt(data.substring(11));
      await showAdminsMenu(env, chatId, page, messageId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackId);
      
    } else if (data === 'admin:requests') {
      if (auth.role !== 'owner') {
        await answerCallbackQuery(env.BALE_TOKEN, callbackId, '❌ فقط Owner');
        return;
      }
      await showAdminRequests(env, chatId, 0, messageId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackId);
      
    } else if (data.startsWith('admin:requests:')) {
      if (auth.role !== 'owner') {
        await answerCallbackQuery(env.BALE_TOKEN, callbackId, '❌ فقط Owner');
        return;
      }
      const page = parseInt(data.substring(15));
      await showAdminRequests(env, chatId, page, messageId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackId);
      
    } else if (data.startsWith('admin:approve:') || data.startsWith('admin:reject:') || 
               data.startsWith('admin:confirm_remove:') || data.startsWith('admin:remove:')) {
      if (auth.role !== 'owner') {
        await answerCallbackQuery(env.BALE_TOKEN, callbackId, '❌ فقط Owner');
        return;
      }
      const parts = data.split(':');
      const action = parts[1];
      const targetId = parts[2];
      await handleAdminAction(env, chatId, action, targetId, messageId);
      
    // ── Friends Management ──
    } else if (data === 'menu:friends') {
      await showFriendsMenu(env, chatId, 0, messageId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackId);
      
    } else if (data.startsWith('friends:list:')) {
      const page = parseInt(data.substring(13));
      await showFriendsMenu(env, chatId, page, messageId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackId);
      
    // ── Notification Settings ──
    } else if (data === 'menu:notify') {
      await showNotifyMenu(env, chatId, messageId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackId);
      
    } else if (data === 'notify:on' || data === 'notify:off') {
      const config = await getConfig(env);
      const enable = data === 'notify:on';
      
      if (config.notificationsEnabled === enable) {
        await answerCallbackQuery(env.BALE_TOKEN, callbackId, 'ℹ️ بدون تغییر');
      } else {
        config.notificationsEnabled = enable;
        await saveConfig(env, config);
        await showNotifyMenu(env, chatId, messageId);
        await answerCallbackQuery(env.BALE_TOKEN, callbackId, enable ? '🔔 روشن شد' : '🔕 خاموش شد');
      }
      
    // ── Backup ──
    } else if (data === 'menu:backup') {
      await showBackupMenu(env, chatId, messageId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackId);
      
    } else if (data === 'backup:create') {
      await handleBackup(env, chatId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackId, '📦 در حال ارسال بکاپ...');
      
    // ── Account ──
    } else if (data === 'menu:account') {
      await showAccountMenu(env, chatId, auth, messageId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackId);
      
    } else if (data === 'account:login') {
      await handleLogin(env, chatId, auth);
      await answerCallbackQuery(env.BALE_TOKEN, callbackId, '🔐 رمز را ارسال کنید');
      
    } else if (data === 'account:logout') {
      await handleLogout(env, chatId, auth);
      await answerCallbackQuery(env.BALE_TOKEN, callbackId, '🚪 خارج شدید');
      
    } else {
      console.warn('[UNKNOWN CALLBACK]', data);
      await answerCallbackQuery(env.BALE_TOKEN, callbackId);
    }
    
  } catch (e) {
    console.error('[CALLBACK ERROR]', e);
    try {
      await answerCallbackQuery(env.BALE_TOKEN, callbackId, '❌ خطا');
    } catch {
      // ignore
    }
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
  
  const channelMatch = url.match(/\/channel\/(UC[a-zA-Z0-9_-]{22})\//);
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
  const finalMatch = finalUrl.match(/\/channel\/(UC[a-zA-Z0-9_-]{22})\//);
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
    `📺 کانال: *${channelName}*`,
    `🎥 عنوان: *${title || 'بدون عنوان'}*`,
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
  
  const data = await res.json().catch(() => ({}));
  
  if (!res.ok || !data.ok) {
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
  
  const data = await res.json().catch(() => ({}));
  
  if (!res.ok || !data.ok) {
    const err = new Error(data.description || 'Photo Send Failed');
    err.permanent = /chat not found|user not found|forbidden|blocked|invalid chat/i.test(data.description || '');
    throw err;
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
  
  const data = await res.json().catch(() => ({}));
  
  if (!res.ok || !data.ok) {
    if (data.description?.includes('message is not modified')) {
      return true;
    }
    throw new Error(data.description || 'Edit Failed');
  }
  
  return true;
}

async function editMessageCaption(token, chatId, messageId, caption, keyboard = null) {
  const url = `https://tapi.bale.ai/bot${token}/editMessageCaption`;
  const body = {
    chat_id: chatId,
    message_id: messageId,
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
  
  const data = await res.json().catch(() => ({}));
  
  if (!res.ok || !data.ok) {
    if (data.description?.includes('message is not modified')) {
      return true;
    }
    throw new Error(data.description || 'Edit Caption Failed');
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
  
  const data = await res.json().catch(() => ({}));
  
  if (!res.ok || !data.ok) {
    console.error('[ANSWER_CALLBACK_ERROR]', data.description || 'Failed');
  }
  
  return true;
}

async function getMe(token) {
  const url = `https://tapi.bale.ai/bot${token}/getMe`;
  const res = await fetchWithTimeout(url);
  const data = await res.json().catch(() => ({}));
  
  if (!res.ok || !data.ok) {
    throw new Error(data.description || 'Failed to get bot info');
  }
  
  return data.result;
}

async function getChat(token, chatId) {
  const url = `https://tapi.bale.ai/bot${token}/getChat?chat_id=${encodeURIComponent(chatId)}`;
  const res = await fetchWithTimeout(url);
  const data = await res.json().catch(() => ({}));
  
  if (!res.ok || !data.ok) {
    const err = new Error(data.description || 'Failed to get chat info');
    err.description = data.description;
    throw err;
  }
  
  return data.result;
}

async function getChatMember(token, chatId, userId) {
  const url = `https://tapi.bale.ai/bot${token}/getChatMember?chat_id=${encodeURIComponent(chatId)}&user_id=${userId}`;
  const res = await fetchWithTimeout(url);
  const data = await res.json().catch(() => ({}));
  
  if (!res.ok || !data.ok) {
    const err = new Error(data.description || 'Failed to get chat member info');
    err.description = data.description;
    throw err;
  }
  
  return data.result;
}

async function getWebhookInfo(token) {
  const url = `https://tapi.bale.ai/bot${token}/getWebhookInfo`;
  const res = await fetchWithTimeout(url);
  const data = await res.json().catch(() => ({}));
  
  if (!res.ok || !data.ok) {
    throw new Error(data.description || 'Failed to get webhook info');
  }
  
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
