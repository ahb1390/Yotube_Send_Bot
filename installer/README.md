# نصب‌کننده خودکار Yotube_Send_Bot

این پوشه یک پروژه مستقل Cloudflare Pages است. رابط فارسی در `public/` قرار دارد و API نصب و ورود OAuth از طریق Pages Functions در `functions/` اجرا می‌شود.

## استقرار Pages بدون اتصال GitHub

این پروژه از Direct Upload استفاده می‌کند و لازم نیست Cloudflare به مخزن GitHub متصل شود.

۱. پروژه Pages را از داشبورد Cloudflare ایجاد کن.
۲. از مخزن عمومی، ZIP را دریافت و Extract کن.
۳. وارد پوشه `installer` شو.
۴. Wrangler را به حساب Cloudflare خودت متصل کن:

~~~sh
npx wrangler login
~~~

۵. پروژه را فقط یک بار بساز:

~~~sh
npx wrangler pages project create
~~~

نام پروژه را مثلاً `yout​ube-send-bot-installer` قرار بده و Production branch را `main` انتخاب کن.

۶. از ریشه پوشه `installer`، سایت را منتشر کن:

~~~sh
npx wrangler pages deploy public --project-name=youtube-send-bot-installer
~~~

مهم است فرمان Deploy را از پوشه `installer` اجرا کنی، چون پوشه `functions` باید کنار `public` باشد تا Pages Functions هم منتشر شود. Drag & Drop داشبورد برای کامپایل پوشه Functions مناسب نیست.

## ثبت Cloudflare OAuth Client

نصاب دیگر API Token از کاربر نمی‌خواهد. ورود با OAuth انجام می‌شود.

۱. در Cloudflare Dashboard وارد حسابی شو که مالک نصب‌کننده است.
۲. به **Manage Account → OAuth clients** برو و **Create client** را انتخاب کن.
۳. این تنظیمات را وارد کن:

| فیلد | مقدار |
|---|---|
| Client name | Yotube Send Bot Installer |
| Logo | نشانی لوگوی عمومی نصب‌کننده: `https://YOUR-DOMAIN/logo.svg` (فایل `public/logo.svg` در این پروژه) |
| Client URL | نشانی HTTPS دامنه نصب‌کننده |
| Response type | Code |
| Grant type | Authorization Code |
| Token endpoint authentication | Client Secret Basic |
| Redirect URI | `https://YOUR-PAGES-DOMAIN/api/auth/callback` |
| Scopes | `account.read`, `workers-platform.write` |

هنگام ساخت Client، Client ID و Client Secret را ذخیره کن. Client Secret فقط همان موقع نمایش داده می‌شود.

۴. برای تست اولیه می‌توانی Visibility را Private نگه داری؛ در این حالت فقط اعضای حسابی که OAuth Client را ساخته‌اند می‌توانند وارد شوند.
۵. برای استفاده عمومی توسط کاربران دیگر Cloudflare، باید Client را Public کنی. پیش از Public شدن، Cloudflare تأیید مالکیت دامنه Client URL را می‌خواهد. برای این کار از دامنه‌ای استفاده کن که مالک آن هستی و DNS آن را کنترل می‌کنی؛ دامنه پیش‌فرض `pages.dev` به‌تنهایی دامنه اختصاصی تو محسوب نمی‌شود. پس از تأیید دامنه، Cloudflare اجازه Public کردن Client را می‌دهد. تغییر Visibility به Public دائمی است.

