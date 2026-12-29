const CF_API = "https://api.cloudflare.com/client/v4";
const WORKER_COMMIT = "15657b68b53ca46dee875da952ac132dfe5936d4";
const WORKER_BLOB_SHA = "7c291c39ddc3a3f7c168f0e0e0d4226f09571bcd";
const WORKER_SOURCE_URL = "https://raw.githubusercontent.com/ahb1390/Yotube_Send_Bot/" + WORKER_COMMIT + "/worker.js";
const BOT_VERSION = "4.0.0";
const COMPATIBILITY_DATE = "2026-12-29";
const CRON = "*/5 * * * *";

class InstallError extends Error {
  constructor(message, status = 400, code = "INSTALL_ERROR", details = null) {
    super(message);
    this.name = "InstallError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const ATTEMPTS = new Map();
const RATE_WINDOW = 10 * 60 * 1000;
const RATE_LIMIT = 8;

function allowedOrigins(env) {
  const configured = String(env.ALLOWED_ORIGINS || "https://ahb1390.github.io")
    .split(",").map((value) => value.trim()).filter(Boolean);
  return new Set(configured);
}

function corsHeaders(origin, env) {
  const allowed = allowedOrigins(env);
  if (!origin || !allowed.has(origin)) return null;
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
}

function json(data, status, headers = {}) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store, private",
      "Pragma": "no-cache",
      "X-Content-Type-Options": "nosniff",
      ...headers
    }
  });
}

function requireOrigin(request, env) {
  const origin = request.headers.get("Origin") || "";
  const headers = corsHeaders(origin, env);
  if (!headers) throw new InstallError("مبدأ درخواست معتبر نیست. صفحه نصب باید از دامنه GitHub Pages مجاز اجرا شود.", 403, "ORIGIN_NOT_ALLOWED");
  return headers;
}

function rateLimit(request) {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const now = Date.now();
  const current = ATTEMPTS.get(ip) || { count: 0, resetAt: now + RATE_WINDOW };
  if (now > current.resetAt) {
    current.count = 0;
    current.resetAt = now + RATE_WINDOW;
  }
  current.count += 1;
  ATTEMPTS.set(ip, current);
  if (ATTEMPTS.size > 2000) {
    for (const [key, value] of ATTEMPTS) if (now > value.resetAt) ATTEMPTS.delete(key);
  }
  if (current.count > RATE_LIMIT) {
    throw new InstallError("تعداد تلاش‌ها زیاد شده است. ده دقیقه دیگر دوباره امتحان کنید.", 429, "RATE_LIMITED");
  }
}

function randomHex(bytes = 6) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (n) => n.toString(16).padStart(2, "0")).join("");
}

function safeText(value, max = 200) {
  return String(value || "").replace(/[\u0000-\u001f\u007f]/g, "").slice(0, max);
}

async function readInput(request) {
  const declared = Number(request.headers.get("Content-Length") || 0);
  if (declared > 12000) throw new InstallError("حجم درخواست بیش از حد مجاز است.", 413, "BODY_TOO_LARGE");

  let raw;
  try {
    raw = await request.json();
  } catch {
    throw new InstallError("اطلاعات فرم قابل خواندن نیست.", 400, "BAD_JSON");
  }

  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new InstallError("اطلاعات فرم معتبر نیست.", 400, "BAD_INPUT");
  }

  const accountId = String(raw.accountId || "").trim();
  const baleToken = String(raw.baleToken || "").trim();
  const adminPass = String(raw.adminPass || "");

  if (accountId && !/^[a-f0-9]{32}$/i.test(accountId)) {
    throw new InstallError("Account ID باید ۳۲ نویسه هگزادسیمال باشد.", 400, "INVALID_ACCOUNT_ID");
  }
  if (!/^[A-Za-z0-9:_-]{8,512}$/.test(baleToken)) {
    throw new InstallError("توکن بله خالی یا نامعتبر است.", 400, "INVALID_BALE_TOKEN");
  }
  if (adminPass.length < 10 || adminPass.length > 128 || /[\u0000-\u001f\u007f]/.test(adminPass)) {
    throw new InstallError("رمز مدیر باید بین ۱۰ تا ۱۲۸ نویسه باشد.", 400, "INVALID_ADMIN_PASS");
  }

  const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (token.length < 20 || token.length > 4096 || /\s/.test(token)) {
    throw new InstallError("توکن API کلودفلر خالی یا نامعتبر است.", 401, "INVALID_CF_TOKEN");
  }
  return { token, accountId, baleToken, adminPass };
}

