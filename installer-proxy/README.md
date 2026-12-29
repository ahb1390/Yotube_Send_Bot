# راهنمای Worker پردازشگر نصاب

این پوشه شامل Worker واسطی است که درخواست‌های نصب خودکار Yotube Send Bot را پردازش می‌کند.

رابط وب نصب در پوشه `docs/` و روی GitHub Pages میزبانی می‌شود. این Worker با APIهای Cloudflare و بله ارتباط برقرار می‌کند و منابع لازم را در حساب Cloudflare کاربری که در حال نصب است می‌سازد.

## جایگاه در معماری پروژه

| جزء | محل اجرا | مسئولیت |
|---|---|---|
| صفحه نصب | GitHub Pages | دریافت اطلاعات و نمایش نتیجه |
| Worker پردازشگر | حساب Cloudflare نگه‌دارنده نصاب | اجرای عملیات نصب |
| Worker اصلی ربات | حساب Cloudflare کاربر | اجرای ربات بله |
| KV Namespace | حساب Cloudflare کاربر | نگهداری اطلاعات ربات |

Worker پردازشگر را با Worker اصلی ربات اشتباه نگیرید. این دو کاربرد و محل اجرای متفاوت دارند.

## انتشار Worker پردازشگر

پیش‌نیازها:

- Node.js
- حساب Cloudflare
- Wrangler

از ریشه مخزن اجرا کنید:

```bash
npx wrangler login
npx wrangler deploy --config installer-proxy/wrangler.toml
```

پس از انتشار، نشانی‌ای شبیه نمونه زیر دریافت می‌کنید:

```text
https://ytsb-installer-proxy.YOUR-SUBDOMAIN.workers.dev
```

نشانی واقعی را در فایل `docs/config.js` قرار دهید:

```js
window.YTSB_INSTALLER_API = "https://ytsb-installer-proxy.YOUR-SUBDOMAIN.workers.dev";
```

پس از ثبت تغییر، GitHub Pages به‌روزرسانی می‌شود.

## متغیرهای تنظیمات

در فایل `wrangler.toml` متغیر زیر تعریف شده است:

```toml
[vars]
ALLOWED_ORIGINS = "https://ahb1390.github.io"
```

فقط درخواست‌هایی از Originهای موجود در این فهرست مجازند. اگر دامنه صفحه نصب عوض شد، مقدار را به‌روزرسانی و Worker را دوباره Deploy کنید.

## مجوزهای API Token

دکمه ساخت توکن در صفحه نصب، فرم Cloudflare را با این پنج Permission آماده می‌کند:

| محدوده | مجوز | کاربرد |
|---|---|---|
| Account | Workers Scripts — Edit | انتشار Worker و تنظیمات آن |
| Account | Workers KV Storage — Edit | ایجاد و حذف KV Namespace |
| Account | Account Settings — Read | خواندن تنظیمات حساب |
| User | Memberships — Read | خواندن عضویت‌های کاربر و تشخیص حساب |
| User | User Details — Read | دسترسی به اطلاعات کاربری لازم برای تشخیص حساب |

برای تشخیص خودکار حساب، هر دو مجوز بخش User لازم‌اند. در صورت ندادن این مجوزها، کاربر می‌تواند Account ID را در فرم به‌صورت دستی وارد کند.

تاریخ انقضای API Token در فرم Cloudflare توسط کاربر تعیین می‌شود؛ راهنمای نصب پیشنهاد می‌کند انقضا روی یک روز قرار بگیرد و توکن پس از نصب موفق لغو شود.

## مسیرهای سرویس

### `GET /health`

بررسی ساده برای اطمینان از در دسترس بودن Worker پردازشگر.

پاسخ موفق:

```json
{
  "ok": true,
  "service": "ytsb-installer-proxy",
  "version": "1.0.0"
}
```

### `POST /install`

عملیات نصب را اجرا می‌کند.

توکن Cloudflare در هدر زیر ارسال می‌شود:

```http
Authorization: Bearer <CLOUDFLARE_API_TOKEN>
```

بدنه درخواست شامل این فیلدها است:

| فیلد | توضیح |
|---|---|
| `accountId` | شناسه حساب Cloudflare؛ اختیاری |
| `baleToken` | توکن بازوی بله |
| `adminPass` | رمز مدیر اصلی |

درخواست از Origin صفحه GitHub Pages و با HTTPS ارسال می‌شود.

## مراحل اجرای نصب

