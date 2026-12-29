// SPDX-License-Identifier: GPL-3.0-or-later
// ═══════════════════════════════════════════════════════════════
// Yotube_Send_Bot - Multi-Plan Edition
// Plans: Channel, Friends, Admins
// ═══════════════════════════════════════════════════════════════

const BOT_VERSION = '4.0.0';

const CONFIG = {
  BATCH_SIZE: 15,
  FETCH_TIMEOUT: 8000,
  SESSION_TTL: 300,
  ADMIN_SESSION_TTL: 86400,
  DELIVERY_BATCH_SIZE: 5,
  MAX_SUBREQUESTS: 40,
  MAX_CONCURRENT_FETCHES: 6,
  MAX_REDIRECTS: 5,
  CRON_INTERVAL: 300000,
  PAGE_SIZE: 10,
  MAX_JOB_ATTEMPTS: 5,
  MAX_RESTORE_ATTEMPTS: 5,
  MAX_RSS_PARSE_RETRIES: 5,
  RETRY_BASE_DELAY_MS: 60000,
  RETRY_MAX_DELAY_MS: 3600000,
  SHARD_SIZE: 50,
  BULK_ADD_BATCH_SIZE: 5,
  BULK_ADD_CHUNK_SIZE: 50,
  BULK_ADD_WEBHOOK_BUDGET: 15,
  RESTORE_BATCH_SIZE: 15,
  RESTORE_CHUNK_SIZE: 50,
  UI_CURSOR_TTL: 3600,
  UPDATE_DEDUP_TTL: 86400,
  RECENT_PROCESSED_IDS_LIMIT: 30,
  MAX_EMPTY_LIST_PAGES: 5,
  KV_RETRY_DELAY_MS: 1100,
  MAX_CAPTION_TITLE_LEN: 250,
  MAX_CAPTION_CHANNEL_LEN: 100,
  MAX_ERROR_LOG_LEN: 200,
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
  LIST_CURSOR: (chatId, listName) => `ui_cursor:${chatId}:${listName}`,
  PROCESSED_UPDATE: (id) => `processed_update:${id}`,
  QUEUE_META: (name) => `queue_meta:${name}`,
  QUEUE_SHARD: (name, shard) => `queue_shard:${name}:${shard}`,
  BULK_ADD_JOB: (id) => `bulk_add_job:${id}`,
  BULK_ADD_CHUNK: (id, idx) => `bulk_add_chunk:${id}:${idx}`,
  RESTORE_JOB: (id) => `restore_job:${id}`,
  RESTORE_CHUNK: (id, idx) => `restore_chunk:${id}:${idx}`,
};

const QUEUE_NAMES = {
  DELIVERY: 'delivery_jobs',
  FAILED: 'failed_jobs',
  FAILED_RESTORES: 'failed_restores',
  BULK_ADD: 'bulk_add_jobs',
  RESTORE: 'restore_jobs',
};

const VALID_PLANS = new Set(['channel', 'friends', 'admins']);
const YT_CHANNEL_ID_RE = /^UC[a-zA-Z0-9_-]{22}$/;
const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const CHAT_ID_RE = /^-?\d+$/;
const CHANNEL_DEST_RE = /^(@[a-zA-Z0-9_]{3,}|-?\d+)$/;

class BudgetExhaustedError extends Error {
  constructor(message = 'Execution subrequest budget exhausted') {
    super(message);
    this.name = 'BudgetExhaustedError';
    this.isBudgetExhausted = true;
    this.temporary = true;
  }
}

function createExecutionBudget(maxSubrequests = CONFIG.MAX_SUBREQUESTS, maxConcurrent = CONFIG.MAX_CONCURRENT_FETCHES) {
  return {
    limit: maxSubrequests,
    maxConcurrent,
    used: 0,
    inFlight: 0,
    kvOps: 0,
    canAfford(count = 1) {
      return (this.used + count) <= this.limit;
    },
    get remaining() {
      return Math.max(0, this.limit - this.used);
    },
    consume(count = 1) {
      if ((this.used + count) > this.limit) {
        throw new BudgetExhaustedError();
      }
      this.used += count;
    }
  };
}

function sanitizeError(err, env = null) {
  let msg = '';
  if (typeof err === 'string') {
    msg = err;
  } else if (err && typeof err.message === 'string') {
    msg = err.message;
  } else {
    msg = String(err || 'Unknown error');
  }
  if (env && env.BALE_TOKEN) {
    msg = msg.split(env.BALE_TOKEN).join('[REDACTED_TOKEN]');
  }
  if (env && env.ADMIN_PASS) {
    msg = msg.split(env.ADMIN_PASS).join('[REDACTED_PASS]');
  }
  msg = msg.replace(/\/bot[^/\s]+/gi, '/bot[REDACTED]');
  msg = msg.replace(/[\r\n]+/g, ' ').trim();
  if (msg.length > CONFIG.MAX_ERROR_LOG_LEN) {
    msg = msg.slice(0, CONFIG.MAX_ERROR_LOG_LEN) + '…';
  }
  return msg || 'Unknown error';
}

function safeSecretEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || b.length === 0) {
    return false;
  }
  const len = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < len; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function isFeedbackCallbackData(data) {
  return typeof data === 'string' && (data.startsWith('watched:') || data.startsWith('dislike:'));
}

function isKvRateLimitError(err) {
  const msg = String(err?.message || err || '');
  return /429|too many requests|rate limit|limit exceeded/i.test(msg);
}

function isTransientWebhookError(err) {
  if (!err) return false;
  if (err.isTransient === true || err.temporary === true || err.isBudgetExhausted === true) return true;
  if (err.name === 'AbortError' || err.name === 'TypeError') return true;
  const status = err.httpStatus;
  if (typeof status === 'number' && (status === 429 || status >= 500 || status === 408)) return true;
  const msg = String(err.message || err);
  if (/kv|timeout|abort|network|fetch failed|429|500|502|503|504|temporar|rate limit|internal/i.test(msg)) {
    return true;
  }
  return false;
}