function publicCloudflareDiagnostic(error) {
  const details = error && error.details;
  if (!details || !details.cloudflareStatus) return null;
  return {
    stage: safeText(details.stage || "", 100),
    endpoint: safeText(details.endpoint || "", 180),
    httpStatus: details.cloudflareStatus,
    cloudflareCode: details.cloudflareCode || null,
    cloudflareMessage: safeText(details.cloudflareMessage || "", 240)
  };
}

async function cloudflare(token, method, path, body = undefined, stage = "درخواست به Cloudflare") {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25000);
  const headers = new Headers({
    "Authorization": "Bearer " + token,
    "Accept": "application/json",
    "User-Agent": "Yotube-Send-Bot-Installer/1.0"
  });
  let payload = body;
  if (body !== undefined && !(body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
    payload = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch(CF_API + path, {
      method,
      headers,
      body: payload,
      signal: controller.signal,
      redirect: "follow"
    });
  } catch (error) {
    throw new InstallError(
      error && error.name === "AbortError" ? "پاسخ Cloudflare بیش از حد طول کشید." : "ارتباط با Cloudflare برقرار نشد.",
      502,
      "CLOUDFLARE_NETWORK"
    );
  } finally {
    clearTimeout(timeout);
  }

  let data;
  try { data = await response.json(); }
  catch { throw new InstallError("پاسخ Cloudflare قابل خواندن نبود.", 502, "CLOUDFLARE_RESPONSE"); }

  if (!response.ok || data.success !== true) {
    const first = Array.isArray(data.errors) ? data.errors[0] : null;
    const code = first && first.code;
    const messages = Array.isArray(data.errors) ? data.errors.map((item) => item && item.message).filter(Boolean).join("; ") : "";
    const endpoint = (method.toUpperCase() + " " + path)
      .replace(/\/accounts\/[a-f0-9]{32}/ig, "/accounts/:account_id")
      .replace(/\/workers\/scripts\/[^/?]+/ig, "/workers/scripts/:script_name")
      .replace(/\/storage\/kv\/namespaces\/[^/?]+/ig, "/storage/kv/namespaces/:namespace_id");
    const diagnostic = {
      stage: safeText(stage, 100),
      endpoint: safeText(endpoint, 180),
      cloudflareStatus: response.status,
      cloudflareCode: code || null,
      cloudflareMessage: safeText(messages || "", 240)
    };

    if (response.status === 401) throw new InstallError("توکن Cloudflare معتبر نیست یا منقضی شده است.", 401, "CF_TOKEN_INVALID", diagnostic);
    if (response.status === 403) {
      throw new InstallError(
        "Cloudflare دسترسی مرحله «" + safeText(stage, 100) + "» را رد کرد. جزئیات درخواست در بخش نتیجه آمده است.",
        403,
        "CF_PERMISSION_DENIED",
        diagnostic
      );
    }
    if (response.status === 429) throw new InstallError("Cloudflare تعداد درخواست‌ها را محدود کرده است؛ کمی بعد دوباره تلاش کن.", 429, "CF_RATE_LIMIT", diagnostic);
    throw new InstallError(
      "Cloudflare عملیات را نپذیرفت" + (code ? " (کد " + code + ")" : "") + (messages ? ": " + safeText(messages, 250) : "."),
      response.status >= 500 ? 502 : 400,
      "CF_API_ERROR",
      diagnostic
    );
  }
  return data.result;
}

async function verifyToken(token) {
  const result = await cloudflare(token, "GET", "/user/tokens/verify", undefined, "اعتبارسنجی API Token");
  if (!result || String(result.status || "").toLowerCase() !== "active") {
    throw new InstallError("توکن Cloudflare فعال نیست. از داشبورد یک توکن تازه بساز.", 401, "CF_TOKEN_INACTIVE");
  }
}

