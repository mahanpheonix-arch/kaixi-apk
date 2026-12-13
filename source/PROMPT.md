# پرامپت پیاده‌سازی قابلیت‌های ایجنتی کامل — اپ «دستیار کیکسی»

> نحوه استفاده: همین متن را کامل به یک AI دیگر بده. خروجی‌اش (کدها) را برای من بفرست تا داخل پروژه بگذارم، بیلد بزنم و ریلیز کنم.

**نقش تو:** تو یک مهندس ارشد نرم‌افزار هستی. برای یک اپ اندرویدِ موجود، **کد کامل و آمادهٔ اجرا** می‌نویسی. من فایل‌ها را عیناً داخل پروژه می‌گذارم، بیلد می‌زنم و منتشر می‌کنم. پس:
- هیچ `TODO`، «خودت پیاده‌سازی کن»، «...» یا کد ناقص نباید باشد — هر فایل باید از اول تا آخر کامل باشد.
- خروجی = **فایل‌به‌فایل با مسیر دقیق** (جدول مشخصات اول، بعد هر فایل با یک بلاک کد).
- کامنت‌های کد انگلیسی، متون رابط کاربری فارسی.

---

## ۱. زمینه و معماری موجود (دست نخورده، فقط افزوده شود)

اپ شخصی «دستیار کیکسی»: **Tauri 2** (هستهٔ رست + WebView) + فرانت وب‌یویوی خام (`dist/`: HTML/CSS/JS بدون فریمورک، فارسی RTL) + **سرور Node روی Vercel** + **Supabase**. صفر هزینه، سایدلود (بیرون از گوگل‌پلی)، امضا ثابت.

**مسیرهای مهم:**
- `dist/index.html` — ۶ صفحه: چت، ابزارها، حافظه، مهارت‌ها، Providers، تسک‌ها + نویگیشن پایین (۶ آیکن tabler-icons به‌صورت SVG inline)
- `dist/style.css` — طراحی رسمی. **توکن‌های رنگ (بدون هیچ رنگ جدیدی):** `--bg:#0B0F14`، سطوح `#121820 / #18202A / #1F2935`، متن `#E6EDF3`، خاکستری `#8B98A5`، اصلی `#10B981` و `#34D399`، خطا `#F43F5E`، فونت وزیرمتن (woff2 در `dist/fonts/`). کلاس‌های موجود که باید استفاده شوند: `btn ib card toolcard master fl ta seg active pcard prow form fab toast` و الگوهای `bubble me/ai/img` و `nav a`/`nav .on`.
- `dist/app.js` — منطق فعلی. تماس با سرور: `call(action, method, body)` → `invoke('api', …)` → فرمان رست `api()` در `src-tauri/src/lib.rs` → `https://kaixi-ai-bot.vercel.app/api/<action>` با هدر `X-App-Token`.
- `src-tauri/` — رست؛ `src-tauri/gen/android/` پروژهٔ Gradle (minSdk 24، targetSdk 37، NDK 28.2)؛ `src-tauri/tauri.conf.json` (نسخه 2.1.0 می‌شود — من تغییر می‌دهم).
- سرور: تک‌فایل‌های `api/*.js` (Vercel Functions) + ماژول‌های `lib/*.js`؛ جدول‌های Supabase: `ai_providers`، `ai_skills`، `ai_memory` (ردیف id=1)، `ai_tasks`، `ai_bot_settings`.
- احراز هویت همهٔ endpointها: هدر `X-App-Token` (همان مقدار فعلی که در `lib.rs` هست) — endpointهای جدید هم باید همین را چک کنند.