async function kvPutSafe(env, key, value, options = undefined) {
  try {
    return await env.YOUTUBE_BALE_DB.put(key, value, options);
  } catch (err) {
    if (isKvRateLimitError(err) && CONFIG.KV_RETRY_DELAY_MS > 0) {
      await new Promise((resolve) => setTimeout(resolve, CONFIG.KV_RETRY_DELAY_MS));
      return await env.YOUTUBE_BALE_DB.put(key, value, options);
    }
    throw err;
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    
    if (request.method === 'POST' && (url.pathname === '/webhook' || url.pathname === '/')) {
      let update;
      try {
        update = await request.json();
      } catch (e) {
        console.error('[WEBHOOK INVALID JSON]');
        return new Response('OK', { status: 200 });
      }
      
      if (!update || typeof update !== 'object' || Array.isArray(update)) {
        return new Response('OK', { status: 200 });
      }
      
      // Fast path for feedback callbacks: ZERO KV operations (no update_id lookup/write)
      if (update.callback_query && isFeedbackCallbackData(update.callback_query.data)) {
        try {
          await handleCallbackQuery(env, update.callback_query);
          return new Response('OK', { status: 200 });
        } catch (e) {
          console.error('[WEBHOOK FEEDBACK ERROR]', sanitizeError(e, env));
          return new Response('OK', { status: 200 });
        }
      }
      
      const hasUpdateId = update.update_id !== undefined && update.update_id !== null && String(update.update_id).length > 0;
      const updateId = hasUpdateId ? String(update.update_id) : null;
      
      try {
        if (updateId) {
          const seenRaw = await env.YOUTUBE_BALE_DB.get(KV_KEYS.PROCESSED_UPDATE(updateId));
          if (seenRaw) {
            return new Response('OK', { status: 200 });
          }
        }
        
        if (update.callback_query) {
          await handleCallbackQuery(env, update.callback_query);
        } else if (update.message && update.message.chat && update.message.chat.id !== undefined) {
          const message = update.message;
          const chatId = String(message.chat.id);
          const chatType = message.chat.type;
          const text = typeof message.text === 'string' ? message.text.trim() : '';
          const document = message.document;
          await routeMessage(env, chatId, chatType, text, document, message);
        } else {
          return new Response('OK', { status: 200 });
        }
        
        if (updateId) {
          try {
            await kvPutSafe(env, KV_KEYS.PROCESSED_UPDATE(updateId), JSON.stringify({
              status: 'done',
              at: Date.now()
            }), { expirationTtl: CONFIG.UPDATE_DEDUP_TTL });
          } catch (dedupErr) {
            console.error('[WEBHOOK DEDUP WRITE ERROR]', sanitizeError(dedupErr, env));
          }
        }
        
        return new Response('OK', { status: 200 });
      } catch (e) {
        console.error('[WEBHOOK ERROR]', sanitizeError(e, env));
        if (isTransientWebhookError(e)) {
          return new Response('Service Unavailable', { status: 503 });
        }
        return new Response('Internal Error', { status: 500 });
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
// KV Pagination & Sharded Queue Helpers
// ═══════════════════════════════════════════════════════════════
async function kvListPage(env, prefix, cursor = null, limit = CONFIG.PAGE_SIZE) {
  let currentCursor = cursor || undefined;
  let emptyPages = 0;

  while (true) {
    const res = await env.YOUTUBE_BALE_DB.list({
      prefix,
      cursor: currentCursor,
      limit
    });
    const keys = Array.isArray(res.keys) ? res.keys : [];
    const listComplete = Boolean(res.list_complete);
    const nextCursor = listComplete ? null : (res.cursor || null);

    if (keys.length > 0 || listComplete) {
      return {
        keys,
        cursor: nextCursor,
        list_complete: listComplete,
        rawCursorUsed: currentCursor || null
      };
    }

    if (!nextCursor) {
      const err = new Error('KV list returned incomplete without cursor');
      err.temporary = true;
      throw err;
    }

    emptyPages++;
    if (emptyPages >= CONFIG.MAX_EMPTY_LIST_PAGES) {
      return {
        keys: [],
        cursor: nextCursor,
        list_complete: false,
        rawCursorUsed: currentCursor || null
      };
    }
    currentCursor = nextCursor;
  }
}

async function listAllByPrefix(env, prefix, mapFn = null) {
  const items = [];
  let cursor = null;

  while (true) {
    const page = await env.YOUTUBE_BALE_DB.list({
      prefix,
      cursor: cursor || undefined,
      limit: 100
    });
    const keys = Array.isArray(page.keys) ? page.keys : [];
    for (const key of keys) {
      const raw = await env.YOUTUBE_BALE_DB.get(key.name);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      items.push(mapFn ? mapFn(parsed, key.name) : parsed);
    }
    if (page.list_complete) {
      break;
    }
    if (!page.cursor) {
      const err = new Error('KV list returned incomplete without cursor');
      err.temporary = true;
      throw err;
    }
    cursor = page.cursor;
  }

  return items;
}

async function getUiCursorState(env, chatId, listName) {
  const raw = await env.YOUTUBE_BALE_DB.get(KV_KEYS.LIST_CURSOR(chatId, listName));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.cursors)) return parsed;
  } catch {}
  return null;
}

async function saveUiCursorState(env, chatId, listName, state) {
  await kvPutSafe(
    env,
    KV_KEYS.LIST_CURSOR(chatId, listName),
    JSON.stringify({ cursors: state.cursors, updatedAt: Date.now() }),
    { expirationTtl: CONFIG.UI_CURSOR_TTL }
  );
}

async function loadPaginatedRecords(env, chatId, listName, prefix, requestedPage = 0, limit = CONFIG.PAGE_SIZE) {
  let page = Number.isInteger(requestedPage) && requestedPage >= 0 ? requestedPage : 0;
  let state = await getUiCursorState(env, chatId, listName);
  let restarted = false;

  if (page === 0 || !state) {
    if (page > 0 && !state) restarted = true;
    page = 0;
    state = { cursors: [null], updatedAt: Date.now() };
  } else if (state.cursors[page] === undefined) {
    restarted = true;
    page = 0;
    state = { cursors: [null], updatedAt: Date.now() };
  }

  const cursor = state.cursors[page] || null;
  const pageRes = await kvListPage(env, prefix, cursor, limit);

  const items = [];
  for (const key of pageRes.keys) {
    const raw = await env.YOUTUBE_BALE_DB.get(key.name);
    if (!raw) continue;
    try {
      items.push(JSON.parse(raw));
    } catch {}
  }

  const hasNext = !pageRes.list_complete && Boolean(pageRes.cursor);
  if (hasNext) {
    state.cursors[page + 1] = pageRes.cursor;
  }
  await saveUiCursorState(env, chatId, listName, state);

  return {
    items,
    page,
    hasPrev: page > 0,
    hasNext,
    listComplete: pageRes.list_complete,
    restarted
  };
}

// Reusable Sharded FIFO/Index Queue (no unbounded JSON arrays, no KV.list when idle)
async function getQueueMeta(env, queueName) {
  const raw = await env.YOUTUBE_BALE_DB.get(KV_KEYS.QUEUE_META(queueName));
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function saveQueueMeta(env, queueName, meta) {
  await kvPutSafe(env, KV_KEYS.QUEUE_META(queueName), JSON.stringify(meta));
}

async function getQueueShard(env, queueName, shardNum) {
  const raw = await env.YOUTUBE_BALE_DB.get(KV_KEYS.QUEUE_SHARD(queueName, shardNum));
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

async function saveQueueShard(env, queueName, shardNum, ids) {
  if (!ids || ids.length === 0) {
    await env.YOUTUBE_BALE_DB.delete(KV_KEYS.QUEUE_SHARD(queueName, shardNum));
  } else {
    await kvPutSafe(env, KV_KEYS.QUEUE_SHARD(queueName, shardNum), JSON.stringify(ids));
  }
}

async function enqueueToShardQueue(env, queueName, id) {
  const meta = (await getQueueMeta(env, queueName)) || {
    hasPending: false,
    headShard: 0,
    tailShard: 0,
    scanShard: 0,
    count: 0,
    shardSize: CONFIG.SHARD_SIZE
  };

  let targetShard = meta.tailShard || 0;
  let shard = await getQueueShard(env, queueName, targetShard);

  if (shard.includes(id)) {
    if (!meta.hasPending) {
      meta.hasPending = true;
      await saveQueueMeta(env, queueName, meta);
    }
    return { added: false, shard: targetShard };
  }

  if (shard.length >= (meta.shardSize || CONFIG.SHARD_SIZE)) {
    targetShard = (meta.tailShard || 0) + 1;
    shard = [];
  }

  shard.push(id);
  await saveQueueShard(env, queueName, targetShard, shard);

  meta.tailShard = Math.max(meta.tailShard || 0, targetShard);
  if (!meta.hasPending) {
    meta.headShard = Math.min(meta.headShard ?? targetShard, targetShard);
    meta.scanShard = meta.headShard;
    meta.hasPending = true;
  } else if (!Number.isInteger(meta.scanShard) || meta.scanShard < meta.headShard || meta.scanShard > meta.tailShard) {
    meta.scanShard = meta.headShard;
  }
  meta.count = (meta.count || 0) + 1;
  await saveQueueMeta(env, queueName, meta);
  return { added: true, shard: targetShard };
}

async function removeFromShardQueue(env, queueName, id, knownShard = null) {
  const meta = await getQueueMeta(env, queueName);
  if (!meta) return false;

  const startShard = knownShard !== null ? knownShard : (meta.headShard || 0);
  const endShard = knownShard !== null ? knownShard : (meta.tailShard || 0);

  let removed = false;
  for (let s = startShard; s <= endShard; s++) {
    const shard = await getQueueShard(env, queueName, s);
    const idx = shard.indexOf(id);
    if (idx !== -1) {
      shard.splice(idx, 1);
      await saveQueueShard(env, queueName, s, shard);
      removed = true;
      break;
    }
  }

  if (!removed) return false;

  meta.count = Math.max(0, (meta.count || 1) - 1);
  let head = meta.headShard || 0;
  const tail = meta.tailShard || 0;
  while (head <= tail) {
    const headItems = await getQueueShard(env, queueName, head);
    if (headItems.length > 0) break;
    head++;
  }
  if (head > tail) {
    meta.headShard = tail;
    meta.scanShard = tail;
    meta.hasPending = false;
    meta.count = 0;
  } else {
    meta.headShard = head;
    if (!Number.isInteger(meta.scanShard) || meta.scanShard < head || meta.scanShard > tail) {
      meta.scanShard = head;
    }
    meta.hasPending = true;
  }
  await saveQueueMeta(env, queueName, meta);
  return true;
}

// Rotating cursor across shards so deferred jobs in head shards never starve newer ready shards
async function getNextShardQueueEntries(env, queueName, maxShards = 2) {
  const meta = await getQueueMeta(env, queueName);
  if (!meta || !meta.hasPending) {
    return { entries: [], meta: meta || { hasPending: false, count: 0, headShard: 0, tailShard: 0, scanShard: 0 } };
  }

  let head = Number.isInteger(meta.headShard) ? meta.headShard : 0;
  const tail = Number.isInteger(meta.tailShard) ? meta.tailShard : 0;
  if (head > tail) {
    meta.headShard = tail;
    meta.scanShard = tail;
    meta.hasPending = false;
    meta.count = 0;
    await saveQueueMeta(env, queueName, meta);
    return { entries: [], meta };
  }

  const prevScanShard = Number.isInteger(meta.scanShard) ? meta.scanShard : head;
  const startShard = (prevScanShard < head || prevScanShard > tail) ? head : prevScanShard;
  const totalShards = tail - head + 1;
  const limit = Math.min(Math.max(1, maxShards), totalShards);

  const entries = [];
  const emptyObserved = new Set();
  let metaDirty = startShard !== prevScanShard;

  for (let step = 0; step < limit; step++) {
    const s = head + ((startShard - head + step) % totalShards);
    const items = await getQueueShard(env, queueName, s);
    if (items.length === 0) {
      emptyObserved.add(s);
      metaDirty = true;
      continue;
    }
    for (const id of items) {
      entries.push({ id, shard: s });
    }
  }

  // Advance headShard only past shards confirmed empty
  let newHead = head;
  while (newHead <= tail && emptyObserved.has(newHead)) {
    newHead++;
  }

  if (newHead > tail) {
    meta.headShard = tail;
    meta.scanShard = tail;
    meta.hasPending = false;
    meta.count = 0;
    metaDirty = true;
  } else {
    const nextCursor = head + ((startShard - head + limit) % totalShards);
    meta.headShard = newHead;
    meta.scanShard = (nextCursor < newHead || nextCursor > tail) ? newHead : nextCursor;
    if (meta.scanShard !== prevScanShard || newHead !== head) {
      metaDirty = true;
    }
  }

  if (metaDirty) {
    await saveQueueMeta(env, queueName, meta);
  }

  return { entries, meta };
}

async function listShardQueuePage(env, queueName, requestedPage = 0, pageSize = CONFIG.PAGE_SIZE) {
  const meta = await getQueueMeta(env, queueName);
  if (!meta || !meta.hasPending) {
    return { ids: [], page: 0, hasPrev: false, hasNext: false, count: 0 };
  }

  const page = Number.isInteger(requestedPage) && requestedPage >= 0 ? requestedPage : 0;
  const skip = page * pageSize;
  const collected = [];
  let skipped = 0;
  let hasNext = false;

  const startShard = meta.headShard || 0;
  const endShard = meta.tailShard || 0;
  for (let s = startShard; s <= endShard; s++) {
    const items = await getQueueShard(env, queueName, s);
    for (const id of items) {
      if (skipped < skip) {
        skipped++;
        continue;
      }
      if (collected.length < pageSize) {
        collected.push(id);
      } else {
        hasNext = true;
        break;
      }
    }
    if (hasNext) break;
  }

  return {
    ids: collected,
    page,
    hasPrev: page > 0,
    hasNext,
    count: meta.count || collected.length
  };
}

// ═══════════════════════════════════════════════════════════════
// Admin Management
// ═══════════════════════════════════════════════════════════════
async function getAdmin(env, chatId) {
  const raw = await env.YOUTUBE_BALE_DB.get(KV_KEYS.ADMIN(chatId));
  return raw ? JSON.parse(raw) : null;
}

async function saveAdmin(env, chatId, admin) {
  await kvPutSafe(env, KV_KEYS.ADMIN(chatId), JSON.stringify(admin));
}

async function deleteAdmin(env, chatId) {
  await env.YOUTUBE_BALE_DB.delete(KV_KEYS.ADMIN(chatId));
  await env.YOUTUBE_BALE_DB.delete(KV_KEYS.ADMIN_SESSION(chatId));
}

async function listAdmins(env) {
  return await listAllByPrefix(env, 'admin:');
}

async function listAdminsPage(env, cursor = null, limit = CONFIG.PAGE_SIZE) {
  const page = await kvListPage(env, 'admin:', cursor, limit);
  const items = [];
  for (const key of page.keys) {
    const raw = await env.YOUTUBE_BALE_DB.get(key.name);
    if (raw) items.push(JSON.parse(raw));
  }
  return { items, cursor: page.cursor, list_complete: page.list_complete };
}

// ═══════════════════════════════════════════════════════════════
// Session Management
// ═══════════════════════════════════════════════════════════════
function isSessionValid(session, now = Date.now()) {
  if (!session || typeof session !== 'object') return false;
  if (typeof session.loginAt !== 'number' || !Number.isFinite(session.loginAt)) return false;
  return (now - session.loginAt) < (CONFIG.ADMIN_SESSION_TTL * 1000);
}

async function getAdminSession(env, chatId) {
  const raw = await env.YOUTUBE_BALE_DB.get(KV_KEYS.ADMIN_SESSION(chatId));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return isSessionValid(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function setAdminSession(env, chatId) {
  await kvPutSafe(env, KV_KEYS.ADMIN_SESSION(chatId), JSON.stringify({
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
  await kvPutSafe(env, KV_KEYS.ADMIN_REQUEST(chatId), JSON.stringify(request));
}

async function deleteAdminRequest(env, chatId) {
  await env.YOUTUBE_BALE_DB.delete(KV_KEYS.ADMIN_REQUEST(chatId));
}

async function listAdminRequests(env) {
  return await listAllByPrefix(env, 'admin_request:');
}

async function listAdminRequestsPage(env, cursor = null, limit = CONFIG.PAGE_SIZE) {
  const page = await kvListPage(env, 'admin_request:', cursor, limit);
  const items = [];
  for (const key of page.keys) {
    const raw = await env.YOUTUBE_BALE_DB.get(key.name);
    if (raw) items.push(JSON.parse(raw));
  }
  return { items, cursor: page.cursor, list_complete: page.list_complete };
}

// ═══════════════════════════════════════════════════════════════
// Friend Management
// ═══════════════════════════════════════════════════════════════
async function getFriend(env, chatId) {
  const raw = await env.YOUTUBE_BALE_DB.get(KV_KEYS.FRIEND(chatId));
  return raw ? JSON.parse(raw) : null;
}

async function saveFriend(env, chatId, friend) {
  await kvPutSafe(env, KV_KEYS.FRIEND(chatId), JSON.stringify(friend));
}

async function deleteFriend(env, chatId) {
  await env.YOUTUBE_BALE_DB.delete(KV_KEYS.FRIEND(chatId));
}

async function listFriends(env) {
  return await listAllByPrefix(env, 'friend:');
}

async function listFriendsPage(env, cursor = null, limit = CONFIG.PAGE_SIZE) {
  const page = await kvListPage(env, 'friend:', cursor, limit);
  const items = [];
  for (const key of page.keys) {
    const raw = await env.YOUTUBE_BALE_DB.get(key.name);
    if (raw) items.push(JSON.parse(raw));
  }
  return { items, cursor: page.cursor, list_complete: page.list_complete };
}

// ═══════════════════════════════════════════════════════════════
// YouTube Channel Management (KV-native prefix index, no unbounded array)
// ═══════════════════════════════════════════════════════════════
async function getYTChannel(env, ytId) {
  const raw = await env.YOUTUBE_BALE_DB.get(KV_KEYS.YT_CHANNEL(ytId));
  return raw ? JSON.parse(raw) : null;
}

async function saveYTChannel(env, ytId, channel) {
  await kvPutSafe(env, KV_KEYS.YT_CHANNEL(ytId), JSON.stringify(channel));
}

async function deleteYTChannel(env, ytId) {
  await env.YOUTUBE_BALE_DB.delete(KV_KEYS.YT_CHANNEL(ytId));
}

async function addYTChannelToList(env, ytId) {
  // Kept as no-op compatibility helper; channels are indexed directly via yt_channel: prefix.
  return true;
}

async function getYTChannelsList(env) {
  const channels = await listAllByPrefix(env, 'yt_channel:');
  return channels.map(ch => ch.yt_id).filter(Boolean);
}

async function listYTChannelsPage(env, cursor = null, limit = CONFIG.PAGE_SIZE) {
  const page = await kvListPage(env, 'yt_channel:', cursor, limit);
  const items = [];
  for (const key of page.keys) {
    const raw = await env.YOUTUBE_BALE_DB.get(key.name);
    if (raw) items.push(JSON.parse(raw));
  }
  return { items, cursor: page.cursor, list_complete: page.list_complete };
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
// Delivery Job Management (Sharded Index + Legacy Migration Support)
// ═══════════════════════════════════════════════════════════════
// Strictly distinguishes: missing (KV returned null), corrupt (invalid JSON/shape), and ok.
// Throws if KV.get itself fails so callers pause without skipping the record!
async function readKvRecordStrict(env, key) {
  const raw = await env.YOUTUBE_BALE_DB.get(key);
  if (raw === null || raw === undefined) {
    return { status: 'missing' };
  }
  try {
    const value = JSON.parse(raw);
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return { status: 'corrupt', error: 'Invalid record shape' };
    }
    return { status: 'ok', value };
  } catch (e) {
    return { status: 'corrupt', error: sanitizeError(e, env) };
  }
}

function normalizeDeliveryJob(job) {
  if (!job || typeof job !== 'object') return null;
  if (job.attempts === undefined) job.attempts = 0;
  if (job.kvReadAttempts === undefined) job.kvReadAttempts = 0;
  if (job.nextAttemptAt === undefined) job.nextAttemptAt = 0;
  if (job.ownerNotified === undefined) job.ownerNotified = false;
  if (job.sentCount === undefined) job.sentCount = 0;
  if (job.skippedCount === undefined) job.skippedCount = 0;
  if (job.corruptCount === undefined) job.corruptCount = 0;
  if (job.permanentFailedCount === undefined) job.permanentFailedCount = 0;
  if (job.ambiguousRecipient === undefined) job.ambiguousRecipient = null;
  if (job.lastError === undefined) job.lastError = null;
  if (job.status === undefined) job.status = 'pending';

  if (job.mode === 'friends') {
    if (job.pageKeys === undefined) {
      job.pageKeys = null;
      job.pageIndex = 0;
      job.kvCursor = job.cursor ?? null;
      job.pageCursor = null;
      job.pageListComplete = false;
    } else {
      if (!Array.isArray(job.pageKeys) && job.pageKeys !== null) job.pageKeys = null;
      if (!Number.isInteger(job.pageIndex) || job.pageIndex < 0) job.pageIndex = 0;
      if (job.kvCursor === undefined) job.kvCursor = null;
      if (job.pageCursor === undefined) job.pageCursor = null;
      job.pageListComplete = Boolean(job.pageListComplete);
    }
  } else if (job.mode === 'admins') {
    if (Array.isArray(job.recipients)) {
      // Legacy admins job compatibility
      job.legacyRecipientsMode = true;
      if (!Number.isInteger(job.cursor) || job.cursor < 0) job.cursor = 0;
    } else {
      job.legacyRecipientsMode = false;
      if (!job.ownerPhase) job.ownerPhase = 'pending';
      if (job.pageKeys === undefined) {
        job.pageKeys = null;
        job.pageIndex = 0;
        job.kvCursor = null;
        job.pageCursor = null;
        job.pageListComplete = false;
      } else {
        if (!Array.isArray(job.pageKeys) && job.pageKeys !== null) job.pageKeys = null;
        if (!Number.isInteger(job.pageIndex) || job.pageIndex < 0) job.pageIndex = 0;
        if (job.kvCursor === undefined) job.kvCursor = null;
        if (job.pageCursor === undefined) job.pageCursor = null;
        job.pageListComplete = Boolean(job.pageListComplete);
      }
    }
  }

  return job;
}

async function getDeliveryJob(env, jobId) {
  const raw = await env.YOUTUBE_BALE_DB.get(KV_KEYS.DELIVERY_JOB(jobId));
  return raw ? normalizeDeliveryJob(JSON.parse(raw)) : null;
}

async function saveDeliveryJob(env, jobId, job) {
  await kvPutSafe(env, KV_KEYS.DELIVERY_JOB(jobId), JSON.stringify(job));
}

async function deleteDeliveryJob(env, jobId) {
  await env.YOUTUBE_BALE_DB.delete(KV_KEYS.DELIVERY_JOB(jobId));
}

async function getLegacyDeliveryJobsList(env) {
  const raw = await env.YOUTUBE_BALE_DB.get(KV_KEYS.DELIVERY_JOBS_LIST);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function syncLegacyDeliveryJobsIfNeeded(env) {
  const meta = await getQueueMeta(env, QUEUE_NAMES.DELIVERY);
  if (meta) return;

  const legacyList = await getLegacyDeliveryJobsList(env);
  if (legacyList.length > 0) {
    for (const jobId of legacyList) {
      await enqueueToShardQueue(env, QUEUE_NAMES.DELIVERY, jobId);
    }
    await env.YOUTUBE_BALE_DB.delete(KV_KEYS.DELIVERY_JOBS_LIST);
  } else {
    await saveQueueMeta(env, QUEUE_NAMES.DELIVERY, {
      hasPending: false,
      headShard: 0,
      tailShard: 0,
      count: 0,
      shardSize: CONFIG.SHARD_SIZE
    });
  }
}

async function addDeliveryJobToList(env, jobId) {
  await syncLegacyDeliveryJobsIfNeeded(env);
  await enqueueToShardQueue(env, QUEUE_NAMES.DELIVERY, jobId);
}

async function removeDeliveryJobFromList(env, jobId, knownShard = null) {
  await removeFromShardQueue(env, QUEUE_NAMES.DELIVERY, jobId, knownShard);
}

async function moveJobToFailedQueue(env, job, knownShard = null) {
  await enqueueToShardQueue(env, QUEUE_NAMES.FAILED, job.id);
  await removeDeliveryJobFromList(env, job.id, knownShard);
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
  
  const userSession = isPrivate ? await getUserSession(env, chatId) : null;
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
    if (safeSecretEqual(text, env.ADMIN_PASS)) {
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
  
  if (isPrivate && auth.hasSession) {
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
  if (!safeSecretEqual(text, env.ADMIN_PASS)) {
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
  await syncLegacyDeliveryJobsIfNeeded(env);
  const deliveryMeta = await getQueueMeta(env, QUEUE_NAMES.DELIVERY);
  const failedMeta = await getQueueMeta(env, QUEUE_NAMES.FAILED);
  const bulkMeta = await getQueueMeta(env, QUEUE_NAMES.BULK_ADD);
  const restoreMeta = await getQueueMeta(env, QUEUE_NAMES.RESTORE);
  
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
    `👑 وضعیت Owner: ${owner ? '✅ ثبت‌شده' : '❌ ثبت‌نشده'}\n` +
    `📄 فهرست کانال‌ها، مدیران و مشترکان به‌صورت صفحه‌ای (۱۰تایی) قابل مشاهده است.\n`;
  
  if (config.plan === 'channel' && config.channelDestination) {
    text += `📢 مقصد کانال: \`${escapeMarkdown(config.channelDestination)}\`\n`;
  }
  
  if (deliveryMeta && deliveryMeta.hasPending && deliveryMeta.count > 0) {
    text += `\n⏳ صف اعلان‌ها: *${deliveryMeta.count}* کار معوق\n`;
  }
  if (failedMeta && failedMeta.hasPending && failedMeta.count > 0) {
    text += `⚠️ اعلان‌های ناموفق: *${failedMeta.count}* کار\n`;
  }
  if (bulkMeta && bulkMeta.hasPending && bulkMeta.count > 0) {
    text += `📥 افزودن گروهی در حال انجام: *${bulkMeta.count}* کار\n`;
  }
  if (restoreMeta && restoreMeta.hasPending && restoreMeta.count > 0) {
    text += `📦 بازیابی بکاپ در حال انجام: *${restoreMeta.count}* کار\n`;
  }
  
  const buttons = [
    [
      { text: '🔄 بروزرسانی', callback_data: 'dashboard:refresh' },
      { text: '📊 وضعیت سلامت', callback_data: 'menu:status' }
    ]
  ];
  if (failedMeta && failedMeta.hasPending && failedMeta.count > 0) {
    buttons.push([{ text: `⚠️ کارهای ناموفق (${failedMeta.count})`, callback_data: 'menu:failed_jobs' }]);
  }
  
  const keyboard = { inline_keyboard: buttons };
  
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
        `✅ مقصد تنظیم شد:\n\`${escapeMarkdown(chatInfo.title || String(chatInfo.id))}\`\n\n` +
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
          `✅ مقصد تنظیم شد:\n\`${escapeMarkdown(chatInfo.title || String(chatInfo.id))}\`\n\n` +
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
    console.error('[CHANNEL_DEST_ERROR]', sanitizeError(e, env));
    await sendToBale(env.BALE_TOKEN, chatId, `❌ خطا در بررسی مقصد:\n${escapeMarkdown(sanitizeError(e, env))}`);
  }
}

// ═══════════════════════════════════════════════════════════════
// Admin Management (True KV Cursor Pagination)
// ═══════════════════════════════════════════════════════════════
async function showAdminsMenu(env, chatId, page = 0, messageId = null) {
  const isOwner = await requireOwner(env, chatId);
  if (!isOwner) {
    await sendToBale(env.BALE_TOKEN, chatId, '❌ فقط Owner دارای نشست معتبر می‌تواند مدیران را مدیریت کند.');
    return;
  }
  
  const owner = await getOwner(env);
  const pageData = await loadPaginatedRecords(env, chatId, 'admins', 'admin:', page, CONFIG.PAGE_SIZE);
  const pageAdmins = pageData.items;
  
  let text = 
    '👔 *مدیریت مدیران*\n' +
    '━━━━━━━━━━━━━━━━━━━━\n\n';
  
  text += `👑 *Owner:*\n\`${owner ? escapeMarkdown(owner.chatId) : 'نامشخص'}\`\n\n`;
  
  if (pageData.restarted) {
    text += 'ℹ️ نشانگر صفحه منقضی شده بود؛ صفحه اول نمایش داده شد.\n\n';
  }
  
  if (pageAdmins.length > 0) {
    text += `👥 *مدیران (صفحه ${pageData.page + 1}${pageData.hasNext ? ' — صفحات بیشتر موجود است' : ' — پایان فهرست'}):*\n\n`;
    
    for (const admin of pageAdmins) {
      const session = await getAdminSession(env, admin.chatId);
      const sessionStatus = session ? '🟢 واردشده' : '⚪ خارج‌شده';
      const date = admin.createdAt ? new Date(admin.createdAt).toLocaleDateString('fa-IR') : 'نامشخص';
      
      text += `🆔 \`${escapeMarkdown(admin.chatId)}\`\n`;
      text += `   وضعیت: ${sessionStatus}\n`;
      text += `   تاریخ: ${date}\n\n`;
    }
  } else {
    text += '📭 هیچ مدیری در این صفحه ثبت نشده است.\n\n';
  }
  
  const buttons = [
    [{ text: '⏳ درخواست‌های معلق', callback_data: 'admin:requests' }]
  ];
  
  for (const admin of pageAdmins) {
    buttons.push([
      { text: `🗑 حذف ${admin.chatId}`, callback_data: `admin:confirm_remove:${admin.chatId}` }
    ]);
  }
  
  const navButtons = [];
  if (pageData.hasPrev) {
    navButtons.push({ text: '◀️ قبلی', callback_data: `admin:list:${pageData.page - 1}` });
  }
  if (pageData.hasNext) {
    navButtons.push({ text: 'بعدی ▶️', callback_data: `admin:list:${pageData.page + 1}` });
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
  const isOwner = await requireOwner(env, chatId);
  if (!isOwner) {
    await sendToBale(env.BALE_TOKEN, chatId, '❌ فقط Owner دارای نشست معتبر');
    return;
  }
  
  const pageData = await loadPaginatedRecords(env, chatId, 'admin_requests', 'admin_request:', page, CONFIG.PAGE_SIZE);
  const pageRequests = pageData.items;
  
  let text = 
    '⏳ *درخواست‌های مدیریتی*\n' +
    '━━━━━━━━━━━━━━━━━━━━\n\n';
  
  if (pageData.restarted) {
    text += 'ℹ️ نشانگر صفحه منقضی شده بود؛ صفحه اول نمایش داده شد.\n\n';
  }
  
  if (pageRequests.length === 0) {
    text += '📭 هیچ درخواست معلق وجود ندارد.\n';
  } else {
    text += `📄 صفحه ${pageData.page + 1}${pageData.hasNext ? ' (صفحات بیشتر موجود است)' : ' (پایان فهرست)'}\n\n`;
    
    for (const req of pageRequests) {
      const date = req.requestedAt ? new Date(req.requestedAt).toLocaleString('fa-IR') : 'نامشخص';
      text += `🆔 \`${escapeMarkdown(req.chatId)}\`\n`;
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
  if (pageData.hasPrev) {
    navButtons.push({ text: '◀️ قبلی', callback_data: `admin:requests:${pageData.page - 1}` });
  }
  if (pageData.hasNext) {
    navButtons.push({ text: 'بعدی ▶️', callback_data: `admin:requests:${pageData.page + 1}` });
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

async function handleAdminAction(env, chatId, callbackId, action, targetId, messageId) {
  const isOwner = await requireOwner(env, chatId);
  if (!isOwner) {
    await safeAnswerCallback(env.BALE_TOKEN, callbackId, '❌ فقط Owner دارای نشست معتبر');
    return;
  }
  
  if (!targetId || !CHAT_ID_RE.test(String(targetId))) {
    await safeAnswerCallback(env.BALE_TOKEN, callbackId, '❌ شناسه نامعتبر');
    return;
  }
  
  if (action === 'approve') {
    const request = await getAdminRequest(env, targetId);
    if (!request) {
      await safeAnswerCallback(env.BALE_TOKEN, callbackId, '❌ درخواست یافت نشد');
      return;
    }
    
    await saveAdmin(env, targetId, {
      chatId: String(targetId),
      status: 'active',
      createdAt: Date.now()
    });
    await deleteAdminRequest(env, targetId);
    
    try {
      await sendToBale(env.BALE_TOKEN, targetId, 
        '✅ درخواست شما تأیید شد.\n' +
        'شما اکنون مدیر هستید.\n' +
        'برای ورود، /login را بزنید و رمز عبور را وارد کنید.'
      );
    } catch (notifyErr) {
      console.error('[ADMIN_APPROVE_NOTIFY_ERROR]', sanitizeError(notifyErr, env));
    }
    await showAdminRequests(env, chatId, 0, messageId);
    await safeAnswerCallback(env.BALE_TOKEN, callbackId, '✅ تأیید شد');
    
  } else if (action === 'reject') {
    const request = await getAdminRequest(env, targetId);
    if (!request) {
      await safeAnswerCallback(env.BALE_TOKEN, callbackId, '❌ درخواست یافت نشد');
      return;
    }
    await deleteAdminRequest(env, targetId);
    try {
      await sendToBale(env.BALE_TOKEN, targetId, '❌ درخواست شما رد شد.');
    } catch (notifyErr) {
      console.error('[ADMIN_REJECT_NOTIFY_ERROR]', sanitizeError(notifyErr, env));
    }
    await showAdminRequests(env, chatId, 0, messageId);
    await safeAnswerCallback(env.BALE_TOKEN, callbackId, '❌ رد شد');
    
  } else if (action === 'confirm_remove') {
    const text = 
      '⚠️ *تأیید حذف مدیر*\n' +
      '━━━━━━━━━━━━━━━━━━━━\n\n' +
      `آیا از حذف مدیر \`${escapeMarkdown(targetId)}\` مطمئن هستید؟\n\n` +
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
    await safeAnswerCallback(env.BALE_TOKEN, callbackId);
    
  } else if (action === 'remove') {
    const admin = await getAdmin(env, targetId);
    if (!admin) {
      await safeAnswerCallback(env.BALE_TOKEN, callbackId, '❌ مدیر یافت نشد');
      return;
    }
    
    await deleteAdmin(env, targetId);
    try {
      await sendToBale(env.BALE_TOKEN, targetId, '❌ دسترسی مدیریتی شما حذف شد.');
    } catch (notifyErr) {
      console.error('[ADMIN_REMOVE_NOTIFY_ERROR]', sanitizeError(notifyErr, env));
    }
    await showAdminsMenu(env, chatId, 0, messageId);
    await safeAnswerCallback(env.BALE_TOKEN, callbackId, '🗑 حذف شد');
  } else {
    await safeAnswerCallback(env.BALE_TOKEN, callbackId, '❌ عملیات نامعتبر');
  }
}

// ═══════════════════════════════════════════════════════════════
// Friends Management (True KV Cursor Pagination)
// ═══════════════════════════════════════════════════════════════
async function showFriendsMenu(env, chatId, page = 0, messageId = null) {
  const pageData = await loadPaginatedRecords(env, chatId, 'friends', 'friend:', page, CONFIG.PAGE_SIZE);
  const pageFriends = pageData.items;
  
  let text = 
    '👥 *مدیریت مشترکان*\n' +
    '━━━━━━━━━━━━━━━━━━━━\n\n';
  
  if (pageData.restarted) {
    text += 'ℹ️ نشانگر صفحه منقضی شده بود؛ صفحه اول نمایش داده شد.\n\n';
  }
  
  if (pageFriends.length > 0) {
    text += `📄 صفحه ${pageData.page + 1}${pageData.hasNext ? ' (صفحات بیشتر موجود است)' : ' (پایان فهرست)'}\n\n`;
    
    for (const friend of pageFriends) {
      const status = friend.active ? '✅ فعال' : '❌ غیرفعال';
      const date = friend.subscribedAt ? new Date(friend.subscribedAt).toLocaleDateString('fa-IR') : 'نامشخص';
      text += `🆔 \`${escapeMarkdown(friend.chatId)}\`\n`;
      text += `   وضعیت: ${status}\n`;
      text += `   تاریخ: ${date}\n\n`;
    }
  } else {
    text += '📭 هیچ مشترکی در این صفحه ثبت نشده است.\n';
  }
  
  const buttons = [];
  const navButtons = [];
  
  if (pageData.hasPrev) {
    navButtons.push({ text: '◀️ قبلی', callback_data: `friends:list:${pageData.page - 1}` });
  }
  if (pageData.hasNext) {
    navButtons.push({ text: 'بعدی ▶️', callback_data: `friends:list:${pageData.page + 1}` });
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
// YouTube Channel Management (True KV Cursor Pagination + Bulk Add)
// ═══════════════════════════════════════════════════════════════
async function showChannelsMenu(env, chatId, page = 0, messageId = null) {
  const pageData = await loadPaginatedRecords(env, chatId, 'channels', 'yt_channel:', page, CONFIG.PAGE_SIZE);
  const channels = pageData.items;
  
  if (channels.length === 0 && pageData.page === 0) {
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
  
  let text = 
    '📺 *کانال‌های یوتیوب*\n' +
    '━━━━━━━━━━━━━━━━━━━━\n\n';
  
  if (pageData.restarted) {
    text += 'ℹ️ نشانگر صفحه منقضی شده بود؛ صفحه اول نمایش داده شد.\n\n';
  }
  
  text += `📄 صفحه ${pageData.page + 1}${pageData.hasNext ? ' (صفحات بیشتر موجود است)' : ' (پایان فهرست)'}\n\n`;
  
  for (const ch of channels) {
    text += `🎬 *${escapeMarkdown(ch.name || 'نامشخص')}*\n`;
    text += `\`${escapeMarkdown(ch.yt_id)}\`\n\n`;
  }
  
  const buttons = [];
  
  for (const ch of channels) {
    const labelName = String(ch.name || ch.yt_id).substring(0, 20);
    buttons.push([
      { text: `❌ حذف ${labelName}`, callback_data: `channel:confirm_del:${ch.yt_id}` }
    ]);
  }
  
  buttons.push([{ text: '➕ افزودن کانال', callback_data: 'menu:add' }]);
  
  const navButtons = [];
  if (pageData.hasPrev) {
    navButtons.push({ text: '◀️ قبلی', callback_data: `channels:list:${pageData.page - 1}` });
  }
  if (pageData.hasNext) {
    navButtons.push({ text: 'بعدی ▶️', callback_data: `channels:list:${pageData.page + 1}` });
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
    'ℹ️ فهرست‌های بزرگ به‌صورت دسته‌ای و قابل ادامه پردازش می‌شوند.\n\n' +
    '⏳ منتظر ارسال شما هستم...';
  
  const keyboard = {
    inline_keyboard: [
      [{ text: '❌ لغو', callback_data: 'menu:main' }]
    ]
  };
  
  await sendToBale(env.BALE_TOKEN, chatId, text, keyboard);
}

async function getBulkAddJob(env, jobId) {
  const raw = await env.YOUTUBE_BALE_DB.get(KV_KEYS.BULK_ADD_JOB(jobId));
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function saveBulkAddJob(env, job) {
  job.updatedAt = Date.now();
  await kvPutSafe(env, KV_KEYS.BULK_ADD_JOB(job.id), JSON.stringify(job));
}

function pushSampleBounded(arr, item, maxLen = 10) {
  if (!Array.isArray(arr)) return [item];
  if (arr.length < maxLen) arr.push(item);
  return arr;
}

function buildBulkAddSummaryText(job) {
  const statusLabel = job.status === 'completed'
    ? '✅ تکمیل‌شده'
    : (job.status === 'failed' ? '❌ ناموفق' : '⏳ در حال پردازش');
  let text =
    '📊 *وضعیت افزودن گروهی کانال‌ها*\n' +
    '━━━━━━━━━━━━━━━━━━━━\n\n' +
    `وضعیت: *${statusLabel}*\n` +
    `پیشرفت: *${job.processedCount}* از *${job.totalInputs}*\n` +
    `✅ موفق: *${job.successCount}*\n` +
    `⚠️ تکراری: *${job.duplicateCount}*\n` +
    `❌ ناموفق: *${job.errorCount}*\n`;

  if (job.sampleSuccess && job.sampleSuccess.length > 0) {
    text += '\nنمونه اضافه‌شده:\n' + job.sampleSuccess.map(s => `• ${escapeMarkdown(s)}`).join('\n') + '\n';
  }
  if (job.sampleErrors && job.sampleErrors.length > 0) {
    text += '\nنمونه خطا:\n' + job.sampleErrors.map(s => `• ${escapeMarkdown(s)}`).join('\n') + '\n';
  }
  if (job.status === 'pending') {
    text += '\nℹ️ باقی موارد به‌صورت خودکار در اجرای بعدی Cron پردازش می‌شوند.';
  }
  return text;
}

async function createBulkAddJob(env, chatId, inputs) {
  const jobId = `ba_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const chunkSize = CONFIG.BULK_ADD_CHUNK_SIZE;
  const totalChunks = Math.ceil(inputs.length / chunkSize);

  for (let i = 0; i < totalChunks; i++) {
    const chunk = inputs.slice(i * chunkSize, (i + 1) * chunkSize);
    await kvPutSafe(env, KV_KEYS.BULK_ADD_CHUNK(jobId, i), JSON.stringify(chunk));
  }

  const job = {
    id: jobId,
    requestedBy: chatId,
    status: 'pending',
    totalInputs: inputs.length,
    totalChunks,
    chunkSize,
    processedCount: 0,
    chunkIndex: 0,
    itemIndex: 0,
    successCount: 0,
    duplicateCount: 0,
    errorCount: 0,
    sampleSuccess: [],
    sampleDuplicates: [],
    sampleErrors: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
    completedAt: null,
    lastError: null
  };

  await saveBulkAddJob(env, job);
  await enqueueToShardQueue(env, QUEUE_NAMES.BULK_ADD, jobId);
  return job;
}

async function processBulkAddJob(env, job, budget, maxItems = CONFIG.BULK_ADD_BATCH_SIZE) {
  let processedNow = 0;

  while (processedNow < maxItems && job.chunkIndex < job.totalChunks) {
    if (budget && !budget.canAfford(2)) {
      break;
    }

    const chunkKey = KV_KEYS.BULK_ADD_CHUNK(job.id, job.chunkIndex);
    const chunkRaw = await env.YOUTUBE_BALE_DB.get(chunkKey);
    if (!chunkRaw) {
      job.chunkIndex++;
      job.itemIndex = 0;
      await saveBulkAddJob(env, job);
      continue;
    }

    let chunk;
    try {
      chunk = JSON.parse(chunkRaw);
      if (!Array.isArray(chunk)) throw new Error('Invalid chunk');
    } catch (e) {
      job.errorCount++;
      job.lastError = sanitizeError(e, env);
      job.chunkIndex++;
      job.itemIndex = 0;
      await env.YOUTUBE_BALE_DB.delete(chunkKey);
      await saveBulkAddJob(env, job);
      continue;
    }

    while (job.itemIndex < chunk.length && processedNow < maxItems) {
      const input = String(chunk[job.itemIndex] || '').trim();
      if (!input) {
        job.itemIndex++;
        job.processedCount++;
        await saveBulkAddJob(env, job);
        continue;
      }

      const needsResolveFetch = !YT_CHANNEL_ID_RE.test(input) && !/\/channel\/(UC[a-zA-Z0-9_-]{22})(?:[/?#]|$)/.test(input);
      if (budget && !budget.canAfford(needsResolveFetch ? 2 : 1)) {
        await saveBulkAddJob(env, job);
        return job;
      }

      try {
        const channelId = await resolveChannelId(input, budget);
        if (!channelId) {
          job.errorCount++;
          job.sampleErrors = pushSampleBounded(job.sampleErrors, `${input}: یافت نشد`);
          job.itemIndex++;
          job.processedCount++;
          processedNow++;
          await saveBulkAddJob(env, job);
          continue;
        }

        const existing = await getYTChannel(env, channelId);
        if (existing) {
          job.duplicateCount++;
          job.sampleDuplicates = pushSampleBounded(job.sampleDuplicates, `${input}`);
          job.itemIndex++;
          job.processedCount++;
          processedNow++;
          await saveBulkAddJob(env, job);
          continue;
        }

        let info = null;
        try {
          if (budget && !budget.canAfford(1)) {
            await saveBulkAddJob(env, job);
            return job;
          }
          info = await fetchChannelInfo(channelId, budget);
        } catch (infoErr) {
          if (infoErr && infoErr.isBudgetExhausted) {
            await saveBulkAddJob(env, job);
            return job;
          }
          info = null;
        }

        const initialEntries = info && Array.isArray(info.entries) ? info.entries : [];
        const latestEntry = initialEntries.length > 0 ? initialEntries[initialEntries.length - 1] : null;
        await saveYTChannel(env, channelId, {
          yt_id: channelId,
          name: (info && info.name) || 'نامشخص',
          last_vid: latestEntry ? latestEntry.videoId : '',
          lastPublishedTs: (latestEntry && latestEntry.publishedTs) ? latestEntry.publishedTs : Date.now(),
          recentProcessedIds: initialEntries.slice(-CONFIG.RECENT_PROCESSED_IDS_LIMIT).map(e => e.videoId),
          added_at: Date.now()
        });

        job.successCount++;
        job.sampleSuccess = pushSampleBounded(job.sampleSuccess, `${input} → ${(info && info.name) || 'نامشخص'}`);
        job.itemIndex++;
        job.processedCount++;
        processedNow++;
        await saveBulkAddJob(env, job);
      } catch (e) {
        if (e && e.isBudgetExhausted) {
          await saveBulkAddJob(env, job);
          return job;
        }
        job.errorCount++;
        job.lastError = sanitizeError(e, env);
        job.sampleErrors = pushSampleBounded(job.sampleErrors, `${input}: ${job.lastError}`);
        job.itemIndex++;
        job.processedCount++;
        processedNow++;
        await saveBulkAddJob(env, job);
      }
    }

    if (job.itemIndex >= chunk.length) {
      await env.YOUTUBE_BALE_DB.delete(chunkKey);
      job.chunkIndex++;
      job.itemIndex = 0;
      await saveBulkAddJob(env, job);
    }
  }

  if (job.chunkIndex >= job.totalChunks) {
    job.status = 'completed';
    job.completedAt = Date.now();
    await saveBulkAddJob(env, job);
    await removeFromShardQueue(env, QUEUE_NAMES.BULK_ADD, job.id);
  }

  return job;
}

async function processPendingBulkAddJobs(env, budget) {
  const { entries } = await getNextShardQueueEntries(env, QUEUE_NAMES.BULK_ADD, 1);
  if (entries.length === 0) return;

  for (const entry of entries) {
    if (budget && !budget.canAfford(2)) break;
    const job = await getBulkAddJob(env, entry.id);
    if (!job) {
      await removeFromShardQueue(env, QUEUE_NAMES.BULK_ADD, entry.id, entry.shard);
      continue;
    }
    if (job.status === 'completed') {
      await removeFromShardQueue(env, QUEUE_NAMES.BULK_ADD, entry.id, entry.shard);
      continue;
    }

    await processBulkAddJob(env, job, budget, CONFIG.BULK_ADD_BATCH_SIZE);

    if (job.status === 'completed' && job.requestedBy && (!budget || budget.canAfford(1))) {
      try {
        const keyboard = {
          inline_keyboard: [
            [{ text: '📋 لیست کانال‌ها', callback_data: 'menu:list' }],
            [{ text: '🔙 بازگشت به منو', callback_data: 'menu:main' }]
          ]
        };
        await sendToBale(env.BALE_TOKEN, job.requestedBy, buildBulkAddSummaryText(job), keyboard, budget);
      } catch (notifyErr) {
        console.error('[BULK_ADD_NOTIFY_ERROR]', sanitizeError(notifyErr, env));
      }
    }
  }
}

async function showBulkAddStatus(env, chatId, jobId, messageId = null) {
  const job = await getBulkAddJob(env, jobId);
  if (!job) {
    const text = '❌ کار افزودن گروهی یافت نشد.';
    if (messageId) {
      await editMessage(env.BALE_TOKEN, chatId, messageId, text);
    } else {
      await sendToBale(env.BALE_TOKEN, chatId, text);
    }
    return;
  }

  const buttons = [];
  if (job.status === 'pending') {
    buttons.push([{ text: '🔄 بروزرسانی وضعیت', callback_data: `bulk:status:${job.id}` }]);
  }
  buttons.push([{ text: '📋 لیست کانال‌ها', callback_data: 'menu:list' }]);
  buttons.push([{ text: '🔙 بازگشت به منو', callback_data: 'menu:main' }]);

  const text = buildBulkAddSummaryText(job);
  const keyboard = { inline_keyboard: buttons };
  if (messageId) {
    await editMessage(env.BALE_TOKEN, chatId, messageId, text, keyboard);
  } else {
    await sendToBale(env.BALE_TOKEN, chatId, text, keyboard);
  }
}

async function handleAddChannels(env, chatId, text) {
  const args = text.startsWith('/add') ? text.slice(4).trim() : text.trim();
  if (!args) {
    await sendToBale(env.BALE_TOKEN, chatId, '❌ فرمت اشتباه.');
    return;
  }
  
  const inputs = args.split('\n').map(s => s.trim()).filter(s => s);
  if (inputs.length === 0) {
    await sendToBale(env.BALE_TOKEN, chatId, '❌ هیچ کانالی وارد نشده است.');
    return;
  }
  
  await sendToBale(env.BALE_TOKEN, chatId, `⏳ در حال ثبت صف و پردازش ${inputs.length} کانال...`);
  
  const job = await createBulkAddJob(env, chatId, inputs);
  const localBudget = createExecutionBudget(CONFIG.BULK_ADD_WEBHOOK_BUDGET);
  await processBulkAddJob(env, job, localBudget, CONFIG.BULK_ADD_BATCH_SIZE);
  
  const buttons = [];
  if (job.status === 'pending') {
    buttons.push([{ text: '🔄 وضعیت پردازش', callback_data: `bulk:status:${job.id}` }]);
  }
  buttons.push([{ text: '📋 لیست کانال‌ها', callback_data: 'menu:list' }]);
  buttons.push([{ text: '🔙 بازگشت به منو', callback_data: 'menu:main' }]);
  
  await sendToBale(env.BALE_TOKEN, chatId, buildBulkAddSummaryText(job), { inline_keyboard: buttons });
}

async function handleDeleteChannelConfirm(env, chatId, callbackId, ytId, messageId) {
  if (!ytId || !SAFE_ID_RE.test(ytId)) {
    await safeAnswerCallback(env.BALE_TOKEN, callbackId, '❌ شناسه کانال نامعتبر');
    return;
  }
  
  const channel = await getYTChannel(env, ytId);
  
  if (!channel) {
    await safeAnswerCallback(env.BALE_TOKEN, callbackId, '❌ کانال یافت نشد');
    return;
  }
  
  const text = 
    '⚠️ *تأیید حذف کانال*\n' +
    '━━━━━━━━━━━━━━━━━━━━\n\n' +
    `آیا از حذف کانال زیر مطمئن هستید؟\n\n` +
    `🎬 *${escapeMarkdown(channel.name || 'نامشخص')}*\n` +
    `\`${escapeMarkdown(channel.yt_id)}\`\n\n` +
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
  
  await safeAnswerCallback(env.BALE_TOKEN, callbackId);
}

async function handleDeleteChannel(env, chatId, callbackId, ytId, messageId) {
  if (!ytId || !SAFE_ID_RE.test(ytId)) {
    await safeAnswerCallback(env.BALE_TOKEN, callbackId, '❌ شناسه کانال نامعتبر');
    return;
  }
  
  const channel = await getYTChannel(env, ytId);
  
  if (!channel) {
    await safeAnswerCallback(env.BALE_TOKEN, callbackId, '❌ کانال یافت نشد');
    return;
  }
  
  await deleteYTChannel(env, ytId);
  await showChannelsMenu(env, chatId, 0, messageId);
  await safeAnswerCallback(env.BALE_TOKEN, callbackId, `✅ ${String(channel.name || ytId).slice(0, 40)} حذف شد`);
}

async function handleDeleteChannelCmd(env, chatId, text) {
  const id = text.startsWith('/del') ? text.slice(4).trim() : text.trim();
  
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
  await sendToBale(env.BALE_TOKEN, chatId, `✅ کانال "${escapeMarkdown(channel.name || id)}" حذف شد.`);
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
  await syncLegacyDeliveryJobsIfNeeded(env);
  const deliveryMeta = await getQueueMeta(env, QUEUE_NAMES.DELIVERY);
  const failedMeta = await getQueueMeta(env, QUEUE_NAMES.FAILED);
  const bulkMeta = await getQueueMeta(env, QUEUE_NAMES.BULK_ADD);
  const restoreMeta = await getQueueMeta(env, QUEUE_NAMES.RESTORE);
  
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
  
  const scanState = config.channelScanCursor ? 'در حال ادامهٔ چرخه (Cursor فعال)' : 'ابتدای چرخه';
  
  const text =
    '📊 *وضعیت سلامت ربات*\n' +
    '━━━━━━━━━━━━━━━━━━━━\n\n' +
    `🤖 نسخه ربات: \`${BOT_VERSION}\`\n` +
    `💾 وضعیت KV: ${kvStatus}\n` +
    `🔗 وضعیت Webhook: ${webhookStatus}\n` +
    `🌐 آدرس Webhook:\n\`${escapeMarkdown(webhookUrl)}\`\n\n` +
    `🎯 پلن فعال: *${planNames[config.plan] || 'نامشخص'}*\n` +
    `👑 Owner: ${owner ? '✅ ثبت‌شده' : '❌ ثبت‌نشده'}\n` +
    `🔔 اعلان‌ها: ${config.notificationsEnabled ? '✅ روشن' : '❌ خاموش'}\n` +
    `ℹ️ شمارش کل کانال‌ها/مدیران/مشترکان بدون اسکن کامل KV انجام نمی‌شود.\n` +
    (config.plan === 'channel' && config.channelDestination 
      ? `📢 مقصد: \`${escapeMarkdown(config.channelDestination)}\`\n` 
      : '') +
    (deliveryMeta && deliveryMeta.hasPending && deliveryMeta.count > 0 ? `\n⏳ صف اعلان‌ها: *${deliveryMeta.count}* کار معوق\n` : '') +
    (failedMeta && failedMeta.hasPending && failedMeta.count > 0 ? `⚠️ کارهای ناموفق: *${failedMeta.count}* کار\n` : '') +
    (bulkMeta && bulkMeta.hasPending && bulkMeta.count > 0 ? `📥 افزودن گروهی: *${bulkMeta.count}* کار در حال اجرا\n` : '') +
    (restoreMeta && restoreMeta.hasPending && restoreMeta.count > 0 ? `📦 بازیابی بکاپ: *${restoreMeta.count}* کار در حال اجرا\n` : '') +
    `\n⏰ آخرین اجرای Cron:\n${lastCron}\n\n` +
    `📍 وضعیت بررسی کانال‌ها: ${scanState}`;
  
  const buttons = [
    [{ text: '🔄 بروزرسانی', callback_data: 'menu:status' }],
  ];
  if (failedMeta && failedMeta.hasPending && failedMeta.count > 0) {
    buttons.push([{ text: `⚠️ کارهای ناموفق (${failedMeta.count})`, callback_data: 'menu:failed_jobs' }]);
  }
  buttons.push([{ text: '🔙 بازگشت به منو', callback_data: 'menu:main' }]);
  
  const keyboard = { inline_keyboard: buttons };
  
  if (messageId) {
    await editMessage(env.BALE_TOKEN, chatId, messageId, text, keyboard);
  } else {
    await sendToBale(env.BALE_TOKEN, chatId, text, keyboard);
  }
}

// ═══════════════════════════════════════════════════════════════
// Backup & Restore (Strict Validation + Resumable Batches)
// ═══════════════════════════════════════════════════════════════
function isPlainObject(val) {
  return val !== null && typeof val === 'object' && !Array.isArray(val);
}

function isValidEntityId(id) {
  if (typeof id === 'number' && Number.isSafeInteger(id)) return true;
  if (typeof id === 'string') {
    const trimmed = id.trim();
    return trimmed.length > 0 && trimmed.length <= 64 && CHAT_ID_RE.test(trimmed);
  }
  return false;
}

function sanitizeConfigForBackup(config) {
  if (!isPlainObject(config)) return {};
  return {
    plan: VALID_PLANS.has(config.plan) ? config.plan : 'friends',
    notificationsEnabled: config.notificationsEnabled !== false,
    lastCronRun: Number.isFinite(config.lastCronRun) && config.lastCronRun >= 0 ? config.lastCronRun : 0,
    lastCheckedIndex: Number.isFinite(config.lastCheckedIndex) && config.lastCheckedIndex >= 0 ? config.lastCheckedIndex : 0,
    channelDestination: typeof config.channelDestination === 'string' && config.channelDestination.trim()
      ? config.channelDestination.trim()
      : null,
    createdAt: Number.isFinite(config.createdAt) && config.createdAt >= 0 ? config.createdAt : Date.now()
  };
}

function validateChannelRecord(ch, idx) {
  if (!isPlainObject(ch)) throw new Error(`رکورد کانال شماره ${idx + 1} نامعتبر است.`);
  if (typeof ch.yt_id !== 'string' || !YT_CHANNEL_ID_RE.test(ch.yt_id)) {
    throw new Error(`شناسه کانال شماره ${idx + 1} نامعتبر است.`);
  }
  if (ch.name !== undefined && typeof ch.name !== 'string') {
    throw new Error(`نام کانال ${ch.yt_id} نامعتبر است.`);
  }
  if (ch.last_vid !== undefined && typeof ch.last_vid !== 'string') {
    throw new Error(`last_vid کانال ${ch.yt_id} نامعتبر است.`);
  }
  if (ch.lastPublishedTs !== undefined && (!Number.isFinite(ch.lastPublishedTs) || ch.lastPublishedTs < 0)) {
    throw new Error(`lastPublishedTs کانال ${ch.yt_id} نامعتبر است.`);
  }
  if (ch.added_at !== undefined && (!Number.isFinite(ch.added_at) || ch.added_at < 0)) {
    throw new Error(`added_at کانال ${ch.yt_id} نامعتبر است.`);
  }
  if (ch.recentProcessedIds !== undefined) {
    if (!Array.isArray(ch.recentProcessedIds) || !ch.recentProcessedIds.every(id => typeof id === 'string' && SAFE_ID_RE.test(id))) {
      throw new Error(`recentProcessedIds کانال ${ch.yt_id} نامعتبر است.`);
    }
  }
  return {
    yt_id: ch.yt_id,
    name: ch.name || 'نامشخص',
    last_vid: ch.last_vid || '',
    lastPublishedTs: ch.lastPublishedTs !== undefined ? ch.lastPublishedTs : Date.now(),
    added_at: ch.added_at !== undefined ? ch.added_at : Date.now(),
    recentProcessedIds: Array.isArray(ch.recentProcessedIds)
      ? Array.from(new Set(ch.recentProcessedIds)).slice(-CONFIG.RECENT_PROCESSED_IDS_LIMIT)
      : (ch.last_vid ? [ch.last_vid] : [])
  };
}

function validateBackupPayload(backup) {
  if (!isPlainObject(backup)) {
    throw new Error('ساختار فایل بکاپ نامعتبر است (باید JSON object باشد).');
  }

  // Reject any explicitly unsupported version
  const hasExplicitVersion = Object.prototype.hasOwnProperty.call(backup, 'version') && backup.version !== undefined;
  if (hasExplicitVersion && backup.version !== 3 && backup.version !== 4) {
    throw new Error(`نسخه بکاپ (${String(backup.version)}) پشتیبانی نمی‌شود.`);
  }

  if (backup.timestamp !== undefined) {
    const parsedTs = typeof backup.timestamp === 'number' ? backup.timestamp : Date.parse(backup.timestamp);
    if (!Number.isFinite(parsedTs)) {
      throw new Error('فیلد timestamp در بکاپ نامعتبر است.');
    }
  }

  // Version 3 format (explicit version === 3, or legacy unversioned object with `data` object)
  if (backup.version === 3 || (!hasExplicitVersion && isPlainObject(backup.data))) {
    const oldState = isPlainObject(backup.data) ? backup.data : backup;
    const hasKnownField = (
      Object.prototype.hasOwnProperty.call(oldState, 'adminChatId') ||
      Object.prototype.hasOwnProperty.call(oldState, 'channels') ||
      Object.prototype.hasOwnProperty.call(oldState, 'notificationsEnabled')
    );
    if (!hasKnownField) {
      throw new Error('ساختار بکاپ نسخه ۳ ناقص است.');
    }
    if (oldState.adminChatId !== undefined && oldState.adminChatId !== null && !isValidEntityId(oldState.adminChatId)) {
      throw new Error('شناسه adminChatId در بکاپ نسخه ۳ نامعتبر است.');
    }
    if (oldState.notificationsEnabled !== undefined && typeof oldState.notificationsEnabled !== 'boolean') {
      throw new Error('فیلد notificationsEnabled در بکاپ نسخه ۳ نامعتبر است.');
    }
    let normalizedChannels = [];
    if (oldState.channels !== undefined) {
      if (!Array.isArray(oldState.channels)) {
        throw new Error('فیلد channels در بکاپ نسخه ۳ باید آرایه باشد.');
      }
      normalizedChannels = oldState.channels.map((ch, idx) => validateChannelRecord(ch, idx));
    }
    return {
      version: 3,
      timestamp: backup.timestamp || null,
      ownerChatId: oldState.adminChatId ? String(oldState.adminChatId).trim() : null,
      notificationsEnabled: oldState.notificationsEnabled !== false,
      config: null,
      admins: [],
      requests: [],
      friends: [],
      channels: normalizedChannels
    };
  }

  if (backup.version !== 4) {
    throw new Error('نسخه یا ساختار فایل بکاپ نامعتبر است.');
  }

  // Strict Version 4 validation
  if (!isPlainObject(backup.config)) {
    throw new Error('فیلد config در بکاپ نسخه ۴ الزامی و نامعتبر است.');
  }
  if (!VALID_PLANS.has(backup.config.plan)) {
    throw new Error('فیلد config.plan در بکاپ نسخه ۴ نامعتبر است.');
  }
  if (typeof backup.config.notificationsEnabled !== 'boolean') {
    throw new Error('فیلد config.notificationsEnabled در بکاپ نسخه ۴ باید boolean باشد.');
  }
  if (backup.config.channelDestination !== undefined && backup.config.channelDestination !== null) {
    if (typeof backup.config.channelDestination !== 'string' || !CHANNEL_DEST_RE.test(backup.config.channelDestination.trim())) {
      throw new Error('فیلد config.channelDestination در بکاپ نسخه ۴ نامعتبر است.');
    }
  }
  if (backup.config.lastCronRun !== undefined && (!Number.isFinite(backup.config.lastCronRun) || backup.config.lastCronRun < 0)) {
    throw new Error('فیلد config.lastCronRun نامعتبر است.');
  }
  if (backup.config.lastCheckedIndex !== undefined && (!Number.isFinite(backup.config.lastCheckedIndex) || backup.config.lastCheckedIndex < 0)) {
    throw new Error('فیلد config.lastCheckedIndex نامعتبر است.');
  }
  if (backup.config.createdAt !== undefined && (!Number.isFinite(backup.config.createdAt) || backup.config.createdAt < 0)) {
    throw new Error('فیلد config.createdAt نامعتبر است.');
  }

  let normalizedOwner = null;
  if (backup.owner !== undefined && backup.owner !== null) {
    if (!isPlainObject(backup.owner) || !isValidEntityId(backup.owner.chatId)) {
      throw new Error('فیلد owner در بکاپ نسخه ۴ نامعتبر است.');
    }
    if (backup.owner.createdAt !== undefined && (!Number.isFinite(backup.owner.createdAt) || backup.owner.createdAt < 0)) {
      throw new Error('فیلد owner.createdAt نامعتبر است.');
    }
    normalizedOwner = {
      chatId: String(backup.owner.chatId).trim(),
      createdAt: backup.owner.createdAt !== undefined ? backup.owner.createdAt : Date.now()
    };
  }

  if (!Array.isArray(backup.admins)) throw new Error('فیلد admins در بکاپ نسخه ۴ باید آرایه باشد.');
  const normalizedAdmins = backup.admins.map((admin, idx) => {
    if (!isPlainObject(admin) || !isValidEntityId(admin.chatId)) {
      throw new Error(`رکورد مدیر شماره ${idx + 1} نامعتبر است.`);
    }
    if (admin.status !== 'active' && admin.status !== 'inactive') {
      throw new Error(`وضعیت مدیر شماره ${idx + 1} نامعتبر است.`);
    }
    if (admin.createdAt !== undefined && (!Number.isFinite(admin.createdAt) || admin.createdAt < 0)) {
      throw new Error(`createdAt مدیر شماره ${idx + 1} نامعتبر است.`);
    }
    return {
      chatId: String(admin.chatId).trim(),
      status: admin.status,
      createdAt: admin.createdAt !== undefined ? admin.createdAt : Date.now()
    };
  });

  if (!Array.isArray(backup.requests)) throw new Error('فیلد requests در بکاپ نسخه ۴ باید آرایه باشد.');
  const normalizedRequests = backup.requests.map((req, idx) => {
    if (!isPlainObject(req) || !isValidEntityId(req.chatId)) {
      throw new Error(`رکورد درخواست شماره ${idx + 1} نامعتبر است.`);
    }
    if (req.status !== undefined && typeof req.status !== 'string') {
      throw new Error(`وضعیت درخواست شماره ${idx + 1} نامعتبر است.`);
    }
    if (req.requestedAt !== undefined && (!Number.isFinite(req.requestedAt) || req.requestedAt < 0)) {
      throw new Error(`requestedAt درخواست شماره ${idx + 1} نامعتبر است.`);
    }
    return {
      chatId: String(req.chatId).trim(),
      status: req.status || 'pending',
      requestedAt: req.requestedAt !== undefined ? req.requestedAt : Date.now()
    };
  });

  if (!Array.isArray(backup.friends)) throw new Error('فیلد friends در بکاپ نسخه ۴ باید آرایه باشد.');
  const normalizedFriends = backup.friends.map((friend, idx) => {
    if (!isPlainObject(friend) || !isValidEntityId(friend.chatId)) {
      throw new Error(`رکورد مشترک شماره ${idx + 1} نامعتبر است.`);
    }
    if (typeof friend.active !== 'boolean') {
      throw new Error(`وضعیت active مشترک شماره ${idx + 1} باید boolean باشد.`);
    }
    if (friend.subscribedAt !== undefined && (!Number.isFinite(friend.subscribedAt) || friend.subscribedAt < 0)) {
      throw new Error(`subscribedAt مشترک شماره ${idx + 1} نامعتبر است.`);
    }
    return {
      chatId: String(friend.chatId).trim(),
      active: friend.active,
      subscribedAt: friend.subscribedAt !== undefined ? friend.subscribedAt : Date.now()
    };
  });

  if (!Array.isArray(backup.channels)) throw new Error('فیلد channels در بکاپ نسخه ۴ باید آرایه باشد.');
  const normalizedChannels = backup.channels.map((ch, idx) => validateChannelRecord(ch, idx));

  return {
    version: 4,
    timestamp: backup.timestamp || null,
    ownerChatId: normalizedOwner ? normalizedOwner.chatId : null,
    notificationsEnabled: backup.config.notificationsEnabled,
    config: sanitizeConfigForBackup(backup.config),
    admins: normalizedAdmins,
    requests: normalizedRequests,
    friends: normalizedFriends,
    channels: normalizedChannels
  };
}

async function getRestoreJob(env, jobId) {
  const raw = await env.YOUTUBE_BALE_DB.get(KV_KEYS.RESTORE_JOB(jobId));
  if (!raw) return null;
  try {
    const job = JSON.parse(raw);
    if (!job || typeof job !== 'object') return null;
    if (job.attempts === undefined) job.attempts = 0;
    if (job.nextAttemptAt === undefined) job.nextAttemptAt = 0;
    if (job.ownerNotified === undefined) job.ownerNotified = false;
    if (job.chunkCleanupPending === undefined) job.chunkCleanupPending = null;
    return job;
  } catch {
    return null;
  }
}

async function saveRestoreJob(env, job) {
  job.updatedAt = Date.now();
  await kvPutSafe(env, KV_KEYS.RESTORE_JOB(job.id), JSON.stringify(job));
}

function buildRestoreSummaryText(job) {
  const statusMap = {
    completed: '✅ تکمیل‌شده',
    failed: '❌ ناموفق',
    retry_wait: '⏳ در انتظار تلاش مجدد',
    pending: '⏳ در حال بازیابی'
  };
  const statusLabel = statusMap[job.status] || '⏳ در حال بازیابی';
  let text =
    '📦 *وضعیت بازیابی بکاپ*\n' +
    '━━━━━━━━━━━━━━━━━━━━\n\n' +
    `وضعیت: *${statusLabel}*\n` +
    `نسخه فایل: *${job.backupVersion}*\n` +
    `پیشرفت: *${job.appliedOps}* از *${job.totalOps}*\n` +
    `تلاش‌ها: *${job.attempts || 0}*\n` +
    `📺 کانال‌ها: *${job.counts.channels}*\n` +
    `👥 مشترکان: *${job.counts.friends}*\n` +
    `👔 مدیران: *${job.counts.admins}*\n` +
    `⏳ درخواست‌ها: *${job.counts.requests}*\n`;

  if (job.backupTimestamp) {
    text += `📅 تاریخ بکاپ: ${new Date(job.backupTimestamp).toLocaleString('fa-IR')}\n`;
  }
  if (job.status === 'pending') {
    text += '\nℹ️ باقی رکوردها به‌صورت خودکار در اجرای بعدی Cron بازیابی می‌شوند.';
  } else if (job.status === 'retry_wait') {
    const nextStr = job.nextAttemptAt ? new Date(job.nextAttemptAt).toLocaleString('fa-IR') : 'اجرای بعدی';
    text += `\n⚠️ خطای موقت رخ داد؛ بازیابی از همان آیتم در ${nextStr} ادامه می‌یابد.`;
    if (job.lastError) {
      text += `\nدلیل: ${escapeMarkdown(job.lastError)}`;
    }
  } else if (job.status === 'failed' && job.lastError) {
    text += `\n⚠️ خطا: ${escapeMarkdown(job.lastError)}\nداده‌های قبلی حذف نشده‌اند.`;
  }
  return text;
}

async function createRestoreJob(env, chatId, validated) {
  const jobId = `rs_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const ops = [];

  for (const admin of validated.admins) {
    ops.push({ type: 'admin', id: admin.chatId, data: admin });
  }
  for (const req of validated.requests) {
    ops.push({ type: 'request', id: req.chatId, data: req });
  }
  for (const friend of validated.friends) {
    ops.push({ type: 'friend', id: friend.chatId, data: friend });
  }
  for (const ch of validated.channels) {
    ops.push({ type: 'channel', id: ch.yt_id, data: ch });
  }
  if (validated.ownerChatId) {
    ops.push({ type: 'owner_if_missing', id: validated.ownerChatId, data: { chatId: validated.ownerChatId } });
  }
  // Apply config LAST so partial restore never activates incomplete settings prematurely
  if (validated.version === 4 && validated.config) {
    ops.push({ type: 'config_v4', id: 'config', data: validated.config });
  } else if (validated.version === 3) {
    ops.push({ type: 'config_v3', id: 'config', data: { notificationsEnabled: validated.notificationsEnabled } });
  }

  const chunkSize = CONFIG.RESTORE_CHUNK_SIZE;
  const totalChunks = Math.ceil(ops.length / chunkSize);

  for (let i = 0; i < totalChunks; i++) {
    const chunk = ops.slice(i * chunkSize, (i + 1) * chunkSize);
    await kvPutSafe(env, KV_KEYS.RESTORE_CHUNK(jobId, i), JSON.stringify(chunk));
  }

  const job = {
    id: jobId,
    requestedBy: chatId,
    status: 'pending',
    backupVersion: validated.version,
    backupTimestamp: validated.timestamp,
    totalOps: ops.length,
    appliedOps: 0,
    totalChunks,
    chunkIndex: 0,
    itemIndex: 0,
    chunkCleanupPending: null,
    attempts: 0,
    nextAttemptAt: 0,
    ownerNotified: false,
    counts: {
      channels: validated.channels.length,
      friends: validated.friends.length,
      admins: validated.admins.length,
      requests: validated.requests.length
    },
    createdAt: Date.now(),
    updatedAt: Date.now(),
    completedAt: null,
    lastError: null
  };

  await saveRestoreJob(env, job);
  await enqueueToShardQueue(env, QUEUE_NAMES.RESTORE, jobId);
  return job;
}

async function markRestoreJobError(env, job, err, isPermanent = false) {
  const safeMsg = sanitizeError(err, env);
  job.attempts = (job.attempts || 0) + 1;
  job.lastError = safeMsg;

  if (isPermanent || job.attempts >= CONFIG.MAX_RESTORE_ATTEMPTS) {
    job.status = 'failed';
    job.nextAttemptAt = 0;
  } else {
    job.status = 'retry_wait';
    job.nextAttemptAt = Date.now() + computeRetryDelayMs(job.attempts);
  }

  try {
    await saveRestoreJob(env, job);
  } catch (saveErr) {
    console.error('[RESTORE_JOB_SAVE_ERROR]', sanitizeError(saveErr, env));
  }
  return job;
}

async function processRestoreJob(env, job, maxOps = CONFIG.RESTORE_BATCH_SIZE) {
  // Never re-run or mutate an already completed or permanently failed job
  if (!job || job.status === 'completed' || job.status === 'failed') {
    return job;
  }

  let processedNow = 0;
  job.status = 'pending';

  while (true) {
    // Phase 2: Durable chunk cleanup MUST run before advancing past a completed chunk or treating it as missing
    if (job.chunkCleanupPending && typeof job.chunkCleanupPending === 'object') {
      const prevCleanup = { ...job.chunkCleanupPending };
      const cleanupIndex = Number.isInteger(prevCleanup.chunkIndex) ? prevCleanup.chunkIndex : job.chunkIndex;
      const cleanupKey = KV_KEYS.RESTORE_CHUNK(job.id, cleanupIndex);
      const prevChunkIndex = job.chunkIndex;
      const prevItemIndex = job.itemIndex;

      try {
        // Delete is idempotent in KV: retrying on an already-deleted chunk is safe
        await env.YOUTUBE_BALE_DB.delete(cleanupKey);
      } catch (delErr) {
        // Keep chunkCleanupPending intact so next retry ONLY repeats cleanup (never re-runs ops)
        return await markRestoreJobError(env, job, delErr, false);
      }

      const nextChunkIndex = Math.max(prevChunkIndex, cleanupIndex + 1);
      job.chunkIndex = nextChunkIndex;
      job.itemIndex = 0;
      job.chunkCleanupPending = null;
      job.attempts = 0;
      job.nextAttemptAt = 0;
      job.lastError = null;
      const isNowComplete = job.chunkIndex >= job.totalChunks;
      job.status = isNowComplete ? 'completed' : 'pending';
      if (isNowComplete) {
        job.completedAt = Date.now();
      }

      try {
        await saveRestoreJob(env, job);
      } catch (finalSaveErr) {
        // Revert in-memory completion/advance so callers never falsely report completion.
        // Persisted state in KV still has chunkCleanupPending set, so next retry skips missing-chunk safely.
        job.chunkIndex = prevChunkIndex;
        job.itemIndex = prevItemIndex;
        job.chunkCleanupPending = prevCleanup;
        job.completedAt = null;
        return await markRestoreJobError(env, job, finalSaveErr, false);
      }

      if (isNowComplete) {
        return job;
      }
      if (processedNow >= maxOps) {
        return job;
      }
      continue;
    }

    if (job.chunkIndex >= job.totalChunks || processedNow >= maxOps) {
      break;
    }

    // Phase 1: Execute operations inside current chunk
    const chunkKey = KV_KEYS.RESTORE_CHUNK(job.id, job.chunkIndex);
    let chunkRaw;
    try {
      chunkRaw = await env.YOUTUBE_BALE_DB.get(chunkKey);
    } catch (readErr) {
      return await markRestoreJobError(env, job, readErr, false);
    }

    if (chunkRaw === null || chunkRaw === undefined) {
      const err = new Error(`Chunk ${job.chunkIndex} missing during restore`);
      err.permanent = true;
      return await markRestoreJobError(env, job, err, true);
    }

    let chunk;
    try {
      chunk = JSON.parse(chunkRaw);
      if (!Array.isArray(chunk)) throw new Error('Invalid restore chunk');
    } catch (e) {
      e.permanent = true;
      return await markRestoreJobError(env, job, e, true);
    }

    while (job.itemIndex < chunk.length && processedNow < maxOps) {
      const op = chunk[job.itemIndex];
      try {
        if (op.type === 'admin') {
          await saveAdmin(env, op.id, op.data);
        } else if (op.type === 'request') {
          await saveAdminRequest(env, op.id, op.data);
        } else if (op.type === 'friend') {
          await saveFriend(env, op.id, op.data);
        } else if (op.type === 'channel') {
          await saveYTChannel(env, op.id, op.data);
        } else if (op.type === 'owner_if_missing') {
          const existingOwner = await getOwner(env);
          if (!existingOwner) {
            await setOwner(env, String(op.id));
          }
        } else if (op.type === 'config_v4') {
          const existingConfig = await getConfig(env);
          await saveConfig(env, {
            ...existingConfig,
            ...op.data,
            channelScanCursor: null,
            channelScanPageKeys: null,
            channelScanPageIndex: 0,
            channelScanListComplete: false
          });
        } else if (op.type === 'config_v3') {
          const existingConfig = await getConfig(env);
          existingConfig.notificationsEnabled = op.data.notificationsEnabled !== false;
          existingConfig.channelScanCursor = null;
          existingConfig.channelScanPageKeys = null;
          existingConfig.channelScanPageIndex = 0;
          existingConfig.channelScanListComplete = false;
          await saveConfig(env, existingConfig);
        } else {
          const unknownErr = new Error(`Unknown restore op: ${String(op.type)}`);
          unknownErr.permanent = true;
          throw unknownErr;
        }
        job.itemIndex++;
        job.appliedOps++;
        job.attempts = 0;
        job.nextAttemptAt = 0;
        job.lastError = null;
        processedNow++;
      } catch (e) {
        return await markRestoreJobError(env, job, e, Boolean(e && e.permanent));
      }
    }

    if (job.itemIndex >= chunk.length) {
      // Mark chunk completion durably BEFORE deleting the chunk key!
      job.chunkCleanupPending = {
        chunkIndex: job.chunkIndex,
        chunkKey,
        appliedAt: Date.now()
      };
      job.attempts = 0;
      job.nextAttemptAt = 0;
      job.lastError = null;
      job.status = 'pending';
      try {
        await saveRestoreJob(env, job);
      } catch (preDelSaveErr) {
        // Chunk was NOT deleted because completion state could not be saved durably yet
        return await markRestoreJobError(env, job, preDelSaveErr, false);
      }
      // Loop continues immediately into Phase 2 cleanup
      continue;
    }

    // Batch limit reached mid-chunk: persist itemIndex safely
    job.status = 'pending';
    try {
      await saveRestoreJob(env, job);
    } catch (midSaveErr) {
      return await markRestoreJobError(env, job, midSaveErr, false);
    }
    return job;
  }

  if (job.chunkIndex >= job.totalChunks && !job.chunkCleanupPending) {
    job.status = 'completed';
    job.completedAt = Date.now();
    job.lastError = null;
    job.attempts = 0;
    job.nextAttemptAt = 0;
    try {
      await saveRestoreJob(env, job);
    } catch (doneSaveErr) {
      job.completedAt = null;
      return await markRestoreJobError(env, job, doneSaveErr, false);
    }
  } else {
    job.status = 'pending';
    try {
      await saveRestoreJob(env, job);
    } catch (pendSaveErr) {
      return await markRestoreJobError(env, job, pendSaveErr, false);
    }
  }

  return job;
}

async function notifyOwnerRestoreFinishedOnce(env, job, budget = null) {
  if (job.ownerNotified || !job.requestedBy) return;
  if (budget && !budget.canAfford(1)) return;
  try {
    await sendToBale(env.BALE_TOKEN, job.requestedBy, buildRestoreSummaryText(job), null, budget);
    job.ownerNotified = true;
    await saveRestoreJob(env, job);
  } catch (notifyErr) {
    if (notifyErr && notifyErr.isBudgetExhausted) return;
    if (notifyErr && notifyErr.recipientPermanent) {
      job.ownerNotified = true;
      await saveRestoreJob(env, job).catch(() => {});
    }
    console.error('[RESTORE_NOTIFY_ERROR]', sanitizeError(notifyErr, env));
  }
}

async function processPendingRestoreJobs(env, budget = null) {
  const { entries } = await getNextShardQueueEntries(env, QUEUE_NAMES.RESTORE, 2);
  if (entries.length === 0) return false;

  const now = Date.now();
  let configMayHaveChanged = false;
  for (const entry of entries) {
    const job = await getRestoreJob(env, entry.id);
    if (!job) {
      await removeFromShardQueue(env, QUEUE_NAMES.RESTORE, entry.id, entry.shard);
      continue;
    }

    if (job.status === 'completed') {
      if (!job.ownerNotified && job.requestedBy) {
        await notifyOwnerRestoreFinishedOnce(env, job, budget);
      }
      if (job.ownerNotified || !job.requestedBy) {
        await removeFromShardQueue(env, QUEUE_NAMES.RESTORE, entry.id, entry.shard);
      }
      continue;
    }

    if (job.status === 'failed') {
      if (!job.ownerNotified && job.requestedBy) {
        await notifyOwnerRestoreFinishedOnce(env, job, budget);
      }
      if (job.ownerNotified || !job.requestedBy) {
        await enqueueToShardQueue(env, QUEUE_NAMES.FAILED_RESTORES, job.id);
        await removeFromShardQueue(env, QUEUE_NAMES.RESTORE, entry.id, entry.shard);
      }
      continue;
    }

    if (job.status === 'retry_wait' && job.nextAttemptAt && job.nextAttemptAt > now) {
      continue;
    }

    try {
      await processRestoreJob(env, job, CONFIG.RESTORE_BATCH_SIZE);
    } catch (saveErr) {
      // Do not claim completion if saving job progress itself failed
      console.error('[RESTORE_SAVE_ERROR]', sanitizeError(saveErr, env));
      continue;
    }

    if (job.status === 'completed') {
      configMayHaveChanged = true;
      if (!job.ownerNotified && job.requestedBy) {
        await notifyOwnerRestoreFinishedOnce(env, job, budget);
      }
      if (job.ownerNotified || !job.requestedBy) {
        await removeFromShardQueue(env, QUEUE_NAMES.RESTORE, entry.id, entry.shard);
      }
    } else if (job.status === 'failed') {
      if (!job.ownerNotified && job.requestedBy) {
        await notifyOwnerRestoreFinishedOnce(env, job, budget);
      }
      if (job.ownerNotified || !job.requestedBy) {
        await enqueueToShardQueue(env, QUEUE_NAMES.FAILED_RESTORES, job.id);
        await removeFromShardQueue(env, QUEUE_NAMES.RESTORE, entry.id, entry.shard);
      }
    }
  }
  return configMayHaveChanged;
}

async function showRestoreStatus(env, chatId, jobId, messageId = null) {
  const job = await getRestoreJob(env, jobId);
  if (!job) {
    const text = '❌ کار بازیابی یافت نشد.';
    if (messageId) {
      await editMessage(env.BALE_TOKEN, chatId, messageId, text);
    } else {
      await sendToBale(env.BALE_TOKEN, chatId, text);
    }
    return;
  }

  const buttons = [];
  if (job.status === 'pending' || job.status === 'retry_wait') {
    buttons.push([{ text: '🔄 بروزرسانی وضعیت', callback_data: `restore:status:${job.id}` }]);
  }
  buttons.push([{ text: '🔙 بازگشت به منو', callback_data: 'menu:main' }]);

  const text = buildRestoreSummaryText(job);
  const keyboard = { inline_keyboard: buttons };
  if (messageId) {
    await editMessage(env.BALE_TOKEN, chatId, messageId, text, keyboard);
  } else {
    await sendToBale(env.BALE_TOKEN, chatId, text, keyboard);
  }
}

async function showFailedRestoresMenu(env, chatId, page = 0, messageId = null) {
  const pageInfo = await listShardQueuePage(env, QUEUE_NAMES.FAILED_RESTORES, page, CONFIG.PAGE_SIZE);
  let text =
    '⚠️ *بازیابی‌های ناموفق*\n' +
    '━━━━━━━━━━━━━━━━━━━━\n\n';
  const buttons = [];
  if (pageInfo.ids.length === 0) {
    text += '✅ هیچ بازیابی ناموفقی وجود ندارد.\n';
  } else {
    text += `📄 صفحه ${pageInfo.page + 1}${pageInfo.hasNext ? ' (صفحات بیشتر موجود است)' : ' (پایان فهرست)'}\n\n`;
    for (const jobId of pageInfo.ids) {
      const job = await getRestoreJob(env, jobId);
      if (!job) continue;
      text += `📦 \`${escapeMarkdown(job.id)}\` (v${job.backupVersion})\n`;
      text += `   پیشرفت: ${job.appliedOps}/${job.totalOps} | تلاش‌ها: ${job.attempts || 0}\n`;
      if (job.lastError) text += `   خطا: ${escapeMarkdown(String(job.lastError).slice(0, 80))}\n`;
      text += '\n';
      buttons.push([{ text: `🔎 جزئیات ${job.id}`, callback_data: `restore:status:${job.id}` }]);
    }
  }
  const navButtons = [];
  if (pageInfo.hasPrev) navButtons.push({ text: '◀️ قبلی', callback_data: `restore:failed:${pageInfo.page - 1}` });
  if (pageInfo.hasNext) navButtons.push({ text: 'بعدی ▶️', callback_data: `restore:failed:${pageInfo.page + 1}` });
  if (navButtons.length > 0) buttons.push(navButtons);
  buttons.push([{ text: '🔙 بازگشت', callback_data: 'menu:backup' }]);
  const keyboard = { inline_keyboard: buttons };
  if (messageId) {
    await editMessage(env.BALE_TOKEN, chatId, messageId, text, keyboard);
  } else {
    await sendToBale(env.BALE_TOKEN, chatId, text, keyboard);
  }
}

async function showBackupMenu(env, chatId, messageId = null) {
  const failedRestoreMeta = await getQueueMeta(env, QUEUE_NAMES.FAILED_RESTORES);
  const text = 
    '📦 *بکاپ و بازیابی*\n' +
    '━━━━━━━━━━━━━━━━━━━━\n\n' +
    '• بکاپ شامل تمام تنظیمات، مدیران، مشترکان و کانال‌ها است\n' +
    '• رمز عبور، نشست‌ها، اطلاعات بازخورد و تاریخچه کپی در بکاپ ذخیره نمی‌شوند\n' +
    '• برای بازیابی، فایل بکاپ را ارسال کنید';
  
  const buttons = [
    [{ text: '📥 تهیه بکاپ', callback_data: 'backup:create' }]
  ];
  if (failedRestoreMeta && failedRestoreMeta.hasPending && failedRestoreMeta.count > 0) {
    buttons.push([{ text: `⚠️ بازیابی‌های ناموفق (${failedRestoreMeta.count})`, callback_data: 'restore:failed:0' }]);
  }
  buttons.push([{ text: '🔙 بازگشت', callback_data: 'menu:main' }]);
  const keyboard = { inline_keyboard: buttons };
  
  if (messageId) {
    await editMessage(env.BALE_TOKEN, chatId, messageId, text, keyboard);
  } else {
    await sendToBale(env.BALE_TOKEN, chatId, text, keyboard);
  }
}

async function handleBackup(env, chatId) {
  await sendToBale(env.BALE_TOKEN, chatId, '⏳ در حال تهیه بکاپ...');
  
  try {
    const config = sanitizeConfigForBackup(await getConfig(env));
    const ownerRaw = await getOwner(env);
    const owner = ownerRaw && ownerRaw.chatId
      ? { chatId: String(ownerRaw.chatId), createdAt: ownerRaw.createdAt || Date.now() }
      : null;
    const admins = (await listAdmins(env)).map(a => ({
      chatId: String(a.chatId),
      status: a.status === 'inactive' ? 'inactive' : 'active',
      createdAt: a.createdAt || Date.now()
    }));
    const requests = (await listAdminRequests(env)).map(r => ({
      chatId: String(r.chatId),
      status: r.status || 'pending',
      requestedAt: r.requestedAt || Date.now()
    }));
    const friends = (await listFriends(env)).map(f => ({
      chatId: String(f.chatId),
      active: Boolean(f.active),
      subscribedAt: f.subscribedAt || Date.now()
    }));
    const channels = (await listAllByPrefix(env, 'yt_channel:')).map(ch => ({
      yt_id: ch.yt_id,
      name: ch.name || 'نامشخص',
      last_vid: ch.last_vid || '',
      lastPublishedTs: Number.isFinite(ch.lastPublishedTs) ? ch.lastPublishedTs : 0,
      added_at: Number.isFinite(ch.added_at) ? ch.added_at : Date.now(),
      recentProcessedIds: Array.isArray(ch.recentProcessedIds)
        ? ch.recentProcessedIds.slice(-CONFIG.RECENT_PROCESSED_IDS_LIMIT)
        : (ch.last_vid ? [ch.last_vid] : [])
    }));
    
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
    
    const res = await sendDocumentToBale(env.BALE_TOKEN, formData);
    
    await sendToBale(env.BALE_TOKEN, chatId, '✅ بکاپ با موفقیت ارسال شد.');
    
  } catch (e) {
    const safeMsg = sanitizeError(e, env);
    console.error('[BACKUP ERROR]', safeMsg);
    if (e && e.ambiguous) {
      await sendToBale(
        env.BALE_TOKEN,
        chatId,
        `⚠️ *ارسال فایل بکاپ در وضعیت مبهم (needs_review)*\n` +
        `به‌علت Timeout، قطع ارتباط یا پاسخ نامطمئن سرور مشخص نیست فایل ارسال شده است یا خیر.\n` +
        `ارسال خودکار دوباره انجام نشد؛ لطفاً ابتدا چت را بررسی کنید و در صورت نبود فایل دوباره /backup را بزنید.\n` +
        `دلیل: ${escapeMarkdown(safeMsg)}`
      );
      return;
    }
    await sendToBale(env.BALE_TOKEN, chatId, `❌ خطا در بکاپ: ${escapeMarkdown(safeMsg)}`);
  }
}

async function handleRestore(env, chatId, fileId) {
  await sendToBale(env.BALE_TOKEN, chatId, '⏳ در حال بررسی و اعتبارسنجی بکاپ...');
  
  try {
    if (!fileId || typeof fileId !== 'string') {
      throw new Error('شناسه فایل نامعتبر است.');
    }

    const fileRes = await fetchWithBudget(
      `https://tapi.bale.ai/bot${env.BALE_TOKEN}/getFile?file_id=${encodeURIComponent(fileId)}`,
      {},
      CONFIG.FETCH_TIMEOUT,
      null
    );
    const fileData = await parseBaleResponse(fileRes, {
      isSideEffect: false,
      fallbackMsg: 'دریافت اطلاعات فایل ناموفق بود.'
    });
    const filePath = fileData.result?.file_path;
    if (!filePath || typeof filePath !== 'string') throw new Error('مسیر فایل در پاسخ API یافت نشد.');
    
    const downloadRes = await fetchWithBudget(
      `https://tapi.bale.ai/file/bot${env.BALE_TOKEN}/${filePath}`,
      {},
      CONFIG.FETCH_TIMEOUT,
      null
    );
    if (!downloadRes.ok) throw new Error('دانلود فایل بکاپ ناموفق بود.');
    
    const content = await downloadRes.text();
    let backup;
    try {
      backup = JSON.parse(content);
    } catch {
      throw new Error('فایل JSON معتبر نیست.');
    }
    
    // Validate EVERYTHING before writing a single key to KV
    const validated = validateBackupPayload(backup);
    
    const job = await createRestoreJob(env, chatId, validated);
    await processRestoreJob(env, job, CONFIG.RESTORE_BATCH_SIZE);
    
    const buttons = [];
    if (job.status === 'pending' || job.status === 'retry_wait') {
      buttons.push([{ text: '🔄 وضعیت بازیابی', callback_data: `restore:status:${job.id}` }]);
    }
    buttons.push([{ text: '🔙 بازگشت به منو', callback_data: 'menu:main' }]);
    
    await sendToBale(
      env.BALE_TOKEN,
      chatId,
      buildRestoreSummaryText(job),
      { inline_keyboard: buttons }
    );
    
    if (job.status === 'completed' || job.status === 'failed') {
      job.ownerNotified = true;
      await saveRestoreJob(env, job).catch(() => {});
      if (job.status === 'failed') {
        await enqueueToShardQueue(env, QUEUE_NAMES.FAILED_RESTORES, job.id);
      }
      await removeFromShardQueue(env, QUEUE_NAMES.RESTORE, job.id);
    }
    
  } catch (e) {
    const safeMsg = sanitizeError(e, env);
    console.error('[RESTORE ERROR]', safeMsg);
    await sendToBale(env.BALE_TOKEN, chatId, `❌ خطا در بازیابی: ${escapeMarkdown(safeMsg)}`);
  }
}

// ═══════════════════════════════════════════════════════════════
// Failed Delivery Jobs Panel
// ═══════════════════════════════════════════════════════════════
async function showFailedJobsMenu(env, chatId, page = 0, messageId = null) {
  const pageInfo = await listShardQueuePage(env, QUEUE_NAMES.FAILED, page, CONFIG.PAGE_SIZE);
  let text =
    '⚠️ *کارهای ناموفق و نیازمند بررسی*\n' +
    '━━━━━━━━━━━━━━━━━━━━\n\n';

  const buttons = [];
  if (pageInfo.ids.length === 0) {
    text += '✅ هیچ کار ناموفق یا نیازمند بررسی وجود ندارد.\n';
  } else {
    text += `📄 صفحه ${pageInfo.page + 1}${pageInfo.hasNext ? ' (صفحات بیشتر موجود است)' : ' (پایان فهرست)'}\n\n`;
    for (const jobId of pageInfo.ids) {
      const job = await getDeliveryJob(env, jobId);
      if (!job) continue;
      if (job.status === 'needs_review') {
        const amb = job.ambiguousRecipient || {};
        text += `🟠 *نیازمند بررسی (ارسال مبهم)* \`${escapeMarkdown(job.videoId || job.id)}\` (${escapeMarkdown(job.mode || job.plan || '?')})\n`;
        if (amb.chatId) {
          text += `   گیرنده: \`${escapeMarkdown(amb.chatId)}\`\n`;
        }
        text += `   وضعیت: احتمال ارسال قبلی وجود دارد (Timeout/خطای شبکه)\n`;
        if (job.lastError) {
          text += `   دلیل: ${escapeMarkdown(String(job.lastError).slice(0, 80))}\n`;
        }
        text += '\n';
        buttons.push([
          { text: `🔁 تلاش مجدد ${job.id}`, callback_data: `jobs:confirm_retry:${job.id}` },
          { text: '⏭ عبور از گیرنده', callback_data: `jobs:skip:${job.id}` }
        ]);
        buttons.push([
          { text: `🗑 حذف ${job.id}`, callback_data: `jobs:dismiss:${job.id}` }
        ]);
      } else {
        text += `🎬 \`${escapeMarkdown(job.videoId || job.id)}\` (${escapeMarkdown(job.mode || job.plan || '?')})\n`;
        text += `   تلاش‌ها: ${job.attempts || 0} | ارسال‌شده: ${job.sentCount || 0}\n`;
        if (job.lastError) {
          text += `   خطا: ${escapeMarkdown(String(job.lastError).slice(0, 80))}\n`;
        }
        text += '\n';
        buttons.push([
          { text: `🔁 تلاش مجدد ${job.id}`, callback_data: `jobs:retry:${job.id}` },
          { text: '🗑 حذف', callback_data: `jobs:dismiss:${job.id}` }
        ]);
      }
    }
  }

  const navButtons = [];
  if (pageInfo.hasPrev) {
    navButtons.push({ text: '◀️ قبلی', callback_data: `jobs:failed:list:${pageInfo.page - 1}` });
  }
  if (pageInfo.hasNext) {
    navButtons.push({ text: 'بعدی ▶️', callback_data: `jobs:failed:list:${pageInfo.page + 1}` });
  }
  if (navButtons.length > 0) buttons.push(navButtons);
  buttons.push([{ text: '🔙 بازگشت', callback_data: 'menu:main' }]);

  const keyboard = { inline_keyboard: buttons };
  if (messageId) {
    await editMessage(env.BALE_TOKEN, chatId, messageId, text, keyboard);
  } else {
    await sendToBale(env.BALE_TOKEN, chatId, text, keyboard);
  }
}

// ═══════════════════════════════════════════════════════════════
// Cron Job & Notification Delivery (Shared Execution Budget)
// ═══════════════════════════════════════════════════════════════
function computeRetryDelayMs(attempts) {
  const exp = Math.max(0, attempts - 1);
  return Math.min(CONFIG.RETRY_BASE_DELAY_MS * Math.pow(2, exp), CONFIG.RETRY_MAX_DELAY_MS);
}

function findNewVideos(channel, entries) {
  if (!Array.isArray(entries) || entries.length === 0) return { newVideos: [], baselineEntry: null };

  const sorted = [...entries].sort((a, b) => {
    const tsA = Number.isFinite(a.publishedTs) ? a.publishedTs : 0;
    const tsB = Number.isFinite(b.publishedTs) ? b.publishedTs : 0;
    if (tsA !== tsB) return tsA - tsB;
    return String(a.videoId).localeCompare(String(b.videoId));
  });

  const lastVid = channel.last_vid || '';
  const lastTs = Number.isFinite(channel.lastPublishedTs) ? channel.lastPublishedTs : 0;

  // Guard against dumping historical archive for an uninitialized channel
  if (!lastVid && lastTs <= 0) {
    return { newVideos: [], baselineEntry: sorted[sorted.length - 1] };
  }

  const seenIds = new Set(Array.isArray(channel.recentProcessedIds) ? channel.recentProcessedIds : []);
  if (lastVid) seenIds.add(lastVid);

  const anchorIdx = lastVid ? sorted.findIndex(e => e.videoId === lastVid) : -1;
  const newVideos = [];

  for (let i = 0; i < sorted.length; i++) {
    const entry = sorted[i];
    if (!entry || !entry.videoId || seenIds.has(entry.videoId)) continue;
    const entryTs = Number.isFinite(entry.publishedTs) ? entry.publishedTs : 0;

    if (lastTs > 0) {
      if (entryTs > lastTs) {
        newVideos.push(entry);
      } else if (entryTs === lastTs && entry.videoId !== lastVid && (anchorIdx === -1 || i > anchorIdx)) {
        newVideos.push(entry);
      }
    } else if (anchorIdx !== -1 && i > anchorIdx) {
      newVideos.push(entry);
    }
  }

  return { newVideos, baselineEntry: null };
}

async function runCron(env) {
  let config = await getConfig(env);
  const owner = await getOwner(env);
  if (!owner) return;

  const budget = createExecutionBudget(CONFIG.MAX_SUBREQUESTS, CONFIG.MAX_CONCURRENT_FETCHES);

  // 1) Continue any pending resumable restore jobs (independent of notifications/channels)
  const restoredConfig = await processPendingRestoreJobs(env, budget);
  if (restoredConfig) {
    config = await getConfig(env);
  }

  let configDirty = false;
  let enqueuedCount = 0;

  if (config.notificationsEnabled !== false) {
    // 2) Process pending delivery jobs FIRST — completely independent of YouTube channel list
    await processPendingJobs(env, config, owner, budget);

    // 3) Check YouTube channels for new videos using remaining shared budget
    if (budget.canAfford(1)) {
      let pageKeys = Array.isArray(config.channelScanPageKeys) ? config.channelScanPageKeys : null;
      let pageIndex = Number.isInteger(config.channelScanPageIndex) && config.channelScanPageIndex >= 0
        ? config.channelScanPageIndex
        : 0;
      let listComplete = Boolean(config.channelScanListComplete);

      if (!pageKeys || pageIndex >= pageKeys.length) {
        const pageRes = await kvListPage(env, 'yt_channel:', config.channelScanCursor || null, CONFIG.BATCH_SIZE);
        if (pageRes.keys.length === 0 && pageRes.list_complete) {
          if (config.channelScanCursor || config.channelScanPageKeys || config.channelScanPageIndex || config.channelScanListComplete) {
            config.channelScanCursor = null;
            config.channelScanPageKeys = null;
            config.channelScanPageIndex = 0;
            config.channelScanListComplete = false;
            config.lastCheckedIndex = 0;
            configDirty = true;
          }
          pageKeys = [];
        } else {
          pageKeys = pageRes.keys.map(k => k.name);
          pageIndex = 0;
          listComplete = pageRes.list_complete;
          config.channelScanCursor = pageRes.list_complete ? null : pageRes.cursor;
          config.channelScanPageKeys = pageKeys;
          config.channelScanPageIndex = 0;
          config.channelScanListComplete = listComplete;
          configDirty = true;
        }
      }

      while (pageIndex < pageKeys.length) {
        if (!budget.canAfford(1)) {
          break;
        }

        const keyName = pageKeys[pageIndex];
        const rawChannel = await env.YOUTUBE_BALE_DB.get(keyName);
        if (!rawChannel) {
          pageIndex++;
          config.channelScanPageIndex = pageIndex;
          configDirty = true;
          continue;
        }

        let channel;
        try {
          channel = JSON.parse(rawChannel);
        } catch {
          pageIndex++;
          config.channelScanPageIndex = pageIndex;
          configDirty = true;
          continue;
        }

        // Skip channels waiting for RSS retry backoff or marked permanently broken (without touching last_vid)
        const scanNow = Date.now();
        if (channel.rssPermanentError) {
          pageIndex++;
          config.channelScanPageIndex = pageIndex;
          configDirty = true;
          continue;
        }
        if (channel.rssNextAttemptAt && channel.rssNextAttemptAt > scanNow) {
          pageIndex++;
          config.channelScanPageIndex = pageIndex;
          configDirty = true;
          continue;
        }

        let info;
        try {
          info = await fetchChannelInfo(channel.yt_id, budget);
        } catch (e) {
          if (e && e.isBudgetExhausted) {
            break;
          }
          const safeMsg = sanitizeError(e, env);
          console.error(`[CRON] Error in ${channel.yt_id}:`, safeMsg);
          const isParseTemp = Boolean(e && e.errorType === 'rss_parse_temporary');
          const isTempRssError = Boolean(
            e && (
              e.temporary === true ||
              e.errorType === 'rss_temporary' ||
              isParseTemp ||
              e.name === 'AbortError' ||
              e.name === 'TypeError' ||
              e.httpStatus === 408 ||
              e.httpStatus === 425 ||
              e.httpStatus === 429 ||
              (typeof e.httpStatus === 'number' && e.httpStatus >= 500)
            )
          );
          if (isTempRssError) {
            channel.rssLastError = safeMsg;
            if (isParseTemp) {
              // Independent counter for malformed/incomplete XML (never affected by network errors)
              channel.rssParseRetryCount = (channel.rssParseRetryCount || 0) + 1;
              channel.rssErrorType = 'parse';
              if (channel.rssParseRetryCount >= CONFIG.MAX_RSS_PARSE_RETRIES) {
                channel.rssPermanentError = true;
                channel.rssFailedAt = Date.now();
                channel.rssNextAttemptAt = 0;
              } else {
                channel.rssNextAttemptAt = Date.now() + computeRetryDelayMs(channel.rssParseRetryCount);
                channel.rssPermanentError = false;
              }
            } else {
              // Independent counter for network/timeout/HTTP temporary errors (never disables channel permanently)
              channel.rssRetryCount = (channel.rssRetryCount || 0) + 1;
              channel.rssErrorType = 'network';
              const retryDelay = (e && Number.isFinite(e.retryAfterMs) && e.retryAfterMs > 0)
                ? Math.min(e.retryAfterMs, CONFIG.RETRY_MAX_DELAY_MS)
                : computeRetryDelayMs(channel.rssRetryCount);
              channel.rssNextAttemptAt = Date.now() + retryDelay;
              channel.rssPermanentError = false;
            }
          } else {
            channel.rssPermanentError = true;
            channel.rssErrorType = 'permanent';
            channel.rssFailedAt = Date.now();
            channel.rssNextAttemptAt = 0;
            channel.rssLastError = safeMsg;
          }
          // Preserve channel.last_vid / lastPublishedTs / recentProcessedIds; advance scan so other channels are not blocked
          try {
            await saveYTChannel(env, channel.yt_id, channel);
          } catch (chRetrySaveErr) {
            console.error(`[CRON] Failed saving RSS retry state for ${channel.yt_id}:`, sanitizeError(chRetrySaveErr, env));
          }
          pageIndex++;
          config.channelScanPageIndex = pageIndex;
          configDirty = true;
          continue;
        }

        // RSS fetch succeeded: clear any previous retry/error state immediately
        let rssStateCleared = false;
        if (channel.rssRetryCount || channel.rssParseRetryCount || channel.rssNextAttemptAt || channel.rssLastError || channel.rssErrorType || channel.rssPermanentError || channel.rssFailedAt) {
          channel.rssRetryCount = 0;
          channel.rssParseRetryCount = 0;
          channel.rssNextAttemptAt = 0;
          channel.rssLastError = null;
          channel.rssErrorType = null;
          channel.rssPermanentError = false;
          channel.rssFailedAt = null;
          rssStateCleared = true;
        }

        const entries = Array.isArray(info.entries) ? info.entries : [];
        const { newVideos, baselineEntry } = findNewVideos(channel, entries);

        if (baselineEntry) {
          channel.last_vid = baselineEntry.videoId;
          channel.lastPublishedTs = baselineEntry.publishedTs || Date.now();
          channel.recentProcessedIds = entries.slice(-CONFIG.RECENT_PROCESSED_IDS_LIMIT).map(e => e.videoId);
          if (info.name && info.name !== 'نامشخص') channel.name = info.name;
          await saveYTChannel(env, channel.yt_id, channel);
          pageIndex++;
          config.channelScanPageIndex = pageIndex;
          configDirty = true;
          continue;
        }

        let enqueueFailed = false;
        let channelUpdated = false;
        for (const video of newVideos) {
          try {
            const channelName = (info.name && info.name !== 'نامشخص') ? info.name : (channel.name || 'نامشخص');
            await enqueueVideoJob(env, config, owner, channel, channelName, video);

            // Advance channel state ONLY AFTER job creation succeeds
            channel.last_vid = video.videoId;
            channel.lastPublishedTs = Math.max(channel.lastPublishedTs || 0, video.publishedTs || 0);
            const recent = Array.isArray(channel.recentProcessedIds) ? [...channel.recentProcessedIds] : [];
            if (!recent.includes(video.videoId)) recent.push(video.videoId);
            channel.recentProcessedIds = recent.slice(-CONFIG.RECENT_PROCESSED_IDS_LIMIT);
            if (info.name && info.name !== 'نامشخص') channel.name = info.name;

            try {
              await saveYTChannel(env, channel.yt_id, channel);
            } catch (chSaveErr) {
              console.error(`[CRON] Failed saving channel state for ${channel.yt_id}:`, sanitizeError(chSaveErr, env));
              enqueueFailed = true;
              break;
            }
            channelUpdated = true;
            rssStateCleared = false;
            enqueuedCount++;
          } catch (e) {
            console.error('[ENQUEUE ERROR]', sanitizeError(e, env));
            enqueueFailed = true;
            break;
          }
        }

        if (rssStateCleared) {
          try {
            await saveYTChannel(env, channel.yt_id, channel);
          } catch (clearSaveErr) {
            console.error(`[CRON] Failed clearing RSS retry state for ${channel.yt_id}:`, sanitizeError(clearSaveErr, env));
          }
        }

        if (channelUpdated) {
          configDirty = true;
        }
        if (enqueueFailed) {
          // Do not advance scan index past the channel whose job creation failed
          break;
        }

        pageIndex++;
        config.channelScanPageIndex = pageIndex;
        configDirty = true;
      }

      if (pageKeys && pageIndex >= pageKeys.length) {
        if (listComplete) {
          config.channelScanCursor = null;
          config.channelScanPageKeys = null;
          config.channelScanPageIndex = 0;
          config.channelScanListComplete = false;
          config.lastCheckedIndex = 0;
        } else {
          config.channelScanPageKeys = null;
          config.channelScanPageIndex = 0;
        }
        configDirty = true;
      }
    }

    // 4) Start delivering newly enqueued jobs if shared budget still permits
    if (enqueuedCount > 0 && budget.canAfford(2)) {
      await processPendingJobs(env, config, owner, budget);
    }
  }

  // 5) Continue pending bulk channel add jobs if budget still permits
  if (budget.canAfford(2)) {
    await processPendingBulkAddJobs(env, budget);
  }

  if (configDirty || enqueuedCount > 0) {
    config.lastCronRun = Date.now();
    await saveConfig(env, config);
  }
}

async function processPendingJobs(env, config, owner, budget) {
  await syncLegacyDeliveryJobsIfNeeded(env);

  // Fast O(1) idle check: ZERO KV.list when no active delivery jobs exist
  const { entries } = await getNextShardQueueEntries(env, QUEUE_NAMES.DELIVERY, 2);
  if (entries.length === 0) return;

  const now = Date.now();

  for (const entry of entries) {
    const jobId = entry.id;
    const job = await getDeliveryJob(env, jobId);
    if (!job) {
      await removeDeliveryJobFromList(env, jobId, entry.shard);
      continue;
    }

    if (job.status === 'completed') {
      await deleteDeliveryJob(env, jobId);
      await removeDeliveryJobFromList(env, jobId, entry.shard);
      continue;
    }

    // Handle ambiguous job awaiting one-time owner alert and manual decision (NEVER auto-retry!)
    if (job.status === 'needs_review') {
      if (!job.ownerNotified && owner && owner.chatId && (!budget || budget.canAfford(1))) {
        await notifyOwnerJobNeedsReviewOnce(env, owner, job, budget);
      }
      if (job.ownerNotified || !owner || !owner.chatId) {
        await moveJobToFailedQueue(env, job, entry.shard);
      }
      continue;
    }

    // Handle failed job awaiting its one-time owner alert
    if (job.status === 'failed') {
      if (!job.ownerNotified && owner && owner.chatId && (!budget || budget.canAfford(1))) {
        await notifyOwnerJobFailedOnce(env, owner, job, budget);
      }
      if (job.ownerNotified || !owner || !owner.chatId) {
        await moveJobToFailedQueue(env, job, entry.shard);
      }
      continue;
    }

    if (job.nextAttemptAt && job.nextAttemptAt > now) {
      continue;
    }

    if (budget && !budget.canAfford(2)) {
      break;
    }

    try {
      await processDeliveryJob(env, config, owner, job, budget, entry.shard);
    } catch (jobErr) {
      console.error('[PROCESS_JOB_ERROR]', sanitizeError(jobErr, env));
    }
  }
}

async function notifyOwnerJobFailedOnce(env, owner, job, budget) {
  if (job.ownerNotified) return;
  if (budget && !budget.canAfford(1)) return;
  try {
    const modeLabel = job.mode === 'channel' ? 'کانال' : (job.mode === 'friends' ? 'دوستان' : 'مدیران');
    const msg =
      `❌ *خطای نهایی ارسال اعلان (${modeLabel})*\n` +
      `━━━━━━━━━━━━━━━━━━━━\n\n` +
      `ویدیو: ${job.videoUrl}\n` +
      `تلاش‌ها: *${job.attempts || 0}*\n` +
      `ارسال‌شده قبل از خطا: *${job.sentCount || 0}*\n` +
      `دلیل: ${escapeMarkdown(job.lastError || 'خطای نامشخص')}\n\n` +
      `برای تلاش مجدد به داشبورد → کارهای ناموفق مراجعه کنید.`;
    await sendToBale(env.BALE_TOKEN, owner.chatId, msg, null, budget);
    job.ownerNotified = true;
    await saveDeliveryJob(env, job.id, job);
  } catch (err) {
    if (err && err.isBudgetExhausted) return;
    if (err && err.recipientPermanent) {
      job.ownerNotified = true;
      await saveDeliveryJob(env, job.id, job);
    }
    console.error('[OWNER_FAIL_NOTIFY_ERROR]', sanitizeError(err, env));
  }
}

async function notifyOwnerJobNeedsReviewOnce(env, owner, job, budget) {
  if (job.ownerNotified || !owner || !owner.chatId) return;
  if (budget && !budget.canAfford(1)) return;
  try {
    const modeLabel = job.mode === 'channel' ? 'کانال' : (job.mode === 'friends' ? 'دوستان' : 'مدیران');
    const recipient = job.ambiguousRecipient?.chatId || 'نامشخص';
    const msg =
      `🟠 *ارسال مبهم — نیازمند بررسی (${modeLabel})*\n` +
      `━━━━━━━━━━━━━━━━━━━━\n\n` +
      `ویدیو: ${job.videoUrl}\n` +
      `گیرنده: \`${escapeMarkdown(String(recipient))}\`\n` +
      `وضعیت: به‌علت Timeout/قطع ارتباط، مشخص نیست پیام ارسال شده است یا خیر.\n` +
      `ارسال خودکار برای این گیرنده متوقف شد.\n` +
      `دلیل: ${escapeMarkdown(job.lastError || 'خطای مبهم شبکه')}\n\n` +
      `برای تصمیم‌گیری (تلاش مجدد با ریسک تکرار یا عبور از گیرنده) به داشبورد → کارهای ناموفق و نیازمند بررسی مراجعه کنید.`;
    await sendToBale(env.BALE_TOKEN, owner.chatId, msg, null, budget);
    job.ownerNotified = true;
    await saveDeliveryJob(env, job.id, job);
  } catch (err) {
    if (err && err.isBudgetExhausted) return;
    if (err && err.recipientPermanent) {
      job.ownerNotified = true;
      await saveDeliveryJob(env, job.id, job).catch(() => {});
    }
    console.error('[OWNER_REVIEW_NOTIFY_ERROR]', sanitizeError(err, env));
  }
}

async function markJobNeedsReview(env, owner, job, err, budget, knownShard = null, recipientInfo = {}) {
  const safeMsg = sanitizeError(err, env);
  job.status = 'needs_review';
  job.nextAttemptAt = 0;
  job.ownerNotified = false;
  job.lastError = safeMsg;
  job.ambiguousRecipient = {
    mode: job.mode,
    phase: recipientInfo.phase || job.mode,
    key: recipientInfo.key || null,
    chatId: recipientInfo.chatId ? String(recipientInfo.chatId) : null,
    at: Date.now(),
    reason: safeMsg
  };
  await saveDeliveryJob(env, job.id, job);
  await notifyOwnerJobNeedsReviewOnce(env, owner, job, budget);
  if (job.ownerNotified) {
    await moveJobToFailedQueue(env, job, knownShard);
  }
  return 'needs_review';
}

// Transient KV read error: pause without advancing index and WITHOUT prematurely failing the whole job
async function pauseJobForKvReadError(env, job, err) {
  const safeMsg = sanitizeError(err, env);
  job.kvReadAttempts = (job.kvReadAttempts || 0) + 1;
  job.lastError = safeMsg;
  job.status = 'pending';
  job.nextAttemptAt = Date.now() + computeRetryDelayMs(job.kvReadAttempts);
  try {
    await saveDeliveryJob(env, job.id, job);
  } catch (saveErr) {
    console.error('[JOB_KV_PAUSE_SAVE_ERROR]', sanitizeError(saveErr, env));
  }
  return 'kv_retry';
}

async function markJobAttemptFailed(env, owner, job, err, budget, knownShard = null, forcePermanent = false) {
  const safeMsg = sanitizeError(err, env);
  job.attempts = (job.attempts || 0) + 1;
  job.lastError = safeMsg;

  const isPermanent = forcePermanent || Boolean(err && err.permanent && !err.recipientPermanent);
  if (isPermanent || job.attempts >= CONFIG.MAX_JOB_ATTEMPTS) {
    job.status = 'failed';
    job.failedAt = Date.now();
    job.nextAttemptAt = 0;
    await saveDeliveryJob(env, job.id, job);
    await notifyOwnerJobFailedOnce(env, owner, job, budget);
    if (job.ownerNotified) {
      await moveJobToFailedQueue(env, job, knownShard);
    }
    return 'failed';
  }

  const retryDelay = (err && Number.isFinite(err.retryAfterMs) && err.retryAfterMs > 0)
    ? Math.min(err.retryAfterMs, CONFIG.RETRY_MAX_DELAY_MS)
    : computeRetryDelayMs(job.attempts);
  job.status = 'pending';
  job.nextAttemptAt = Date.now() + retryDelay;
  await saveDeliveryJob(env, job.id, job);
  return 'retry';
}

async function finalizeCompletedJob(env, job, knownShard = null) {
  try {
    await deleteDeliveryJob(env, job.id);
  } catch (delErr) {
    // Ensure next Cron sees status=completed and skips resending
    job.status = 'completed';
    await saveDeliveryJob(env, job.id, job).catch(() => {});
    throw delErr;
  }
  await removeDeliveryJobFromList(env, job.id, knownShard);
}

async function enqueueVideoJob(env, config, owner, channel, channelName, videoInfo) {
  const videoId = videoInfo.videoId || videoInfo.last_vid;
  if (!videoId) throw new Error('Missing video ID');

  // Idempotency: never overwrite an existing job (preserves delivery cursor/progress!)
  const existing = await getDeliveryJob(env, videoId);
  if (existing) {
    if (existing.status === 'pending') {
      await addDeliveryJobToList(env, videoId);
    }
    return { job: existing, created: false };
  }

  const thumbnailUrl = videoInfo.thumbnail || `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`;
  const captionText = buildVideoCaption(channelName, videoInfo, channel.yt_id);
  const videoUrl = `https://youtu.be/${videoId}`;

  const job = {
    id: videoId,
    videoId,
    plan: config.plan,
    thumbnailUrl,
    captionText,
    videoUrl,
    channelName,
    channelId: channel.yt_id,
    status: 'pending',
    attempts: 0,
    nextAttemptAt: 0,
    ownerNotified: false,
    sentCount: 0,
    skippedCount: 0,
    permanentFailedCount: 0,
    lastError: null,
    createdAt: Date.now()
  };

  if (config.plan === 'channel') {
    if (!config.channelDestination) {
      throw new Error('Channel destination not set');
    }
    job.recipients = [config.channelDestination];
    job.mode = 'channel';
  } else if (config.plan === 'friends') {
    job.mode = 'friends';
    job.kvCursor = null;
    job.pageCursor = null;
    job.pageKeys = null;
    job.pageIndex = 0;
    job.pageListComplete = false;
  } else if (config.plan === 'admins') {
    // Paged iteration (never stores an unbounded array of admins in one KV value)
    job.mode = 'admins';
    job.legacyRecipientsMode = false;
    job.ownerPhase = 'pending';
    job.kvCursor = null;
    job.pageCursor = null;
    job.pageKeys = null;
    job.pageIndex = 0;
    job.pageListComplete = false;
  } else {
    throw new Error(`Unsupported plan: ${config.plan}`);
  }

  await saveDeliveryJob(env, job.id, job);
  await addDeliveryJobToList(env, job.id);
  return { job, created: true };
}

async function deliverVideo(env, config, owner, channel, info, budget = null) {
  const { job } = await enqueueVideoJob(env, config, owner, channel, channel.name, info);
  if (budget) {
    await processDeliveryJob(env, config, owner, job, budget);
  }
  return job;
}

async function processDeliveryJob(env, config, owner, rawJob, budget, knownShard = null) {
  const job = normalizeDeliveryJob(rawJob);
  if (!job) return;

  if (job.mode === 'channel') {
    const recipientId = Array.isArray(job.recipients) ? job.recipients[0] : null;
    if (!recipientId) {
      await markJobAttemptFailed(env, owner, job, new Error('Channel destination missing'), budget, knownShard, true);
      return;
    }
    if (budget && !budget.canAfford(2)) {
      return;
    }
    try {
      await sendVideoToChannel(env, recipientId, job.thumbnailUrl, job.captionText, job.videoUrl, job.videoId, budget);
      job.sentCount = (job.sentCount || 0) + 1;
      job.lastError = null;
      job.attempts = 0;
      job.nextAttemptAt = 0;
      await finalizeCompletedJob(env, job, knownShard);
    } catch (e) {
      if (e && e.isBudgetExhausted) {
        await saveDeliveryJob(env, job.id, job);
        return;
      }
      console.error('[CHANNEL_DELIVERY_ERROR]', sanitizeError(e, env));
      if (e && e.ambiguous) {
        await markJobNeedsReview(env, owner, job, e, budget, knownShard, {
          phase: 'channel',
          chatId: String(recipientId)
        });
        return;
      }
      // For channel plan, recipient_permanent (e.g. kicked/forbidden/chat not found) is permanent for the job
      const forcePerm = Boolean(e && (e.permanent || e.recipientPermanent));
      await markJobAttemptFailed(env, owner, job, e, budget, knownShard, forcePerm);
    }
    return;
  }

  if (job.mode === 'admins') {
    await processAdminsDeliveryJob(env, owner, job, budget, knownShard);
    return;
  }

  if (job.mode === 'friends') {
    await processFriendsDeliveryJob(env, owner, job, budget, knownShard);
    return;
  }

  await markJobAttemptFailed(env, owner, job, new Error(`Unknown job mode: ${job.mode}`), budget, knownShard, true);
}

async function processAdminsDeliveryJob(env, owner, job, budget, knownShard = null) {
  // Backward compatibility for legacy jobs that already stored `job.recipients`
  if (job.legacyRecipientsMode && Array.isArray(job.recipients)) {
    let cursor = Number.isInteger(job.cursor) && job.cursor >= 0 ? job.cursor : 0;
    let dirty = false;

    while (cursor < job.recipients.length) {
      if (budget && !budget.canAfford(2)) {
        if (dirty) {
          job.cursor = cursor;
          await saveDeliveryJob(env, job.id, job);
        }
        return;
      }

      const recipientId = String(job.recipients[cursor]);
      const isOwnerRecipient = Boolean(owner && String(owner.chatId) === recipientId);
      let eligible = false;

      if (isOwnerRecipient) {
        let sessRec;
        try {
          sessRec = await readKvRecordStrict(env, KV_KEYS.ADMIN_SESSION(recipientId));
        } catch (kvErr) {
          console.error('[DELIVERY_SESSION_KV_READ_ERROR]', sanitizeError(kvErr, env));
          job.cursor = cursor;
          await pauseJobForKvReadError(env, job, kvErr);
          return;
        }
        if (sessRec.status === 'corrupt') {
          console.error('[DELIVERY_CORRUPT_SESSION]', sessRec.error);
          job.corruptCount = (job.corruptCount || 0) + 1;
        } else if (sessRec.status === 'ok' && isSessionValid(sessRec.value)) {
          eligible = true;
        }
      } else {
        let adminRec;
        try {
          adminRec = await readKvRecordStrict(env, KV_KEYS.ADMIN(recipientId));
        } catch (kvErr) {
          console.error('[DELIVERY_ADMIN_KV_READ_ERROR]', sanitizeError(kvErr, env));
          job.cursor = cursor;
          await pauseJobForKvReadError(env, job, kvErr);
          return;
        }
        if (adminRec.status === 'corrupt') {
          console.error('[DELIVERY_CORRUPT_ADMIN]', adminRec.error);
          job.corruptCount = (job.corruptCount || 0) + 1;
          cursor++;
          job.cursor = cursor;
          dirty = true;
          continue;
        }
        if (adminRec.status === 'ok' && adminRec.value.status === 'active') {
          let sessRec;
          try {
            sessRec = await readKvRecordStrict(env, KV_KEYS.ADMIN_SESSION(recipientId));
          } catch (kvErr) {
            console.error('[DELIVERY_SESSION_KV_READ_ERROR]', sanitizeError(kvErr, env));
            job.cursor = cursor;
            await pauseJobForKvReadError(env, job, kvErr);
            return;
          }
          if (sessRec.status === 'corrupt') {
            console.error('[DELIVERY_CORRUPT_SESSION]', sessRec.error);
            job.corruptCount = (job.corruptCount || 0) + 1;
          } else if (sessRec.status === 'ok' && isSessionValid(sessRec.value)) {
            eligible = true;
          }
        }
      }

      if (!eligible) {
        cursor++;
        job.skippedCount = (job.skippedCount || 0) + 1;
        job.cursor = cursor;
        dirty = true;
        continue;
      }

      try {
        await sendVideoToUser(env, recipientId, job.thumbnailUrl, job.captionText, job.videoUrl, job.videoId, budget);
        cursor++;
        job.cursor = cursor;
        job.sentCount = (job.sentCount || 0) + 1;
        job.attempts = 0;
        job.kvReadAttempts = 0;
        job.nextAttemptAt = 0;
        job.lastError = null;
        job.ambiguousRecipient = null;
        job.lastProgressAt = Date.now();
        dirty = false;
        await saveDeliveryJob(env, job.id, job);
      } catch (e) {
        if (e && e.isBudgetExhausted) {
          job.cursor = cursor;
          await saveDeliveryJob(env, job.id, job);
          return;
        }
        console.error('[DELIVERY ADMIN ERROR]', sanitizeError(e, env));
        if (e && e.recipientPermanent) {
          cursor++;
          job.cursor = cursor;
          job.permanentFailedCount = (job.permanentFailedCount || 0) + 1;
          dirty = false;
          await saveDeliveryJob(env, job.id, job);
        } else if (e && e.permanent) {
          await markJobAttemptFailed(env, owner, job, e, budget, knownShard, true);
          return;
        } else if (e && e.ambiguous) {
          job.cursor = cursor;
          await markJobNeedsReview(env, owner, job, e, budget, knownShard, {
            phase: 'legacy',
            chatId: recipientId
          });
          return;
        } else {
          job.cursor = cursor;
          await markJobAttemptFailed(env, owner, job, e, budget, knownShard, false);
          return;
        }
      }
    }

    await finalizeCompletedJob(env, job, knownShard);
    return;
  }

  // Paged admins delivery: Phase 0 (Owner if valid session), Phase 1 (`admin:` KV pages)
  let dirty = false;

  if (job.ownerPhase !== 'done') {
    let currentOwner = owner;
    if (!currentOwner) {
      let ownerRec;
      try {
        ownerRec = await readKvRecordStrict(env, KV_KEYS.OWNER);
      } catch (kvErr) {
        console.error('[DELIVERY_OWNER_KV_READ_ERROR]', sanitizeError(kvErr, env));
        await pauseJobForKvReadError(env, job, kvErr);
        return;
      }
      if (ownerRec.status === 'corrupt') {
        console.error('[DELIVERY_CORRUPT_OWNER]', ownerRec.error);
        job.corruptCount = (job.corruptCount || 0) + 1;
        job.ownerPhase = 'done';
        dirty = true;
      } else if (ownerRec.status === 'ok') {
        currentOwner = ownerRec.value;
      }
    }

    if (job.ownerPhase !== 'done') {
      if (!currentOwner || !currentOwner.chatId) {
        job.ownerPhase = 'done';
        job.skippedCount = (job.skippedCount || 0) + 1;
        dirty = true;
      } else {
        const ownerId = String(currentOwner.chatId);
        job.ownerChatId = ownerId;
        let ownerSessRec;
        try {
          ownerSessRec = await readKvRecordStrict(env, KV_KEYS.ADMIN_SESSION(ownerId));
        } catch (kvErr) {
          console.error('[DELIVERY_OWNER_SESSION_KV_READ_ERROR]', sanitizeError(kvErr, env));
          await pauseJobForKvReadError(env, job, kvErr);
          return;
        }
        if (ownerSessRec.status === 'corrupt') {
          console.error('[DELIVERY_CORRUPT_OWNER_SESSION]', ownerSessRec.error);
          job.corruptCount = (job.corruptCount || 0) + 1;
          job.ownerPhase = 'done';
          dirty = true;
        } else if (ownerSessRec.status !== 'ok' || !isSessionValid(ownerSessRec.value)) {
          job.ownerPhase = 'done';
          job.skippedCount = (job.skippedCount || 0) + 1;
          dirty = true;
        } else {
          if (budget && !budget.canAfford(2)) {
            if (dirty) await saveDeliveryJob(env, job.id, job);
            return;
          }
          try {
            await sendVideoToUser(env, ownerId, job.thumbnailUrl, job.captionText, job.videoUrl, job.videoId, budget);
            job.ownerPhase = 'done';
            job.sentCount = (job.sentCount || 0) + 1;
            job.attempts = 0;
            job.kvReadAttempts = 0;
            job.nextAttemptAt = 0;
            job.lastError = null;
            job.ambiguousRecipient = null;
            job.lastProgressAt = Date.now();
            dirty = false;
            await saveDeliveryJob(env, job.id, job);
          } catch (e) {
            if (e && e.isBudgetExhausted) {
              if (dirty) await saveDeliveryJob(env, job.id, job);
              return;
            }
            console.error('[DELIVERY OWNER ERROR]', sanitizeError(e, env));
            if (e && e.recipientPermanent) {
              job.ownerPhase = 'done';
              job.permanentFailedCount = (job.permanentFailedCount || 0) + 1;
              dirty = false;
              await saveDeliveryJob(env, job.id, job);
            } else if (e && e.permanent) {
              await markJobAttemptFailed(env, owner, job, e, budget, knownShard, true);
              return;
            } else if (e && e.ambiguous) {
              await markJobNeedsReview(env, owner, job, e, budget, knownShard, {
                phase: 'owner',
                chatId: ownerId
              });
              return;
            } else {
              await markJobAttemptFailed(env, owner, job, e, budget, knownShard, false);
              return;
            }
          }
        }
      }
    }
  }

  let emptyPageLoops = 0;
  while (true) {
    if (!Array.isArray(job.pageKeys)) {
      let pageRes;
      try {
        pageRes = await kvListPage(env, 'admin:', job.kvCursor || null, CONFIG.DELIVERY_BATCH_SIZE);
      } catch (e) {
        console.error('[ADMINS_LIST_ERROR]', sanitizeError(e, env));
        await pauseJobForKvReadError(env, job, e);
        return;
      }

      if (pageRes.keys.length === 0) {
        if (pageRes.list_complete) {
          await finalizeCompletedJob(env, job, knownShard);
          return;
        }
        job.kvCursor = pageRes.cursor;
        job.pageKeys = null;
        job.pageIndex = 0;
        job.pageListComplete = false;
        await saveDeliveryJob(env, job.id, job);
        emptyPageLoops++;
        if (emptyPageLoops >= CONFIG.MAX_EMPTY_LIST_PAGES) return;
        continue;
      }

      job.pageCursor = job.kvCursor || null;
      job.pageKeys = pageRes.keys.map(k => k.name);
      job.pageIndex = 0;
      job.pageListComplete = pageRes.list_complete;
      job.kvCursor = pageRes.list_complete ? null : pageRes.cursor;
      dirty = false;
      await saveDeliveryJob(env, job.id, job);
    }

    while (job.pageIndex < job.pageKeys.length) {
      if (budget && !budget.canAfford(2)) {
        if (dirty) await saveDeliveryJob(env, job.id, job);
        return;
      }

      const keyName = job.pageKeys[job.pageIndex];
      const ownerId = job.ownerChatId || (owner && owner.chatId ? String(owner.chatId) : null);
      if (ownerId && keyName === KV_KEYS.ADMIN(ownerId)) {
        job.pageIndex++;
        job.skippedCount = (job.skippedCount || 0) + 1;
        dirty = true;
        continue;
      }

      // 3-way KV read: missing (advance), corrupt (log + corruptCount + advance), KV error (pause without advancing!)
      let adminRec;
      try {
        adminRec = await readKvRecordStrict(env, keyName);
      } catch (kvErr) {
        console.error('[DELIVERY_ADMIN_KV_READ_ERROR]', sanitizeError(kvErr, env));
        await pauseJobForKvReadError(env, job, kvErr);
        return;
      }

      if (adminRec.status === 'missing') {
        job.pageIndex++;
        job.skippedCount = (job.skippedCount || 0) + 1;
        dirty = true;
        continue;
      }

      if (adminRec.status === 'corrupt') {
        console.error('[DELIVERY_CORRUPT_ADMIN]', adminRec.error);
        job.pageIndex++;
        job.corruptCount = (job.corruptCount || 0) + 1;
        dirty = true;
        continue;
      }

      const admin = adminRec.value;
      if (admin.status !== 'active' || !admin.chatId) {
        job.pageIndex++;
        job.skippedCount = (job.skippedCount || 0) + 1;
        dirty = true;
        continue;
      }

      const adminId = String(admin.chatId);
      if (ownerId && adminId === ownerId) {
        job.pageIndex++;
        job.skippedCount = (job.skippedCount || 0) + 1;
        dirty = true;
        continue;
      }

      let sessRec;
      try {
        sessRec = await readKvRecordStrict(env, KV_KEYS.ADMIN_SESSION(adminId));
      } catch (kvErr) {
        console.error('[DELIVERY_SESSION_KV_READ_ERROR]', sanitizeError(kvErr, env));
        await pauseJobForKvReadError(env, job, kvErr);
        return;
      }

      if (sessRec.status === 'corrupt') {
        console.error('[DELIVERY_CORRUPT_SESSION]', sessRec.error);
        job.pageIndex++;
        job.corruptCount = (job.corruptCount || 0) + 1;
        dirty = true;
        continue;
      }

      if (sessRec.status === 'missing' || !isSessionValid(sessRec.value)) {
        job.pageIndex++;
        job.skippedCount = (job.skippedCount || 0) + 1;
        dirty = true;
        continue;
      }

      try {
        await sendVideoToUser(env, adminId, job.thumbnailUrl, job.captionText, job.videoUrl, job.videoId, budget);
        job.pageIndex++;
        job.sentCount = (job.sentCount || 0) + 1;
        job.attempts = 0;
        job.kvReadAttempts = 0;
        job.nextAttemptAt = 0;
        job.lastError = null;
        job.ambiguousRecipient = null;
        job.lastProgressAt = Date.now();
        dirty = false;
        await saveDeliveryJob(env, job.id, job);
      } catch (e) {
        if (e && e.isBudgetExhausted) {
          await saveDeliveryJob(env, job.id, job);
          return;
        }
        console.error('[DELIVERY ADMIN ERROR]', sanitizeError(e, env));
        if (e && e.recipientPermanent) {
          job.pageIndex++;
          job.permanentFailedCount = (job.permanentFailedCount || 0) + 1;
          dirty = false;
          await saveDeliveryJob(env, job.id, job);
        } else if (e && e.permanent) {
          await markJobAttemptFailed(env, owner, job, e, budget, knownShard, true);
          return;
        } else if (e && e.ambiguous) {
          await markJobNeedsReview(env, owner, job, e, budget, knownShard, {
            phase: 'page',
            key: keyName,
            chatId: adminId
          });
          return;
        } else {
          await markJobAttemptFailed(env, owner, job, e, budget, knownShard, false);
          return;
        }
      }
    }

    // Current page is genuinely completed only when pageIndex >= pageKeys.length
    if (job.pageListComplete) {
      await finalizeCompletedJob(env, job, knownShard);
      return;
    }

    job.pageKeys = null;
    job.pageIndex = 0;
    job.pageCursor = null;
    dirty = false;
    await saveDeliveryJob(env, job.id, job);
  }
}

async function processFriendsDeliveryJob(env, owner, job, budget, knownShard = null) {
  let dirty = false;
  let emptyPageLoops = 0;

  while (true) {
    if (!Array.isArray(job.pageKeys)) {
      let pageRes;
      try {
        pageRes = await kvListPage(env, 'friend:', job.kvCursor || null, CONFIG.DELIVERY_BATCH_SIZE);
      } catch (e) {
        console.error('[FRIENDS_LIST_ERROR]', sanitizeError(e, env));
        await pauseJobForKvReadError(env, job, e);
        return;
      }

      if (pageRes.keys.length === 0) {
        if (pageRes.list_complete) {
          await finalizeCompletedJob(env, job, knownShard);
          return;
        }
        job.kvCursor = pageRes.cursor;
        job.pageKeys = null;
        job.pageIndex = 0;
        job.pageListComplete = false;
        await saveDeliveryJob(env, job.id, job);
        emptyPageLoops++;
        if (emptyPageLoops >= CONFIG.MAX_EMPTY_LIST_PAGES) return;
        continue;
      }

      job.pageCursor = job.kvCursor || null;
      job.pageKeys = pageRes.keys.map(k => k.name);
      job.pageIndex = 0;
      job.pageListComplete = pageRes.list_complete;
      job.kvCursor = pageRes.list_complete ? null : pageRes.cursor;
      dirty = false;
      await saveDeliveryJob(env, job.id, job);
    }

    while (job.pageIndex < job.pageKeys.length) {
      if (budget && !budget.canAfford(2)) {
        if (dirty) await saveDeliveryJob(env, job.id, job);
        return;
      }

      const keyName = job.pageKeys[job.pageIndex];
      // 3-way KV read: missing (advance), corrupt (log + corruptCount + advance), KV error (pause without advancing!)
      let friendRec;
      try {
        friendRec = await readKvRecordStrict(env, keyName);
      } catch (kvErr) {
        console.error('[DELIVERY_FRIEND_KV_READ_ERROR]', sanitizeError(kvErr, env));
        await pauseJobForKvReadError(env, job, kvErr);
        return;
      }

      if (friendRec.status === 'missing') {
        job.pageIndex++;
        job.skippedCount = (job.skippedCount || 0) + 1;
        dirty = true;
        continue;
      }

      if (friendRec.status === 'corrupt') {
        console.error('[DELIVERY_CORRUPT_FRIEND]', friendRec.error);
        job.pageIndex++;
        job.corruptCount = (job.corruptCount || 0) + 1;
        dirty = true;
        continue;
      }

      const friend = friendRec.value;
      if (!friend.active || !friend.chatId) {
        job.pageIndex++;
        job.skippedCount = (job.skippedCount || 0) + 1;
        dirty = true;
        continue;
      }

      const friendId = String(friend.chatId);
      try {
        await sendVideoToUser(env, friendId, job.thumbnailUrl, job.captionText, job.videoUrl, job.videoId, budget);
        job.pageIndex++;
        job.sentCount = (job.sentCount || 0) + 1;
        job.attempts = 0;
        job.kvReadAttempts = 0;
        job.nextAttemptAt = 0;
        job.lastError = null;
        job.ambiguousRecipient = null;
        job.lastProgressAt = Date.now();
        dirty = false;
        await saveDeliveryJob(env, job.id, job);
      } catch (e) {
        if (e && e.isBudgetExhausted) {
          await saveDeliveryJob(env, job.id, job);
          return;
        }
        console.error('[DELIVERY FRIEND ERROR]', sanitizeError(e, env));
        if (e && e.recipientPermanent) {
          friend.active = false;
          try {
            await saveFriend(env, friendId, friend);
          } catch (saveErr) {
            console.error('[FRIEND_DEACTIVATE_ERROR]', sanitizeError(saveErr, env));
          }
          job.pageIndex++;
          job.permanentFailedCount = (job.permanentFailedCount || 0) + 1;
          dirty = false;
          await saveDeliveryJob(env, job.id, job);
        } else if (e && e.permanent) {
          await markJobAttemptFailed(env, owner, job, e, budget, knownShard, true);
          return;
        } else if (e && e.ambiguous) {
          await markJobNeedsReview(env, owner, job, e, budget, knownShard, {
            phase: 'page',
            key: keyName,
            chatId: friendId
          });
          return;
        } else {
          // Temporary failure: do NOT advance pageIndex; stop so next run resumes at this exact user
          await markJobAttemptFailed(env, owner, job, e, budget, knownShard, false);
          return;
        }
      }
    }

    // Current KV page is only complete once ALL keys in pageKeys have been processed
    if (job.pageListComplete) {
      await finalizeCompletedJob(env, job, knownShard);
      return;
    }

    job.pageKeys = null;
    job.pageIndex = 0;
    job.pageCursor = null;
    dirty = false;
    await saveDeliveryJob(env, job.id, job);
  }
}

function shouldFallbackToText(photoErr) {
  if (!photoErr) return false;
  if (photoErr.isBudgetExhausted) return false;
  if (photoErr.ambiguous) return false;
  if (photoErr.recipientPermanent) return false;
  // Allow fallback ONLY on explicit non-ambiguous photo/media payload rejection
  return photoErr.errorType === 'payload_permanent';
}

async function sendVideoToChannel(env, chatId, thumbnailUrl, captionText, videoUrl, videoId, budget = null) {
  // Channel plan: 2 buttons only (Watch + native Copy)
  const keyboard = {
    inline_keyboard: [
      [
        { text: '▶️ تماشا', url: videoUrl },
        { text: '📋 کپی لینک', copy_text: { text: videoUrl } }
      ]
    ]
  };
  
  try {
    await sendPhotoToBale(env.BALE_TOKEN, chatId, thumbnailUrl, captionText, keyboard, budget);
  } catch (photoErr) {
    if (!shouldFallbackToText(photoErr)) throw photoErr;
    if (budget && !budget.canAfford(1)) throw new BudgetExhaustedError();
    await sendToBale(env.BALE_TOKEN, chatId, captionText, keyboard, budget);
  }
}

async function sendVideoToUser(env, chatId, thumbnailUrl, captionText, videoUrl, videoId, budget = null) {
  // Friends/Admins plan: 4 buttons (Feedback + Watch + native Copy)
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
    await sendPhotoToBale(env.BALE_TOKEN, chatId, thumbnailUrl, captionText, keyboard, budget);
  } catch (photoErr) {
    if (!shouldFallbackToText(photoErr)) throw photoErr;
    if (budget && !budget.canAfford(1)) throw new BudgetExhaustedError();
    await sendToBale(env.BALE_TOKEN, chatId, captionText, keyboard, budget);
  }
}

// ═══════════════════════════════════════════════════════════════
// Callback Query Handler
// ═══════════════════════════════════════════════════════════════
async function handleCallbackQuery(env, callbackQuery) {
  const chatId = callbackQuery.message?.chat?.id !== undefined ? String(callbackQuery.message.chat.id) : null;
  const chatType = callbackQuery.message?.chat?.type;
  const messageId = callbackQuery.message?.message_id;
  const data = typeof callbackQuery.data === 'string' ? callbackQuery.data : '';
  const callbackId = callbackQuery.id ? String(callbackQuery.id) : null;
  const fromId = callbackQuery.from?.id !== undefined ? String(callbackQuery.from.id) : '';
  
  if (!chatId || !messageId || !callbackId) {
    if (callbackId) {
      await safeAnswerCallback(env.BALE_TOKEN, callbackId, '❌ خطا');
    }
    return;
  }
  
  try {
    // ═══ FAST PATH: Feedback (Watched/Dislike) - ZERO KV ═══
    // Must be processed BEFORE any auth check to avoid KV reads/writes/lists/deletes
    if (isFeedbackCallbackData(data)) {
      // Security: must be private chat
      if (chatType !== 'private') {
        await safeAnswerCallback(env.BALE_TOKEN, callbackId, '❌ فقط در پیام خصوصی');
        return;
      }
      
      // Security: user ID must match message chat ID
      if (!fromId || fromId !== chatId) {
        await safeAnswerCallback(env.BALE_TOKEN, callbackId, '❌ دسترسی ندارید');
        return;
      }
      
      const colonIdx = data.indexOf(':');
      const action = data.slice(0, colonIdx);
      const videoId = data.slice(colonIdx + 1);
      if (!videoId || !SAFE_ID_RE.test(videoId)) {
        await safeAnswerCallback(env.BALE_TOKEN, callbackId, '❌ خطا');
        return;
      }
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
      
      // Build remaining keyboard (URL + native Copy only)
      const videoUrl = `https://youtu.be/${videoId}`;
      const remainingKeyboard = {
        inline_keyboard: [
          [
            { text: '▶️ تماشا', url: videoUrl },
            { text: '📋 کپی لینک', copy_text: { text: videoUrl } }
          ]
        ]
      };
      
      // Detect message type to preserve thumbnail photo
      const isPhotoMessage = !!(callbackQuery.message?.photo || callbackQuery.message?.caption !== undefined);
      
      try {
        if (isPhotoMessage) {
          await editMessageCaption(env.BALE_TOKEN, chatId, messageId, newCaption, remainingKeyboard);
        } else {
          await editMessage(env.BALE_TOKEN, chatId, messageId, newCaption, remainingKeyboard);
        }
      } catch (editErr) {
        // Do not log feedback status, user ID, or video ID
        console.error('[EDIT ERROR]', sanitizeError(editErr, env));
      }
      
      // NO KV Read/Write/Delete/List - NO admin notifications
      await safeAnswerCallback(env.BALE_TOKEN, callbackId,
        status === 'watched' ? '✅ ثبت شد' : '❌ ثبت شد'
      );
      return;
    }
    
    // ═══ All administrative callbacks: private chat + matching sender + active session ═══
    if (chatType !== 'private') {
      await safeAnswerCallback(env.BALE_TOKEN, callbackId, '❌ فقط در پیام خصوصی مجاز است');
      return;
    }
    
    if (!fromId || fromId !== chatId) {
      await safeAnswerCallback(env.BALE_TOKEN, callbackId, '❌ دسترسی ندارید');
      return;
    }
    
    const auth = await checkAuth(env, fromId);
    
    if (!auth.hasSession || (auth.role !== 'owner' && auth.role !== 'admin')) {
      await safeAnswerCallback(env.BALE_TOKEN, callbackId, '❌ ابتدا وارد شوید');
      return;
    }
    
    // ── Dashboard ──
    if (data === 'dashboard:refresh' || data === 'menu:main') {
      await showDashboard(env, chatId, messageId);
      await safeAnswerCallback(env.BALE_TOKEN, callbackId);
      
    // ── Status ──
    } else if (data === 'menu:status') {
      await handleStatus(env, chatId, messageId);
      await safeAnswerCallback(env.BALE_TOKEN, callbackId);
      
    // ── Plan Menu ──
    } else if (data === 'menu:plan') {
      await showPlanMenu(env, chatId, messageId);
      await safeAnswerCallback(env.BALE_TOKEN, callbackId);
      
    } else if (data.startsWith('plan:')) {
      const newPlan = data.substring(5);
      if (newPlan === 'cancel') {
        await clearUserSession(env, chatId);
        await showPlanMenu(env, chatId, messageId);
        await safeAnswerCallback(env.BALE_TOKEN, callbackId);
      } else if (VALID_PLANS.has(newPlan)) {
        await handlePlanChange(env, chatId, newPlan, messageId);
        await safeAnswerCallback(env.BALE_TOKEN, callbackId);
      } else {
        await safeAnswerCallback(env.BALE_TOKEN, callbackId, '❌ پلن نامعتبر');
      }
      
    // ── Channels List ──
    } else if (data === 'menu:list' || data === 'menu:channels') {
      await showChannelsMenu(env, chatId, 0, messageId);
      await safeAnswerCallback(env.BALE_TOKEN, callbackId);
      
    } else if (data.startsWith('channels:list:')) {
      const page = parseInt(data.substring(14), 10);
      await showChannelsMenu(env, chatId, Number.isInteger(page) && page >= 0 ? page : 0, messageId);
      await safeAnswerCallback(env.BALE_TOKEN, callbackId);
      
    } else if (data === 'menu:add') {
      await handleAddMode(env, chatId);
      await safeAnswerCallback(env.BALE_TOKEN, callbackId, '📝 آدرس کانال‌ها را ارسال کنید');
      
    } else if (data.startsWith('bulk:status:')) {
      const jobId = data.substring(12);
      await showBulkAddStatus(env, chatId, jobId, messageId);
      await safeAnswerCallback(env.BALE_TOKEN, callbackId);
      
    } else if (data.startsWith('channel:confirm_del:')) {
      const ytId = data.substring(20);
      await handleDeleteChannelConfirm(env, chatId, callbackId, ytId, messageId);
      
    } else if (data.startsWith('channel:del:')) {
      const ytId = data.substring(12);
      await handleDeleteChannel(env, chatId, callbackId, ytId, messageId);
      
    // ── Admins Management (Owner with valid session only) ──
    } else if (data === 'menu:admins') {
      if (auth.role !== 'owner') {
        await safeAnswerCallback(env.BALE_TOKEN, callbackId, '❌ فقط Owner');
        return;
      }
      await showAdminsMenu(env, chatId, 0, messageId);
      await safeAnswerCallback(env.BALE_TOKEN, callbackId);
      
    } else if (data.startsWith('admin:list:')) {
      if (auth.role !== 'owner') {
        await safeAnswerCallback(env.BALE_TOKEN, callbackId, '❌ فقط Owner');
        return;
      }
      const page = parseInt(data.substring(11), 10);
      await showAdminsMenu(env, chatId, Number.isInteger(page) && page >= 0 ? page : 0, messageId);
      await safeAnswerCallback(env.BALE_TOKEN, callbackId);
      
    } else if (data === 'admin:requests') {
      if (auth.role !== 'owner') {
        await safeAnswerCallback(env.BALE_TOKEN, callbackId, '❌ فقط Owner');
        return;
      }
      await showAdminRequests(env, chatId, 0, messageId);
      await safeAnswerCallback(env.BALE_TOKEN, callbackId);
      
    } else if (data.startsWith('admin:requests:')) {
      if (auth.role !== 'owner') {
        await safeAnswerCallback(env.BALE_TOKEN, callbackId, '❌ فقط Owner');
        return;
      }
      const page = parseInt(data.substring(15), 10);
      await showAdminRequests(env, chatId, Number.isInteger(page) && page >= 0 ? page : 0, messageId);
      await safeAnswerCallback(env.BALE_TOKEN, callbackId);
      
    } else if (data.startsWith('admin:approve:') || data.startsWith('admin:reject:') || 
               data.startsWith('admin:confirm_remove:') || data.startsWith('admin:remove:')) {
      if (auth.role !== 'owner') {
        await safeAnswerCallback(env.BALE_TOKEN, callbackId, '❌ فقط Owner');
        return;
      }
      const parts = data.split(':');
      const action = parts[1];
      const targetId = parts[2];
      await handleAdminAction(env, chatId, callbackId, action, targetId, messageId);
      
    // ── Friends Management ──
    } else if (data === 'menu:friends') {
      await showFriendsMenu(env, chatId, 0, messageId);
      await safeAnswerCallback(env.BALE_TOKEN, callbackId);
      
    } else if (data.startsWith('friends:list:')) {
      const page = parseInt(data.substring(13), 10);
      await showFriendsMenu(env, chatId, Number.isInteger(page) && page >= 0 ? page : 0, messageId);
      await safeAnswerCallback(env.BALE_TOKEN, callbackId);
      
    // ── Failed Jobs Panel ──
    } else if (data === 'menu:failed_jobs') {
      await showFailedJobsMenu(env, chatId, 0, messageId);
      await safeAnswerCallback(env.BALE_TOKEN, callbackId);
      
    } else if (data.startsWith('jobs:failed:list:')) {
      const page = parseInt(data.substring(17), 10);
      await showFailedJobsMenu(env, chatId, Number.isInteger(page) && page >= 0 ? page : 0, messageId);
      await safeAnswerCallback(env.BALE_TOKEN, callbackId);
      
    } else if (data.startsWith('jobs:confirm_retry:')) {
      if (auth.role !== 'owner') {
        await safeAnswerCallback(env.BALE_TOKEN, callbackId, '❌ فقط Owner می‌تواند درباره ارسال مبهم تصمیم بگیرد');
        return;
      }
      const jobId = data.substring(19);
      const job = await getDeliveryJob(env, jobId);
      if (!job) {
        await removeFromShardQueue(env, QUEUE_NAMES.FAILED, jobId);
        await safeAnswerCallback(env.BALE_TOKEN, callbackId, '❌ کار یافت نشد');
      } else {
        const recipient = job.ambiguousRecipient?.chatId || 'نامشخص';
        const warnText =
          '⚠️ *هشدار ارسال تکراری*\n' +
          '━━━━━━━━━━━━━━━━━━━━\n\n' +
          `برای ویدیو \`${escapeMarkdown(job.videoId || job.id)}\` و گیرنده \`${escapeMarkdown(String(recipient))}\`، درخواست قبلی با Timeout/خطای شبکه مواجه شده است.\n\n` +
          'ممکن است پیام قبلاً توسط بله ارسال شده باشد. تلاش مجدد می‌تواند باعث **دریافت تکراری پیام** توسط همین گیرنده شود (سایر گیرندگان قبلاً موفق دوباره پیام نمی‌گیرند).\n\n' +
          'آیا مطمئن هستید می‌خواهید دوباره ارسال شود؟';
        const warnKeyboard = {
          inline_keyboard: [
            [
              { text: '✅ بله، با ریسک تکرار امتحان کن', callback_data: `jobs:retry_confirmed:${jobId}` }
            ],
            [
              { text: '⏭ عبور از این گیرنده', callback_data: `jobs:skip:${jobId}` },
              { text: '❌ انصراف', callback_data: 'menu:failed_jobs' }
            ]
          ]
        };
        if (messageId) {
          await editMessage(env.BALE_TOKEN, chatId, messageId, warnText, warnKeyboard);
        } else {
          await sendToBale(env.BALE_TOKEN, chatId, warnText, warnKeyboard);
        }
        await safeAnswerCallback(env.BALE_TOKEN, callbackId);
      }
      
    } else if (data.startsWith('jobs:retry_confirmed:')) {
      if (auth.role !== 'owner') {
        await safeAnswerCallback(env.BALE_TOKEN, callbackId, '❌ فقط Owner');
        return;
      }
      const jobId = data.substring(21);
      const job = await getDeliveryJob(env, jobId);
      if (!job) {
        await removeFromShardQueue(env, QUEUE_NAMES.FAILED, jobId);
        await safeAnswerCallback(env.BALE_TOKEN, callbackId, '❌ کار یافت نشد');
      } else {
        job.status = 'pending';
        job.attempts = 0;
        job.kvReadAttempts = 0;
        job.nextAttemptAt = 0;
        job.ownerNotified = false;
        job.lastError = null;
        job.ambiguousRecipient = null;
        await saveDeliveryJob(env, jobId, job);
        await removeFromShardQueue(env, QUEUE_NAMES.FAILED, jobId);
        await addDeliveryJobToList(env, jobId);
        await showFailedJobsMenu(env, chatId, 0, messageId);
        await safeAnswerCallback(env.BALE_TOKEN, callbackId, '🔁 با تأیید Owner در صف تلاش مجدد قرار گرفت');
      }
      
    } else if (data.startsWith('jobs:skip:')) {
      if (auth.role !== 'owner') {
        await safeAnswerCallback(env.BALE_TOKEN, callbackId, '❌ فقط Owner');
        return;
      }
      const jobId = data.substring(10);
      const job = await getDeliveryJob(env, jobId);
      if (!job) {
        await removeFromShardQueue(env, QUEUE_NAMES.FAILED, jobId);
        await safeAnswerCallback(env.BALE_TOKEN, callbackId, '❌ کار یافت نشد');
      } else {
        const ambPhase = job.ambiguousRecipient?.phase || job.mode;
        let completedNow = false;
        job.skippedCount = (job.skippedCount || 0) + 1;
        job.ambiguousRecipient = null;
        job.lastError = null;
        job.attempts = 0;
        job.kvReadAttempts = 0;
        job.nextAttemptAt = 0;
        job.ownerNotified = false;

        if (job.mode === 'channel') {
          completedNow = true;
        } else if (job.mode === 'admins' && ambPhase === 'owner') {
          job.ownerPhase = 'done';
        } else if (job.mode === 'admins' && job.legacyRecipientsMode && Array.isArray(job.recipients)) {
          job.cursor = (job.cursor || 0) + 1;
          if (job.cursor >= job.recipients.length) completedNow = true;
        } else if (Array.isArray(job.pageKeys)) {
          job.pageIndex = (job.pageIndex || 0) + 1;
          if (job.pageIndex >= job.pageKeys.length) {
            if (job.pageListComplete) {
              completedNow = true;
            } else {
              job.pageKeys = null;
              job.pageIndex = 0;
              job.pageCursor = null;
            }
          }
        }

        await removeFromShardQueue(env, QUEUE_NAMES.FAILED, jobId);
        if (completedNow) {
          await deleteDeliveryJob(env, jobId);
          await showFailedJobsMenu(env, chatId, 0, messageId);
          await safeAnswerCallback(env.BALE_TOKEN, callbackId, '✅ از گیرنده عبور شد و کار پایان یافت');
        } else {
          job.status = 'pending';
          await saveDeliveryJob(env, jobId, job);
          await addDeliveryJobToList(env, jobId);
          await showFailedJobsMenu(env, chatId, 0, messageId);
          await safeAnswerCallback(env.BALE_TOKEN, callbackId, '⏭ از گیرنده عبور شد و صف ادامه می‌یابد');
        }
      }
      
    } else if (data.startsWith('jobs:retry:')) {
      const jobId = data.substring(11);
      const job = await getDeliveryJob(env, jobId);
      if (!job) {
        await removeFromShardQueue(env, QUEUE_NAMES.FAILED, jobId);
        await safeAnswerCallback(env.BALE_TOKEN, callbackId, '❌ کار یافت نشد');
      } else if (job.status === 'needs_review') {
        await safeAnswerCallback(env.BALE_TOKEN, callbackId, '⚠️ برای ارسال مبهم از دکمه تأیید استفاده کنید');
      } else {
        job.status = 'pending';
        job.attempts = 0;
        job.kvReadAttempts = 0;
        job.nextAttemptAt = 0;
        job.ownerNotified = false;
        job.lastError = null;
        await saveDeliveryJob(env, jobId, job);
        await removeFromShardQueue(env, QUEUE_NAMES.FAILED, jobId);
        await addDeliveryJobToList(env, jobId);
        await showFailedJobsMenu(env, chatId, 0, messageId);
        await safeAnswerCallback(env.BALE_TOKEN, callbackId, '🔁 در صف تلاش مجدد قرار گرفت');
      }
      
    } else if (data.startsWith('jobs:dismiss:')) {
      const jobId = data.substring(13);
      await deleteDeliveryJob(env, jobId);
      await removeFromShardQueue(env, QUEUE_NAMES.FAILED, jobId);
      await showFailedJobsMenu(env, chatId, 0, messageId);
      await safeAnswerCallback(env.BALE_TOKEN, callbackId, '🗑 حذف شد');
      
    // ── Notification Settings ──
    } else if (data === 'menu:notify') {
      await showNotifyMenu(env, chatId, messageId);
      await safeAnswerCallback(env.BALE_TOKEN, callbackId);
      
    } else if (data === 'notify:on' || data === 'notify:off') {
      const config = await getConfig(env);
      const enable = data === 'notify:on';
      
      if (config.notificationsEnabled === enable) {
        await safeAnswerCallback(env.BALE_TOKEN, callbackId, 'ℹ️ بدون تغییر');
      } else {
        config.notificationsEnabled = enable;
        await saveConfig(env, config);
        await showNotifyMenu(env, chatId, messageId);
        await safeAnswerCallback(env.BALE_TOKEN, callbackId, enable ? '🔔 روشن شد' : '🔕 خاموش شد');
      }
      
    // ── Backup & Restore Status ──
    } else if (data === 'menu:backup') {
      await showBackupMenu(env, chatId, messageId);
      await safeAnswerCallback(env.BALE_TOKEN, callbackId);
      
    } else if (data === 'backup:create') {
      await handleBackup(env, chatId);
      await safeAnswerCallback(env.BALE_TOKEN, callbackId, '📦 بکاپ پردازش شد');
      
    } else if (data.startsWith('restore:failed:')) {
      const page = parseInt(data.substring(15), 10);
      await showFailedRestoresMenu(env, chatId, Number.isInteger(page) && page >= 0 ? page : 0, messageId);
      await safeAnswerCallback(env.BALE_TOKEN, callbackId);
      
    } else if (data.startsWith('restore:status:')) {
      const jobId = data.substring(15);
      await showRestoreStatus(env, chatId, jobId, messageId);
      await safeAnswerCallback(env.BALE_TOKEN, callbackId);
      
    // ── Account ──
    } else if (data === 'menu:account') {
      await showAccountMenu(env, chatId, auth, messageId);
      await safeAnswerCallback(env.BALE_TOKEN, callbackId);
      
    } else if (data === 'account:login') {
      await handleLogin(env, chatId, auth);
      await safeAnswerCallback(env.BALE_TOKEN, callbackId, '🔐 رمز را ارسال کنید');
      
    } else if (data === 'account:logout') {
      await handleLogout(env, chatId, auth);
      await safeAnswerCallback(env.BALE_TOKEN, callbackId, '🚪 خارج شدید');
      
    } else {
      console.warn('[UNKNOWN CALLBACK]');
      await safeAnswerCallback(env.BALE_TOKEN, callbackId);
    }
    
  } catch (e) {
    console.error('[CALLBACK ERROR]', sanitizeError(e, env));
    await safeAnswerCallback(env.BALE_TOKEN, callbackId, '❌ خطا');
  }
}

// ═══════════════════════════════════════════════════════════════
// YouTube Functions
// ═══════════════════════════════════════════════════════════════
function decodeXmlEntities(text) {
  if (!text) return '';
  const named = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' '
  };
  return String(text).replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos|nbsp);/g, (match, entity) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = parseInt(entity.slice(2), 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : match;
    }
    if (entity.startsWith('#')) {
      const code = parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : match;
    }
    return Object.prototype.hasOwnProperty.call(named, entity) ? named[entity] : match;
  });
}

function cleanXmlText(raw) {
  if (!raw) return '';
  const unwrapped = String(raw).replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/, '$1').trim();
  return decodeXmlEntities(unwrapped);
}

// Escapes Bale Markdown control characters only (*, _, `, [, ], \) without corrupting Persian/English text
function escapeMarkdown(text) {
  if (text === null || text === undefined) return '';
  return String(text).replace(/([\\*_`[\]])/g, '\\$1');
}

function truncateText(text, maxLen) {
  const str = String(text || '');
  if (str.length <= maxLen) return str;
  return str.slice(0, Math.max(0, maxLen - 1)).trimEnd() + '…';
}

async function resolveChannelId(input, budget = null) {
  const trimmed = String(input || '').trim();
  if (YT_CHANNEL_ID_RE.test(trimmed)) return trimmed;
  
  let url = trimmed;
  if (url.startsWith('@')) url = `https://www.youtube.com/${url}`;
  else if (!url.startsWith('http://') && !url.startsWith('https://')) url = `https://www.youtube.com/${url}`;
  
  const channelMatch = url.match(/\/channel\/(UC[a-zA-Z0-9_-]{22})(?:[/?#]|$)/);
  if (channelMatch) return channelMatch[1];
  
  const res = await fetchWithBudget(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Accept-Language': 'en-US,en;q=0.9'
    },
    redirect: 'follow'
  }, CONFIG.FETCH_TIMEOUT, budget);
  
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  
  const finalUrl = res._finalUrl || res.url || '';
  const finalMatch = finalUrl.match(/\/channel\/(UC[a-zA-Z0-9_-]{22})(?:[/?#]|$)/);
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

function parseDurationFromEntry(entry) {
  const ytDurationMatch = entry.match(/<yt:duration\b[^>]*\bseconds=["'](\d+)["'][^>]*\/?>/i);
  if (ytDurationMatch) {
    const secs = parseInt(ytDurationMatch[1], 10);
    return Number.isFinite(secs) && secs >= 0 ? secs : null;
  }
  const mediaContentMatch = entry.match(/<media:content\b[^>]*\bduration=["'](\d+)["'][^>]*\/?>/i);
  if (mediaContentMatch) {
    const secs = parseInt(mediaContentMatch[1], 10);
    return Number.isFinite(secs) && secs >= 0 ? secs : null;
  }
  return null;
}

function parseRetryAfterMs(headerVal) {
  if (!headerVal) return null;
  const trimmed = String(headerVal).trim();
  if (/^\d+$/.test(trimmed)) {
    const secs = parseInt(trimmed, 10);
    return Number.isFinite(secs) && secs > 0 ? secs * 1000 : null;
  }
  const dateTs = Date.parse(trimmed);
  if (Number.isFinite(dateTs)) {
    const diff = dateTs - Date.now();
    return diff > 0 ? diff : null;
  }
  return null;
}

function validateRssXmlEnvelope(xml) {
  if (typeof xml !== 'string' || xml.trim().length === 0) return false;
  if (!/<feed\b[^>]*>/i.test(xml)) return false;
  const isSelfClosing = /<feed\b[^>]*\/>/i.test(xml);
  const hasClosingFeed = /<\/feed\s*>/i.test(xml);
  if (!hasClosingFeed && !isSelfClosing) return false;
  const openEntries = (xml.match(/<entry\b[^>]*>/gi) || []).length;
  const closeEntries = (xml.match(/<\/entry\s*>/gi) || []).length;
  if (openEntries !== closeEntries) return false;
  return true;
}

async function fetchChannelInfo(channelId, budget = null) {
  const rssUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`;
  let res;
  try {
    res = await fetchWithBudget(rssUrl, { redirect: 'follow' }, CONFIG.FETCH_TIMEOUT, budget);
  } catch (fetchErr) {
    if (fetchErr && fetchErr.isBudgetExhausted) throw fetchErr;
    fetchErr.temporary = true;
    fetchErr.permanent = false;
    fetchErr.errorType = 'rss_temporary';
    throw fetchErr;
  }
  
  if (!res.ok) {
    const err = new Error(`RSS HTTP ${res.status}`);
    err.httpStatus = res.status;
    if (res.status === 408 || res.status === 425 || res.status === 429 || res.status >= 500) {
      err.temporary = true;
      err.permanent = false;
      err.errorType = 'rss_temporary';
      const retryAfterRaw = res.headers && typeof res.headers.get === 'function'
        ? res.headers.get('retry-after')
        : null;
      const retryAfterMs = parseRetryAfterMs(retryAfterRaw);
      if (retryAfterMs !== null) {
        err.retryAfterMs = retryAfterMs;
      }
    } else {
      err.temporary = false;
      err.permanent = true;
      err.errorType = 'rss_permanent';
    }
    throw err;
  }
  
  let xml;
  try {
    xml = await res.text();
  } catch (bodyErr) {
    const err = new Error(bodyErr?.name === 'AbortError' ? 'RSS body timeout' : `RSS body read failed: ${bodyErr?.message || 'network error'}`);
    err.name = bodyErr?.name || 'Error';
    err.httpStatus = res.status;
    err.temporary = true;
    err.permanent = false;
    err.errorType = 'rss_temporary';
    throw err;
  }

  if (!validateRssXmlEnvelope(xml)) {
    const err = new Error('RSS invalid XML structure');
    err.httpStatus = res.status;
    err.temporary = true;
    err.permanent = false;
    err.errorType = 'rss_parse_temporary';
    throw err;
  }
  const feedHeader = xml.split(/<entry\b/i)[0] || xml;
  const nameMatch = feedHeader.match(/<author\b[^>]*>[\s\S]*?<name>([\s\S]*?)<\/name>/i)
    || feedHeader.match(/<name>([\s\S]*?)<\/name>/i)
    || feedHeader.match(/<title>([\s\S]*?)<\/title>/i);
  const name = nameMatch ? (cleanXmlText(nameMatch[1]) || 'نامشخص') : 'نامشخص';
  
  const entries = [];
  const entryRe = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;
  let match;
  
  while ((match = entryRe.exec(xml)) !== null) {
    const entry = match[1];
    const videoIdRaw = entry.match(/<yt:videoId>([\s\S]*?)<\/yt:videoId>/i)?.[1];
    const videoId = videoIdRaw ? cleanXmlText(videoIdRaw) : null;
    if (!videoId) continue;

    const titleRaw = entry.match(/<title>([\s\S]*?)<\/title>/i)?.[1]
      || entry.match(/<media:title>([\s\S]*?)<\/media:title>/i)?.[1]
      || '';
    const title = cleanXmlText(titleRaw);

    const publishedRaw = entry.match(/<published>([\s\S]*?)<\/published>/i)?.[1] || '';
    const published = cleanXmlText(publishedRaw);
    const parsedTs = published ? Date.parse(published) : 0;
    const publishedTs = Number.isFinite(parsedTs) ? parsedTs : 0;

    const thumbnailRaw = entry.match(/<media:thumbnail\b[^>]*\burl=["'](.*?)["']/i)?.[1] || null;
    const thumbnail = thumbnailRaw ? decodeXmlEntities(thumbnailRaw) : null;

    const duration = parseDurationFromEntry(entry);
    
    entries.push({ videoId, title, published, publishedTs, thumbnail, duration });
  }
  
  // Sort oldest-to-newest for ordered processing
  entries.sort((a, b) => {
    if (a.publishedTs !== b.publishedTs) return a.publishedTs - b.publishedTs;
    return String(a.videoId).localeCompare(String(b.videoId));
  });
  const latest = entries.length > 0 ? entries[entries.length - 1] : null;
  
  return {
    name,
    entries,
    last_vid: latest?.videoId || null,
    title: latest?.title || null,
    published: latest?.published || null,
    publishedTs: latest?.publishedTs || 0,
    thumbnail: latest?.thumbnail || null,
    duration: latest?.duration ?? null
  };
}

function buildVideoCaption(channelName, videoInfo, channelId) {
  const videoId = videoInfo.videoId || videoInfo.last_vid;
  const { title, published, duration } = videoInfo;
  
  const parsedDate = published ? Date.parse(published) : NaN;
  const dateStr = Number.isFinite(parsedDate)
    ? new Date(parsedDate).toLocaleDateString('fa-IR', {
      year: 'numeric', month: 'long', day: 'numeric'
    })
    : '';
  
  const durationStr = (typeof duration === 'number' && Number.isFinite(duration) && duration > 0)
    ? formatDuration(duration)
    : '';
  
  const safeChannelName = escapeMarkdown(truncateText(channelName || 'نامشخص', CONFIG.MAX_CAPTION_CHANNEL_LEN));
  const safeTitle = escapeMarkdown(truncateText(title || 'بدون عنوان', CONFIG.MAX_CAPTION_TITLE_LEN));
  
  return [
    '🎬 *ویدیو جدید در یوتیوب*',
    '━━━━━━━━━━━━━━━━━━━━',
    `📺 کانال: *${safeChannelName}*`,
    `🎥 عنوان: *${safeTitle}*`,
    dateStr ? `📅 انتشار: ${dateStr}` : null,
    durationStr ? `⏱ مدت: ${durationStr}` : null,
    '',
    `🔗 https://youtu.be/${videoId}`,
    `👤 https://youtube.com/channel/${channelId}`,
  ].filter(Boolean).join('\n');
}

function formatDuration(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
    return '';
  }
  const totalSeconds = Math.floor(seconds);
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  
  if (h > 0) {
    return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  }
  return `${m}:${s.toString().padStart(2, '0')}`;
}

// ═══════════════════════════════════════════════════════════════
// Bale API Functions (Centralized Budget + Error Classification)
// ═══════════════════════════════════════════════════════════════
function classifyBaleError(httpStatus, data = {}, fallbackMsg = 'Request failed', options = {}) {
  const isSideEffect = Boolean(options.isSideEffect);
  const hasExplicitOkFalse = Boolean(options.hasExplicitOkFalse || (data && data.ok === false));
  const description = typeof data?.description === 'string' && data.description.trim()
    ? data.description.trim()
    : fallbackMsg;
  const err = new Error(description);
  err.description = description;
  err.httpStatus = httpStatus;

  // For side-effecting send APIs (sendMessage/sendPhoto):
  // If we did NOT get an explicit `{ ok: false }` JSON rejection on server errors (500/502/503/504),
  // treat as ambiguous to avoid duplicate delivery from blind retries.
  const isServerUncertainStatus = httpStatus === 500 || httpStatus === 502 || httpStatus === 503 || httpStatus === 504;
  if (isSideEffect && isServerUncertainStatus && !hasExplicitOkFalse) {
    err.errorType = 'ambiguous';
    err.permanent = false;
    err.temporary = true;
    err.ambiguous = true;
    return err;
  }

  // Also treat 502/504 with empty/missing description as ambiguous proxy failures on side-effect sends
  const hasDesc = typeof data?.description === 'string' && data.description.trim().length > 0;
  if (isSideEffect && (httpStatus === 502 || httpStatus === 504) && !hasDesc) {
    err.errorType = 'ambiguous';
    err.permanent = false;
    err.temporary = true;
    err.ambiguous = true;
    return err;
  }

  const isRecipientPermanent =
    /chat not found|user not found|forbidden|blocked|deactivated|invalid chat|bot was kicked|user is deleted|peer_id_invalid/i.test(description)
    || (httpStatus === 403 && !/unauthorized|invalid token/i.test(description));

  if (isRecipientPermanent) {
    err.errorType = 'recipient_permanent';
    err.permanent = true;
    err.recipientPermanent = true;
    return err;
  }

  if (httpStatus === 401 || /unauthorized|invalid token/i.test(description)) {
    err.errorType = 'auth_permanent';
    err.permanent = true;
    err.recipientPermanent = false;
    return err;
  }

  if (httpStatus === 429 || /too many requests|retry after/i.test(description)) {
    err.errorType = 'rate_limit';
    err.permanent = false;
    err.temporary = true;
    const retryAfterSec = Number(data?.parameters?.retry_after);
    if (Number.isFinite(retryAfterSec) && retryAfterSec > 0) {
      err.retryAfterMs = retryAfterSec * 1000;
    }
    return err;
  }

  if (httpStatus === 400 || /can't parse entities|message is too long|wrong type of web page|failed to get http url content/i.test(description)) {
    err.errorType = 'payload_permanent';
    err.permanent = true;
    err.recipientPermanent = false;
    return err;
  }

  err.errorType = 'temporary';
  err.permanent = false;
  err.temporary = true;
  return err;
}

// Strict response parser distinguishing side-effect sends from read-only calls.
// Never silently swallows broken/empty JSON on sendMessage/sendPhoto.
async function parseBaleResponse(res, { isSideEffect = false, fallbackMsg = 'Request failed' } = {}) {
  let rawText;
  try {
    if (typeof res.text === 'function') {
      rawText = await res.text();
    } else if (typeof res.json === 'function') {
      const parsedDirect = await res.json();
      rawText = JSON.stringify(parsedDirect);
    } else {
      throw new Error('Response body unreadable');
    }
  } catch (bodyErr) {
    const err = new Error(bodyErr?.name === 'AbortError' ? 'Response body timeout' : 'Response body read interrupted');
    err.name = bodyErr?.name || 'Error';
    err.httpStatus = res.status;
    err.permanent = false;
    err.temporary = true;
    if (isSideEffect) {
      err.errorType = 'ambiguous';
      err.ambiguous = true;
    } else {
      err.errorType = 'temporary';
      err.ambiguous = false;
    }
    throw err;
  }

  let data = null;
  let jsonValid = false;
  if (typeof rawText === 'string' && rawText.trim().length > 0) {
    try {
      const parsed = JSON.parse(rawText);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        data = parsed;
        jsonValid = true;
      }
    } catch {
      jsonValid = false;
    }
  }

  // Case 1: Explicit confirmed success
  if (res.ok && jsonValid && data.ok === true) {
    return data;
  }

  // Case 2: Explicit API rejection (`ok: false` in valid JSON)
  if (jsonValid && data.ok === false) {
    throw classifyBaleError(res.status, data, fallbackMsg, { isSideEffect, hasExplicitOkFalse: true });
  }

  // Case 3: Missing / empty / corrupt / incomplete JSON or missing boolean `ok`
  if (isSideEffect) {
    const err = new Error(`Ambiguous Bale response (HTTP ${res.status}, invalid/incomplete body)`);
    err.httpStatus = res.status;
    err.errorType = 'ambiguous';
    err.permanent = false;
    err.temporary = true;
    err.ambiguous = true;
    throw err;
  }

  // Read-only / non-send APIs: treat invalid/incomplete body as normal temporary error
  const err = new Error(`Temporary Bale response error (HTTP ${res.status})`);
  err.httpStatus = res.status;
  err.errorType = 'temporary';
  err.permanent = false;
  err.temporary = true;
  err.ambiguous = false;
  throw err;
}

async function safeAnswerCallback(token, callbackQueryId, text = null) {
  if (!callbackQueryId) return false;
  try {
    await answerCallbackQuery(token, callbackQueryId, text);
    return true;
  } catch (err) {
    console.error('[ANSWER_CALLBACK_ERROR]', sanitizeError(err, { BALE_TOKEN: token }));
    return false;
  }
}

async function sendToBale(token, chatId, text, keyboard = null, budget = null) {
  const url = `https://tapi.bale.ai/bot${token}/sendMessage`;
  const body = {
    chat_id: chatId,
    text: text,
    parse_mode: 'Markdown'
  };
  
  if (keyboard) {
    body.reply_markup = keyboard;
  }
  
  const res = await fetchWithBudget(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  }, CONFIG.FETCH_TIMEOUT, budget);
  
  await parseBaleResponse(res, { isSideEffect: true, fallbackMsg: 'Send failed' });
  return true;
}

async function sendPhotoToBale(token, chatId, photoUrl, caption, keyboard = null, budget = null) {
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
  
  const res = await fetchWithBudget(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  }, CONFIG.FETCH_TIMEOUT, budget);
  
  await parseBaleResponse(res, { isSideEffect: true, fallbackMsg: 'Photo Send Failed' });
  return true;
}

async function sendDocumentToBale(token, formData, budget = null) {
  const url = `https://tapi.bale.ai/bot${token}/sendDocument`;
  const res = await fetchWithBudget(url, {
    method: 'POST',
    body: formData
  }, CONFIG.FETCH_TIMEOUT, budget);

  return await parseBaleResponse(res, { isSideEffect: true, fallbackMsg: 'Failed to send document' });
}

async function editMessage(token, chatId, messageId, text, keyboard = null, budget = null) {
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
  
  const res = await fetchWithBudget(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  }, CONFIG.FETCH_TIMEOUT, budget);
  
  try {
    await parseBaleResponse(res, { isSideEffect: false, fallbackMsg: 'Edit Failed' });
  } catch (err) {
    if (err?.description?.includes('message is not modified')) return true;
    throw err;
  }
  
  return true;
}

async function editMessageCaption(token, chatId, messageId, caption, keyboard = null, budget = null) {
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
  
  const res = await fetchWithBudget(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  }, CONFIG.FETCH_TIMEOUT, budget);
  
  try {
    await parseBaleResponse(res, { isSideEffect: false, fallbackMsg: 'Edit Caption Failed' });
  } catch (err) {
    if (err?.description?.includes('message is not modified')) return true;
    throw err;
  }
  
  return true;
}

async function answerCallbackQuery(token, callbackQueryId, text = null, budget = null) {
  const url = `https://tapi.bale.ai/bot${token}/answerCallbackQuery`;
  const body = { callback_query_id: callbackQueryId };
  
  if (text) {
    body.text = text;
  }
  
  const res = await fetchWithBudget(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  }, CONFIG.FETCH_TIMEOUT, budget);
  
  try {
    await parseBaleResponse(res, { isSideEffect: false, fallbackMsg: 'Failed' });
  } catch (err) {
    console.error('[ANSWER_CALLBACK_ERROR]', sanitizeError(err, { BALE_TOKEN: token }));
  }
  
  return true;
}

async function getMe(token, budget = null) {
  const url = `https://tapi.bale.ai/bot${token}/getMe`;
  const res = await fetchWithBudget(url, {}, CONFIG.FETCH_TIMEOUT, budget);
  const data = await parseBaleResponse(res, { isSideEffect: false, fallbackMsg: 'Failed to get bot info' });
  return data.result;
}

async function getChat(token, chatId, budget = null) {
  const url = `https://tapi.bale.ai/bot${token}/getChat?chat_id=${encodeURIComponent(chatId)}`;
  const res = await fetchWithBudget(url, {}, CONFIG.FETCH_TIMEOUT, budget);
  const data = await parseBaleResponse(res, { isSideEffect: false, fallbackMsg: 'Failed to get chat info' });
  return data.result;
}

async function getChatMember(token, chatId, userId, budget = null) {
  const url = `https://tapi.bale.ai/bot${token}/getChatMember?chat_id=${encodeURIComponent(chatId)}&user_id=${encodeURIComponent(userId)}`;
  const res = await fetchWithBudget(url, {}, CONFIG.FETCH_TIMEOUT, budget);
  const data = await parseBaleResponse(res, { isSideEffect: false, fallbackMsg: 'Failed to get chat member info' });
  return data.result;
}

async function getWebhookInfo(token, budget = null) {
  const url = `https://tapi.bale.ai/bot${token}/getWebhookInfo`;
  const res = await fetchWithBudget(url, {}, CONFIG.FETCH_TIMEOUT, budget);
  const data = await parseBaleResponse(res, { isSideEffect: false, fallbackMsg: 'Failed to get webhook info' });
  return data.result;
}

// Centralized external request wrapper:
// - Enforces shared Execution Budget when provided (Cron / bulk ops)
// - Tracks redirect chains manually so EVERY hop counts against the budget
// - Enforces Cloudflare Workers concurrency ceiling
// - Marks network/timeout failures as ambiguous + temporary
async function fetchWithBudget(url, options = {}, timeout = CONFIG.FETCH_TIMEOUT, budget = null, maxRedirects = CONFIG.MAX_REDIRECTS) {
  const followRedirects = options.redirect !== 'manual';
  let currentUrl = url;
  let currentOptions = { ...options, redirect: 'manual' };
  let hops = 0;

  while (true) {
    if (budget) {
      budget.consume(1);
      if (budget.inFlight >= budget.maxConcurrent) {
        const err = new Error('Concurrent external request limit reached');
        err.temporary = true;
        throw err;
      }
      budget.inFlight++;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    let res;

    try {
      res = await fetch(currentUrl, { ...currentOptions, signal: controller.signal });
    } catch (fetchErr) {
      const err = new Error(fetchErr?.name === 'AbortError' ? 'Request timeout' : (fetchErr?.message || 'Network error'));
      err.name = fetchErr?.name || 'Error';
      err.errorType = 'temporary';
      err.permanent = false;
      err.temporary = true;
      err.ambiguous = true;
      throw err;
    } finally {
      clearTimeout(timer);
      if (budget) {
        budget.inFlight = Math.max(0, budget.inFlight - 1);
      }
    }

    const isRedirect = res.status === 301 || res.status === 302 || res.status === 303 || res.status === 307 || res.status === 308;
    const location = isRedirect && res.headers && typeof res.headers.get === 'function'
      ? res.headers.get('location')
      : null;

    if (followRedirects && isRedirect && location) {
      if (hops >= maxRedirects) {
        const err = new Error('Too many redirects');
        err.temporary = false;
        throw err;
      }
      let nextUrl;
      let prevOrigin;
      let nextOrigin;
      try {
        const parsedPrev = new URL(currentUrl);
        const parsedNext = new URL(location, currentUrl);
        prevOrigin = parsedPrev.origin;
        nextOrigin = parsedNext.origin;
        nextUrl = parsedNext.toString();
      } catch {
        const err = new Error('Invalid redirect URL');
        err.permanent = true;
        throw err;
      }

      const nextHeaders = currentOptions.headers ? { ...currentOptions.headers } : undefined;
      if (nextHeaders && prevOrigin !== nextOrigin) {
        for (const h of Object.keys(nextHeaders)) {
          if (/^authorization|cookie$/i.test(h)) delete nextHeaders[h];
        }
      }

      const method = String(currentOptions.method || 'GET').toUpperCase();
      const switchToGet = res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST');
      currentOptions = {
        ...currentOptions,
        headers: nextHeaders,
        method: switchToGet ? 'GET' : method,
        body: switchToGet ? undefined : currentOptions.body,
        redirect: 'manual'
      };
      currentUrl = nextUrl;
      hops++;
      continue;
    }

    try {
      Object.defineProperty(res, '_finalUrl', { value: currentUrl, enumerable: false, configurable: true });
    } catch {
      // ignore if response is frozen
    }
    return res;
  }
}

async function fetchWithTimeout(url, options = {}, timeout = CONFIG.FETCH_TIMEOUT) {
  return await fetchWithBudget(url, options, timeout, null);
}