async function resolveAccount(token, requestedId) {
  if (requestedId) {
    const account = await cloudflare(
      token,
      "GET",
      "/accounts/" + requestedId,
      undefined,
      "بررسی Account ID واردشده"
    );
    if (!account || String(account.id || "") !== requestedId) {
      throw new InstallError("حساب Cloudflare با این شناسه پیدا نشد یا توکن به آن دسترسی ندارد.", 403, "ACCOUNT_NOT_ACCESSIBLE");
    }
    return { id: requestedId, name: account.name || requestedId };
  }

  let accounts = [];
  let membershipError = null;
  try {
    const memberships = await cloudflare(
      token,
      "GET",
      "/memberships?status=accepted&per_page=50&page=1",
      undefined,
      "تشخیص خودکار Account ID از عضویت‌های کاربر"
    );
    const unique = new Map();
    for (const membership of Array.isArray(memberships) ? memberships : []) {
      const account = membership && membership.account;
      const id = String(account && account.id || "");
      if (!/^[a-f0-9]{32}$/i.test(id)) continue;
      if (membership.status && membership.status !== "accepted") continue;
      if (membership.api_access_enabled === false) continue;
      unique.set(id, { id, name: safeText(account.name || id, 100) });
    }
    accounts = Array.from(unique.values());
  } catch (error) {
    membershipError = error;
    const diagnostic = publicCloudflareDiagnostic(error);
    if (diagnostic && (diagnostic.httpStatus === 401 || diagnostic.httpStatus === 403)) {
      throw new InstallError(
        "Cloudflare نتوانست عضویت‌های کاربر را بخواند. توکن باید از بخش My Profile → API Tokens ساخته شده باشد و هر دو مجوز User → Memberships → Read و User → User Details → Read را داشته باشد. اگر نمی‌خواهی این دسترسی‌های User را اضافه کنی، Account ID را دستی وارد کن.",
        409,
        "ACCOUNT_ID_REQUIRED",
        { diagnostics: [diagnostic] }
      );
    }
  }

  // Fallback only when membership listing succeeded but returned no accounts.
  // An authentication failure must not be masked by a second unrelated endpoint.
  if (!accounts.length && !membershipError) {
    try {
      const listed = await cloudflare(
        token,
        "GET",
        "/accounts?per_page=50&page=1",
        undefined,
        "فهرست حساب‌های در دسترس"
      );
      const unique = new Map();
      for (const account of Array.isArray(listed) ? listed : []) {
        const id = String(account && account.id || "");
        if (!/^[a-f0-9]{32}$/i.test(id)) continue;
        unique.set(id, { id, name: safeText(account.name || id, 100) });
      }
      accounts = Array.from(unique.values());
    } catch (listError) {
      const diagnostics = [
        publicCloudflareDiagnostic(membershipError),
        publicCloudflareDiagnostic(listError)
      ].filter(Boolean);
      throw new InstallError(
        "تشخیص خودکار حساب ممکن نشد. برای این قابلیت، مجوز User → Memberships → Read را در توکن فعال کن؛ یا Account ID را دستی در فرم وارد کن.",
        409,
        "ACCOUNT_ID_REQUIRED",
        { diagnostics }
      );
    }
  }

  if (accounts.length === 1) return accounts[0];
  if (accounts.length > 1) {
    throw new InstallError("چند حساب Cloudflare پیدا شد. یکی را از فهرست انتخاب کن یا Account ID آن را وارد کن.", 409, "MULTIPLE_ACCOUNTS", {
      accounts: accounts.map((item) => ({ id: item.id, name: item.name }))
    });
  }

  throw new InstallError(
    "هیچ حساب قابل دسترسی با این توکن پیدا نشد. محدوده Account توکن را بررسی کن یا Account ID را دستی وارد کن.",
    409,
    "ACCOUNT_ID_REQUIRED",
    { diagnostics: [publicCloudflareDiagnostic(membershipError)].filter(Boolean) }
  );
}

async function bale(token, method, body = undefined) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  let response;
  try {
    response = await fetch("https://tapi.bale.ai/bot" + token + "/" + method, {
      method: body === undefined ? "GET" : "POST",
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal
    });
  } catch (error) {
    throw new InstallError(
      error && error.name === "AbortError" ? "پاسخ بله بیش از حد طول کشید." : "ارتباط با Bot API بله برقرار نشد.",
      502,
      "BALE_NETWORK"
    );
  } finally {
    clearTimeout(timer);
  }

  let data;
  try { data = await response.json(); }
  catch { throw new InstallError("پاسخ بله قابل خواندن نبود.", 502, "BALE_RESPONSE"); }

  if (!response.ok || data.ok !== true) {
    if (method === "getMe") throw new InstallError("توکن ربات بله معتبر نیست.", 400, "BALE_TOKEN_INVALID");
    throw new InstallError("بله عملیات را نپذیرفت؛ وضعیت توکن ربات را بررسی کن.", 502, "BALE_API_ERROR");
  }
  return data.result || {};
}

