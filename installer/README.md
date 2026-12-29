# نصب‌کننده خودکار Yotube_Send_Bot

این پوشه یک پروژه مستقل Cloudflare Pages است. رابط فارسی در `public/` قرار دارد و API نصب از طریق Pages Functions در `functions/` اجرا می‌شود.

## استقرار روی Cloudflare Pages

۱. در Cloudflare وارد Workers & Pages شوید و یک Pages project جدید بسازید.
۲. مخزن `ahb1390/Yotube_Send_Bot` را به Git متصل کنید.
۳. شاخه انتشار را `main` انتخاب کنید.
۴. تنظیمات Build:

| گزینه | مقدار |
|---|---|
| Root directory | `installer` |
| Build command | `exit 0` |
| Build output directory | `public` |
| Framework preset | None |

پوشه `functions` باید در ریشه پروژه Pages باشد؛ آن را داخل `public` قرار ندهید. Cloudflare فایل‌های `public` را به‌عنوان فایل ایستا و مسیرهای `functions` را به‌عنوان Pages Functions منتشر می‌کند. برای پروژه‌های بدون Build که Pages Functions دارند، طبق راهنمای Cloudflare دستور `exit 0` را به‌عنوان Build command وارد کنید.

پس از Deploy، نشانی Pages را باز کنید. نیازی به Environment Variable، دیتابیس، Node.js یا سرویس خارجی دیگر برای خود نصب‌کننده نیست.

## مجوز توکن Cloudflare

کاربر نهایی باید در Account موردنظرش یک Custom API Token بسازد و فقط این Permissionها را روی همان Account فعال کند:

- Workers Scripts Write
- Workers KV Storage Write

توکن را برای حدود یک روز تنظیم کند. نصب‌کننده توکن را ایجاد نمی‌کند؛ برای ساخت توکن از طریق API به مجوز جداگانه مدیریت API Token نیاز است و این مجوز برای نصب لازم نیست.

## فرایند نصب

۱. اعتبار Cloudflare API Token و Bot Token بله بررسی می‌شود.
۲. اگر Account هنوز workers.dev نداشته باشد، نصب‌کننده تلاش می‌کند یک زیردامنه بسازد.
۳. یک KV Namespace تازه ساخته می‌شود.
۴. نسخه `worker.js` از Commit ثابت دریافت و Git blob SHA-1 آن کنترل می‌شود.
۵. Worker اختصاصی با Binding به نام `YOUTUBE_BALE_DB` و Secretهای `BALE_TOKEN` و `ADMIN_PASS` منتشر می‌شود.
۶. Cron Trigger با برنامه `*/5 * * * *` ثبت می‌شود.
۷. مسیر عمومی Worker آزمایش می‌شود.
۸. Webhook بله تنظیم و با `getWebhookInfo` تأیید می‌شود.

نام Worker و KV تصادفی است تا برخورد نام یا بازنویسی Worker دیگری رخ ندهد. اگر نصب قبل از تلاش برای تغییر Webhook شکست بخورد، نصب‌کننده برای پاک‌کردن Worker و KV ساخته‌شده تلاش می‌کند؛ پاک‌سازی در صورت خطای API تضمین‌شده نیست.

## امنیت و حریم خصوصی

- توکن Cloudflare، توکن بله و رمز مدیر در URL، localStorage، cookie، KV یا فایل ثبت نمی‌شوند.
- مقادیر محرمانه فقط در بدنه درخواست HTTPS به Pages Function فرستاده می‌شوند و هنگام همان درخواست پردازش می‌شوند.
- توکن‌ها در پاسخ‌های API یا پیام خطا بازگردانده نمی‌شوند.
- API فقط درخواست POST از Origin همان Pages project را می‌پذیرد.
- صفحه از کتابخانه، فونت، تحلیل‌گر و اسکریپت شخص ثالث استفاده نمی‌کند.
- مدیر هاست Pages از نظر فنی می‌تواند کد Function را تغییر دهد یا داده‌های درخواست را هنگام پردازش مشاهده کند. کاربران فقط باید از نسخه‌ای استفاده کنند که خودشان یا فرد مورداعتمادشان Deploy کرده است.
- نصب‌کننده Webhook فعال قبلی را بدون اجازه جایگزین نمی‌کند.
- توکن اولیه Cloudflare به Worker متصل نمی‌شود؛ فقط Secretهای موردنیاز خود ربات در Worker ثبت می‌شوند. انقضای توکن اولیه باعث توقف Worker نمی‌شود.

## نسخه Worker

- Commit: `15657b68b53ca46dee875da952ac132dfe5936d4`
- Git blob SHA-1 فایل worker.js: `7c291c39ddc3a3f7c168f0e0e0d4226f09571bcd`
- نسخه ربات: `4.0.0`

برای ارتقای نسخه، Commit ثابت و Git blob SHA در `functions/_lib.js` باید آگاهانه به‌روزرسانی شوند.

## تست محلی

از ریشه پوشه `installer`:

~~~sh
npx wrangler pages dev public
~~~

در حالت توسعه نیز درخواست‌ها باید از همان Origin صفحه انجام شوند. توکن واقعی حساب را در ابزارهای توسعه یا محیطی که کنترلش را ندارید وارد نکنید.