**قرارداد API فعلی — مهم: همه چیز از یک درگاه واحد رد می‌شود (نباید بشکند؛ فقط افزودنی):**
```
HTTP:   {BASE}/api/app?action=<action>      (BASE = https://kaixi-ai-bot.vercel.app)
Header: X-App-Token: <توکن ثابت داخل lib.rs — مقدارش در env سرور هم هست>
action های فعلی در api/app.js (GET/POST طبق جدول):
  chat     POST {text}                 → {ok, reply}
  image    POST {prompt}               → {ok, image(dataURL)|imageUrl}
  history  GET                        → {ok, history:[{role,content}]}
  reset    POST {}                    → {ok}
  tools    GET|POST                   → {ok, time, search, fetch}
  memory   GET|POST                   → {ok, memory, user_profile}   # سقف‌ها: 2200 / 1375 نویسه
  skills   GET|POST  op=create|update|delete {id,name,description,content,enabled}
  providers GET|POST op=create|update|delete|test|reorder {…} → {ok, providers:[{id,name,base_url,api_key,model,enabled,last_error,priority}]}
  tasks    GET|POST  op=create|update|delete|run {…} → {ok, tasks:[{id,name,schedule,instruction,enabled,last_run,last_output}]}
  tasks_tick POST                     → (کرون داخلی)
```
- **همهٔ actionهای جدید باید داخل `api/app.js` اضافه شوند** (همان چک توکن + CORS سر جایش) — فایل endpoint جدید درست نکن مگر دلیل محکمی داشته باشی.
- سمت اپ: `call(action, method, body)` → `invoke('api',…)` → رست `url = format!("{BASE}/api/app?action={action}")` (در `lib.rs`) → پاسخ JSON parse می‌شود.

زنجیرهٔ providerها: چند endpoint سازگار با OpenAI روی هم با اولویت (fallback) — همه با `lib/ai.js`. جستجو = DDG با فallback به Bing RSS. تسک‌ها هر ۵ دقیقه توسط cron.

---

## ۲. چه چیزی بساز (کامل‌ترین قابلیت‌ها)