async function ensureWorkersSubdomain(token, accountId) {
  try {
    const existing = await cloudflare(token, "GET", "/accounts/" + accountId + "/workers/subdomain", undefined, "بررسی زیردامنه workers.dev");
    if (existing && existing.subdomain) return existing.subdomain;
  } catch (error) {
    if (!(error && error.details && error.details.cloudflareStatus === 404)) throw error;
  }

  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const subdomain = "ytsb-" + randomHex(4);
    try {
      const created = await cloudflare(token, "PUT", "/accounts/" + accountId + "/workers/subdomain", { subdomain }, "ساخت زیردامنه workers.dev");
      if (created && created.subdomain) return created.subdomain;
      return subdomain;
    } catch (error) {
      lastError = error;
      // Permission and authentication errors cannot be fixed by retrying a new subdomain.
      if (error instanceof InstallError && (error.status === 401 || error.status === 403)) {
        throw error;
      }
    }
  }
  throw new InstallError(
    "زیردامنه workers.dev در این حساب فعال نیست و ساخت خودکار آن ممکن نشد. یک‌بار در داشبورد Cloudflare از بخش Workers & Pages آن را فعال کن و دوباره نصب را انجام بده.",
    400,
    "WORKERS_SUBDOMAIN_FAILED",
    {
      hint: safeText(lastError && lastError.message, 180),
      diagnostic: publicCloudflareDiagnostic(lastError)
    }
  );
}

async function fetchPinnedWorker() {
  let response;
  try {
    response = await fetch(WORKER_SOURCE_URL, {
      headers: { "Accept": "application/javascript, text/plain" },
      redirect: "follow"
    });
  } catch {
    throw new InstallError("دریافت فایل Worker ربات از GitHub ممکن نشد.", 502, "WORKER_SOURCE_NETWORK");
  }
  if (!response.ok) throw new InstallError("نسخه ثابت Worker ربات در GitHub پیدا نشد.", 502, "WORKER_SOURCE_HTTP");

  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length < 1000 || bytes.length > 1024 * 1024) {
    throw new InstallError("اندازه فایل Worker با نسخه مورد انتظار سازگار نیست.", 502, "WORKER_SOURCE_SIZE");
  }

  const prefix = new TextEncoder().encode("blob " + bytes.length + String.fromCharCode(0));
  const blob = new Uint8Array(prefix.length + bytes.length);
  blob.set(prefix, 0);
  blob.set(bytes, prefix.length);
  const digest = await crypto.subtle.digest("SHA-1", blob);
  const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  if (hash !== WORKER_BLOB_SHA) {
    throw new InstallError("نسخه Worker با نسخه تأییدشده برابر نیست؛ نصب برای جلوگیری از انتشار کد متفاوت متوقف شد.", 502, "WORKER_SOURCE_HASH");
  }
  const source = new TextDecoder().decode(bytes);
  if (!source.includes("export default") || !source.includes("YOUTUBE_BALE_DB")) {
    throw new InstallError("ساختار فایل Worker با نسخه مورد انتظار سازگار نیست.", 502, "WORKER_SOURCE_CONTENT");
  }
  return source;
}

async function createNamespace(token, accountId, title) {
  const result = await cloudflare(token, "POST", "/accounts/" + accountId + "/storage/kv/namespaces", { title }, "ساخت فضای ذخیره‌سازی KV");
  if (!result || !result.id) throw new InstallError("Cloudflare فضای KV را ساخت اما شناسه آن را برنگرداند.", 502, "KV_NO_ID");
  return result;
}

