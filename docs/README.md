# راهنمای انتشار و نگهداری نصاب خودکار

این سند برای نگه‌دارنده مخزن نوشته شده است؛ یعنی کسی که می‌خواهد صفحه نصب را منتشر کند یا Worker پردازشگر آن را به‌روزرسانی کند.

## معماری نصاب

نصاب خودکار از دو بخش تشکیل شده است:

| بخش | مسیر | وظیفه |
|---|---|---|
| رابط وب | `docs/` | دریافت اطلاعات از کاربر و نمایش نتیجه |
| Worker پردازشگر | `installer-proxy/worker.js` | ارتباط امن با APIهای Cloudflare و بله و ایجاد منابع نصب |

رابط وب روی GitHub Pages منتشر می‌شود. Worker پردازشگر یک‌بار در حساب Cloudflare نگه‌دارنده پروژه Deploy می‌شود و درخواست‌های نصب را پردازش می‌کند. سپس برای هر کاربر، Worker اصلی ربات و KV اختصاصی در حساب Cloudflare همان کاربر ساخته می‌شود.

این ساختار به Cloudflare Pages، OAuth، اتصال حساب GitHub کاربر به Cloudflare، Durable Objects، پایگاه داده یا سیستم پیگیری Job نیاز ندارد.

## پیش‌نیازها

- دسترسی نگهداری به مخزن GitHub
- حساب Cloudflare برای انتشار Worker پردازشگر
- Node.js و دسترسی به اجرای `npx`
- Wrangler برای Deploy کردن Worker

## ۱. انتشار Worker پردازشگر

از ریشه مخزن اجرا کنید:

```bash
npx wrangler login
npx wrangler deploy --config installer-proxy/wrangler.toml
```

پس از انتشار، Wrangler نشانی‌ای شبیه نمونه زیر نمایش می‌دهد:

```text
https://ytsb-installer-proxy.YOUR-SUBDOMAIN.workers.dev
```

این Worker باید در حسابی منتشر شود که نگه‌دارنده پروژه آن را کنترل می‌کند. نام Worker در فایل `installer-proxy/wrangler.toml` تعریف شده است.

## ۲. اتصال صفحه GitHub Pages به پردازشگر

فایل `docs/config.js` را باز کنید و مقدار `YTSB_INSTALLER_API` را با نشانی واقعی Worker پردازشگر جایگزین کنید:

```js
window.YTSB_INSTALLER_API = "https://ytsb-installer-proxy.YOUR-SUBDOMAIN.workers.dev";
```

تغییر را در شاخه `main` ثبت کنید. صفحه وب هنگام بارگذاری، مسیر `/health` را بررسی می‌کند و فقط در صورت دسترس‌بودن پردازشگر، دکمه نصب را فعال می‌کند.

## ۳. تنظیم GitHub Pages

در مخزن به مسیر **Settings → Pages → Build and deployment** بروید و این تنظیمات را اعمال کنید:

| گزینه | مقدار |
|---|---|
| Source | Deploy from a branch |
| Branch | `main` |
| Folder | `/docs` |

پس از ذخیره و پایان انتشار، صفحه در این نشانی در دسترس است:

