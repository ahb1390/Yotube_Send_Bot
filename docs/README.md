# راهنمای راه‌اندازی نصب‌کننده Yotube Send Bot

این نسخه عمداً ساده است:

- رابط سایت: GitHub Pages از پوشه `docs/`
- یک Worker پردازشگر: `installer-proxy/worker.js`
- بدون Cloudflare Pages
- بدون OAuth
- بدون Pages Functions
- بدون Durable Object و Jobهای پس‌زمینه
- بدون آمار، داشبورد، گزارش نصب یا سیستم پیگیری پیچیده

## ۱. انتشار Worker پردازشگر

روی رایانه خودت از ریشه مخزن اجرا کن:

~~~sh
npx wrangler login
npx wrangler deploy --config installer-proxy/wrangler.toml
~~~

از خروجی Wrangler نشانی Worker را بردار.

## ۲. اتصال GitHub Pages به Worker

فایل `docs/config.js` را باز کن و فقط نشانی نمونه را با URL واقعی Worker جایگزین کن:

~~~js
window.YTSB_INSTALLER_API = "https://ytsb-installer-proxy.YOUR-SUBDOMAIN.workers.dev";
~~~

تغییر را روی GitHub ذخیره کن.

## ۳. فعال‌کردن GitHub Pages

در مخزن GitHub به **Settings → Pages → Build and deployment** برو.

- Source: Deploy from a branch
- Branch: `main`
- Folder: `/docs`

Save را بزن. پس از انتشار، سایت با نشانی زیر در دسترس خواهد بود:

`https://ahb1390.github.io/Yotube_Send_Bot/`

## ۴. روش استفاده کاربر

۱. روی «ساخت توکن آماده در Cloudflare» کلیک می‌کند.
۲. Cloudflare فرم ساخت API Token را با Permissionهای لازم باز می‌کند.
۳. کاربر دسترسی‌ها را بررسی و در صورت امکان محدوده را به Account موردنظر محدود می‌کند.
۴. تاریخ انقضا را روی یک روز می‌گذارد و توکن را می‌سازد.
۵. توکن را در سایت می‌چسباند.
۶. Account ID اختیاری است؛ برای تشخیص خودکار حساب، توکن باید هر دو مجوز User → Memberships → Read و User → User Details → Read را داشته باشد. اگر چند حساب باشد، کاربر یکی را انتخاب می‌کند. در صورت نداشتن این مجوز، می‌توان Account ID را دستی وارد کرد.
۷. توکن ربات بله و رمز مدیر را وارد می‌کند و «شروع نصب خودکار» را می‌زند.
۸. نصب‌کننده KV، Worker، Secretها، Cron و Webhook را می‌سازد و در پایان نشانی Worker را تحویل می‌دهد.

## ۵. مجوزها و انقضای توکن

توکن باید این Permissionها را داشته باشد:

- Workers Scripts — Edit
- Workers KV Storage — Edit
- Account Settings — Read
- User → Memberships — Read (برای تشخیص خودکار Account ID)
- User → User Details — Read (برای احراز دسترسی در مسیر تشخیص حساب)

لینک سایت فقط فرم ساخت توکن را از پیش پر می‌کند؛ ساخت توکن همچنان در داشبورد Cloudflare و با تأیید کاربر انجام می‌شود. تاریخ انقضا را روی یک روز تنظیم کن. پس از نصب موفق، توکن را از **My Profile → API Tokens** لغو کن.

## ۶. رفتار نصب‌کننده

نصاب نسخه ثابت و کنترل‌شده `worker.js` را از Commit مشخص دریافت می‌کند و Git blob SHA-1 آن را قبل از استفاده بررسی می‌کند. Worker ربات با Binding `YOUTUBE_BALE_DB` و Secretهای `BALE_TOKEN` و `ADMIN_PASS` منتشر می‌شود. Cron پنج‌دقیقه‌ای تنظیم و Webhook بله ثبت و بررسی می‌شود.

اگر Account ID وارد نشود، نصاب ابتدا عضویت‌های کاربر را با API رسمی Cloudflare می‌خواند و حساب‌های مجاز را تشخیص می‌دهد؛ اگر چند حساب پیدا شود، فهرست آن‌ها در همان صفحه نمایش داده می‌شود. نصب‌کننده منابع قبلی را بازنویسی نمی‌کند؛ نام Worker و KV برای هر نصب تصادفی است.

## ۷. نکته امنیتی

API Token در حافظه مرورگر قرار می‌گیرد و در درخواست HTTPS از طریق هدر Authorization به Worker پردازشگر فرستاده می‌شود. پردازشگر آن را ذخیره یا لاگ نمی‌کند و به Worker نهایی هم منتقل نمی‌کند. با این حال مالک Worker پردازشگر از نظر فنی به کد سرویس دسترسی دارد؛ فقط از آدرسی استفاده کن که خودت Deploy کرده‌ای یا به گرداننده آن اعتماد داری.