async function uploadWorker(token, accountId, scriptName, namespaceId, source, baleToken, adminPass) {
  const form = new FormData();
  const metadata = {
    main_module: "worker.mjs",
    compatibility_date: COMPATIBILITY_DATE,
    bindings: [
      { type: "kv_namespace", name: "YOUTUBE_BALE_DB", namespace_id: namespaceId },
      { type: "secret_text", name: "BALE_TOKEN", text: baleToken },
      { type: "secret_text", name: "ADMIN_PASS", text: adminPass }
    ]
  };
  form.append("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }), "metadata.json");
  form.append("worker.mjs", new Blob([source], { type: "application/javascript+module" }), "worker.mjs");
  await cloudflare(token, "PUT", "/accounts/" + accountId + "/workers/scripts/" + scriptName, form, "انتشار فایل Worker و Secretها");
}

async function enableWorkerUrl(token, accountId, scriptName) {
  const path = "/accounts/" + accountId + "/workers/scripts/" + scriptName + "/subdomain";
  try {
    await cloudflare(token, "POST", path, { enabled: true }, "فعال‌کردن نشانی workers.dev برای Worker");
  } catch (error) {
    const code = error && error.details && error.details.cloudflareCode;
    if (code !== 10405 && !/method not allowed/i.test(String(error && error.message || ""))) throw error;
    await cloudflare(token, "PUT", path, { enabled: true }, "فعال‌کردن نشانی workers.dev برای Worker");
  }
}

async function setCron(token, accountId, scriptName) {
  await cloudflare(token, "PUT", "/accounts/" + accountId + "/workers/scripts/" + scriptName + "/schedules", [
    { cron: CRON }
  ], "ثبت زمان‌بندی Cron");
}

async function waitForWorker(url) {
  // workers.dev route propagation can take longer than the initial upload response.
  // Wait for up to 30 seconds and keep a safe diagnostic of the last probe.
  const startedAt = Date.now();
  let lastHttpStatus = null;
  let lastBody = "";
  let lastError = "";
  const maxAttempts = 15;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const response = await fetch(url + "/", {
        method: "GET",
        headers: {
          "Cache-Control": "no-cache, no-store",
          "Accept": "text/plain"
        },
        redirect: "follow"
      });
      const body = await response.text();
      lastHttpStatus = response.status;
      lastBody = safeText(body, 180);
      lastError = "";

      if (response.ok && body.includes("Bot is running")) {
        return {
          ok: true,
          attempts: attempt + 1,
          elapsedMs: Date.now() - startedAt,
          httpStatus: response.status
        };
      }
    } catch (error) {
      lastError = safeText(error && error.message || "Network request failed", 180);
    }

    if (attempt + 1 < maxAttempts) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }

  return {
    ok: false,
    attempts: maxAttempts,
    elapsedMs: Date.now() - startedAt,
    httpStatus: lastHttpStatus,
    responseBody: lastBody,
    networkError: lastError
  };
}

async function cleanup(token, accountId, scriptName, scriptCreated, namespaceId) {
  if (scriptCreated) {
    try { await cloudflare(token, "DELETE", "/accounts/" + accountId + "/workers/scripts/" + scriptName); } catch {}
  }
  if (namespaceId) {
    try { await cloudflare(token, "DELETE", "/accounts/" + accountId + "/storage/kv/namespaces/" + namespaceId); } catch {}
  }
}