برای اطلاعات دقیق‌تر:
- [Create your OAuth client](https://developers.cloudflare.com/fundamentals/oauth/create-an-oauth-client/)
- [Integrate your OAuth client](https://developers.cloudflare.com/fundamentals/oauth/integrate-with-cloudflare/)

## تنظیم Secrets در Pages

در Cloudflare Dashboard به **Workers & Pages → پروژه نصب‌کننده → Settings → Variables and Secrets → Production** برو و این مقادیر را اضافه کن:

| نام | مقدار |
|---|---|
| `CF_OAUTH_CLIENT_ID` | Client ID از Cloudflare OAuth |
| `CF_OAUTH_CLIENT_SECRET` | Client Secret از Cloudflare OAuth |
| `CF_OAUTH_REDIRECT_URI` | نشانی دقیق callback ثبت‌شده در OAuth Client |
| `SESSION_SECRET` | یک مقدار تصادفی حداقل ۳۲ نویسه‌ای که خودت تولید می‌کنی |

برای تولید SESSION_SECRET می‌توانی در Linux از دستور زیر استفاده کنی:

~~~sh
openssl rand -hex 32
~~~

هر چهار مقدار را به‌صورت Secret ثبت کن؛ در کد یا فایل مخزن قرار نده. پس از ذخیره Secretها یک بار پروژه Pages را دوباره Deploy کن تا تنظیمات اعمال شود.

## دسترسی‌هایی که کاربر در صفحه Cloudflare تأیید می‌کند

نصاب فقط این OAuth scopeها را درخواست می‌کند:

- `account.read`: برای خواندن حساب‌های Cloudflare و انتخاب خودکار Account ID.
- `workers-platform.write`: برای ساخت و پیکربندی Worker و منابع موردنیاز آن.

نصاب از کاربر رمز ورود Cloudflare یا API Token نمی‌خواهد. Cloudflare صفحه Consent رسمی خودش را نمایش می‌دهد و کاربر حساب‌هایی را که اجازه دسترسی می‌دهد خودش انتخاب می‌کند.

## جریان نصب

۱. کاربر روی «ورود با Cloudflare» کلیک می‌کند.
۲. Cloudflare کاربر را احراز هویت می‌کند و Consent را نمایش می‌دهد.
۳. پس از بازگشت، نصب‌کننده فهرست حساب‌های مجاز را از API می‌گیرد و Account ID را از انتخاب حساب پر می‌کند.
۴. کاربر توکن بله و رمز مدیر را وارد می‌کند.
۵. نصاب KV و Worker را می‌سازد، Secretها را تنظیم می‌کند، Cron را فعال می‌کند و Webhook بله را ثبت و بررسی می‌کند.

OAuth access token در Cookie امن، HttpOnly و رمزگذاری‌شده نگهداری می‌شود؛ در JavaScript، Local Storage، URL یا پاسخ API قرار نمی‌گیرد. نشست با خروج کاربر یا انقضای Access Token پایان می‌یابد. کاربر می‌تواند مجوز برنامه را نیز از بخش Connected Applications در Cloudflare لغو کند.

## نکات امنیتی و محدودیت‌ها

- Client Secret و SESSION_SECRET فقط در Pages Secrets قرار می‌گیرند.
- OAuth از Authorization Code همراه PKCE (S256)، State، Cookie امن و بررسی Issuer استفاده می‌کند.
- Account ID از فهرست حساب‌های مجاز نشست استخراج می‌شود و API در سمت سرور دوباره دسترسی به همان حساب را کنترل می‌کند.
- توکن بله و رمز مدیر فقط در بدنه HTTPS به Pages Function فرستاده شده و در Worker نهایی به‌عنوان Secret ذخیره می‌شوند.
- مدیر هاست Pages از نظر فنی می‌تواند کد Function را تغییر دهد یا داده‌های درخواست را هنگام پردازش مشاهده کند. کاربران باید فقط به نسخه‌ای اعتماد کنند که مالک و کد آن را می‌شناسند.
- نصب‌کننده Webhook فعال قبلی را بدون اجازه جایگزین نمی‌کند.
- دسترسی OAuth پس از خروج از سایت از Cloudflare به‌صورت خودکار حذف نمی‌شود؛ خروج محلی Cookie نشست را پاک و در صورت امکان Access Token را Revoke می‌کند. مجوز برنامه را می‌توان از Connected Applications در Cloudflare لغو کرد.

## نسخه Worker

- Commit ثابت: `15657b68b53ca46dee875da952ac132dfe5936d4`
- Git blob SHA-1 فایل worker.js: `7c291c39ddc3a3f7c168f0e0e0d4226f09571bcd`
- نسخه ربات: `4.0.0`

برای ارتقای نسخه، Commit و Git blob SHA در `functions/_lib.js` باید آگاهانه به‌روزرسانی شوند.
