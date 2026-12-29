# نصب‌کننده خودکار Yotube_Send_Bot

این پوشه یک پروژه Cloudflare Pages با رابط فارسی، ورود OAuth و پردازش نصب پایدار است.

## معماری

- **Pages**: صفحه وب، ورود OAuth و APIهای رابط کاربر.
- **Installer Jobs Worker**: پردازشگر داخلی نصب با Durable Object.
- **Durable Object**: ذخیره مرحله‌ای وضعیت و گزارش، امکان ادامه مشاهده پس از Refresh و جلوگیری از اجرای دوباره مبهم.
- **نصب نهایی**: ساخت Worker مستقل، KV، Secretها، Cron و Webhook بله.

نصب‌کننده از UI نمونه NovaInstall الهام گرفته، اما کد و ظاهر آن مستقل است. روش ورود Cloudflare در این پروژه OAuth است؛ کاربر API Token یا Account ID را به‌صورت دستی وارد نمی‌کند.

## استقرار بدون اتصال GitHub به Cloudflare

این پروژه از Direct Upload استفاده می‌کند. Cloudflare نیازی به اتصال مخزن GitHub ندارد؛ فایل‌ها را از نسخه محلی Deploy کن.

### پیش‌نیاز

Node.js / npm و Wrangler لازم است. از ریشه مخزن:

~~~sh
npx wrangler login
~~~

### ۱. کلید رمزگذاری Job بساز

~~~sh
openssl rand -hex 32
~~~

کلید را در ترمینال نگه دار؛ آن را در مخزن یا فایل کد ننویس.

### ۲. Worker پردازشگر را Deploy کن

از ریشه مخزن:

~~~sh
npx wrangler secret put JOB_ENCRYPTION_KEY --config installer-jobs/wrangler.toml
npx wrangler deploy --config installer-jobs/wrangler.toml
~~~

دستور اول مقدار تصادفی ساخته‌شده را به‌عنوان Secret از تو می‌گیرد. Worker پردازشگر Durable Object را ایجاد می‌کند. بعد از Deploy، این URL باید پاسخ سلامت بدهد:

~~~text
https://ytsb-installer-jobs.<YOUR-SUBDOMAIN>.workers.dev/health
~~~

اگر نام Worker پردازشگر را تغییر دادی، مقدار `script_name` در فایل `installer/wrangler.toml` را هم عوض کن.

### ۳. OAuth Client بساز

در حساب Cloudflare برو به:

**Manage Account → OAuth clients → Create client**

مقادیر زیر را وارد کن:

| گزینه | مقدار |
|---|---|
| Client name | Yotube Send Bot Installer |
| Client URL | نشانی HTTPS نصب‌کننده |
| Logo | `https://YOUR-DOMAIN/logo.svg` |
| Response type | Code |
| Grant type | Authorization Code |
| Token endpoint authentication | Client Secret Basic |
| Redirect URI | `https://YOUR-PAGES-DOMAIN/api/auth/callback` |
| Scope | `account.read` |
| Scope | `workers-platform.write` |

OAuth Client به‌صورت پیش‌فرض Private است و فقط کاربران عضو حساب سازنده آن می‌توانند مجوز بدهند. برای استفاده عمومی توسط کاربران دیگر Cloudflare، باید آن را Public کنی؛ این کار به تأیید مالکیت دامنه Client URL نیاز دارد و برگشت‌پذیر نیست. پیش از عمومی‌کردن، دامنه و اطلاعات Publisher را با دقت بررسی کن.