async function install(input) {
  const { token, accountId: requestedId, baleToken, adminPass } = input;
  let account = null;
  let namespaceId = null;
  let scriptName = null;
  let scriptCreated = false;
  let webhookAttempted = false;
  let workerUrl = null;
  let namespaceTitle = null;
  let oldWebhookUrl = "";

  try {
    await verifyToken(token);
    account = await resolveAccount(token, requestedId);

    const botInfo = await bale(baleToken, "getMe");
    const webhookInfo = await bale(baleToken, "getWebhookInfo");
    oldWebhookUrl = String(webhookInfo.url || "");

    // Validate the pinned source before creating resources in the user's account.
    const source = await fetchPinnedWorker();
    const subdomain = await ensureWorkersSubdomain(token, account.id);

    const suffix = randomHex(6);
    scriptName = "ytsb-" + suffix;
    namespaceTitle = "YOUTUBE_BALE_DB_" + suffix.toUpperCase();

    const namespace = await createNamespace(token, account.id, namespaceTitle);
    namespaceId = namespace.id;

    scriptCreated = true;
    await uploadWorker(token, account.id, scriptName, namespaceId, source, baleToken, adminPass);

    await enableWorkerUrl(token, account.id, scriptName);
    await setCron(token, account.id, scriptName);

    workerUrl = "https://" + scriptName + "." + subdomain + ".workers.dev";
    const health = await waitForWorker(workerUrl);
    if (!health.ok) {
      throw new InstallError(
        "Worker در Cloudflare ساخته و منتشر شده، اما پس از ۳۰ ثانیه هنوز پاسخ آزمایشی مورد انتظار را نداد. منابع ساخته‌شده عمداً نگه داشته شدند تا بتوانی URL و وضعیت Worker را بررسی کنی؛ Webhook بله هنوز تنظیم نشده است.",
        502,
        "WORKER_HEALTH_FAILED",
        { workerUrl, scriptName, namespaceTitle, health }
      );
    }

    webhookAttempted = true;
    await bale(baleToken, "setWebhook", { url: workerUrl + "/webhook" });
    const finalWebhook = await bale(baleToken, "getWebhookInfo");
    if (finalWebhook.url !== workerUrl + "/webhook") {
      throw new InstallError(
        "وبهوک تنظیم شد اما نشانی نهایی تأیید نشد. وضعیت Webhook را در بله بررسی کن.",
        502,
        "WEBHOOK_VERIFY_FAILED",
        { workerUrl, scriptName, namespaceTitle }
      );
    }

    return {
      ok: true,
      accountName: account.name,
      accountId: account.id,
      workerName: scriptName,
      workerUrl,
      webhookUrl: workerUrl + "/webhook",
      namespaceTitle,
      namespaceId,
      cron: CRON,
      botName: safeText(botInfo.first_name || botInfo.username || "ربات بله", 100),
      botUsername: safeText(botInfo.username || "", 100),
      botVersion: BOT_VERSION,
      previousWebhookReplaced: Boolean(oldWebhookUrl && oldWebhookUrl !== workerUrl + "/webhook")
    };
  } catch (error) {
    // Before changing the Bale webhook, remove only resources created in this attempt.
    // Once setWebhook has been attempted, preserve the Worker so a partial setup can be repaired.
    // Keep a deployed Worker and KV when only the public workers.dev health
    // probe fails. The route may still be propagating and the returned URL is
    // useful for manual inspection. Other pre-webhook failures are cleaned up.
    if (!webhookAttempted && account && !(error instanceof InstallError && error.code === "WORKER_HEALTH_FAILED")) {
      await cleanup(token, account.id, scriptName, scriptCreated, namespaceId);
    }
    if (error instanceof InstallError) {
      if (webhookAttempted && workerUrl) {
        error.details = {
          ...(error.details || {}),
          workerUrl,
          scriptName,
          namespaceTitle
        };
      }
      throw error;
    }
    throw new InstallError("نصب با خطای غیرمنتظره متوقف شد. دوباره تلاش کن؛ اگر Worker قبلاً ساخته شده، قبل از تکرار آن را بررسی کن.", 502, "UNEXPECTED_INSTALL_ERROR");
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";
    const cors = corsHeaders(origin, env);

    if (request.method === "OPTIONS") {
      if (!cors) return new Response(null, { status: 403 });
      return new Response(null, { status: 204, headers: cors });
    }

    if (url.pathname === "/health" && request.method === "GET") {
      return json({ ok: true, service: "ytsb-installer-proxy", version: "1.0.0" }, 200, cors || {});
    }

    if (url.pathname !== "/install" || request.method !== "POST") {
      return json({ ok: false, error: "مسیر درخواست پیدا نشد." }, 404, cors || {});
    }

    try {
      if (!cors) throw new InstallError("مبدأ درخواست معتبر نیست.", 403, "ORIGIN_NOT_ALLOWED");
      rateLimit(request);
      const input = await readInput(request);
      const result = await install(input);
      return json(result, 200, cors);
    } catch (error) {
      const known = error instanceof InstallError;
      return json({
        ok: false,
        error: known ? error.message : "نصب با خطای غیرمنتظره متوقف شد.",
        errorCode: known ? error.code : "UNEXPECTED_ERROR",
        accounts: known && error.details && Array.isArray(error.details.accounts) ? error.details.accounts : undefined,
        workerUrl: known && error.details && error.details.workerUrl ? error.details.workerUrl : undefined,
        diagnostic: known ? (publicCloudflareDiagnostic(error) || (error.details && error.details.diagnostic) || null) : null,
        diagnostics: known && error.details && Array.isArray(error.details.diagnostics) ? error.details.diagnostics : undefined,
        health: known && error.details && error.details.health ? error.details.health : undefined
      }, known ? error.status : 500, cors || {});
    }
  }
};