### الف) حلقهٔ ایجنتی واقعی (رویکرد Hermes)
مدل باید **خودش** تصمیم بگیرد ابزار بزند و چند مرحله‌ای جلوه برود — نه اینکه فقط کلید ابزارها را کاربر بزند:
- سرور action جدید `agent` (`POST /api/app?action=agent`) می‌گیرد `{text, session_id, history?, attachments?}` و داخل یک حلقه (حداکثر **۶ مرحله**) با مدل حرف می‌زند.
- **پروتکل JSON (الزامی، چون providerها متفاوت‌اند):** system prompt به مدل می‌گوید فقط و فقط یک شیء JSON خروجی بدهد: یا `{"reply": "متن نهایی"}` یا `{"tool_calls":[{"id":"…","name":"…","args":{…}}]}`. پارسر باید مقاوم باشد: حذف ```json fence، استخراج اولین `{…}` متوازن، دو تلاش برای ترمیم (virgool اضافه، تک‌نقل‌قول → دوگانه)، و در شکست کامل، کل متن را به‌عنوان reply برگرداند.
- ابزارها دو دسته‌اند:
  - **Remote (سرور خودش اجرا می‌کند):** `search`، `fetch`، `memory_read`، `memory_write`، `skill_read`، `task_run`، `file_save`
  - **Local (اپ اجرا می‌کند):** `workspace_list`، `workspace_read`، `workspace_write`، `workspace_delete`، `device_contacts`، `device_info`، `device_location`، `device_sms_read`، `device_clipboard_read`، `device_clipboard_write`، `device_scan`، `file_pick`
- **دست‌دهی دقیق بین سرور و اپ (normative):**
  1. اپ → `POST /api/app?action=agent {text, session_id, history, attachments?}`
  2. سرور: حلقه را اجرا می‌کند؛ ابزارهای remote را خودش اجرا و نتیجه را به مدل برگرداند؛ اگر فقط reply نهایی داشت پاسخ دهد: `{ok, reply, trace:[{name, ok, summary}]}`
  3. اگر در میانهٔ حلقه ابزار local داشت: `{ok, reply:null, pending:true, session_id, local_calls:[{id,name,args}], trace}`
  4. اپ local_calls را با فرمان‌های رست (بخش ج) اجرا می‌کند و برمی‌گرداند: `POST /api/app?action=agent_step {session_id, results:[{id, ok, value|error}]}`
  5. سرور ادامهٔ حلقه را تا reply نهایی یا سقف ۶ مرحله ادامه می‌دهد (خروجی سقف: reply هشدار فارسی + trace).
- هر مرحله در UI چت به‌صورت **کارت `.toolcard`** (کامپوننت موجود) با نام ابزار + خلاصهٔ نتیجه نشان داده شود — نه متن خام.
- state جلسه در جدول جدید `ai_agent_sessions` نگه دارد (پایین DDL).

### ب) پیوست فایل در چت (HTML، تصویر، متن، CSV، PDF)
- دکمهٔ 📎 (کلاس `ib`، SVG clip) در کنار فیلد نوشتاری → بازکنندهٔ فایل (`tauri-plugin-dialog` open با `multiple`) → نمایش چیپ‌های پیوست (نام + حذف ✕) بالای فیلد.
- هنگام ارسال: `attachments:[{name, mime, size, content_b64}]` داخل بدنهٔ `action=agent` (سقف هر فایل ۵ مگ، حداکثر ۳ تا).
- سرور: `html/txt/csv/md` → استخراج متن (HTML با strip شود)؛ `pdf` → کتابخانهٔ رایگان `pdf-parse`؛ تصویر → اگر provider پشتیبانی کند vision (ستون جدید `vision boolean`) پیام تصویری بفرستد، وگرنه در reply بنویسد «پیوست تصویری دریافت شد ولی مدل فعلی تصویر نمی‌فهمد».
- ذخیره در جدول جدید `ai_files`. در history، پیوست با علامت `[پیوست: نام]` به محتوا اضافه شود.
- نمایش: در حباب پیام، چیپ کلیک‌خور «📎 نام فایل» → **مشاهده‌گر**: HTML داخل `<iframe sandbox="allow-scripts" srcdoc>`، تصویر به‌صورت `<img src="data:…">`، متن/CSV در `<pre>`.

### ج) ورک‌اسپیس (فایل‌سیستم داخل اپ)
- تب جدید **«ورک‌اسپیس»** در نویگیشن پایین (آیکن folder از tabler-icons، همان الگوی `nav a`) — مرورگر فایل:
  - breadcrumb، لیست کارت‌ها (نام، حجم، تاریخ، آیکن پوشه/فایل)، FAB برای «فایل جدید / پوشهٔ جدید»
  - ضربه روی فایل → مشاهده/ویریرش متنی (دکمهٔ ذخیره `btn`)؛ اگر HTML باشد دکمهٔ «پیش‌نمایش» که همان iframe sandbox را باز کند
  - نگه‌داشتن روی فایل → حذف دومرحله‌ای (الگوی موجود: آیکن قرمز پالس → تأیید)
- ریشه: دایرکتوری `workspace` داخل فضای اپ. **امنیت الزامی:** هر مسیر باید بعد از canonicalize زیر ریشه باشد (رفع `../`) — در رست پیاده کن.
- دسترسی agent از طریق ابزارهای `workspace_*` همان بخش الف.

### د) دسترسی کامل به گوشی
پلاگین‌های Tauri v2 (نسخه‌های سازگار با tauri 2.x را خودت پین کن) + در صورت نبود پلاگین، پل بومی Kotlin در `gen/android/...` با `invoke`:
- **مخاطبین:** `READ_CONTACTS` → `device_contacts(query?) → {contacts:[{name, phones:[]}]}`
- **پیامک:** `READ_SMS` (خواندن صندوق) → `device_sms_read(limit?) → {items:[{from, body, date}]}`؛ ارسال `SEND_SMS` → `device_sms_send(to, body)` **فقط بعد از تأیید صریح کاربر در UI** (دیالوگ تأیید با دکمهٔ `btn`)
- **موقعیت:** `tauri-plugin-geolocation` → `device_location() → {lat, lon, acc}`
- **دوربین:** `tauri-plugin-barcode-scanner` (اسکن QR/بارکد → `device_scan() → {value}`) + گرفتن عکس با intent بومی برای پیوست (`camera_capture → {path}`)
- **کلیپ‌بورد:** `tauri-plugin-clipboard` → `device_clipboard_read/set`
- **اطلاعات دستگاه:** bridge بومی `BatteryManager` → `device_info() → {brand, model, android, battery, plugged}`
- **اشتراک‌گذاری:** `tauri-plugin-share` (خروجی گرفتن فایل ورک‌اسپیس)
- **اعلان:** `tauri-plugin-notification` (اعلام پایان اجرای تسک)
- **مجوزها:** لیست کامل `AndroidManifest.xml`: `READ_CONTACTS, READ_SMS, SEND_SMS, ACCESS_FINE_LOCATION, ACCESS_COARSE_LOCATION, CAMERA, READ_MEDIA_IMAGES`؛ درخواست runtime در اولین استفاده با helper بومی (`check_perm`/`request_perm` روی `WryActivity` از طریق `ActivityCompat`) و **پیام فارسی** اگر رد شد. ورودی‌های لازم در `tauri.conf.json → capabilities` (allow هر plugin) و `Cargo.toml` + `package.json` را کامل بنویس.
- ابزارهای `device_*` در UI هم دکمهٔ مستقیم داشته باشند (بخش ابزارها: کارت‌های جدید با همان کلاس `card`، مثلاً «مخاطبین ← جستجو»، «موقعیت ← نمایش»، «اسکنر»، «کلیپ‌بورد»).

### ه) حافظهٔ خودکار بین چت‌ها (مثل MEMORY.md/USER.md هرمس)
- بعد از پایان هر گفتگوی «کامل» (پاسخ ≥ ۲ جمله)، سرور با همان زنجیرهٔ provider خلاصهٔ ≤۱۵۰ نویسه‌ای فارسی بسازد و در `ai_memory.user_profile` ادغام کند (سقف ۱۳۷۵ نویسه حفظ شود — قدیمی‌ها حذف شوند) و `memory` (حقایق) فقط با دستور صریح کاربر (`memory_write`) عوض شود.
- در شروع `action=agent`: snapshot فعلی `memory + user_profile` داخل system prompt تزریق شود (همان الگوی `lib/ai.js`).

### و) مهارت‌های پویا (مثل SKILL.md هرمس)
- `content` مهارت با سربرگ‌های `## مرحله ۱`، `## مرحله ۲` … بخش‌بندی شود. agent فقط **مرحلهٔ فعلی** را در system prompt می‌بیند؛ بعد از هر دور حلقه به مرحلهٔ بعد می‌رود (state در `ai_agent_sessions.skill_step`). اگر مهارتی فعال باشد، system prompt ابتدا بگوید: «مهارت فعال: X — این مراحل را دنبال کن».
- endpoint فعلی skills دست نخورد؛ فقط خواندن محتوا داخل agent.