راهنمای رسمی:
- [Create your OAuth client](https://developers.cloudflare.com/fundamentals/oauth/create-an-oauth-client/)
- [Integrate your OAuth client](https://developers.cloudflare.com/fundamentals/oauth/integrate-with-cloudflare/)

### ۴. Pages Secrets را تنظیم کن

در **Workers & Pages → Pages project → Settings → Variables and Secrets → Production** چهار Secret زیر را بساز:

| نام | مقدار |
|---|---|
| `CF_OAUTH_CLIENT_ID` | Client ID |
| `CF_OAUTH_CLIENT_SECRET` | Client Secret |
| `CF_OAUTH_REDIRECT_URI` | نشانی دقیق callback |
| `SESSION_SECRET` | مقدار تصادفی ۳۲ نویسه یا بیشتر |

برای SESSION_SECRET:

~~~sh
openssl rand -hex 32
~~~

### ۵. Pages را با Direct Upload منتشر کن

از ریشه مخزن:

~~~sh
cd installer
npx wrangler pages project create
~~~

نام پروژه را مثلاً `youtube-send-bot-installer` قرار بده. سپس:

~~~sh
npx wrangler pages deploy public --project-name=youtube-send-bot-installer
~~~

فایل `installer/wrangler.toml` اتصال Durable Object خارجی را به Pages اعلام می‌کند. Wrangler باید همان فایل config را هنگام Deploy بخواند.

اگر پروژه قبلاً ساخته شده است، فقط Deploy را تکرار کن:

~~~sh
cd installer
npx wrangler pages deploy public --project-name=youtube-send-bot-installer
~~~

### ۶. Binding پردازشگر را در Pages بررسی کن

در تنظیمات Pages به **Settings → Bindings** برو و مطمئن شو این Binding وجود دارد:

| Variable name | Durable Object class | Script |
|---|---|---|
| `INSTALL_JOBS` | `InstallJob` | `ytsb-installer-jobs` |

اگر Binding از Wrangler config اعمال نشد، آن را در داشبورد دستی اضافه کن و Pages را دوباره Deploy کن.

### ۷. بررسی نهایی

نشانی Pages را باز کن. در بالای صفحه باید وضعیت زیر نمایش داده شود:

- سرویس نصب آماده است
- OAuth متصل است
- پردازش پایدار متصل است

سپس با Cloudflare وارد شو، حساب را انتخاب کن، توکن بله و رمز مدیر را وارد کن و ابتدا «بررسی اتصال‌ها» را بزن.

## چرا Job پایدار است؟

در زمان شروع نصب، Pages یک شناسه تصادفی برای Job می‌سازد و اطلاعات لازم را به Durable Object می‌فرستد. پردازشگر داده‌های محرمانه را با `JOB_ENCRYPTION_KEY` رمزگذاری می‌کند و مرحله‌های نصب را ثبت می‌کند. مرورگر گزارش را هر چند ثانیه می‌خواند؛ اگر صفحه Refresh شود، با همان Job ID می‌تواند گزارش را از سرور ادامه دهد.

- اطلاعات حساس به‌صورت متن ساده در لاگ قرار نمی‌گیرند.
- Payload رمزگذاری‌شده فقط در طول نصب نگهداری می‌شود و پس از پایان موفق یا ناموفق حذف می‌شود.
- گزارش Job و نتیجه غیرمحرمانه برای حداکثر ۲۴ ساعت باقی می‌ماند و سپس پاک می‌شود.
- اگر اجرای Worker در نقطه‌ای مبهم قطع شود، پردازشگر آن را از ابتدا تکرار نمی‌کند؛ نصب به‌عنوان interrupted گزارش می‌شود تا Worker یا Webhook تکراری ساخته نشود.
- دکمه «تلاش دوباره» فقط برای خطاهایی نمایش داده می‌شود که پاک‌سازی قبل از تغییر Webhook انجام شده و تکرار امن‌تر است.
- مدیر سرویس Pages و پردازشگر از نظر فنی به کد سرور دسترسی دارند. فقط از نصب‌کننده‌ای استفاده کنید که آن را Deploy کرده‌اید یا به گرداننده‌اش اعتماد دارید.

## امنیت OAuth

- ورود با Authorization Code و PKCE S256 انجام می‌شود.
- state بررسی می‌شود؛ Cookieها Secure، HttpOnly و SameSite=Lax هستند.
- نشست در Cookie با AES-GCM رمزگذاری می‌شود.
- Account ID از حساب‌های مجاز نشست انتخاب می‌شود و قبل از نصب دوباره در سمت سرور بررسی می‌شود.
- OAuth access token به Worker نهایی ربات منتقل نمی‌شود؛ فقط در پردازشگر نصب و برای درخواست‌های API به‌کار می‌رود.
- خروج محلی نشست را پاک و در صورت امکان Access Token را Revoke می‌کند. مجوز برنامه را نیز می‌توان از Connected Applications در Cloudflare لغو کرد.

## نسخه Worker ربات

- Commit ثابت: `15657b68b53ca46dee875da952ac132dfe5936d4`
- Git blob SHA-1 فایل worker.js: `7c291c39ddc3a3f7c168f0e0e0d4226f09571bcd`
- نسخه ربات: `4.0.0`

برای ارتقای نسخه نصب‌شونده، Commit و Git blob SHA در `installer/functions/_lib.js` باید آگاهانه به‌روزرسانی شوند.
