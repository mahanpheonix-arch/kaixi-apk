# Kaixi Source Snapshot (v2.0.1) — context for agent implementation

این بسته، **کد فعلی پروژه** است که باید روی آن قابلیت‌های جدید (پرامپت ایجنتی) پیاده شود.
`PROMPT.md` = پرامپت کامل (نسخهٔ **اصلاح‌شده**) — خروجی دقیقاً طبق بخش «قالب خروجی» همان.

## ⚠️ اصلاحیهٔ مهم مسیر API (جایگزین پرامپت اولیه)
قرارداد واقعی **یک درگاه واحد** است، نه endpointهای جدا:
```
{BASE}/api/app?action=<action>   + هدر X-App-Token
مثلاً: POST {BASE}/api/app?action=chat   {text}  → {ok, reply}
```
- actionهای فعلی: chat, image, history, reset, tools, memory, skills, providers, tasks, tasks_tick
- **actionهای جدید (agent, agent_step) را داخل `api/app.js` اضافه کن** — همان چک توکن و CORS تکرار می‌شود.
- پاسخ‌ها همگی `{ok, …}` دارند.
- مسیرهای `/api/chat`، `/api/tools` و … (در پرامپت اولیه) **غلط بودند و 404 می‌دهند** — استفاده نکن.

## ساختار
- `kaixi-tauri/dist/` — فرانت اپ: index.html (۶ صفحه RTL)، style.css (design tokens)، app.js (منطق)
  - تماس: `call(action,method,body)` → `invoke('api')` → رست `lib.rs`: `format!("{BASE}/api/app?action={action}")`
- `kaixi-tauri/src-tauri/src/lib.rs` — هستهٔ رست: فرمان `api` (توکن `__APP_TOKEN__` جایگذاری شده — دست نزن)
- `kaixi-tauri/src-tauri/tauri.conf.json` + `Cargo.toml` + `.cargo/config.toml` — پیکربندی بیلد (نسخه 2.1.0 می‌شود)
- `kaixi-tauri/src-tauri/gen/android/` — مانیفست و گرادل اندروید (minSdk 24، targetSdk 37)
- `kaixi-tauri/src-tauri/capabilities/` — مجوزهای Tauri v2
- `kaixi-bot/api/app.js` — **تمام endpointهای اپ** (یک درگاه + action)
- `kaixi-bot/api/index.js` + `webhook.js` — تلگرام (دست نخورده)
- `kaixi-bot/api/cron.js` — کرون هر ۵ دقیقه
- `kaixi-bot/lib/` — ai.js (مدل+fallback)، db.js (Supabase REST)، providers.js، tasks.js، hermes.js، config.js (همه از env)

## نکات امنیتی
- توکن `X-App-Token` در lib.rs با `__APP_TOKEN__` جایگذاری شده؛ سرور هم از env می‌خواند — **هیچ کلیدی hardcode نکن**.
- test/، release.keystore، target/، node_modules/، فونت‌های باینری عمداً حذف شده‌اند.

## UI
فقط کلاس‌ها و توکن‌های موجود در style.css (bg #0B0F14، accent #10B981، وزیرمتن، کلاس‌های
btn/ib/card/toolcard/master/fl/ta/seg/active/pcard/prow/form/fab/toast و bubble/nav). بدون رنگ/فونت/فریمورک جدید. فارسی RTL.