پردازشگر به‌ترتیب این کارها را انجام می‌دهد:

1. اعتبار و فعال‌بودن API Token را بررسی می‌کند.
2. اگر Account ID دستی وارد شده باشد، همان حساب را بررسی می‌کند؛ در غیر این صورت عضویت‌های کاربر را برای تشخیص حساب می‌خواند.
3. توکن بازوی بله را با `getMe` بررسی می‌کند.
4. Webhook فعلی بازو را می‌خواند تا در پایان بتواند جایگزینی آن را گزارش کند.
5. نسخه ثابت `worker.js` را از Commit مشخص‌شده دریافت و Git blob SHA-1 آن را بررسی می‌کند.
6. زیردامنه `workers.dev` حساب را بررسی می‌کند.
7. یک KV Namespace جدید با نام تصادفی می‌سازد.
8. Worker اصلی ربات را با Binding به KV و Secretهای `BALE_TOKEN` و `ADMIN_PASS` منتشر می‌کند.
9. نشانی `workers.dev` را برای Worker فعال می‌کند.
10. Cron پنج‌دقیقه‌ای را ثبت می‌کند.
11. تا ۳۰ ثانیه برای پاسخ آزمایشی Worker صبر می‌کند.
12. Webhook بله را تنظیم و با `getWebhookInfo` تأیید می‌کند.

هر نصب نام تصادفی Worker و KV خودش را دارد و منابع نصب قبلی را بازنویسی نمی‌کند.

## رفتار خطا و پاک‌سازی

- اگر نصب پیش از ساخت منابع متوقف شود، چیزی برای پاک‌سازی وجود ندارد.
- در خطاهای معمول پیش از ثبت Webhook، پردازشگر برای حذف Worker و KV ایجادشده در همان تلاش اقدام می‌کند.
- اگر تست سلامت Worker پس از ۳۰ ثانیه موفق نشود، Worker و KV نگه داشته می‌شوند تا کاربر بتواند آن‌ها را در داشبورد Cloudflare بررسی کند. در این حالت Webhook بله هنوز تنظیم نشده است.
- پس از شروع درخواست `setWebhook` منابع حفظ می‌شوند تا Webhook به Worker حذف‌شده اشاره نکند.
- خطاهای Cloudflare همراه با نام مرحله، Endpoint، HTTP Status، کد و پیام API به رابط وب برگردانده می‌شوند.
- در صورت نیاز به انتخاب حساب، فهرست حساب‌های قابل دسترس به صفحه نصب بازگردانده می‌شود.

## رفتار امنیتی

- Origin درخواست با مقدار `ALLOWED_ORIGINS` تطبیق داده می‌شود.
- محدودیت تلاش بر اساس IP به‌صورت best-effort اعمال می‌شود.
- API Token کاربر در KV یا فایل ذخیره نمی‌شود و در لاگ‌ها نوشته نمی‌شود.
- Token فقط برای درخواست‌های همان نصب استفاده می‌شود و به Worker نهایی منتقل نمی‌شود.
- در Worker نهایی فقط `BALE_TOKEN` و `ADMIN_PASS` به‌صورت Secret تنظیم می‌شوند.
- بدنه پاسخ‌ها Cache نمی‌شود و هدرهای محافظتی برای پاسخ JSON تنظیم شده‌اند.
- مالک حسابی که این Worker پردازشگر را اجرا می‌کند به کد آن دسترسی دارد؛ برای استفاده عمومی، فقط نسخه‌ای را منتشر کنید که خودتان نگهداری و بررسی می‌کنید.

## به‌روزرسانی

پس از دریافت تغییرات مخزن، از ریشه پروژه اجرا کنید:

```bash
npx wrangler deploy --config installer-proxy/wrangler.toml
```

اگر Origin مجاز یا نشانی پردازشگر تغییر کرده است، به‌ترتیب `wrangler.toml` و `docs/config.js` را نیز به‌روزرسانی کنید.

## پیوندهای مرتبط

- [صفحه نصب](https://ahb1390.github.io/Yotube_Send_Bot/)
- [راهنمای اصلی نصب](../INSTALL.md)
- [راهنمای انتشار GitHub Pages](../docs/README.md)
- [مخزن پروژه](https://github.com/ahb1390/Yotube_Send_Bot)
- [Cloudflare API Tokens](https://developers.cloudflare.com/fundamentals/api/get-started/create-token/)
- [Cloudflare Workers API](https://developers.cloudflare.com/api/resources/workers/)