---

## ۳. DDL جدید Supabase (کامل بنویس)

```sql
create table if not exists ai_files (
  id uuid primary key default gen_random_uuid(),
  session_id text, name text not null, mime text not null,
  size int not null, content text, created_at timestamptz default now()
);
create table if not exists ai_agent_sessions (
  session_id text primary key,
  state jsonb not null default '{}'::jsonb,
  trace jsonb not null default '[]'::jsonb,
  skill_step int default 0,
  updated_at timestamptz default now()
);
alter table ai_providers add column if not exists vision boolean default false;
```

---

## ۴. محدودیت‌های سخت

1. **صفر هزینه:** فقط همان کلیدهای provider فعلی + سرویس‌های رایگان؛ بدون OCR پولی، بدون API پولی جدید.
2. **ظاهر:** هیچ رنگ/فونت/فریمورک جدید. فقط کلاس‌ها و توکن‌های موجود. JS خام. رابط فارسی RTL.
3. **قرارداد قدیمی:** endpointها و فیلدهای فعلی نباید بشکنند؛ همهٔ تغییرات افزودنی.
4. **بدون دست‌زدن به:** `release.keystore`، توکن‌ها/کلیدهای موجود، ساختار `gen/android` جز افزودن permission/plugin.
5. **ایمنی:** حذف فایل، ارسال پیامک، ارسال موقعیت ← همیشه تأیید صریح در UI؛ مسیر فایل فقط زیر ریشهٔ workspace.
6. کلید اپ `X-App-Token` روی همهٔ endpointهای جدید اعمال شود.

---

## ۵. قالب خروجی

```
## جدول مشخصات
| قابلیت | فایل‌ها | endpoint/دستور رست | مجوز اندروید |

## فایل 1: lib/agent.js
```js …کد کامل…```
## فایل 2: api/agent.js
…
(همهٔ فایل‌ها: سرور، dist، رست، Kotlin، manifest، capabilities، Cargo.toml، package.json)

## تغییرات فایل‌های موجود
برای هر فایل موجود: «قبل»/«بعد» یا توضیح دقیق بلوک درج‌شونده.

## نکات بیلد
(آنچه من باید بعد از گذاشتن فایل‌ها اجرا کنم)
```

فایل‌هایی که انتظار می‌رود (حداقل): `lib/agent.js`، `lib/parse.js`، **تغییرات `api/app.js` (افزودن action های `agent` و `agent_step`)**، `dist/agent.js`، تغییرات `dist/app.js`، `dist/index.html`، `dist/style.css`، `src-tauri/src/lib.rs` (فرمان‌های fs/device + helper مجوز)، `src-tauri/Cargo.toml`، `src-tauri/tauri.conf.json` (capabilities)، `package.json`، `gen/android/app/src/main/AndroidManifest.xml`، `gen/android/.../Permissions.kt`.
