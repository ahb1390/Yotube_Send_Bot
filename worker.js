// ═══════════════════════════════════════════════════════════════
// ربات اطلاع‌رسانی یوتیوب به بله - نسخه چند پلنه با پنل حرفه‌ای
// پلن‌ها: Channel, Friends, Admins
// ═══════════════════════════════════════════════════════════════

const CONFIG = {
  BATCH_SIZE: 15,
  MAX_ADD_BATCH: 20,
  FETCH_TIMEOUT: 8000,
  SESSION_TTL: 300,
  ADMIN_SESSION_TTL: 86400,
  DELIVERY_BATCH_SIZE: 10,
  MAX_SUBREQUESTS: 45,
  CRON_INTERVAL: 300000,
};

const KV_KEYS = {
  CONFIG: 'config',
  OWNER: 'owner',
  ADMIN: (id) => `admin:${id}`,
  ADMIN_SESSION: (id) => `admin_session:${id}`,
  ADMIN_REQUEST: (id) => `admin_request:${id}`,
  FRIEND: (id) => `friend:${id}`,
  YT_CHANNEL: (id) => `yt_channel:${id}`,
  DELIVERY_JOB: (id) => `delivery_job:${id}`,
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
        
        const chatId = String(update.message.chat.id);
        const text = (update.message.text || '').trim();
        const document = update.message.document;
        
        await routeMessage(env, chatId, text, document, update.message);
        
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
// Migration from old structure
// ═══════════════════════════════════════════════════════════════
async function migrateIfNeeded(env) {
  const oldState = await env.YOUTUBE_BALE_DB.get('bot_state');
  if (!oldState) return;
  
  try {
    const parsed = JSON.parse(oldState);
    
    if (parsed.adminChatId) {
      await env.YOUTUBE_BALE_DB.put(KV_KEYS.OWNER, JSON.stringify({
        chatId: parsed.adminChatId,
        createdAt: Date.now()
      }));
    }
    
    if (parsed.channels && Array.isArray(parsed.channels)) {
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
      }
    }
    
    const config = {
      plan: 'friends',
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
}

async function listYTChannels(env) {
  const channels = [];
  let cursor = null;
  
  do {
    const list = await env.YOUTUBE_BALE_DB.list({ prefix: 'yt_channel:', cursor, limit: 100 });
    for (const key of list.keys) {
      const raw = await env.YOUTUBE_BALE_DB.get(key.name);
      if (raw) channels.push(JSON.parse(raw));
    }
    cursor = list.cursor;
  } while (cursor);
  
  return channels;
}

// ═══════════════════════════════════════════════════════════════
// Authentication & Authorization
// ═══════════════════════════════════════════════════════════════
async function checkAuth(env, chatId) {
  const owner = await getOwner(env);
  
  if (owner && owner.chatId === chatId) {
    return { role: 'owner', chatId };
  }
  
  const admin = await getAdmin(env, chatId);
  if (admin && admin.status === 'active') {
    const session = await getAdminSession(env, chatId);
    if (session) {
      return { role: 'admin', chatId };
    }
  }
  
  return { role: 'user', chatId };
}

async function requireAdmin(env, chatId) {
  const auth = await checkAuth(env, chatId);
  return auth.role === 'owner' || auth.role === 'admin';
}

async function requireOwner(env, chatId) {
  const auth = await checkAuth(env, chatId);
  return auth.role === 'owner';
}

// ═══════════════════════════════════════════════════════════════
// Message Router
// ═══════════════════════════════════════════════════════════════
async function routeMessage(env, chatId, text, document, message) {
  const auth = await checkAuth(env, chatId);
  
  if (text === '/start') {
    await handleStart(env, chatId, auth);
    return;
  }
  
  if (text === '/help') {
    await handleHelp(env, chatId, auth);
    return;
  }
  
  if (text === '/stop') {
    await handleStop(env, chatId, auth);
    return;
  }
  
  if (text === '/login') {
    await handleLogin(env, chatId, text, auth);
    return;
  }
  
  if (text === '/logout') {
    await handleLogout(env, chatId, auth);
    return;
  }
  
  if (auth.role === 'user') {
    if (text === env.ADMIN_PASS) {
      const owner = await getOwner(env);
      if (!owner) {
        await setOwner(env, chatId);
        await setAdminSession(env, chatId);
        await sendToBale(env.BALE_TOKEN, chatId, '✅ شما به‌عنوان Owner ثبت شدید.\nبرای دسترسی به پنل، /menu را بزنید.');
      } else {
        await saveAdminRequest(env, chatId, {
          chatId,
          requestedAt: Date.now(),
          status: 'pending'
        });
        await sendToBale(env.BALE_TOKEN, chatId, '⏳ درخواست شما برای عضویت مدیریتی ثبت شد.\nمنتظر تأیید Owner باشید.');
        const ownerChatId = owner.chatId;
        await sendToBale(env.BALE_TOKEN, ownerChatId, `🔔 درخواست مدیر جدید از:\n\`${chatId}\`\n\nبرای بررسی به پنل مدیریت مراجعه کنید.`);
      }
      return;
    }
    
    const config = await getConfig(env);
    if (config.plan === 'friends') {
      const friend = await getFriend(env, chatId);
      if (!friend) {
        await saveFriend(env, chatId, {
          chatId,
          subscribedAt: Date.now(),
          active: true
        });
      } else if (!friend.active) {
        friend.active = true;
        await saveFriend(env, chatId, friend);
      }
    }
    
    await sendToBale(env.BALE_TOKEN, chatId, '❌ شما دسترسی مدیریتی ندارید.');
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
    await handleListChannels(env, chatId);
    return;
  }
  
  if (text.startsWith('/del ')) {
    await handleDeleteChannel(env, chatId, text);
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

// ═══════════════════════════════════════════════════════════════
// User Commands
// ═══════════════════════════════════════════════════════════════
async function handleStart(env, chatId, auth) {
  const config = await getConfig(env);
  
  if (auth.role === 'owner' || auth.role === 'admin') {
    await sendToBale(env.BALE_TOKEN, chatId, '✅ خوش آمدید!\nبرای دسترسی به پنل مدیریت، /menu را بزنید.');
    return;
  }
  
  if (config.plan === 'friends') {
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
  const text = '📖 *راهنمای ربات*\n\n' +
    'این ربات ویدیوهای جدید کانال‌های یوتیوب را اطلاع‌رسانی می‌کند.\n\n' +
    '🔹 *دستورات کاربران:*\n' +
    '• `/start` - شروع و فعال‌سازی اشتراک\n' +
    '• `/stop` - لغو اشتراک\n' +
    '• `/help` - نمایش این راهنما\n\n' +
    '🔹 *دستورات مدیران:*\n' +
    '• `/menu` - پنل مدیریت\n' +
    '• `/status` - وضعیت سلامت ربات\n' +
    '• `/login` - ورود به حساب مدیریتی\n' +
    '• `/logout` - خروج از حساب مدیریتی\n\n' +
    '🔹 *احراز هویت:*\n' +
    'برای دسترسی مدیریتی، رمز عبور را ارسال کنید.';
  
  await sendToBale(env.BALE_TOKEN, chatId, text);
}

// ═══════════════════════════════════════════════════════════════
// Admin Authentication
// ═══════════════════════════════════════════════════════════════
async function handleLogin(env, chatId, text, auth) {
  if (auth.role === 'owner') {
    const session = await getAdminSession(env, chatId);
    if (session) {
      await sendToBale(env.BALE_TOKEN, chatId, '✅ شما قبلاً وارد شده‌اید.');
    } else {
      await setAdminSession(env, chatId);
      await sendToBale(env.BALE_TOKEN, chatId, '✅ ورود موفق.\nبرای دسترسی به پنل، /menu را بزنید.');
    }
    return;
  }
  
  if (auth.role === 'admin') {
    await sendToBale(env.BALE_TOKEN, chatId, '✅ شما قبلاً وارد شده‌اید.');
    return;
  }
  
  const admin = await getAdmin(env, chatId);
  if (!admin) {
    await sendToBale(env.BALE_TOKEN, chatId, '❌ شما مدیر نیستید.\nبرای درخواست عضویت، رمز عبور را ارسال کنید.');
    return;
  }
  
  if (admin.status !== 'active') {
    await sendToBale(env.BALE_TOKEN, chatId, '❌ حساب مدیریتی شما غیرفعال است.');
    return;
  }
  
  await setAdminSession(env, chatId);
  await sendToBale(env.BALE_TOKEN, chatId, '✅ ورود موفق.\nبرای دسترسی به پنل، /menu را بزنید.');
}

async function handleLogout(env, chatId, auth) {
  if (auth.role === 'user') {
    await sendToBale(env.BALE_TOKEN, chatId, '❌ شما وارد نشده‌اید.');
    return;
  }
  
  await clearAdminSession(env, chatId);
  await sendToBale(env.BALE_TOKEN, chatId, '✅ با موفقیت خارج شدید.');
}

// ═══════════════════════════════════════════════════════════════
// Admin Panel & Menu
// ═══════════════════════════════════════════════════════════════
async function showAdminPanel(env, chatId, messageId = null) {
  const config = await getConfig(env);
  const owner = await getOwner(env);
  const admins = await listAdmins(env);
  const friends = await listFriends(env);
  const channels = await listYTChannels(env);
  
  const planNames = {
    'channel': '📢 کانال بله',
    'friends': '👥 دوستان',
    'admins': '👔 مدیران'
  };
  
  const text = 
    '👑 *پنل مدیریت ربات*\n' +
    '━━━━━━━━━━━━━━━━━━━━\n\n' +
    `🎯 پلن فعال: *${planNames[config.plan] || 'نامشخص'}*\n` +
    `🔔 اعلان‌ها: ${config.notificationsEnabled ? '✅ روشن' : '❌ خاموش'}\n` +
    `📺 کانال‌های یوتیوب: *${channels.length}*\n` +
    `👔 مدیران: *${admins.length}* (Owner: ${owner ? '✅' : '❌'})\n` +
    `👥 مشترکان: *${friends.filter(f => f.active).length}*\n` +
    (config.plan === 'channel' && config.channelDestination 
      ? `📢 مقصد: \`${config.channelDestination}\`\n` 
      : '') +
    '\nیکی از گزینه‌ها را انتخاب کنید:';
  
  const keyboard = {
    inline_keyboard: [
      [
        { text: '📊 وضعیت سلامت', callback_data: 'menu:status' },
        { text: '🎯 پلن انتشار', callback_data: 'menu:plan' }
      ],
      [
        { text: '📺 کانال‌های یوتیوب', callback_data: 'menu:channels' },
        { text: '👔 مدیریت مدیران', callback_data: 'menu:admins' }
      ],
      [
        { text: '👥 مشترکان', callback_data: 'menu:friends' },
        { text: '🔔 تنظیمات اعلان', callback_data: 'menu:notify' }
      ],
      [
        { text: '📦 بکاپ و بازیابی', callback_data: 'menu:backup' },
        { text: '🔙 خروج', callback_data: 'menu:logout' }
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
  
  const text = 
    '🎯 *انتخاب پلن انتشار*\n' +
    '━━━━━━━━━━━━━━━━━━━━\n\n' +
    '📢 *کانال بله:*\n' +
    '• اعلان در یک کانال عمومی بله\n' +
    '• نیاز به تنظیم مقصد و مجوز انتشار\n\n' +
    '👥 *دوستان:*\n' +
    '• اعلان خصوصی به همه مشترکان\n' +
    '• هر کاربر با /start مشترک می‌شود\n\n' +
    '👔 *مدیران:*\n' +
    '• اعلان خصوصی فقط به مدیران تأییدشده\n' +
    '• نیاز به Login فعال\n\n' +
    `🔹 پلن فعلی: *${config.plan}*\n\n` +
    'پلن مورد نظر را انتخاب کنید:';
  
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
    await setSession(env, chatId, 'waiting_channel_dest');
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
        [{ text: '❌ لغو', callback_data: 'menu:plan' }]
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
  await showAdminPanel(env, chatId);
}

async function handleChannelDestination(env, chatId, text) {
  const config = await getConfig(env);
  
  await sendToBale(env.BALE_TOKEN, chatId, '⏳ در حال بررسی مقصد...');
  
  try {
    const botInfo = await getMe(env.BALE_TOKEN);
    const botId = botInfo.id;
    
    let chatInfo;
    if (text.startsWith('@')) {
      chatInfo = await getChat(env.BALE_TOKEN, text);
    } else {
      chatInfo = await getChat(env.BALE_TOKEN, text);
    }
    
    const memberInfo = await getChatMember(env.BALE_TOKEN, chatInfo.id, botId);
    
    if (memberInfo.status === 'creator') {
      config.channelDestination = String(chatInfo.id);
      config.plan = 'channel';
      await saveConfig(env, config);
      await clearSession(env, chatId);
      await sendToBale(env.BALE_TOKEN, chatId, `✅ مقصد تنظیم شد:\n\`${chatInfo.title}\`\n\nپلن به *کانال بله* تغییر کرد.`);
      await showAdminPanel(env, chatId);
      return;
    }
    
    if (memberInfo.status === 'administrator' && memberInfo.can_post_messages) {
      config.channelDestination = String(chatInfo.id);
      config.plan = 'channel';
      await saveConfig(env, config);
      await clearSession(env, chatId);
      await sendToBale(env.BALE_TOKEN, chatId, `✅ مقصد تنظیم شد:\n\`${chatInfo.title}\`\n\nپلن به *کانال بله* تغییر کرد.`);
      await showAdminPanel(env, chatId);
      return;
    }
    
    await sendToBale(env.BALE_TOKEN, chatId, '❌ ربات مجوز انتشار در این کانال را ندارد.\nلطفاً ربات را ادمین کنید یا مجوز انتشار بدهید.');
    
  } catch (e) {
    console.error('[CHANNEL_DEST_ERROR]', e);
    await sendToBale(env.BALE_TOKEN, chatId, `❌ خطا در بررسی مقصد:\n${e.message}`);
  }
}

// ═══════════════════════════════════════════════════════════════
// Admin Management
// ═══════════════════════════════════════════════════════════════
async function showAdminsMenu(env, chatId, messageId = null) {
  const isOwner = await requireOwner(env, chatId);
  if (!isOwner) {
    await sendToBale(env.BALE_TOKEN, chatId, '❌ فقط Owner می‌تواند مدیران را مدیریت کند.');
    return;
  }
  
  const owner = await getOwner(env);
  const admins = await listAdmins(env);
  const requests = await listAdminRequests(env);
  
  let text = 
    '👔 *مدیریت مدیران*\n' +
    '━━━━━━━━━━━━━━━━━━━━\n\n';
  
  text += `👑 *Owner:*\n\`${owner.chatId}\`\n\n`;
  
  const activeAdmins = admins.filter(a => a.status === 'active');
  if (activeAdmins.length > 0) {
    text += `✅ *مدیران فعال (${activeAdmins.length}):*\n`;
    activeAdmins.forEach(a => {
      text += `• \`${a.chatId}\`\n`;
    });
    text += '\n';
  }
  
  const pendingRequests = requests.filter(r => r.status === 'pending');
  if (pendingRequests.length > 0) {
    text += `⏳ *درخواست‌های معلق (${pendingRequests.length}):*\n`;
    pendingRequests.forEach(r => {
      text += `• \`${r.chatId}\`\n`;
    });
  }
  
  const buttons = [];
  
  pendingRequests.forEach(r => {
    buttons.push([
      { text: `✅ تأیید ${r.chatId}`, callback_data: `admin:approve:${r.chatId}` },
      { text: `❌ رد ${r.chatId}`, callback_data: `admin:reject:${r.chatId}` }
    ]);
  });
  
  activeAdmins.forEach(a => {
    buttons.push([
      { text: `🗑 حذف ${a.chatId}`, callback_data: `admin:remove:${a.chatId}` }
    ]);
  });
  
  buttons.push([{ text: '🔙 بازگشت', callback_data: 'menu:main' }]);
  
  const keyboard = { inline_keyboard: buttons };
  
  if (messageId) {
    await editMessage(env.BALE_TOKEN, chatId, messageId, text, keyboard);
  } else {
    await sendToBale(env.BALE_TOKEN, chatId, text, keyboard);
  }
}

async function handleAdminAction(env, chatId, action, targetId) {
  const isOwner = await requireOwner(env, chatId);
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
    await setAdminSession(env, targetId);
    
    await sendToBale(env.BALE_TOKEN, targetId, '✅ درخواست شما تأیید شد.\nشما اکنون مدیر هستید.');
    await answerCallbackQuery(env.BALE_TOKEN, chatId, '✅ تأیید شد');
    await showAdminsMenu(env, chatId);
    
  } else if (action === 'reject') {
    await deleteAdminRequest(env, targetId);
    await sendToBale(env.BALE_TOKEN, targetId, '❌ درخواست شما رد شد.');
    await answerCallbackQuery(env.BALE_TOKEN, chatId, '❌ رد شد');
    await showAdminsMenu(env, chatId);
    
  } else if (action === 'remove') {
    await deleteAdmin(env, targetId);
    await sendToBale(env.BALE_TOKEN, targetId, '❌ دسترسی مدیریتی شما حذف شد.');
    await answerCallbackQuery(env.BALE_TOKEN, chatId, '🗑 حذف شد');
    await showAdminsMenu(env, chatId);
  }
}

// ═══════════════════════════════════════════════════════════════
// Friends Management
// ═══════════════════════════════════════════════════════════════
async function showFriendsMenu(env, chatId, messageId = null) {
  const friends = await listFriends(env);
  const activeFriends = friends.filter(f => f.active);
  
  let text = 
    '👥 *مدیریت مشترکان*\n' +
    '━━━━━━━━━━━━━━━━━━━━\n\n' +
    `📊 کل مشترکان: *${friends.length}*\n` +
    `✅ مشترکان فعال: *${activeFriends.length}*\n\n`;
  
  if (activeFriends.length > 0) {
    text += '*نمونه مشترکان فعال:*\n';
    activeFriends.slice(0, 10).forEach(f => {
      const date = new Date(f.subscribedAt).toLocaleDateString('fa-IR');
      text += `• \`${f.chatId}\` - ${date}\n`;
    });
    
    if (activeFriends.length > 10) {
      text += `\n... و ${activeFriends.length - 10} نفر دیگر`;
    }
  }
  
  const keyboard = {
    inline_keyboard: [
      [{ text: '🔙 بازگشت', callback_data: 'menu:main' }]
    ]
  };
  
  if (messageId) {
    await editMessage(env.BALE_TOKEN, chatId, messageId, text, keyboard);
  } else {
    await sendToBale(env.BALE_TOKEN, chatId, text, keyboard);
  }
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
  config.notificationsEnabled = enable;
  await saveConfig(env, config);
  
  const statusText = enable ? '🔔 اعلان‌ها روشن شدند' : '🔕 اعلان‌ها خاموش شدند';
  await sendToBale(env.BALE_TOKEN, chatId, statusText);
}

// ═══════════════════════════════════════════════════════════════
// YouTube Channel Management
// ═══════════════════════════════════════════════════════════════
async function handleAddMode(env, chatId) {
  await setSession(env, chatId, 'waiting_channels');
  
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
  
  if (inputs.length > CONFIG.MAX_ADD_BATCH) {
    await sendToBale(env.BALE_TOKEN, chatId, `⚠️ حداکثر ${CONFIG.MAX_ADD_BATCH} کانال مجاز است.`);
    return;
  }
  
  await sendToBale(env.BALE_TOKEN, chatId, '⏳ در حال پردازش...');
  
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

async function handleListChannels(env, chatId, messageId = null) {
  const channels = await listYTChannels(env);
  
  if (!channels.length) {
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
  
  const text = `📋 *کانال‌های تحت نظر* (${channels.length}):\n\n` +
    channels.map((c, i) =>
      `${i + 1}. *${c.name}*\n\`${c.yt_id}\``
    ).join('\n\n');
  
  const buttons = channels.slice(0, 50).map(c => [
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

async function handleDeleteChannel(env, chatId, text) {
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
// Backup & Restore
// ═══════════════════════════════════════════════════════════════
async function handleBackup(env, chatId) {
  await sendToBale(env.BALE_TOKEN, chatId, '⏳ در حال تهیه بکاپ...');
  
  try {
    const config = await getConfig(env);
    const owner = await getOwner(env);
    const admins = await listAdmins(env);
    const friends = await listFriends(env);
    const channels = await listYTChannels(env);
    
    const backupData = {
      version: 4,
      timestamp: new Date().toISOString(),
      config,
      owner,
      admins,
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
      // Old format migration
      const oldState = backup.data || backup;
      
      if (oldState.adminChatId) {
        const existingOwner = await getOwner(env);
        if (!existingOwner) {
          await setOwner(env, oldState.adminChatId);
        }
      }
      
      if (Array.isArray(oldState.channels)) {
        for (const ch of oldState.channels) {
          await saveYTChannel(env, ch.yt_id, {
            yt_id: ch.yt_id,
            name: ch.name || 'نامشخص',
            last_vid: ch.last_vid || '',
            lastPublishedTs: ch.lastPublishedTs || Date.now(),
            added_at: ch.added_at || Date.now()
          });
        }
      }
      
      const config = await getConfig(env);
      config.notificationsEnabled = oldState.notificationsEnabled !== false;
      await saveConfig(env, config);
      
    } else if (backup.version === 4) {
      // New format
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
      
      if (Array.isArray(backup.friends)) {
        for (const friend of backup.friends) {
          await saveFriend(env, friend.chatId, friend);
        }
      }
      
      if (Array.isArray(backup.channels)) {
        for (const ch of backup.channels) {
          await saveYTChannel(env, ch.yt_id, ch);
        }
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
// Cron Job & Notification Delivery
// ═══════════════════════════════════════════════════════════════
async function runCron(env) {
  const config = await getConfig(env);
  
  if (config.notificationsEnabled === false) return;
  
  const channels = await listYTChannels(env);
  if (!channels.length) return;
  
  const owner = await getOwner(env);
  if (!owner) return;
  
  // Check for pending delivery jobs first
  await processPendingJobs(env, config, owner);
  
  // Check YouTube channels for new videos
  const startIdx = config.lastCheckedIndex || 0;
  const endIdx = Math.min(startIdx + CONFIG.BATCH_SIZE, channels.length);
  const batch = channels.slice(startIdx, endIdx);
  
  let subrequestsUsed = 1;
  const newVideos = [];
  
  for (const channel of batch) {
    if (subrequestsUsed >= CONFIG.MAX_SUBREQUESTS) break;
    
    try {
      const info = await fetchChannelInfo(channel.yt_id);
      subrequestsUsed++;
      
      if (!info.last_vid) continue;
      
      const isNew = info.last_vid !== channel.last_vid &&
                    (info.publishedTs || 0) > (channel.lastPublishedTs || 0);
      
      if (!isNew) continue;
      
      // Update channel state
      channel.last_vid = info.last_vid;
      channel.lastPublishedTs = info.publishedTs || Date.now();
      await saveYTChannel(env, channel.yt_id, channel);
      
      newVideos.push({ channel, info });
      
    } catch (e) {
      console.error(`[CRON] Error in ${channel.yt_id}:`, e);
    }
  }
  
  config.lastCheckedIndex = endIdx >= channels.length ? 0 : endIdx;
  config.lastCronRun = Date.now();
  await saveConfig(env, config);
  
  // Deliver new videos based on plan
  for (const { channel, info } of newVideos) {
    try {
      await deliverVideo(env, config, owner, channel, info);
    } catch (e) {
      console.error('[DELIVERY ERROR]', e);
    }
  }
}

async function processPendingJobs(env, config, owner) {
  let cursor = null;
  
  do {
    const list = await env.YOUTUBE_BALE_DB.list({ prefix: 'delivery_job:', cursor, limit: 10 });
    
    for (const key of list.keys) {
      const raw = await env.YOUTUBE_BALE_DB.get(key.name);
      if (!raw) continue;
      
      const job = JSON.parse(raw);
      
      if (job.status === 'completed') {
        await env.YOUTUBE_BALE_DB.delete(key.name);
        continue;
      }
      
      await processDeliveryJob(env, config, owner, job);
    }
    
    cursor = list.cursor;
  } while (cursor);
}

async function deliverVideo(env, config, owner, channel, info) {
  const thumbnailUrl = info.thumbnail || `https://img.youtube.com/vi/${info.last_vid}/hqdefault.jpg`;
  const captionText = buildVideoCaption(channel.name, info, channel.yt_id);
  const videoUrl = `https://youtu.be/${info.last_vid}`;
  
  if (config.plan === 'channel') {
    await sendVideoToChannel(env, config, owner, thumbnailUrl, captionText, videoUrl, info.last_vid);
    
  } else if (config.plan === 'friends') {
    const friends = await listFriends(env);
    const activeFriends = friends.filter(f => f.active);
    
    if (activeFriends.length === 0) return;
    
    const job = {
      id: `delivery_job:${info.last_vid}`,
      videoId: info.last_vid,
      plan: 'friends',
      recipients: activeFriends.map(f => f.chatId),
      cursor: 0,
      thumbnailUrl,
      captionText,
      videoUrl,
      channelName: channel.name,
      channelId: channel.yt_id,
      status: 'pending',
      createdAt: Date.now()
    };
    
    await env.YOUTUBE_BALE_DB.put(job.id, JSON.stringify(job));
    await processDeliveryJob(env, config, owner, job);
    
  } else if (config.plan === 'admins') {
    const admins = await listAdmins(env);
    const activeAdmins = admins.filter(a => a.status === 'active');
    
    // Filter admins with active sessions
    const recipients = [];
    for (const admin of activeAdmins) {
      const session = await getAdminSession(env, admin.chatId);
      if (session) {
        recipients.push(admin.chatId);
      }
    }
    
    if (recipients.length === 0) return;
    
    const job = {
      id: `delivery_job:${info.last_vid}`,
      videoId: info.last_vid,
      plan: 'admins',
      recipients,
      cursor: 0,
      thumbnailUrl,
      captionText,
      videoUrl,
      channelName: channel.name,
      channelId: channel.yt_id,
      status: 'pending',
      createdAt: Date.now()
    };
    
    await env.YOUTUBE_BALE_DB.put(job.id, JSON.stringify(job));
    await processDeliveryJob(env, config, owner, job);
  }
}

async function processDeliveryJob(env, config, owner, job) {
  let subrequestsUsed = 0;
  const batchSize = CONFIG.DELIVERY_BATCH_SIZE;
  
  while (job.cursor < job.recipients.length && subrequestsUsed < CONFIG.MAX_SUBREQUESTS) {
    const batch = job.recipients.slice(job.cursor, job.cursor + batchSize);
    
    for (const recipientId of batch) {
      if (subrequestsUsed >= CONFIG.MAX_SUBREQUESTS) break;
      
      try {
        if (job.plan === 'friends' || job.plan === 'admins') {
          await sendVideoToUser(env, recipientId, job.thumbnailUrl, job.captionText, job.videoUrl, job.videoId);
        }
        subrequestsUsed++;
        
      } catch (e) {
        console.error(`[DELIVERY] Error sending to ${recipientId}:`, e);
        
        if (e.permanent) {
          // Remove permanent failures from recipients
          job.recipients = job.recipients.filter(r => r !== recipientId);
        }
      }
    }
    
    job.cursor += batch.length;
    
    // Save progress periodically
    if (job.cursor % 50 === 0 || job.cursor >= job.recipients.length) {
      job.status = job.cursor >= job.recipients.length ? 'completed' : 'pending';
      await env.YOUTUBE_BALE_DB.put(job.id, JSON.stringify(job));
    }
  }
  
  if (job.cursor >= job.recipients.length) {
    job.status = 'completed';
    await env.YOUTUBE_BALE_DB.put(job.id, JSON.stringify(job));
  }
}

async function sendVideoToChannel(env, config, owner, thumbnailUrl, captionText, videoUrl, videoId) {
  if (!config.channelDestination) {
    await sendToBale(env.BALE_TOKEN, owner.chatId, '❌ مقصد کانال تنظیم نشده است.');
    return;
  }
  
  // Build keyboard for channel (2 buttons only)
  const keyboard = {
    inline_keyboard: [
      [
        { text: '▶️ تماشا', url: videoUrl },
        { text: '📋 کپی لینک', copy_text: { text: videoUrl } }
      ]
    ]
  };
  
  try {
    await sendPhotoToBale(env.BALE_TOKEN, config.channelDestination, thumbnailUrl, captionText, keyboard);
  } catch (photoErr) {
    try {
      await sendToBale(env.BALE_TOKEN, config.channelDestination, captionText, keyboard);
    } catch (textErr) {
      console.error('[CHANNEL_SEND_ERROR]', textErr);
      await sendToBale(env.BALE_TOKEN, owner.chatId, `❌ خطا در ارسال به کانال:\n${textErr.message}`);
    }
  }
}

async function sendVideoToUser(env, chatId, thumbnailUrl, captionText, videoUrl, videoId) {
  // Build keyboard for private message (4 buttons)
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
    try {
      await sendToBale(env.BALE_TOKEN, chatId, captionText, keyboard);
    } catch (textErr) {
      throw textErr;
    }
  }
}

// ═══════════════════════════════════════════════════════════════
// Callback Query Handler
// ═══════════════════════════════════════════════════════════════
async function handleCallbackQuery(env, callbackQuery) {
  const chatId = callbackQuery.message?.chat?.id ? String(callbackQuery.message.chat.id) : null;
  const messageId = callbackQuery.message?.message_id;
  const data = callbackQuery.data || '';
  
  if (!chatId || !messageId) {
    if (callbackQuery.id) {
      await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id, '❌ خطا');
    }
    return;
  }
  
  const auth = await checkAuth(env, chatId);
  
  try {
    // ── Menu Navigation ──
    if (data === 'menu:main') {
      if (!await requireAdmin(env, chatId)) {
        await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id, '❌ دسترسی ندارید');
        return;
      }
      await showAdminPanel(env, chatId, messageId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id);
      
    } else if (data === 'menu:status') {
      if (!await requireAdmin(env, chatId)) {
        await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id, '❌ دسترسی ندارید');
        return;
      }
      await handleStatus(env, chatId, messageId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id);
      
    } else if (data === 'menu:plan') {
      if (!await requireAdmin(env, chatId)) {
        await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id, '❌ دسترسی ندارید');
        return;
      }
      await showPlanMenu(env, chatId, messageId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id);
      
    } else if (data.startsWith('plan:')) {
      if (!await requireAdmin(env, chatId)) {
        await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id, '❌ دسترسی ندارید');
        return;
      }
      const newPlan = data.substring(5);
      await handlePlanChange(env, chatId, newPlan, messageId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id);
      
    } else if (data === 'menu:channels' || data === 'menu:list') {
      if (!await requireAdmin(env, chatId)) {
        await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id, '❌ دسترسی ندارید');
        return;
      }
      await handleListChannels(env, chatId, messageId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id);
      
    } else if (data === 'menu:add') {
      if (!await requireAdmin(env, chatId)) {
        await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id, '❌ دسترسی ندارید');
        return;
      }
      await handleAddMode(env, chatId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id, '📝 آدرس کانال‌ها را ارسال کنید');
      
    } else if (data.startsWith('del:')) {
      if (!await requireAdmin(env, chatId)) {
        await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id, '❌ دسترسی ندارید');
        return;
      }
      const ytId = data.substring(4);
      const channel = await getYTChannel(env, ytId);
      
      if (!channel) {
        await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id, '❌ کانال یافت نشد');
        return;
      }
      
      await deleteYTChannel(env, ytId);
      await handleListChannels(env, chatId, messageId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id, `✅ ${channel.name} حذف شد`);
      
    } else if (data === 'menu:admins') {
      if (!await requireOwner(env, chatId)) {
        await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id, '❌ فقط Owner');
        return;
      }
      await showAdminsMenu(env, chatId, messageId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id);
      
    } else if (data.startsWith('admin:')) {
      if (!await requireOwner(env, chatId)) {
        await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id, '❌ فقط Owner');
        return;
      }
      const parts = data.split(':');
      const action = parts[1];
      const targetId = parts[2];
      await handleAdminAction(env, chatId, action, targetId);
      
    } else if (data === 'menu:friends') {
      if (!await requireAdmin(env, chatId)) {
        await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id, '❌ دسترسی ندارید');
        return;
      }
      await showFriendsMenu(env, chatId, messageId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id);
      
    } else if (data === 'menu:notify') {
      if (!await requireAdmin(env, chatId)) {
        await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id, '❌ دسترسی ندارید');
        return;
      }
      await showNotifyMenu(env, chatId, messageId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id);
      
    } else if (data === 'notify:on' || data === 'notify:off') {
      if (!await requireAdmin(env, chatId)) {
        await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id, '❌ دسترسی ندارید');
        return;
      }
      const config = await getConfig(env);
      config.notificationsEnabled = data === 'notify:on';
      await saveConfig(env, config);
      await showAdminPanel(env, chatId, messageId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id);
      
    } else if (data === 'menu:backup') {
      if (!await requireAdmin(env, chatId)) {
        await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id, '❌ دسترسی ندارید');
        return;
      }
      await handleBackup(env, chatId);
      await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id, '📦 در حال ارسال بکاپ...');
      
    } else if (data === 'menu:logout') {
      if (!await requireAdmin(env, chatId)) {
        await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id, '❌ دسترسی ندارید');
        return;
      }
      await clearAdminSession(env, chatId);
      await sendToBale(env.BALE_TOKEN, chatId, '✅ با موفقیت خارج شدید.');
      await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id);
      
    // ── Feedback (Watched/Dislike) - Only for private messages ──
    } else if (data.startsWith('watched:') || data.startsWith('dislike:')) {
      // Verify this is a private chat
      if (callbackQuery.message.chat.type !== 'private') {
        await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id, '❌ فقط در پیام خصوصی');
        return;
      }
      
      // Verify user ID matches message chat ID
      if (String(callbackQuery.from.id) !== chatId) {
        await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id, '❌ دسترسی ندارید');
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
      
      // Clean previous status markers from caption
      const originalText = callbackQuery.message?.caption ?? callbackQuery.message?.text ?? '';
      const cleanText = originalText
        .replace(/\n\n❌ \*علاقه‌ای به تماشای این ویدیو نداشتم\*/g, '')
        .replace(/\n\n✅ \*این ویدیو را تماشا کردم\*/g, '');
      
      const newCaption = cleanText + statusText;
      
      // Build keyboard: keep URL and copy buttons, remove feedback buttons
      const videoUrl = `https://youtu.be/${videoId}`;
      const remainingKeyboard = {
        inline_keyboard: [
          [
            { text: '▶️ تماشا', url: videoUrl },
            { text: '📋 کپی لینک', copy_text: { text: videoUrl } }
          ]
        ]
      };
      
      // Edit only this user's private message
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
      await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id,
        status === 'watched' ? '✅ ثبت شد' : '❌ ثبت شد'
      );
      
    } else {
      console.warn('[UNKNOWN CALLBACK]', data);
      await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id);
    }
    
  } catch (e) {
    console.error('[CALLBACK ERROR]', e);
    try {
      await answerCallbackQuery(env.BALE_TOKEN, callbackQuery.id, '❌ خطا');
    } catch {
      // ignore
    }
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
  const channels = await listYTChannels(env);
  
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
    `📺 کانال‌ها: *${channels.length}*\n` +
    `👔 مدیران: *${admins.length}*\n` +
    `👥 مشترکان: *${friends.filter(f => f.active).length}*\n` +
    `🔔 اعلان‌ها: ${config.notificationsEnabled ? '✅ روشن' : '❌ خاموش'}\n` +
    (config.plan === 'channel' && config.channelDestination 
      ? `📢 مقصد: \`${config.channelDestination}\`\n` 
      : '') +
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
  const url = `https://tapi.bale.ai/bot${token}/getChat?chat_id=${chatId}`;
  const res = await fetchWithTimeout(url);
  const data = await res.json().catch(() => ({}));
  
  if (!res.ok || !data.ok) {
    throw new Error(data.description || 'Failed to get chat info');
  }
  
  return data.result;
}

async function getChatMember(token, chatId, userId) {
  const url = `https://tapi.bale.ai/bot${token}/getChatMember?chat_id=${chatId}&user_id=${userId}`;
  const res = await fetchWithTimeout(url);
  const data = await res.json().catch(() => ({}));
  
  if (!res.ok || !data.ok) {
    throw new Error(data.description || 'Failed to get chat member info');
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