[https://ahb1390.github.io/Yotube_Send_Bot/](https://ahb1390.github.io/Yotube_Send_Bot/)

در حال حاضر دامنه سفارشی لازم نیست. HTTPS دامنه پیش‌فرض GitHub Pages باید فعال بماند.

## ۴. مجوزهای API Token کاربران

دکمه «ساخت توکن آماده» فرم ساخت API Token در Cloudflare را با پنج Permission زیر باز می‌کند:

| محدوده | مجوز | دلیل |
|---|---|---|
| Account | Workers Scripts — Edit | ساخت و انتشار Worker ربات |
| Account | Workers KV Storage — Edit | ایجاد KV Namespace |
| Account | Account Settings — Read | خواندن تنظیمات حساب |
| User | Memberships — Read | تشخیص حساب‌های در دسترس کاربر |
| User | User Details — Read | خواندن اطلاعات کاربری لازم برای مسیر تشخیص حساب |

کاربر باید تاریخ انقضا را خودش در فرم Cloudflare روی یک روز قرار دهد. صفحه نصب فقط فرم را آماده می‌کند و ساخت توکن همچنان با تأیید خود کاربر انجام می‌شود.

اگر کاربر نخواهد مجوزهای User را بدهد، می‌تواند Account ID را به‌صورت دستی وارد کند. برای تشخیص خودکار حساب، هر دو مجوز User لازم‌اند.

## ۵. روند نصب از دید کاربر

۱. کاربر API Token موقت Cloudflare را می‌سازد و کپی می‌کند.
۲. توکن، Account ID اختیاری، توکن بله و رمز مدیر را در صفحه نصب وارد می‌کند.
۳. پردازشگر توکن Cloudflare و بازوی بله را بررسی می‌کند.
۴. حساب هدف را تشخیص می‌دهد یا Account ID دستی را می‌خواند.
۵. یک KV Namespace اختصاصی می‌سازد.
۶. نسخه ثابت و کنترل‌شده `worker.js` را از Commit مشخص‌شده دریافت و Git blob SHA-1 آن را بررسی می‌کند.
۷. Worker ربات را با Binding و Secretهای موردنیاز منتشر می‌کند.
۸. Cron پنج‌دقیقه‌ای را ثبت می‌کند.
۹. پاسخ آزمایشی Worker را بررسی می‌کند.
۱۰. Webhook بله را تنظیم و دوباره بررسی می‌کند.
۱۱. URL و اطلاعات نصب را به کاربر برمی‌گرداند.

اگر بازوی بله از قبل Webhook داشته باشد، نصب موفق نشانی قبلی را جایگزین می‌کند.

## ۶. خطاها و رفتار پاک‌سازی

- اگر خطایی پیش از ایجاد منابع رخ دهد، منبعی ساخته نشده است.
- اگر نصب پیش از ثبت Webhook و به‌جز خطای تست سلامت شکست بخورد، پردازشگر برای پاک‌کردن منابع ایجادشده در همان تلاش اقدام می‌کند.
- تست سلامت نشانی `workers.dev` تا ۳۰ ثانیه و در چند نوبت انجام می‌شود تا انتشار Route فرصت تکمیل داشته باشد.
- اگر فقط تست سلامت شکست بخورد، Worker و KV عمداً نگه داشته می‌شوند و URL و جزئیات آخرین پاسخ به کاربر نمایش داده می‌شود. در این وضعیت Webhook بله هنوز تنظیم نشده است؛ کاربر باید ابتدا وضعیت Worker را بررسی کند.
- پس از شروع درخواست `setWebhook` منابع نگه داشته می‌شوند تا از اشاره Webhook به Worker حذف‌شده جلوگیری شود.

خطاهای Cloudflare همراه با مرحله، Endpoint، وضعیت HTTP، کد و پیام API به رابط وب منتقل می‌شوند. Token یا Secretها نباید در پیام خطا یا لاگ ثبت شوند.

## ۷. تنظیم Origin مجاز

در فایل `installer-proxy/wrangler.toml` مقدار زیر تعریف شده است:

```toml
[vars]
ALLOWED_ORIGINS = "https://ahb1390.github.io"
```

اگر صفحه نصب به دامنه دیگری منتقل شد، Origin دقیق آن را به این مقدار اضافه کنید و Worker پردازشگر را دوباره Deploy کنید. آدرس صفحه باید با Origin تنظیم‌شده تطبیق داشته باشد؛ مسیر `/Yotube_Send_Bot/` بخشی از Origin نیست.

## ۸. امنیت و حریم خصوصی

- API Token کاربر از طریق HTTPS و در هدر `Authorization: Bearer` ارسال می‌شود.
- پردازشگر Token را در KV، فایل یا لاگ ذخیره نمی‌کند و آن را به Worker نهایی منتقل نمی‌کند.
- Token فقط برای درخواست‌های همان نصب استفاده می‌شود.
- فقط `BALE_TOKEN` و `ADMIN_PASS` به‌صورت Secret در Worker نهایی قرار می‌گیرند.
- محدودیت تلاش بر اساس IP به‌صورت best-effort اعمال می‌شود.
- CORS فقط Originهای تعریف‌شده در `ALLOWED_ORIGINS` را می‌پذیرد.
- دسترسی به کد Worker پردازشگر در اختیار مالک حساب Cloudflare منتشرکننده آن است؛ بنابراین فقط از پردازشگری استفاده کنید که خودتان منتشر کرده‌اید یا به گرداننده آن اعتماد دارید.
- کاربران باید پس از نصب موفق، API Token موقت را از Cloudflare لغو کنند.

## ۹. به‌روزرسانی نصاب

برای تغییر رابط وب، فایل‌های داخل `docs/` را ویرایش و به شاخه `main` ارسال کنید. GitHub Pages پس از ثبت تغییرات دوباره منتشر می‌شود.

برای به‌روزرسانی Worker پردازشگر، پس از دریافت تغییرات از شاخه اصلی این دستور را اجرا کنید:

```bash
npx wrangler deploy --config installer-proxy/wrangler.toml
```

کد اصلی ربات در `worker.js` جدا از Worker پردازشگر است. تغییر نصاب نباید بدون دلیل کد اصلی ربات یا نسخه ثابت و کنترل‌شده‌ای را که نصاب Deploy می‌کند، تغییر دهد.

## پیوندهای مرتبط

- [صفحه عمومی نصب](https://ahb1390.github.io/Yotube_Send_Bot/)
- [مخزن GitHub](https://github.com/ahb1390/Yotube_Send_Bot)
- [راهنمای اصلی نصب و استفاده](../INSTALL.md)
- [مستندات Cloudflare API Tokens](https://developers.cloudflare.com/fundamentals/api/get-started/create-token/)
- [مستندات Cloudflare Workers](https://developers.cloudflare.com/workers/)
- [مستندات GitHub Pages](https://docs.github.com/pages)
