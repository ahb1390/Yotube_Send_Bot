# Yotube Send Bot Installer Proxy

این Worker تنها سرویس پردازش نصب است. رابط وب در پوشه `docs/` و روی GitHub Pages میزبانی می‌شود؛ Cloudflare Pages، OAuth، Durable Objects و دیتابیس لازم نیستند.

## Deploy

پیش‌نیاز: Node.js و Wrangler.

~~~sh
npx wrangler login
npx wrangler deploy --config installer-proxy/wrangler.toml
~~~

پس از Deploy، نشانی شبیه این دریافت می‌کنی:

~~~text
https://ytsb-installer-proxy.YOUR-SUBDOMAIN.workers.dev
~~~

این نشانی را در فایل `docs/config.js` جایگزین مقدار نمونه کن:

~~~js
window.YTSB_INSTALLER_API = "https://ytsb-installer-proxy.YOUR-SUBDOMAIN.workers.dev";
~~~

سپس تغییر را در GitHub ثبت کن تا GitHub Pages به‌روزرسانی شود.

## API Token Permissions

دکمه «ساخت توکن آماده» در سایت، صفحه رسمی Cloudflare را با این سه Permission از پیش انتخاب‌شده باز می‌کند:

- Account / Workers Scripts / Edit
- Account / Workers KV Storage / Edit
- Account / Account Settings / Read

کاربر باید تاریخ انقضا را در فرم Cloudflare روی یک روز تنظیم کند. لینک قالب فقط فیلدهای فرم ساخت توکن را از پیش پر می‌کند؛ کاربر همچنان باید در Cloudflare ساخت توکن را تأیید کند.

## Endpoints

- `GET /health` — بررسی ساده در دسترس بودن پردازشگر.
- `POST /install` — بررسی توکن Cloudflare و بله، تشخیص حساب، ساخت KV، انتشار Worker، تنظیم Secretها و Cron، ثبت Webhook و بررسی نهایی.

توکن Cloudflare در هدر `Authorization: Bearer` ارسال می‌شود. در بدنه فقط Account ID اختیاری، توکن بله و رمز مدیر قرار می‌گیرند. این Worker اطلاعات را ذخیره نمی‌کند و هیچ داده محرمانه‌ای را لاگ نمی‌کند.

## Security

- درخواست‌های نصب فقط از Originهای موجود در `ALLOWED_ORIGINS` پذیرفته می‌شوند.
- محدودیت تلاش best-effort بر اساس IP اعمال می‌شود.
- Cloudflare API Token به Worker نصب‌شده منتقل نمی‌شود؛ فقط `BALE_TOKEN` و `ADMIN_PASS` به‌صورت Secret در Worker نهایی ثبت می‌شوند.
- اگر Account ID خالی باشد و فقط یک حساب در دسترس توکن باشد، همان حساب خودکار انتخاب می‌شود. اگر چند حساب در دسترس باشد، فهرست حساب‌ها برگردانده می‌شود تا کاربر یکی را انتخاب کند.
- نصب‌کننده یک نام تصادفی برای Worker و KV می‌سازد تا منابع قبلی بازنویسی نشوند.
- اگر نصب پیش از ثبت Webhook شکست بخورد، برای حذف منابع ایجادشده در همان تلاش اقدام می‌کند. اگر ثبت Webhook شروع شده باشد، منابع نگه داشته می‌شوند تا نشانی وبهوک به Worker حذف‌شده اشاره نکند.
- API Token فقط برای همان عملیات استفاده می‌شود. پس از پایان نصب، آن را از Cloudflare Revoke کن.

برای اضافه‌کردن دامنه GitHub Pages یا دامنه سفارشی دیگر، مقدار `ALLOWED_ORIGINS` در فایل Wrangler را تغییر بده و دوباره Deploy کن.
