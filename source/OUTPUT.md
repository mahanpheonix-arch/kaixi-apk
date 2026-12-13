# خروجی پیاده‌سازی — دستیار کیکسی v2.1 (قابلیت‌های ایجنتی)

همهٔ تغییرات **افزودنی** است؛ قرارداد فعلی `{BASE}/api/app?action=…` و همهٔ actionهای قبلی دست نخورده‌اند.
actionهای جدید (`agent`، `agent_step`، `file_get`، `files`) داخل همان `api/app.js` با همان چک `X-App-Token` و CORS اضافه شده‌اند؛ فایل endpoint جدیدی ساخته نشده.

## جدول مشخصات

| قابلیت | فایل‌ها | endpoint/دستور رست | مجوز اندروید |
|---|---|---|---|
| حلقهٔ ایجنتی (JSON، حداکثر ۶ مرحله، ابزار remote/local) | `kaixi-bot/lib/agent.js`، `lib/parse.js`، `lib/store.js`، `api/app.js`، `dist/agent.js`، `dist/app.js` | `action=agent`، `action=agent_step` | — |
| پارسر مقاوم JSON (fence، `{…}` متوازن، دو ترمیم، fallback) | `kaixi-bot/lib/parse.js` | — | — |
| پیوست فایل (HTML/تصویر/متن/CSV/PDF) + مشاهده‌گر | `kaixi-bot/lib/files.js`، `dist/agent.js`، `dist/index.html`، `dist/style.css`، `DevicePlugin.kt` (`pickFiles`، `cameraCapture`) | `action=agent` (attachments)، `action=file_get`، `action=files`؛ رست `device(pickFiles)` | (SAF؛ مجوز لازم نیست) / `CAMERA` |
| Vision برای تصویر | `lib/agent.js`، `api/app.js` (`vision` در providers)، فرم Providers | ستون `ai_providers.vision` | — |
| ورک‌اسپیس امن داخل اپ | `src-tauri/src/lib.rs`، `dist/agent.js`، `dist/index.html` | `ws_list`، `ws_read`، `ws_write`، `ws_mkdir`، `ws_delete` | — |
| مخاطبین | `DevicePlugin.kt`، `Permissions.kt` | `device(contacts)` | `READ_CONTACTS` |
| پیامک (خواندن/ارسال با تأیید) | `DevicePlugin.kt`، `dist/agent.js` (دیالوگ تأیید) | `device(smsRead)`، `device(smsSend)` | `READ_SMS`، `SEND_SMS` |
| موقعیت (با تأیید برای ارسال به ایجنت) | `DevicePlugin.kt` | `device(location)` | `ACCESS_FINE_LOCATION`، `ACCESS_COARSE_LOCATION` |
| اسکن QR/بارکد | `tauri-plugin-barcode-scanner` | `plugin:barcode-scanner\|scan` | `CAMERA` |
| کلیپ‌بورد | `DevicePlugin.kt` | `device(clipboardRead/clipboardWrite)` | — |
| اطلاعات دستگاه + باتری | `DevicePlugin.kt` (`BatteryManager`) | `device(deviceInfo)` | — |
| اشتراک‌گذاری فایل ورک‌اسپیس | `DevicePlugin.kt` (`shareFile`، MediaStore) | `device(shareFile)` | — |
| اعلان پایان تسک | `tauri-plugin-notification`، `dist/agent.js`، `dist/app.js` | `plugin:notification\|notify` | `POST_NOTIFICATIONS` |
| حافظهٔ خودکار (≤۱۵۰ نویسه → user_profile، سقف ۱۳۷۵) | `lib/agent.js` (`autoMemory`) | داخل `action=agent` | — |
| مهارت‌های مرحله‌ای (`## مرحله N`) | `lib/agent.js` (`skillSteps`، `skill_step`) | داخل `action=agent` | — |
| DDL | `kaixi-bot/supabase/agent.sql` | — | — |

**تصمیم‌های فنی که باید بدانی:**
- مخاطبین، پیامک، موقعیت، کلیپ‌بورد، اطلاعات دستگاه، انتخاب فایل، دوربین و اشتراک با **یک پل بومی Kotlin** (`DevicePlugin.kt`) پیاده شده که از رست با `register_android_plugin` ثبت می‌شود؛ پلاگین رسمی فقط برای اسکنر و اعلان استفاده شده. دلیل: پلاگین رسمی geolocation/clipboard/share برای این کار یا وجود ندارد یا وابستگی اضافه می‌آورد، و پل بومی به FileProvider و تغییر gradle نیاز ندارد.
- مجوزها از سیستم مجوز خود Tauri (`@Permission` + `requestPermissionForAlias`) گرفته می‌شوند و در صورت رد، پیام فارسی برمی‌گردد (`Permissions.kt`).
- **محدودیت Vercel:** بدنهٔ درخواست Vercel Functions حداکثر ۴٫۵ مگابایت است. سقف ۵ مگ برای هر فایل رعایت شده، ولی جمع پیوست‌های یک پیام (بعد از base64 حدود ۱٫۳۳ برابر) باید زیر ~۳ مگ بماند، وگرنه Vercel خطای 413 می‌دهد.
- سقف زمان: حلقه بعد از ۲۴۰ ثانیه متوقف می‌شود تا از سقف ۳۰۰ ثانیهٔ تابع رد نشود.

## فایل‌های جدید

## فایل 1: `kaixi-bot/lib/parse.js`

```js
'use strict';

// Robust parser for the agent JSON protocol.
// The model must answer with exactly one JSON object:
//   {"reply": "..."}                                   -> final answer
//   {"tool_calls":[{"id":"..","name":"..","args":{}}]} -> tool requests
// Providers differ a lot, so we: strip ```json fences, extract the first
// balanced {...} block, try two repair passes, and finally fall back to
// treating the whole text as a plain reply.

function stripFences(text) {
  let s = String(text == null ? '' : text).trim();
  // Remove <think>...</think> blocks some reasoning models emit.
  s = s.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fence = /```(?:json|JSON)?\s*([\s\S]*?)```/.exec(s);
  if (fence && fence[1] && fence[1].includes('{')) return fence[1].trim();
  return s;
}

// Returns the first balanced {...} substring, honouring strings/escapes.
function extractBalanced(s) {
  const start = s.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let inStr = false;
  let quote = '';
  let esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) {
        esc = false;
      } else if (c === '\\') {
        esc = true;
      } else if (c === quote) {
        inStr = false;
      }
      continue;
    }
    if (c === '"' || c === "'") {
      inStr = true;
      quote = c;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return s.slice(start, i + 1);
    }
  }
  return null;
}

// Repair 1: trailing commas + smart quotes + raw newlines inside strings.
function repairCommas(s) {
  let out = s
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/,\s*([}\]])/g, '$1');
  // Escape literal newlines/tabs that appear inside double-quoted strings.
  let res = '';
  let inStr = false;
  let esc = false;
  for (const c of out) {
    if (inStr) {
      if (esc) {
        esc = false;
        res += c;
        continue;
      }
      if (c === '\\') {
        esc = true;
        res += c;
        continue;
      }
      if (c === '"') {
        inStr = false;
        res += c;
        continue;
      }
      if (c === '\n') {
        res += '\\n';
        continue;
      }
      if (c === '\r') continue;
      if (c === '\t') {
        res += '\\t';
        continue;
      }
      res += c;
      continue;
    }
    if (c === '"') inStr = true;
    res += c;
  }
  out = res;
  return out;
}

// Repair 2: single quotes -> double quotes (outside double-quoted strings),
// and unquoted keys -> quoted keys.
function repairQuotes(s) {
  let res = '';
  let inDouble = false;
  let inSingle = false;
  let esc = false;
  for (const c of s) {
    if (esc) {
      res += c;
      esc = false;
      continue;
    }
    if (c === '\\') {
      res += c;
      esc = true;
      continue;
    }
    if (inDouble) {
      if (c === '"') inDouble = false;
      res += c;
      continue;
    }
    if (inSingle) {
      if (c === "'") {
        inSingle = false;
        res += '"';
      } else if (c === '"') {
        res += '\\"';
      } else {
        res += c;
      }
      continue;
    }
    if (c === '"') {
      inDouble = true;
      res += c;
      continue;
    }
    if (c === "'") {
      inSingle = true;
      res += '"';
      continue;
    }
    res += c;
  }
  return res.replace(/([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:/g, '$1"$2":');
}

function tryParse(s) {
  try {
    return JSON.parse(s);
  } catch (_) {
    return undefined;
  }
}

function normalizeCalls(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  list.forEach((c, i) => {
    if (!c || typeof c !== 'object') return;
    const fn = c.function && typeof c.function === 'object' ? c.function : null;
    const name = String(c.name || (fn && fn.name) || c.tool || '').trim();
    if (!name) return;
    let args = c.args !== undefined ? c.args : c.arguments !== undefined ? c.arguments : fn ? fn.arguments : {};
    if (typeof args === 'string') {
      const parsed = tryParse(args) || tryParse(repairQuotes(repairCommas(args)));
      args = parsed && typeof parsed === 'object' ? parsed : { value: args };
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) args = {};
    out.push({ id: String(c.id || `call_${Date.now().toString(36)}_${i}`), name, args });
  });
  return out;
}

function interpret(obj, raw) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const calls = normalizeCalls(obj.tool_calls || obj.toolCalls || (obj.tool_call ? [obj.tool_call] : null));
  if (calls.length) return { type: 'tools', tool_calls: calls };
  if (typeof obj.reply === 'string') return { type: 'reply', reply: obj.reply };
  if (obj.reply != null) return { type: 'reply', reply: String(obj.reply) };
  if (typeof obj.answer === 'string') return { type: 'reply', reply: obj.answer };
  if (typeof obj.content === 'string') return { type: 'reply', reply: obj.content };
  // A JSON object without a recognised key: show the raw text.
  return { type: 'reply', reply: String(raw).trim() };
}

// Main entry: always returns {type:'reply', reply} or {type:'tools', tool_calls}.
function parseAgentOutput(text) {
  const raw = String(text == null ? '' : text);
  const cleaned = stripFences(raw);
  const block = extractBalanced(cleaned);
  if (block) {
    const attempts = [block, repairCommas(block), repairQuotes(repairCommas(block))];
    for (const a of attempts) {
      const obj = tryParse(a);
      const r = interpret(obj, raw);
      if (r) return r;
    }
  }
  // Complete failure: the whole text (minus fences/think) is the reply.
  const fallback = cleaned.replace(/^```[a-z]*\s*|```$/gi, '').trim() || raw.trim();
  return { type: 'reply', reply: fallback };
}

module.exports = { parseAgentOutput, extractBalanced, stripFences, repairCommas, repairQuotes };
```

## فایل 2: `kaixi-bot/lib/store.js`

```js
'use strict';

// Supabase REST helpers for the new agent tables (ai_agent_sessions, ai_files)
// and the provider "vision" flag. Kept separate from db.js so existing code is
// untouched; same env config (SUPABASE_URL / SUPABASE_SERVICE_KEY).

const cfg = require('./config');

function headers(prefer) {
  const h = {
    apikey: cfg.SB_KEY,
    Authorization: `Bearer ${cfg.SB_KEY}`,
    'Content-Type': 'application/json',
  };
  if (prefer) h.Prefer = prefer;
  return h;
}

async function rest(path, { method = 'GET', body, prefer } = {}) {
  const res = await fetch(`${cfg.SB_URL}/rest/v1${path}`, {
    method,
    headers: headers(prefer),
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text().catch(() => '');
  if (!res.ok) throw new Error(`db ${res.status}: ${text.slice(0, 200)}`);
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch (_) {
    return null;
  }
}

const enc = (v) => encodeURIComponent(String(v));

/* ---- agent sessions ---- */

async function getSession(sessionId) {
  const rows = await rest(`/ai_agent_sessions?session_id=eq.${enc(sessionId)}&select=*`);
  return rows && rows[0] ? rows[0] : null;
}

async function saveSession(sessionId, { state, trace, skill_step }) {
  const body = { session_id: String(sessionId), updated_at: new Date().toISOString() };
  if (state !== undefined) body.state = state;
  if (trace !== undefined) body.trace = trace;
  if (skill_step !== undefined) body.skill_step = skill_step;
  const rows = await rest('/ai_agent_sessions?on_conflict=session_id', {
    method: 'POST',
    prefer: 'resolution=merge-duplicates,return=representation',
    body,
  });
  return rows && rows[0];
}

// Housekeeping: drop sessions older than N days (best effort).
async function pruneSessions(days = 7) {
  const cutoff = new Date(Date.now() - days * 86400000).toISOString();
  await rest(`/ai_agent_sessions?updated_at=lt.${enc(cutoff)}`, { method: 'DELETE' });
}

/* ---- files ---- */

async function saveFile({ session_id, name, mime, size, content }) {
  const rows = await rest('/ai_files', {
    method: 'POST',
    prefer: 'return=representation',
    body: {
      session_id: session_id ? String(session_id) : null,
      name: String(name).slice(0, 255),
      mime: String(mime || 'application/octet-stream').slice(0, 120),
      size: Number(size) || 0,
      content: content == null ? null : String(content),
    },
  });
  return rows && rows[0];
}

async function getFile(id) {
  const rows = await rest(`/ai_files?id=eq.${enc(id)}&select=*`);
  return rows && rows[0] ? rows[0] : null;
}

async function listFiles(sessionId, limit = 50) {
  const filter = sessionId ? `session_id=eq.${enc(sessionId)}&` : '';
  return (
    (await rest(
      `/ai_files?${filter}select=id,session_id,name,mime,size,created_at&order=created_at.desc&limit=${Number(limit) || 50}`
    )) || []
  );
}

module.exports = { getSession, saveSession, pruneSessions, saveFile, getFile, listFiles };
```

## فایل 3: `kaixi-bot/lib/files.js`

```js
'use strict';

// Chat attachments: decode, extract text (html/txt/csv/md/json/pdf), keep
// images as data URLs for vision-capable providers, and persist in ai_files.

const store = require('./store');

const MAX_FILES = 3;
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_TEXT = 12000; // chars of extracted text handed to the model per file

const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|xml|log|ini|ya?ml|js|ts|py|rs|kt|java|css|sql|sh)$/i;
const HTML_EXT = /\.(html?|xhtml)$/i;
const IMG_EXT = /\.(png|jpe?g|gif|webp|bmp|heic)$/i;

function guessMime(name, mime) {
  const m = String(mime || '').toLowerCase();
  if (m && m !== 'application/octet-stream') return m;
  const n = String(name || '').toLowerCase();
  if (HTML_EXT.test(n)) return 'text/html';
  if (/\.csv$/.test(n)) return 'text/csv';
  if (/\.md$|\.markdown$/.test(n)) return 'text/markdown';
  if (/\.json$/.test(n)) return 'application/json';
  if (/\.pdf$/.test(n)) return 'application/pdf';
  if (/\.png$/.test(n)) return 'image/png';
  if (/\.jpe?g$/.test(n)) return 'image/jpeg';
  if (/\.gif$/.test(n)) return 'image/gif';
  if (/\.webp$/.test(n)) return 'image/webp';
  if (TEXT_EXT.test(n)) return 'text/plain';
  return 'application/octet-stream';
}

function kindOf(name, mime) {
  if (/^image\//.test(mime) || IMG_EXT.test(name)) return 'image';
  if (mime === 'application/pdf' || /\.pdf$/i.test(name)) return 'pdf';
  if (mime === 'text/html' || HTML_EXT.test(name)) return 'html';
  if (/^text\//.test(mime) || mime === 'application/json' || TEXT_EXT.test(name)) return 'text';
  return 'other';
}

function decodeEntities(s) {
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)));
}

function htmlToText(html) {
  return decodeEntities(
    String(html)
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr)\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*/g, '\n')
    .trim();
}

async function pdfToText(buf) {
  // pdf-parse 1.1.1: require the lib entry directly (the package index runs a
  // debug self-test that reads a missing file on serverless).
  const pdfParse = require('pdf-parse/lib/pdf-parse.js');
  const out = await pdfParse(buf);
  return String(out.text || '').replace(/\n\s*\n\s*/g, '\n').trim();
}

// Validate + decode + extract + persist. Throws a Persian error on limits.
async function processAttachments(list, sessionId) {
  if (!Array.isArray(list) || !list.length) return [];
  if (list.length > MAX_FILES) throw new Error(`حداکثر ${MAX_FILES} پیوست مجاز است.`);
  const out = [];
  for (const a of list) {
    const name = String((a && a.name) || 'file').slice(0, 200);
    const b64 = String((a && a.content_b64) || '').replace(/^data:[^,]*,/, '');
    if (!b64) throw new Error(`پیوست «${name}» خالی است.`);
    const buf = Buffer.from(b64, 'base64');
    if (buf.length > MAX_BYTES) throw new Error(`پیوست «${name}» بیشتر از ۵ مگابایت است.`);
    const mime = guessMime(name, a.mime);
    const kind = kindOf(name, mime);

    let text = '';
    let dataUrl = null;
    try {
      if (kind === 'html') text = htmlToText(buf.toString('utf8'));
      else if (kind === 'text') text = buf.toString('utf8');
      else if (kind === 'pdf') text = await pdfToText(buf);
      else if (kind === 'image') dataUrl = `data:${mime};base64,${buf.toString('base64')}`;
    } catch (e) {
      text = `(استخراج متن ناموفق بود: ${String(e.message || e).slice(0, 160)})`;
    }

    // Stored content: text files keep their original text (HTML kept as-is so
    // the in-app viewer can render it); binaries keep a data URL.
    let stored;
    if (kind === 'html' || kind === 'text') stored = buf.toString('utf8');
    else stored = `data:${mime};base64,${buf.toString('base64')}`;

    let row = null;
    try {
      row = await store.saveFile({ session_id: sessionId, name, mime, size: buf.length, content: stored });
    } catch (e) {
      console.error('ai_files save failed:', e.message);
    }

    out.push({
      id: row ? row.id : null,
      name,
      mime,
      size: buf.length,
      kind,
      text: text ? text.slice(0, MAX_TEXT) : '',
      truncated: text.length > MAX_TEXT,
      dataUrl,
    });
  }
  return out;
}

// Text block appended to the user's message for the model.
function attachmentsPrompt(files) {
  if (!files || !files.length) return '';
  return files
    .map((f) => {
      if (f.kind === 'image') return `[پیوست: ${f.name}] (تصویر، ${f.mime})`;
      if (f.text) {
        return `[پیوست: ${f.name}] (${f.mime})\n<<<\n${f.text}${f.truncated ? '\n…(بریده شد)' : ''}\n>>>`;
      }
      return `[پیوست: ${f.name}] (${f.mime}، محتوای متنی قابل استخراج نیست)`;
    })
    .join('\n\n');
}

function historyTags(files) {
  if (!files || !files.length) return '';
  return files.map((f) => `[پیوست: ${f.name}]`).join(' ');
}

module.exports = {
  processAttachments,
  attachmentsPrompt,
  historyTags,
  htmlToText,
  guessMime,
  kindOf,
  MAX_FILES,
  MAX_BYTES,
};
```

## فایل 4: `kaixi-bot/lib/agent.js`

```js
'use strict';

// Real agent loop (Hermes-style) over a strict JSON protocol.
//
// The model answers with exactly one JSON object:
//   {"reply":"..."}  or  {"tool_calls":[{"id":"..","name":"..","args":{}}]}
// Remote tools run here on the server; local tools (workspace/device) are
// handed to the app, which runs them and posts results to action=agent_step.
// Session state lives in ai_agent_sessions so the loop survives the round trip.

const cfg = require('./config');
const db = require('./db');
const ai = require('./ai');
const store = require('./store');
const files = require('./files');
const hermes = require('./hermes');
const tasksMod = require('./tasks');
const { parseAgentOutput } = require('./parse');

const APP_CHAT = 8888888888;
const MAX_STEPS = 6;
const TIME_BUDGET_MS = 240000; // stay below the 300s function limit
const MEMORY_CAP = 2200;
const PROFILE_CAP = 1375;
const RESULT_CAP = 6000;

/* ------------------------------------------------------------------ tools */

const REMOTE_TOOLS = {
  time: { desc: 'ساعت و تاریخ فعلی به وقت تهران', args: '{}' },
  search: { desc: 'جستجوی وب (DuckDuckGo، با جایگزین Bing)', args: '{"query":"متن جستجو"}' },
  fetch: { desc: 'خواندن متن یک صفحهٔ وب', args: '{"url":"https://..."}' },
  memory_read: { desc: 'خواندن حافظهٔ دستیار (MEMORY) و پروفایل کاربر (USER)', args: '{}' },
  memory_write: {
    desc: 'نوشتن در حافظهٔ دستیار — فقط وقتی کاربر صریحاً گفت «به خاطر بسپار/یادت باشد»',
    args: '{"text":"نکته","mode":"append|replace"}',
  },
  skill_read: { desc: 'خواندن و فعال‌کردن یک مهارت با نام', args: '{"name":"نام مهارت"}' },
  task_run: { desc: 'اجرای فوری یک تسک زمان‌بندی‌شده', args: '{"name":"نام تسک"} یا {"id":12}' },
  file_save: {
    desc: 'ذخیرهٔ یک فایل در سرور (برای اشتراک/دانلود بعدی)',
    args: '{"name":"report.md","content":"...","mime":"text/markdown"}',
  },
};

const LOCAL_TOOLS = {
  workspace_list: { desc: 'فهرست فایل‌های ورک‌اسپیس اپ', args: '{"path":"پوشه (خالی=ریشه)"}' },
  workspace_read: { desc: 'خواندن یک فایل ورک‌اسپیس', args: '{"path":"notes/a.md"}' },
  workspace_write: { desc: 'نوشتن/ساختن فایل در ورک‌اسپیس', args: '{"path":"notes/a.md","content":"..."}' },
  workspace_delete: { desc: 'حذف فایل/پوشه (کاربر باید تأیید کند)', args: '{"path":"notes/a.md"}' },
  device_contacts: { desc: 'جستجو در مخاطبین گوشی', args: '{"query":"نام (اختیاری)"}' },
  device_info: { desc: 'مدل گوشی، نسخهٔ اندروید، درصد باتری و وضعیت شارژ', args: '{}' },
  device_location: { desc: 'موقعیت فعلی گوشی (کاربر باید تأیید کند)', args: '{}' },
  device_sms_read: { desc: 'خواندن آخرین پیامک‌های دریافتی', args: '{"limit":10}' },
  device_sms_send: { desc: 'ارسال پیامک (کاربر باید تأیید کند)', args: '{"to":"0912...","body":"متن"}' },
  device_clipboard_read: { desc: 'خواندن کلیپ‌بورد', args: '{}' },
  device_clipboard_write: { desc: 'نوشتن در کلیپ‌بورد', args: '{"text":"..."}' },
  device_scan: { desc: 'اسکن QR/بارکد با دوربین', args: '{}' },
  file_pick: { desc: 'از کاربر می‌خواهد یک فایل از گوشی انتخاب کند', args: '{}' },
};

const isLocal = (name) => Object.prototype.hasOwnProperty.call(LOCAL_TOOLS, name);
const isRemote = (name) => Object.prototype.hasOwnProperty.call(REMOTE_TOOLS, name);

function toolList(tools) {
  return Object.entries(tools)
    .map(([k, v]) => `- ${k}: ${v.desc} — args: ${v.args}`)
    .join('\n');
}

/* ----------------------------------------------------------------- skills */

// Split skill content into steps by "## مرحله N" headers.
function skillSteps(content) {
  const text = String(content || '');
  const re = /^##\s*مرحله\s*[0-9۰-۹]+[^\n]*$/gm;
  const marks = [];
  let m;
  while ((m = re.exec(text))) marks.push(m.index);
  if (!marks.length) return [text.trim()].filter(Boolean);
  const steps = [];
  for (let i = 0; i < marks.length; i++) {
    steps.push(text.slice(marks[i], i + 1 < marks.length ? marks[i + 1] : text.length).trim());
  }
  const intro = text.slice(0, marks[0]).trim();
  if (intro) steps[0] = intro + '\n\n' + steps[0];
  return steps;
}

function activateSkill(skill) {
  return { id: skill.id, name: skill.name, steps: skillSteps(skill.content) };
}

function findSkillInText(skills, text) {
  const t = String(text || '').toLowerCase();
  return skills.find((s) => s.enabled && s.name && t.includes(String(s.name).toLowerCase())) || null;
}

/* ---------------------------------------------------------- system prompt */

async function buildSystem(state, skillStep) {
  const parts = [];
  parts.push(
    'تو «دستیار کیکسی» هستی؛ یک ایجنت فارسی‌زبان روی گوشی اندروید کاربر. ' +
      'خودت تصمیم می‌گیری کِی ابزار صدا بزنی و می‌توانی چند مرحله پشت‌سرهم کار کنی (حداکثر ' +
      MAX_STEPS +
      ' مرحله).'
  );
  parts.push(
    '## پروتکل خروجی (اجباری)\n' +
      'خروجی تو فقط و فقط یک شیء JSON معتبر است؛ بدون متن قبل/بعد و بدون ```.\n' +
      'یا پاسخ نهایی: {"reply":"متن نهایی فارسی برای کاربر"}\n' +
      'یا درخواست ابزار: {"tool_calls":[{"id":"c1","name":"search","args":{"query":"..."}}]}\n' +
      'می‌توانی چند ابزار را در یک نوبت بخواهی. نتیجهٔ ابزارها در پیام بعدی با برچسب TOOL_RESULTS می‌آید. ' +
      'هرگز نتیجهٔ ابزار را از خودت نساز؛ اگر لازم است، صدا بزن. اگر نیازی به ابزار نیست مستقیم reply بده.'
  );
  parts.push('## ابزارهای سرور\n' + toolList(REMOTE_TOOLS));
  parts.push(
    '## ابزارهای گوشی (اپ اجرا می‌کند)\n' +
      toolList(LOCAL_TOOLS) +
      '\nحذف فایل، ارسال پیامک و ارسال موقعیت فقط بعد از تأیید کاربر در اپ انجام می‌شود؛ اگر رد شد، احترام بگذار.'
  );

  // Memory snapshot (same idea as hermes.systemExtras).
  try {
    const mem = await db.getMemory();
    const m = String(mem.memory || '').trim();
    const u = String(mem.user_profile || '').trim();
    if (m) parts.push('## حافظهٔ دستیار (MEMORY)\n' + m.slice(0, MEMORY_CAP));
    if (u) parts.push('## دربارهٔ کاربر (USER)\n' + u.slice(0, PROFILE_CAP));
  } catch (e) {
    console.error('agent memory snapshot:', e.message);
  }

  // Skills: active skill shows only its current step; others are listed.
  try {
    const skills = ((await db.listSkills()) || []).filter((s) => s.enabled);
    if (state.skill && state.skill.steps && state.skill.steps.length) {
      const total = state.skill.steps.length;
      const idx = Math.min(skillStep, total - 1);
      parts.push(
        `## مهارت فعال: ${state.skill.name} — این مراحل را دنبال کن\n` +
          `مرحلهٔ فعلی: ${idx + 1} از ${total}\n\n` +
          state.skill.steps[idx].slice(0, 3000) +
          (idx === total - 1 ? '\n\n(این آخرین مرحله است؛ کار را جمع‌بندی و reply نهایی بده.)' : '')
      );
    }
    const others = skills.filter((s) => !state.skill || s.id !== state.skill.id);
    if (others.length) {
      parts.push(
        '## مهارت‌های در دسترس (با skill_read فعال کن)\n' +
          others.map((s) => `- ${s.name}${s.description ? ': ' + s.description : ''}`).join('\n').slice(0, 2500)
      );
    }
  } catch (e) {
    console.error('agent skills:', e.message);
  }

  parts.push(
    'زمان فعلی: ' + new Date().toLocaleString('fa-IR', { timeZone: 'Asia/Tehran' }) + ' (تهران).\n' +
      'پاسخ نهایی را کوتاه، دقیق و طبیعی به فارسی بنویس.'
  );
  return parts.join('\n\n');
}

/* ------------------------------------------------------------ model chain */

async function legacyChain(messages) {
  const tries = [];
  if (cfg.APINEX_KEY) tries.push({ base: cfg.APINEX_BASE, key: cfg.APINEX_KEY, model: cfg.DEFAULT_MODEL, kind: 'openai' });
  if (cfg.AI_KEY) tries.push({ base: cfg.AI_BASE, key: cfg.AI_KEY, model: cfg.DEFAULT_MODEL, kind: 'openai' });
  tries.push({ kind: 'pollinations' });
  let last = null;
  for (const t of tries) {
    try {
      return await ai.callCompatible({ ...t, messages, temperature: 0.3, maxTokens: 4096, allowWait: true });
    } catch (e) {
      last = e;
      console.error('agent legacy provider failed:', e.message);
    }
  }
  throw last || new Error('هیچ providerی پاسخ نداد');
}

// Walk the provider chain. With vision=true only vision-capable rows are used.
async function chainRaw(messages, { vision = false } = {}) {
  let rows = [];
  try {
    rows = ((await db.listProviders()) || []).filter((p) => p.enabled);
  } catch (e) {
    console.error('agent providers:', e.message);
  }
  if (vision) rows = rows.filter((p) => p.vision);
  if (!rows.length) {
    if (vision) throw new Error('NO_VISION');
    return legacyChain(messages);
  }
  let last = null;
  for (const p of rows) {
    try {
      const out = await ai.callCompatible({
        base: p.base_url,
        key: p.api_key,
        model: p.model,
        kind: p.kind,
        messages,
        temperature: 0.3,
        maxTokens: 4096,
        allowWait: true,
      });
      if (p.id) db.touchProvider(p.id, { ok: true }).catch(() => {});
      return out;
    } catch (e) {
      last = e;
      if (p.id) db.touchProvider(p.id, { error: e.message }).catch(() => {});
      console.error(`agent provider "${p.name}" failed:`, e.message);
    }
  }
  if (vision) throw last || new Error('NO_VISION');
  // Text-only: final free fallback.
  return ai.callCompatible({ kind: 'pollinations', messages, temperature: 0.3, maxTokens: 4096, allowWait: true });
}

async function hasVisionProvider() {
  try {
    return ((await db.listProviders()) || []).some((p) => p.enabled && p.vision);
  } catch (_) {
    return false;
  }
}

// Replace {type:'image_ref'} parts with real data URLs (images are kept in
// ai_files, not in the session json, to keep the row small).
async function hydrate(messages, useVision) {
  const out = [];
  for (const m of messages) {
    if (!Array.isArray(m.content)) {
      out.push(m);
      continue;
    }
    const parts = [];
    for (const p of m.content) {
      if (p.type === 'image_ref') {
        if (!useVision) continue;
        try {
          const f = await store.getFile(p.file_id);
          if (f && f.content && String(f.content).startsWith('data:')) {
            parts.push({ type: 'image_url', image_url: { url: f.content } });
          }
        } catch (e) {
          console.error('hydrate image:', e.message);
        }
      } else {
        parts.push(p);
      }
    }
    if (!useVision) {
      out.push({ role: m.role, content: parts.map((p) => p.text || '').join('\n') });
    } else {
      out.push({ role: m.role, content: parts });
    }
  }
  return out;
}

/* ------------------------------------------------------- remote execution */

function asText(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  try {
    return JSON.stringify(v);
  } catch (_) {
    return String(v);
  }
}

function summarize(v, n = 140) {
  const s = asText(v).replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '…' : s;
}

async function runRemote(call, state) {
  const a = call.args || {};
  switch (call.name) {
    case 'time':
      return hermes.runTool('time', '');
    case 'search':
      return hermes.runTool('search', String(a.query || a.q || a.value || ''));
    case 'fetch':
      return hermes.runTool('fetch', String(a.url || a.value || ''));
    case 'memory_read': {
      const m = await db.getMemory();
      return { memory: m.memory || '', user_profile: m.user_profile || '' };
    }
    case 'memory_write': {
      const text = String(a.text || a.content || a.value || '').trim();
      if (!text) throw new Error('متن خالی است');
      const m = await db.getMemory();
      let next;
      if (a.mode === 'replace') next = text;
      else next = (String(m.memory || '').trim() + '\n- ' + text).trim();
      if (next.length > MEMORY_CAP) {
        const lines = next.split('\n');
        while (lines.length > 1 && lines.join('\n').length > MEMORY_CAP) lines.shift();
        next = lines.join('\n').slice(-MEMORY_CAP);
      }
      await db.saveMemory({ memory: next });
      return { ok: true, length: next.length };
    }
    case 'skill_read': {
      const name = String(a.name || a.value || '').trim().toLowerCase();
      const skills = ((await db.listSkills()) || []).filter((s) => s.enabled);
      const s =
        skills.find((x) => String(x.name).toLowerCase() === name) ||
        skills.find((x) => String(x.name).toLowerCase().includes(name) && name);
      if (!s) throw new Error('مهارت پیدا نشد');
      state.skill = activateSkill(s);
      state.skill_step = 0;
      return { name: s.name, steps: state.skill.steps.length, content: String(s.content).slice(0, 4000) };
    }
    case 'task_run': {
      const list = (await db.listTasks()) || [];
      const t = list.find(
        (x) => (a.id != null && String(x.id) === String(a.id)) || (a.name && String(x.name).includes(String(a.name)))
      );
      if (!t) throw new Error('تسک پیدا نشد');
      const output = await tasksMod.runTask(t);
      state.notify = state.notify || [];
      state.notify.push({ title: '⏰ ' + t.name, body: String(output).slice(0, 180) });
      return { task: t.name, output };
    }
    case 'file_save': {
      const name = String(a.name || 'file.txt').slice(0, 200);
      const content = asText(a.content);
      const mime = files.guessMime(name, a.mime || 'text/plain');
      const row = await store.saveFile({
        session_id: state.session_id,
        name,
        mime,
        size: Buffer.byteLength(content, 'utf8'),
        content,
      });
      state.saved = state.saved || [];
      if (row) state.saved.push({ id: row.id, name, mime, size: row.size });
      return { id: row && row.id, name, mime };
    }
    default:
      throw new Error('ابزار ناشناخته: ' + call.name);
  }
}

function resultsMessage(results) {
  const payload = results.map((r) => ({
    id: r.id,
    name: r.name,
    ok: r.ok,
    result: r.ok ? asText(r.value).slice(0, RESULT_CAP) : undefined,
    error: r.ok ? undefined : String(r.error || 'خطا').slice(0, 500),
  }));
  return {
    role: 'user',
    content:
      'TOOL_RESULTS (پیام سیستم، نه کاربر):\n' +
      JSON.stringify(payload) +
      '\nاکنون یا ابزار دیگری صدا بزن یا پاسخ نهایی را به شکل {"reply":"..."} بده.',
  };
}

/* ---------------------------------------------------------- auto memory */

function sentenceCount(text) {
  return String(text || '')
    .split(/[.!?؟!\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 3).length;
}

async function autoMemory(userText, reply) {
  if (sentenceCount(reply) < 2) return;
  const work = (async () => {
    const out = await chainRaw([
      {
        role: 'system',
        content:
          'از گفتگوی زیر فقط یک نکتهٔ ماندگار و مفید دربارهٔ خودِ کاربر (ترجیح، علاقه، کار، شرایط) استخراج کن. ' +
          'خروجی: یک جملهٔ فارسی حداکثر ۱۵۰ نویسه، بدون مقدمه. اگر نکتهٔ ماندگاری نیست فقط بنویس NONE.',
      },
      { role: 'user', content: `کاربر: ${String(userText).slice(0, 1500)}\n\nدستیار: ${String(reply).slice(0, 1500)}` },
    ]);
    let note = String(out || '')
      .replace(/<think>[\s\S]*?<\/think>/gi, '')
      .replace(/^["'«\s-]+|["'»\s]+$/g, '')
      .trim();
    if (!note || /^NONE\b/i.test(note) || note.length < 4 || /^[{\[]/.test(note)) return;
    note = note.split('\n')[0].slice(0, 150);
    const mem = await db.getMemory();
    const cur = String(mem.user_profile || '').trim();
    if (cur.includes(note)) return;
    const lines = cur ? cur.split('\n').filter((l) => l.trim()) : [];
    lines.push('- ' + note);
    while (lines.length > 1 && lines.join('\n').length > PROFILE_CAP) lines.shift(); // drop oldest
    await db.saveMemory({ user_profile: lines.join('\n').slice(-PROFILE_CAP) });
  })();
  const timeout = new Promise((resolve) => setTimeout(resolve, 25000));
  try {
    await Promise.race([work, timeout]);
  } catch (e) {
    console.error('auto memory failed:', e.message);
  }
}

/* ---------------------------------------------------------- the loop */

async function finish(state, trace, reply) {
  let finalReply = String(reply || '').trim() || '…';
  if (state.vision_missing) {
    finalReply = 'پیوست تصویری دریافت شد ولی مدل فعلی تصویر نمی‌فهمد.\n\n' + finalReply;
  }
  state.done = true;
  state.pending = [];
  state.final_reply = finalReply;

  try {
    const userContent = (state.user_text + (state.tags ? '\n' + state.tags : '')).trim();
    await db.addMessages(APP_CHAT, APP_CHAT, [
      { role: 'user', content: userContent },
      { role: 'assistant', content: finalReply },
    ], 'agent');
    await db.trimHistory(APP_CHAT, 40);
  } catch (e) {
    console.error('agent save history:', e.message);
  }

  await autoMemory(state.user_text, finalReply);

  await store.saveSession(state.session_id, {
    state: slim(state),
    trace,
    skill_step: state.skill_step || 0,
  }).catch((e) => console.error('agent save session:', e.message));

  return {
    ok: true,
    reply: finalReply,
    session_id: state.session_id,
    trace,
    files: state.saved || [],
    notify: state.notify || [],
  };
}

// Keep the stored state small (cap message sizes).
function slim(state) {
  const s = { ...state };
  s.messages = (state.messages || []).slice(-24).map((m) => {
    if (typeof m.content === 'string') return { role: m.role, content: m.content.slice(0, 16000) };
    return m;
  });
  return s;
}

async function loop(state, trace, t0) {
  while (state.steps < MAX_STEPS) {
    if (Date.now() - t0 > TIME_BUDGET_MS) break;

    const system = await buildSystem(state, state.skill_step || 0);
    const wantVision = !!state.has_images && !state.vision_missing;
    const msgs = [{ role: 'system', content: system }, ...(await hydrate(state.messages, wantVision))];

    let raw;
    try {
      raw = await chainRaw(msgs, { vision: wantVision });
    } catch (e) {
      if (wantVision) {
        // No vision provider (or all vision providers failed): continue
        // text-only and tell the user in the final reply.
        console.error('agent vision failed:', e.message);
        state.vision_missing = true;
        continue; // retry same step without images
      }
      throw e;
    }
    state.steps++;
    if (state.skill) state.skill_step = Math.min((state.skill_step || 0) + 1, state.skill.steps.length - 1);

    const parsed = parseAgentOutput(raw);
    if (parsed.type === 'reply') return finish(state, trace, parsed.reply);

    const calls = parsed.tool_calls.slice(0, 6);
    state.messages.push({ role: 'assistant', content: JSON.stringify({ tool_calls: calls }) });

    const remoteResults = [];
    const local = [];
    for (const c of calls) {
      if (isLocal(c.name)) {
        local.push(c);
        continue;
      }
      if (!isRemote(c.name)) {
        remoteResults.push({ id: c.id, name: c.name, ok: false, error: 'ابزار ناشناخته است' });
        trace.push({ name: c.name, ok: false, summary: 'ابزار ناشناخته', step: state.steps });
        continue;
      }
      try {
        const value = await runRemote(c, state);
        remoteResults.push({ id: c.id, name: c.name, ok: true, value });
        trace.push({ name: c.name, ok: true, summary: summarize(value), step: state.steps });
      } catch (e) {
        remoteResults.push({ id: c.id, name: c.name, ok: false, error: String(e.message || e) });
        trace.push({ name: c.name, ok: false, summary: summarize(e.message || e), step: state.steps });
      }
    }

    if (local.length) {
      state.pending = local;
      state.partial_results = remoteResults;
      await store.saveSession(state.session_id, {
        state: slim(state),
        trace,
        skill_step: state.skill_step || 0,
      });
      return {
        ok: true,
        reply: null,
        pending: true,
        session_id: state.session_id,
        local_calls: local.map((c) => ({ id: c.id, name: c.name, args: c.args || {} })),
        trace,
      };
    }

    state.messages.push(resultsMessage(remoteResults));
  }

  // Step cap (or time budget) reached.
  const lastAssistant = [...state.messages].reverse().find((m) => m.role === 'user' && /^TOOL_RESULTS/.test(String(m.content)));
  let tail = '';
  if (lastAssistant) {
    tail = '\n\nآخرین نتیجه‌های به‌دست‌آمده:\n' + summarize(String(lastAssistant.content).replace(/^TOOL_RESULTS[^\n]*\n/, ''), 900);
  }
  return finish(
    state,
    trace,
    `⚠️ به سقف ${String(MAX_STEPS).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d])} مرحلهٔ ایجنت رسیدم و کار کامل نشد. لطفاً درخواست را دقیق‌تر یا کوچک‌تر بفرست.` + tail
  );
}

function newSessionId() {
  return 's_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

// action=agent
async function runAgent(body) {
  const t0 = Date.now();
  const text = String(body.text || '').trim();
  const sessionId = String(body.session_id || '').trim().slice(0, 80) || newSessionId();
  const atts = Array.isArray(body.attachments) ? body.attachments : [];
  if (!text && !atts.length) {
    const e = new Error('متن خالی است');
    e.status = 400;
    throw e;
  }

  const processed = await files.processAttachments(atts, sessionId);
  const hasImages = processed.some((f) => f.kind === 'image');

  // Conversation history: prefer what the app sends, else the server copy.
  let history = [];
  if (Array.isArray(body.history) && body.history.length) {
    history = body.history
      .filter((h) => h && (h.role === 'user' || h.role === 'assistant') && h.content)
      .slice(-20)
      .map((h) => ({ role: h.role, content: String(h.content).slice(0, 4000) }));
  } else {
    try {
      history = ((await db.getHistory(APP_CHAT, 20)) || [])
        .filter((h) => h.role === 'user' || h.role === 'assistant')
        .map((h) => ({ role: h.role, content: String(h.content).slice(0, 4000) }));
    } catch (e) {
      console.error('agent history:', e.message);
    }
  }

  const userText = text || 'این پیوست‌ها را بررسی کن.';
  const attText = files.attachmentsPrompt(processed);
  let userMsg;
  if (hasImages) {
    const parts = [{ type: 'text', text: userText + (attText ? '\n\n' + attText : '') }];
    processed
      .filter((f) => f.kind === 'image' && f.id)
      .forEach((f) => parts.push({ type: 'image_ref', file_id: f.id }));
    userMsg = { role: 'user', content: parts };
  } else {
    userMsg = { role: 'user', content: userText + (attText ? '\n\n' + attText : '') };
  }

  // Skill activation by name mention.
  let skill = null;
  try {
    const skills = (await db.listSkills()) || [];
    const s = findSkillInText(skills, text);
    if (s) skill = activateSkill(s);
  } catch (e) {
    console.error('agent skill detect:', e.message);
  }

  const state = {
    session_id: sessionId,
    user_text: userText,
    tags: files.historyTags(processed),
    created_at: new Date().toISOString(),
    steps: 0,
    messages: [...history, userMsg],
    pending: [],
    partial_results: [],
    skill,
    skill_step: 0,
    has_images: hasImages,
    vision_missing: hasImages ? !(await hasVisionProvider()) : false,
    attachments: processed.map((f) => ({ id: f.id, name: f.name, mime: f.mime, size: f.size, kind: f.kind })),
    done: false,
  };
  const trace = [];
  store.pruneSessions(7).catch(() => {});
  const out = await loop(state, trace, t0);
  out.attachments = state.attachments;
  return out;
}

// action=agent_step
async function agentStep(body) {
  const t0 = Date.now();
  const sessionId = String(body.session_id || '').trim();
  if (!sessionId) {
    const e = new Error('session_id لازم است');
    e.status = 400;
    throw e;
  }
  const row = await store.getSession(sessionId);
  if (!row || !row.state) {
    const e = new Error('جلسهٔ ایجنت پیدا نشد');
    e.status = 404;
    throw e;
  }
  const state = row.state;
  const trace = Array.isArray(row.trace) ? row.trace : [];
  if (state.done || !Array.isArray(state.pending) || !state.pending.length) {
    if (state.done) {
      return { ok: true, reply: state.final_reply || '', session_id: sessionId, trace, files: state.saved || [], notify: [] };
    }
    const e = new Error('این جلسه منتظر نتیجهٔ ابزار نیست');
    e.status = 409;
    throw e;
  }

  const given = new Map();
  (Array.isArray(body.results) ? body.results : []).forEach((r) => {
    if (r && r.id != null) given.set(String(r.id), r);
  });

  const results = [...(state.partial_results || [])];
  for (const c of state.pending) {
    const r = given.get(String(c.id));
    if (!r) {
      results.push({ id: c.id, name: c.name, ok: false, error: 'نتیجه‌ای از اپ نرسید' });
      trace.push({ name: c.name, ok: false, summary: 'بدون نتیجه از اپ', step: state.steps });
    } else if (r.ok) {
      results.push({ id: c.id, name: c.name, ok: true, value: r.value });
      trace.push({ name: c.name, ok: true, summary: summarize(r.value), step: state.steps });
    } else {
      results.push({ id: c.id, name: c.name, ok: false, error: String(r.error || 'خطا') });
      trace.push({ name: c.name, ok: false, summary: summarize(r.error || 'خطا'), step: state.steps });
    }
  }
  state.pending = [];
  state.partial_results = [];
  state.messages = Array.isArray(state.messages) ? state.messages : [];
  state.messages.push(resultsMessage(results));
  state.notify = [];
  return loop(state, trace, t0);
}

module.exports = {
  runAgent,
  agentStep,
  skillSteps,
  REMOTE_TOOLS,
  LOCAL_TOOLS,
  MAX_STEPS,
};
```

## فایل 5: `kaixi-bot/supabase/agent.sql`

```sql
-- Kaixi v2.1 — agent tables (run once in Supabase SQL editor)
create extension if not exists pgcrypto;

create table if not exists ai_files (
  id uuid primary key default gen_random_uuid(),
  session_id text,
  name text not null,
  mime text not null,
  size int not null,
  content text,
  created_at timestamptz default now()
);
create index if not exists ai_files_session_idx on ai_files (session_id, created_at desc);

create table if not exists ai_agent_sessions (
  session_id text primary key,
  state jsonb not null default '{}'::jsonb,
  trace jsonb not null default '[]'::jsonb,
  skill_step int default 0,
  updated_at timestamptz default now()
);
create index if not exists ai_agent_sessions_updated_idx on ai_agent_sessions (updated_at);

alter table ai_providers add column if not exists vision boolean default false;

-- Server uses the service key (bypasses RLS); keep anon locked out.
alter table ai_files enable row level security;
alter table ai_agent_sessions enable row level security;
```

## فایل 6: `kaixi-tauri/dist/agent.js`

```js
/* دستیار کیکسی — agent client · attachments · workspace · device access
 * Loaded after app.js (uses: g, call, toast, errMsg, fa, esc, armIa, messagesEl, renderMsg).
 * Plain JS, no framework. */
(function () {
  'use strict';

  const invoke = (cmd, args) => g.core.invoke(cmd, args || {});
  const MAX_FILES = 3;
  const MAX_BYTES = 5 * 1024 * 1024;
  const VALUE_CAP = 8000; // chars of a local tool result sent back to the server

  /* ================================================================
   *  Small UI kit: modal (confirm / viewer / editor)
   * ================================================================ */
  const modal = document.getElementById('modal');
  const modalCard = document.getElementById('modal-card');
  let modalClose = null;

  function closeModal(value) {
    modal.hidden = true;
    modalCard.innerHTML = '';
    const fn = modalClose;
    modalClose = null;
    if (fn) fn(value);
  }
  modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(false); });

  function openModal(html, onClose) {
    if (modalClose) closeModal(false);
    modalCard.innerHTML = html;
    modal.hidden = false;
    modalClose = onClose || null;
  }

  /** Explicit confirmation (delete / SMS / location). Resolves true/false. */
  function confirmDialog(title, bodyHtml, okLabel, danger) {
    return new Promise((resolve) => {
      openModal(`
        <div class="mh"><b>${esc(title)}</b></div>
        <div class="mb">${bodyHtml}</div>
        <div class="btns">
          <button type="button" class="pbtn${danger ? ' danger' : ''}" data-ok>${esc(okLabel || 'تأیید')}</button>
          <button type="button" class="gbtn" data-no>لغو</button>
        </div>`, resolve);
      modalCard.querySelector('[data-ok]').addEventListener('click', () => closeModal(true));
      modalCard.querySelector('[data-no]').addEventListener('click', () => closeModal(false));
    });
  }

  function b64ToText(b64) {
    try {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new TextDecoder('utf-8').decode(bytes);
    } catch (_) { return ''; }
  }
  function textToB64(text) {
    const bytes = new TextEncoder().encode(text);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  function fmtSize(n) {
    n = Number(n) || 0;
    if (n < 1024) return fa(n) + ' بایت';
    if (n < 1024 * 1024) return fa((n / 1024).toFixed(1)) + ' ک.ب';
    return fa((n / 1024 / 1024).toFixed(1)) + ' م.ب';
  }
  const isHtml = (f) => /html/i.test(f.mime || '') || /\.html?$/i.test(f.name || '');
  const isImage = (f) => /^image\//i.test(f.mime || '') || /\.(png|jpe?g|gif|webp)$/i.test(f.name || '');
  const isTextLike = (f) => /^text\/|json|xml|csv|markdown/i.test(f.mime || '') || /\.(txt|md|csv|json|xml|log|html?|js|css)$/i.test(f.name || '');

  /** Viewer: HTML in sandboxed iframe, image as data URL, text/CSV in <pre>. */
  function openViewer(f) {
    let body;
    let text = f.text != null ? f.text : (f.content_b64 && isTextLike(f) ? b64ToText(f.content_b64) : null);
    if (text == null && typeof f.content === 'string' && !String(f.content).startsWith('data:')) text = f.content;
    const dataUrl = f.dataUrl || (typeof f.content === 'string' && f.content.startsWith('data:') ? f.content : null) ||
      (f.content_b64 && isImage(f) ? `data:${f.mime || 'image/jpeg'};base64,${f.content_b64}` : null);

    if (isHtml(f) && text != null) {
      body = '<iframe class="viewer" sandbox="allow-scripts"></iframe>';
    } else if (isImage(f) && dataUrl) {
      body = `<img class="viewer-img" src="${esc(dataUrl)}" alt="${esc(f.name)}">`;
    } else if (text != null) {
      body = `<pre class="viewer-pre">${esc(text)}</pre>`;
    } else {
      body = '<div class="hint">پیش‌نمایش این نوع فایل ممکن نیست.</div>';
    }
    openModal(`
      <div class="mh"><b>📎 ${esc(f.name || 'فایل')}</b><button type="button" class="ib" data-x>✕</button></div>
      <div class="mb">${body}</div>
      <div class="cc"><span>${esc(f.mime || '')}</span><span>${f.size != null ? fmtSize(f.size) : ''}</span></div>`);
    const fr = modalCard.querySelector('iframe.viewer');
    if (fr) fr.srcdoc = text;
    modalCard.querySelector('[data-x]').addEventListener('click', () => closeModal(false));
  }

  /* ================================================================
   *  Notifications (tauri-plugin-notification)
   * ================================================================ */
  async function notify(title, body) {
    try {
      let ok = await invoke('plugin:notification|is_permission_granted');
      if (!ok) ok = (await invoke('plugin:notification|request_permission')) === 'granted';
      if (!ok) return;
      await invoke('plugin:notification|notify', { options: { title: String(title), body: String(body || '') } });
    } catch (e) { /* notifications are best effort */ }
  }

  async function checkTasksDone() {
    try {
      const r = await call('tasks');
      const last = Number(localStorage.getItem('kaixi.tasksSeen') || 0);
      let max = last;
      (r.tasks || []).forEach((t) => {
        const ts = t.last_run ? Date.parse(t.last_run) : 0;
        if (ts > last && last > 0) notify('⏰ ' + t.name, String(t.last_output || '').slice(0, 160));
        if (ts > max) max = ts;
      });
      localStorage.setItem('kaixi.tasksSeen', String(max || Date.now()));
    } catch (_) { /* offline */ }
  }

  /* ================================================================
   *  Attachments (📎)
   * ================================================================ */
  const chipsEl = document.getElementById('att-chips');
  const fileCache = new Map(); // name -> {name,mime,size,content_b64|text|content}
  let pending = [];

  function renderChips() {
    chipsEl.innerHTML = '';
    chipsEl.hidden = !pending.length;
    pending.forEach((f, i) => {
      const c = document.createElement('span');
      c.className = 'achip';
      c.innerHTML = `📎 <span class="an">${esc(f.name)}</span><small>${fmtSize(f.size)}</small><button type="button" title="حذف">✕</button>`;
      c.querySelector('.an').addEventListener('click', () => openViewer(f));
      c.querySelector('button').addEventListener('click', () => { pending.splice(i, 1); renderChips(); });
      chipsEl.appendChild(c);
    });
  }

  function addFiles(list) {
    for (const f of list || []) {
      if (pending.length >= MAX_FILES) { toast(`حداکثر ${fa(MAX_FILES)} پیوست`, 'error'); break; }
      if (Number(f.size) > MAX_BYTES) { toast(`«${f.name}» بیشتر از ۵ مگابایت است`, 'error'); continue; }
      pending.push({ name: f.name, mime: f.mime || 'application/octet-stream', size: Number(f.size) || 0, content_b64: f.content_b64 });
    }
    renderChips();
  }

  async function pickAttachments() {
    try {
      const r = await invoke('device', { method: 'pickFiles', args: { multiple: true } });
      addFiles(r.files);
    } catch (e) { toast(errMsg(e), 'error'); }
  }
  async function captureAttachment() {
    try {
      const r = await invoke('device', { method: 'cameraCapture', args: {} });
      addFiles([r]);
    } catch (e) { toast(errMsg(e), 'error'); }
  }

  const attachBtn = document.getElementById('btn-attach');
  let attTimer = null, attLong = false;
  attachBtn.addEventListener('pointerdown', () => {
    attLong = false;
    attTimer = setTimeout(() => { attLong = true; captureAttachment(); }, 650);
  });
  attachBtn.addEventListener('pointerup', () => {
    clearTimeout(attTimer);
    if (!attLong) pickAttachments();
  });
  attachBtn.addEventListener('pointerleave', () => clearTimeout(attTimer));

  /** Adds clickable «📎 name» chips under a message element. */
  function decorate(msgEl, names) {
    if (!names || !names.length) return;
    const wrap = document.createElement('div');
    wrap.className = 'attchips inmsg';
    names.forEach((n) => {
      const c = document.createElement('span');
      c.className = 'achip';
      c.innerHTML = `📎 <span class="an">${esc(n.name || n)}</span>`;
      c.addEventListener('click', async () => {
        const name = n.name || n;
        if (fileCache.has(name)) return openViewer(fileCache.get(name));
        if (n.id) {
          try {
            const r = await call('file_get', 'POST', { id: n.id });
            fileCache.set(name, r.file);
            return openViewer(r.file);
          } catch (e) { return toast(errMsg(e), 'error'); }
        }
        toast('پیش‌نمایش فقط برای فایل‌های همین نشست در دسترس است', 'error');
      });
      wrap.appendChild(c);
    });
    const ts = msgEl.querySelector('.ts');
    msgEl.insertBefore(wrap, ts);
  }

  /** Splits "[پیوست: name]" tags out of a stored message. */
  function splitTags(content) {
    const names = [];
    const text = String(content || '').replace(/\[پیوست:\s*([^\]]+)\]/g, (_, n) => { names.push(n.trim()); return ''; }).trim();
    return { text, names };
  }

  /* ================================================================
   *  Agent loop (server JSON protocol + local tools)
   * ================================================================ */
  function sessionId() {
    let s = localStorage.getItem('kaixi.session');
    if (!s) {
      s = 'app_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
      localStorage.setItem('kaixi.session', s);
    }
    return s;
  }
  function resetSession() { localStorage.removeItem('kaixi.session'); }

  const TOOL_LABEL = {
    time: 'ساعت', search: 'جستجوی وب', fetch: 'خواندن صفحه', memory_read: 'خواندن حافظه',
    memory_write: 'نوشتن حافظه', skill_read: 'مهارت', task_run: 'اجرای تسک', file_save: 'ذخیرهٔ فایل',
    workspace_list: 'فهرست ورک‌اسپیس', workspace_read: 'خواندن فایل', workspace_write: 'نوشتن فایل',
    workspace_delete: 'حذف فایل', device_contacts: 'مخاطبین', device_info: 'اطلاعات گوشی',
    device_location: 'موقعیت', device_sms_read: 'خواندن پیامک', device_sms_send: 'ارسال پیامک',
    device_clipboard_read: 'خواندن کلیپ‌بورد', device_clipboard_write: 'نوشتن کلیپ‌بورد',
    device_scan: 'اسکنر', file_pick: 'انتخاب فایل',
  };

  function toolCard(t) {
    const d = document.createElement('div');
    d.className = 'msg in';
    d.innerHTML = `<div class="toolcard${t.ok ? '' : ' bad'}">
      <div class="tch"><span class="tcb">${t.ok ? '✅ نتیجهٔ ابزار' : '❌ خطای ابزار'}</span><span class="tcn">
        ${esc(TOOL_LABEL[t.name] || '')} · <code dir="ltr">${esc(t.name)}</code></span></div>
      <div class="tcr">${esc(t.summary || '')}</div>
      ${t.step ? `<div class="tcf">مرحلهٔ ${fa(t.step)}</div>` : ''}
    </div>`;
    return d;
  }

  function clip(v) {
    let s;
    try { s = typeof v === 'string' ? v : JSON.stringify(v); } catch (_) { s = String(v); }
    if (s.length <= VALUE_CAP) return v;
    return s.slice(0, VALUE_CAP) + '…(بریده شد)';
  }

  const dev = (method, args) => invoke('device', { method, args: args || {} });

  async function runLocal(c) {
    const a = c.args || {};
    switch (c.name) {
      case 'workspace_list': return invoke('ws_list', { path: a.path || '' });
      case 'workspace_read': return invoke('ws_read', { path: String(a.path || '') });
      case 'workspace_write': {
        const r = await invoke('ws_write', { path: String(a.path || ''), content: String(a.content == null ? '' : a.content), b64: false });
        if (window.KaixiWS) KaixiWS.refreshIfOpen();
        return r;
      }
      case 'workspace_delete': {
        const ok = await confirmDialog('حذف فایل', `دستیار می‌خواهد <b dir="ltr">${esc(a.path || '')}</b> را حذف کند.`, 'حذف کن', true);
        if (!ok) throw new Error('کاربر حذف را رد کرد');
        const r = await invoke('ws_delete', { path: String(a.path || '') });
        if (window.KaixiWS) KaixiWS.refreshIfOpen();
        return r;
      }
      case 'device_contacts': return dev('contacts', { query: a.query || '', limit: a.limit || 50 });
      case 'device_info': return dev('deviceInfo');
      case 'device_location': {
        const ok = await confirmDialog('ارسال موقعیت', 'دستیار می‌خواهد موقعیت فعلی گوشی را بخواند و به سرور بفرستد.', 'اجازه بده', false);
        if (!ok) throw new Error('کاربر ارسال موقعیت را رد کرد');
        return dev('location');
      }
      case 'device_sms_read': return dev('smsRead', { limit: a.limit || 10 });
      case 'device_sms_send': {
        const ok = await confirmDialog('ارسال پیامک',
          `گیرنده: <b dir="ltr">${esc(a.to || '')}</b><pre class="viewer-pre">${esc(a.body || '')}</pre>`, 'ارسال پیامک', true);
        if (!ok) throw new Error('کاربر ارسال پیامک را رد کرد');
        return dev('smsSend', { to: String(a.to || ''), body: String(a.body || '') });
      }
      case 'device_clipboard_read': return dev('clipboardRead');
      case 'device_clipboard_write': return dev('clipboardWrite', { text: String(a.text || '') });
      case 'device_scan': {
        const r = await invoke('plugin:barcode-scanner|scan', { windowed: false, formats: [] });
        return { value: r.content, format: r.format };
      }
      case 'file_pick': {
        const r = await dev('pickFiles', { multiple: false });
        return (r.files || []).map((f) => {
          fileCache.set(f.name, f);
          return { name: f.name, mime: f.mime, size: f.size, text: isTextLike(f) ? b64ToText(f.content_b64).slice(0, 6000) : undefined };
        });
      }
      default: throw new Error('ابزار محلی ناشناخته: ' + c.name);
    }
  }

  /**
   * Sends a message through action=agent and drives the local-tool round
   * trips (action=agent_step) until a final reply arrives.
   * holder = the assistant placeholder message element (from renderMsg).
   */
  async function send(text, holder) {
    const atts = pending.slice();
    pending = [];
    renderChips();
    atts.forEach((f) => fileCache.set(f.name, f));
    const sid = sessionId();
    let shown = 0;
    const showTrace = (trace) => {
      (trace || []).slice(shown).forEach((t) => messagesEl.insertBefore(toolCard(t), holder));
      shown = (trace || []).length;
      messagesEl.scrollTop = messagesEl.scrollHeight;
    };

    let r = await call('agent', 'POST', {
      text,
      session_id: sid,
      attachments: atts.map((f) => ({ name: f.name, mime: f.mime, size: f.size, content_b64: f.content_b64 })),
    });
    if (r.ok === false) throw new Error(r.error || 'خطا');
    showTrace(r.trace);

    let guard = 0;
    while (r.pending && guard++ < 8) {
      const results = [];
      for (const c of r.local_calls || []) {
        holder.querySelector('.bub').textContent = `در حال اجرای «${TOOL_LABEL[c.name] || c.name}» روی گوشی…`;
        try {
          results.push({ id: c.id, ok: true, value: clip(await runLocal(c)) });
        } catch (e) {
          results.push({ id: c.id, ok: false, error: errMsg(e) });
        }
      }
      holder.querySelector('.bub').textContent = '…';
      r = await call('agent_step', 'POST', { session_id: r.session_id || sid, results });
      if (r.ok === false) throw new Error(r.error || 'خطا');
      showTrace(r.trace);
    }

    holder.querySelector('.bub').textContent = r.reply || '…';
    if (r.files && r.files.length) decorate(holder, r.files);
    (r.notify || []).forEach((n) => notify(n.title, n.body));
    messagesEl.scrollTop = messagesEl.scrollHeight;
    return r;
  }

  /* ================================================================
   *  Workspace tab
   * ================================================================ */
  const wsList = document.getElementById('ws-list');
  const wsCrumbs = document.getElementById('ws-crumbs');
  let cwd = '';

  function crumbs() {
    wsCrumbs.innerHTML = '';
    const parts = cwd ? cwd.split('/') : [];
    const mk = (label, path) => {
      const s = document.createElement('span');
      s.textContent = label;
      s.addEventListener('click', () => { cwd = path; load(); });
      wsCrumbs.appendChild(s);
    };
    mk('ورک‌اسپیس', '');
    parts.forEach((p, i) => {
      const sep = document.createElement('i');
      sep.textContent = '‹';
      wsCrumbs.appendChild(sep);
      mk(p, parts.slice(0, i + 1).join('/'));
    });
  }

  const FOLDER_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4h4l3 3h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2"/></svg>';
  const FILE_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M17 21H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2z"/></svg>';
  const TRASH_SVG = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>';

  function fmtDate(ms) {
    if (!ms) return '—';
    const d = new Date(ms);
    return fa(d.toLocaleDateString('fa-IR')) + ' ' + fa(String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'));
  }

  function itemCard(it) {
    const d = document.createElement('div');
    d.className = 'card wsrow';
    d.innerHTML = `
      <div class="ch">
        <div class="emo ${it.is_dir ? 'dir' : ''}">${it.is_dir ? FOLDER_SVG : FILE_SVG}</div>
        <div class="cht"><b dir="auto">${esc(it.name)}</b>
          <span class="muted sm">${it.is_dir ? 'پوشه' : fmtSize(it.size)} · ${fmtDate(it.modified)}</span></div>
        <button type="button" class="ia del" hidden title="حذف">${TRASH_SVG}</button>
      </div>`;
    const delBtn = d.querySelector('.ia.del');
    let t = null, long = false;
    d.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.ia')) return;
      long = false;
      t = setTimeout(() => {
        long = true;
        delBtn.hidden = false;
        armIa(delBtn, () => {});
        setTimeout(() => { if (delBtn.dataset.armed !== '1') delBtn.hidden = true; }, 3100);
        toast('برای حذف، آیکن قرمز را بزنید', 'error');
      }, 650);
    });
    d.addEventListener('pointerup', (e) => {
      clearTimeout(t);
      if (long || e.target.closest('.ia')) return;
      if (it.is_dir) { cwd = it.path; load(); } else openFile(it.path);
    });
    d.addEventListener('pointerleave', () => clearTimeout(t));
    delBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (delBtn.dataset.armed !== '1') { delBtn.hidden = true; return; }
      delBtn.dataset.armed = '';
      delBtn.classList.remove('armed');
      try { await invoke('ws_delete', { path: it.path }); toast('حذف شد', 'ok'); load(); }
      catch (err) { toast(errMsg(err), 'error'); }
    });
    return d;
  }

  async function load() {
    crumbs();
    try {
      const r = await invoke('ws_list', { path: cwd });
      wsList.innerHTML = '';
      (r.items || []).forEach((it) => wsList.appendChild(itemCard(it)));
      if (!(r.items || []).length) wsList.innerHTML = '<div class="hint">این پوشه خالی است — با + فایل یا پوشه بساز.</div>';
    } catch (e) {
      wsList.innerHTML = `<div class="hint">${esc(errMsg(e))}</div>`;
    }
  }

  async function openFile(path) {
    let f;
    try { f = await invoke('ws_read', { path }); } catch (e) { toast(errMsg(e), 'error'); return; }
    if (f.b64 != null) {
      if (isImage(f)) return openViewer({ name: f.name, mime: f.mime, size: f.size, content_b64: f.b64 });
      openModal(`
        <div class="mh"><b>${esc(f.name)}</b><button type="button" class="ib" data-x>✕</button></div>
        <div class="mb"><div class="hint">فایل باینری است (${fmtSize(f.size)}) و قابل ویرایش متنی نیست.</div></div>
        <div class="btns"><button type="button" class="pbtn" data-share>اشتراک‌گذاری</button></div>`);
      bindBinary(f);
      return;
    }
    openModal(`
      <div class="mh"><b dir="auto">${esc(f.name)}</b><button type="button" class="ib" data-x>✕</button></div>
      <textarea class="ta editor" spellcheck="false" dir="auto"></textarea>
      <div class="cc"><span>${esc(f.mime)}</span><span data-n></span></div>
      <div class="btns">
        <button type="button" class="pbtn" data-save>ذخیره</button>
        ${isHtml(f) ? '<button type="button" class="gbtn" data-prev>پیش‌نمایش</button>' : ''}
        <button type="button" class="gbtn" data-share>اشتراک</button>
      </div>`);
    const ta = modalCard.querySelector('textarea');
    const n = modalCard.querySelector('[data-n]');
    ta.value = f.text;
    const upd = () => { n.textContent = fa(ta.value.length) + ' نویسه'; };
    upd();
    ta.addEventListener('input', upd);
    modalCard.querySelector('[data-x]').addEventListener('click', () => closeModal(false));
    modalCard.querySelector('[data-save]').addEventListener('click', async () => {
      try { await invoke('ws_write', { path, content: ta.value, b64: false }); toast('ذخیره شد', 'ok'); load(); }
      catch (e) { toast(errMsg(e), 'error'); }
    });
    const prev = modalCard.querySelector('[data-prev]');
    if (prev) prev.addEventListener('click', () => openViewer({ name: f.name, mime: f.mime, size: ta.value.length, text: ta.value }));
    modalCard.querySelector('[data-share]').addEventListener('click', async () => {
      try { await dev('shareFile', { name: f.name, mime: f.mime, text: ta.value }); }
      catch (e) { toast(errMsg(e), 'error'); }
    });
  }
  function bindBinary(f) {
    modalCard.querySelector('[data-x]').addEventListener('click', () => closeModal(false));
    modalCard.querySelector('[data-share]').addEventListener('click', async () => {
      try { await dev('shareFile', { name: f.name, mime: f.mime, content_b64: f.b64 }); }
      catch (e) { toast(errMsg(e), 'error'); }
    });
  }

  document.getElementById('ws-add').addEventListener('click', () => {
    openModal(`
      <div class="mh"><b>مورد جدید در «${esc(cwd || 'ورک‌اسپیس')}»</b></div>
      <div class="fin"><label>نام</label><div><input id="ws-new-name" dir="auto" placeholder="note.md"></div></div>
      <div class="btns">
        <button type="button" class="pbtn" data-file>فایل جدید</button>
        <button type="button" class="gbtn" data-dir>پوشهٔ جدید</button>
      </div>`);
    const inp = modalCard.querySelector('#ws-new-name');
    inp.focus();
    const full = () => {
      const nm = inp.value.trim();
      if (!nm) { toast('نام لازم است', 'error'); return null; }
      return (cwd ? cwd + '/' : '') + nm;
    };
    modalCard.querySelector('[data-file]').addEventListener('click', async () => {
      const p = full(); if (!p) return;
      try { await invoke('ws_write', { path: p, content: '', b64: false }); closeModal(true); load(); openFile(p); }
      catch (e) { toast(errMsg(e), 'error'); }
    });
    modalCard.querySelector('[data-dir]').addEventListener('click', async () => {
      const p = full(); if (!p) return;
      try { await invoke('ws_mkdir', { path: p }); closeModal(true); load(); }
      catch (e) { toast(errMsg(e), 'error'); }
    });
  });
  document.getElementById('ws-refresh').addEventListener('click', load);

  window.KaixiWS = {
    load,
    refreshIfOpen() {
      const s = document.getElementById('screen-workspace');
      if (s && s.classList.contains('on')) load();
    },
  };

  /* ================================================================
   *  Device cards (tools tab)
   * ================================================================ */
  function showResult(title, text) {
    openModal(`
      <div class="mh"><b>${esc(title)}</b><button type="button" class="ib" data-x>✕</button></div>
      <pre class="viewer-pre">${esc(text)}</pre>`);
    modalCard.querySelector('[data-x]').addEventListener('click', () => closeModal(false));
  }

  document.getElementById('dev-contacts').addEventListener('click', async () => {
    const q = prompt('جستجوی مخاطب (خالی = همه):', '');
    if (q === null) return;
    try {
      const r = await dev('contacts', { query: q.trim(), limit: 100 });
      const lines = (r.contacts || []).map((c) => `${c.name}: ${(c.phones || []).join('، ')}`);
      showResult('مخاطبین', lines.length ? lines.join('\n') : 'مخاطبی پیدا نشد.');
    } catch (e) { toast(errMsg(e), 'error'); }
  });
  document.getElementById('dev-location').addEventListener('click', async () => {
    try {
      const r = await dev('location');
      showResult('موقعیت فعلی', `عرض: ${r.lat}\nطول: ${r.lon}\nدقت: ${Math.round(r.acc)} متر\nhttps://www.openstreetmap.org/?mlat=${r.lat}&mlon=${r.lon}#map=16/${r.lat}/${r.lon}`);
    } catch (e) { toast(errMsg(e), 'error'); }
  });
  document.getElementById('dev-scan').addEventListener('click', async () => {
    try {
      const r = await invoke('plugin:barcode-scanner|scan', { windowed: false, formats: [] });
      showResult('نتیجهٔ اسکن', `${r.content}\n\n(${r.format})`);
      try { await dev('clipboardWrite', { text: String(r.content || '') }); toast('در کلیپ‌بورد کپی شد', 'ok'); } catch (_) { /* optional */ }
    } catch (e) { toast(errMsg(e), 'error'); }
  });
  document.getElementById('dev-clipboard').addEventListener('click', async () => {
    try {
      const r = await dev('clipboardRead');
      showResult('کلیپ‌بورد', r.text || '(خالی)');
    } catch (e) { toast(errMsg(e), 'error'); }
  });
  document.getElementById('dev-info').addEventListener('click', async () => {
    try {
      const r = await dev('deviceInfo');
      showResult('اطلاعات گوشی', `برند: ${r.brand}\nمدل: ${r.model}\nاندروید: ${r.android} (SDK ${r.sdk})\nباتری: ${r.battery}٪ ${r.plugged ? '(در حال شارژ)' : ''}`);
    } catch (e) { toast(errMsg(e), 'error'); }
  });

  /* ================================================================
   *  Public API for app.js
   * ================================================================ */
  window.KaixiAgent = { send, decorate, splitTags, resetSession, notify, openViewer, confirmDialog, hasPending: () => pending.length > 0 };

  /* پیام‌هایی که پیش از بارگذاری این فایل رندر شدند */
  document.querySelectorAll('.msg[data-att]').forEach((m) => {
    try { decorate(m, JSON.parse(m.dataset.att)); } catch (_) { /* ignore */ }
    delete m.dataset.att;
  });
  new MutationObserver(() => {
    document.querySelectorAll('.msg[data-att]').forEach((m) => {
      try { decorate(m, JSON.parse(m.dataset.att)); } catch (_) { /* ignore */ }
      delete m.dataset.att;
    });
  }).observe(messagesEl, { childList: true });

  checkTasksDone();
})();
```

## فایل 7: `kaixi-tauri/src-tauri/gen/android/app/src/main/java/com/mahan/kaixi/DevicePlugin.kt`

```kotlin
package com.mahan.kaixi

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.ContactsContract
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.telephony.SmsManager
import android.util.Base64
import androidx.activity.result.ActivityResult
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.ByteArrayOutputStream
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Native bridge for "دستیار کیکسی".
 * Registered from Rust (lib.rs -> register_android_plugin("com.mahan.kaixi", "DevicePlugin"))
 * and called with run_mobile_plugin(<command>, args).
 */
@TauriPlugin(
    permissions = [
        Permission(strings = [Manifest.permission.READ_CONTACTS], alias = "contacts"),
        Permission(strings = [Manifest.permission.READ_SMS], alias = "smsRead"),
        Permission(strings = [Manifest.permission.SEND_SMS], alias = "smsSend"),
        Permission(
            strings = [Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION],
            alias = "location"
        ),
        Permission(strings = [Manifest.permission.CAMERA], alias = "camera")
    ]
)
class DevicePlugin(private val activity: Activity) : Plugin(activity) {

    companion object {
        const val MAX_BYTES = 5L * 1024 * 1024
        const val MAX_FILES = 3
    }

    private val main = Handler(Looper.getMainLooper())
    private var pendingCaptureUri: Uri? = null

    private fun bg(invoke: Invoke, block: () -> Unit) {
        Thread {
            try {
                block()
            } catch (e: Exception) {
                invoke.reject(e.message ?: "خطای ناشناخته")
            }
        }.start()
    }

    /** Ask for the alias' permission if needed; returns true when already granted. */
    private fun ensure(invoke: Invoke, alias: String, callback: String): Boolean {
        if (Permissions.check(activity, alias)) return true
        requestPermissionForAlias(alias, invoke, callback)
        return false
    }

    /* ------------------------------------------------ permissions */

    @Command
    fun checkPerm(invoke: Invoke) {
        val alias = invoke.getArgs().optString("alias", "")
        val ret = JSObject()
        ret.put("alias", alias)
        ret.put("granted", Permissions.check(activity, alias))
        ret.put("label", Permissions.label(alias))
        invoke.resolve(ret)
    }

    @Command
    fun requestPerm(invoke: Invoke) {
        val alias = invoke.getArgs().optString("alias", "")
        val requestable = setOf(
            Permissions.CONTACTS, Permissions.SMS_READ, Permissions.SMS_SEND,
            Permissions.LOCATION, Permissions.CAMERA
        )
        if (!requestable.contains(alias)) {
            invoke.reject("مجوز ناشناخته: $alias")
            return
        }
        if (Permissions.check(activity, alias)) {
            val ret = JSObject()
            ret.put("alias", alias)
            ret.put("granted", true)
            invoke.resolve(ret)
            return
        }
        requestPermissionForAlias(alias, invoke, "requestPermResult")
    }

    @PermissionCallback
    private fun requestPermResult(invoke: Invoke) {
        val alias = invoke.getArgs().optString("alias", "")
        val granted = Permissions.check(activity, alias)
        if (!granted) {
            invoke.reject(Permissions.deniedMessage(alias))
            return
        }
        val ret = JSObject()
        ret.put("alias", alias)
        ret.put("granted", true)
        invoke.resolve(ret)
    }

    /* ------------------------------------------------ contacts */

    @Command
    fun contacts(invoke: Invoke) {
        if (!ensure(invoke, Permissions.CONTACTS, "contactsPerm")) return
        doContacts(invoke)
    }

    @PermissionCallback
    private fun contactsPerm(invoke: Invoke) {
        if (Permissions.check(activity, Permissions.CONTACTS)) doContacts(invoke)
        else invoke.reject(Permissions.deniedMessage(Permissions.CONTACTS))
    }

    private fun doContacts(invoke: Invoke) = bg(invoke) {
        val args = invoke.getArgs()
        val query = args.optString("query", "").trim()
        val limit = args.optInt("limit", 50).coerceIn(1, 200)
        val uri = ContactsContract.CommonDataKinds.Phone.CONTENT_URI
        val projection = arrayOf(
            ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME,
            ContactsContract.CommonDataKinds.Phone.NUMBER
        )
        val selection = if (query.isNotEmpty()) "${ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME} LIKE ?" else null
        val selArgs = if (query.isNotEmpty()) arrayOf("%$query%") else null
        val map = LinkedHashMap<String, MutableList<String>>()
        activity.contentResolver.query(
            uri, projection, selection, selArgs,
            "${ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME} ASC"
        )?.use { c ->
            val iName = c.getColumnIndex(ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME)
            val iNum = c.getColumnIndex(ContactsContract.CommonDataKinds.Phone.NUMBER)
            while (c.moveToNext()) {
                val name = if (iName >= 0) c.getString(iName) ?: "" else ""
                val num = if (iNum >= 0) c.getString(iNum) ?: "" else ""
                if (name.isEmpty()) continue
                val list = map.getOrPut(name) { mutableListOf() }
                val clean = num.replace(" ", "").replace("-", "")
                if (clean.isNotEmpty() && !list.contains(clean)) list.add(clean)
                if (map.size >= limit && !map.containsKey(name)) break
            }
        }
        val arr = JSArray()
        for ((name, phones) in map.entries.take(limit)) {
            val o = JSObject()
            o.put("name", name)
            val p = JSArray()
            phones.forEach { p.put(it) }
            o.put("phones", p)
            arr.put(o)
        }
        val ret = JSObject()
        ret.put("contacts", arr)
        invoke.resolve(ret)
    }

    /* ------------------------------------------------ SMS */

    @Command
    fun smsRead(invoke: Invoke) {
        if (!ensure(invoke, Permissions.SMS_READ, "smsReadPerm")) return
        doSmsRead(invoke)
    }

    @PermissionCallback
    private fun smsReadPerm(invoke: Invoke) {
        if (Permissions.check(activity, Permissions.SMS_READ)) doSmsRead(invoke)
        else invoke.reject(Permissions.deniedMessage(Permissions.SMS_READ))
    }

    private fun doSmsRead(invoke: Invoke) = bg(invoke) {
        val limit = invoke.getArgs().optInt("limit", 10).coerceIn(1, 100)
        val arr = JSArray()
        activity.contentResolver.query(
            Uri.parse("content://sms/inbox"),
            arrayOf("address", "body", "date"),
            null, null, "date DESC"
        )?.use { c ->
            val iFrom = c.getColumnIndex("address")
            val iBody = c.getColumnIndex("body")
            val iDate = c.getColumnIndex("date")
            var n = 0
            while (c.moveToNext() && n < limit) {
                val o = JSObject()
                o.put("from", if (iFrom >= 0) c.getString(iFrom) ?: "" else "")
                o.put("body", if (iBody >= 0) c.getString(iBody) ?: "" else "")
                o.put("date", if (iDate >= 0) c.getLong(iDate) else 0L)
                arr.put(o)
                n++
            }
        }
        val ret = JSObject()
        ret.put("items", arr)
        invoke.resolve(ret)
    }

    /** Must only be called after explicit user confirmation in the UI. */
    @Command
    fun smsSend(invoke: Invoke) {
        if (!ensure(invoke, Permissions.SMS_SEND, "smsSendPerm")) return
        doSmsSend(invoke)
    }

    @PermissionCallback
    private fun smsSendPerm(invoke: Invoke) {
        if (Permissions.check(activity, Permissions.SMS_SEND)) doSmsSend(invoke)
        else invoke.reject(Permissions.deniedMessage(Permissions.SMS_SEND))
    }

    @Suppress("DEPRECATION")
    private fun doSmsSend(invoke: Invoke) = bg(invoke) {
        val args = invoke.getArgs()
        val to = args.optString("to", "").trim()
        val body = args.optString("body", "")
        if (to.isEmpty() || body.isEmpty()) {
            invoke.reject("شماره و متن پیامک لازم است")
            return@bg
        }
        val sms: SmsManager = if (Build.VERSION.SDK_INT >= 31) {
            activity.getSystemService(SmsManager::class.java)
        } else {
            SmsManager.getDefault()
        }
        val parts = sms.divideMessage(body)
        sms.sendMultipartTextMessage(to, null, parts, null, null)
        val ret = JSObject()
        ret.put("sent", true)
        ret.put("to", to)
        ret.put("parts", parts.size)
        invoke.resolve(ret)
    }

    /* ------------------------------------------------ location */

    @Command
    fun location(invoke: Invoke) {
        if (!ensure(invoke, Permissions.LOCATION, "locationPerm")) return
        doLocation(invoke)
    }

    @PermissionCallback
    private fun locationPerm(invoke: Invoke) {
        if (Permissions.check(activity, Permissions.LOCATION)) doLocation(invoke)
        else invoke.reject(Permissions.deniedMessage(Permissions.LOCATION))
    }

    private fun locJson(l: Location): JSObject {
        val o = JSObject()
        o.put("lat", l.latitude)
        o.put("lon", l.longitude)
        o.put("acc", l.accuracy.toDouble())
        o.put("time", l.time)
        o.put("provider", l.provider ?: "")
        return o
    }

    @SuppressLint("MissingPermission")
    @Suppress("DEPRECATION")
    private fun doLocation(invoke: Invoke) {
        val lm = activity.getSystemService(Context.LOCATION_SERVICE) as LocationManager
        val providers = listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER, LocationManager.PASSIVE_PROVIDER)
            .filter { runCatching { lm.isProviderEnabled(it) }.getOrDefault(false) }
        if (providers.isEmpty()) {
            invoke.reject("موقعیت‌یابی گوشی خاموش است؛ آن را از تنظیمات روشن کنید.")
            return
        }
        var best: Location? = null
        for (p in providers) {
            val l = runCatching { lm.getLastKnownLocation(p) }.getOrNull() ?: continue
            if (best == null || l.time > best!!.time) best = l
        }
        val fresh = best != null && System.currentTimeMillis() - best!!.time < 2 * 60 * 1000
        if (fresh) {
            invoke.resolve(locJson(best!!))
            return
        }
        val done = AtomicBoolean(false)
        val provider = if (providers.contains(LocationManager.NETWORK_PROVIDER)) LocationManager.NETWORK_PROVIDER else providers.first()
        val fallback = best
        main.post {
            try {
                if (Build.VERSION.SDK_INT >= 30) {
                    lm.getCurrentLocation(provider, null, activity.mainExecutor) { l ->
                        if (done.compareAndSet(false, true)) {
                            when {
                                l != null -> invoke.resolve(locJson(l))
                                fallback != null -> invoke.resolve(locJson(fallback))
                                else -> invoke.reject("موقعیت پیدا نشد؛ کمی بعد دوباره تلاش کنید.")
                            }
                        }
                    }
                } else {
                    val listener = object : LocationListener {
                        override fun onLocationChanged(l: Location) {
                            if (done.compareAndSet(false, true)) invoke.resolve(locJson(l))
                            lm.removeUpdates(this)
                        }
                        override fun onStatusChanged(p: String?, s: Int, e: Bundle?) {}
                        override fun onProviderEnabled(p: String) {}
                        override fun onProviderDisabled(p: String) {}
                    }
                    lm.requestSingleUpdate(provider, listener, Looper.getMainLooper())
                    main.postDelayed({ lm.removeUpdates(listener) }, 21000)
                }
            } catch (e: Exception) {
                if (done.compareAndSet(false, true)) invoke.reject(e.message ?: "خطای موقعیت")
            }
        }
        main.postDelayed({
            if (done.compareAndSet(false, true)) {
                if (fallback != null) invoke.resolve(locJson(fallback))
                else invoke.reject("زمان یافتن موقعیت تمام شد؛ در فضای باز دوباره تلاش کنید.")
            }
        }, 20000)
    }

    /* ------------------------------------------------ device info */

    @Command
    fun deviceInfo(invoke: Invoke) {
        val ret = JSObject()
        ret.put("brand", Build.BRAND ?: "")
        ret.put("manufacturer", Build.MANUFACTURER ?: "")
        ret.put("model", Build.MODEL ?: "")
        ret.put("android", Build.VERSION.RELEASE ?: "")
        ret.put("sdk", Build.VERSION.SDK_INT)
        val bi = activity.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        var pct = -1
        var plugged = false
        if (bi != null) {
            val level = bi.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
            val scale = bi.getIntExtra(BatteryManager.EXTRA_SCALE, -1)
            if (level >= 0 && scale > 0) pct = (level * 100) / scale
            plugged = bi.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0
        }
        if (pct < 0) {
            val bm = activity.getSystemService(Context.BATTERY_SERVICE) as BatteryManager
            pct = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
        }
        ret.put("battery", pct)
        ret.put("plugged", plugged)
        invoke.resolve(ret)
    }

    /* ------------------------------------------------ clipboard */

    @Command
    fun clipboardRead(invoke: Invoke) {
        main.post {
            try {
                val cm = activity.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                val clip = cm.primaryClip
                val text = if (clip != null && clip.itemCount > 0) clip.getItemAt(0).coerceToText(activity)?.toString() ?: "" else ""
                val ret = JSObject()
                ret.put("text", text)
                invoke.resolve(ret)
            } catch (e: Exception) {
                invoke.reject(e.message ?: "خطای کلیپ‌بورد")
            }
        }
    }

    @Command
    fun clipboardWrite(invoke: Invoke) {
        val text = invoke.getArgs().optString("text", "")
        main.post {
            try {
                val cm = activity.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                cm.setPrimaryClip(ClipData.newPlainText("kaixi", text))
                val ret = JSObject()
                ret.put("ok", true)
                invoke.resolve(ret)
            } catch (e: Exception) {
                invoke.reject(e.message ?: "خطای کلیپ‌بورد")
            }
        }
    }

    /* ------------------------------------------------ file picker */

    @Command
    fun pickFiles(invoke: Invoke) {
        val args = invoke.getArgs()
        val multiple = args.optBoolean("multiple", true)
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple)
            putExtra(
                Intent.EXTRA_MIME_TYPES,
                arrayOf("text/*", "image/*", "application/pdf", "application/json", "text/csv", "text/html")
            )
        }
        startActivityForResult(invoke, intent, "pickFilesResult")
    }

    @ActivityCallback
    private fun pickFilesResult(invoke: Invoke, result: ActivityResult) {
        if (result.resultCode != Activity.RESULT_OK || result.data == null) {
            invoke.reject("انتخاب فایل لغو شد")
            return
        }
        val data = result.data!!
        val uris = mutableListOf<Uri>()
        val clip = data.clipData
        if (clip != null) {
            for (i in 0 until clip.itemCount) uris.add(clip.getItemAt(i).uri)
        } else {
            data.data?.let { uris.add(it) }
        }
        if (uris.isEmpty()) {
            invoke.reject("فایلی انتخاب نشد")
            return
        }
        if (uris.size > MAX_FILES) {
            invoke.reject("حداکثر $MAX_FILES فایل قابل انتخاب است")
            return
        }
        bg(invoke) {
            val arr = JSArray()
            for (u in uris) arr.put(readUri(u))
            val ret = JSObject()
            ret.put("files", arr)
            invoke.resolve(ret)
        }
    }

    private fun readUri(u: Uri): JSObject {
        var name = u.lastPathSegment ?: "file"
        var size = -1L
        activity.contentResolver.query(u, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                val iN = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                val iS = c.getColumnIndex(OpenableColumns.SIZE)
                if (iN >= 0) name = c.getString(iN) ?: name
                if (iS >= 0 && !c.isNull(iS)) size = c.getLong(iS)
            }
        }
        if (size > MAX_BYTES) throw IllegalStateException("فایل «$name» بیشتر از ۵ مگابایت است")
        val bytes = activity.contentResolver.openInputStream(u)?.use { input ->
            val out = ByteArrayOutputStream()
            val buf = ByteArray(64 * 1024)
            var total = 0L
            while (true) {
                val n = input.read(buf)
                if (n <= 0) break
                total += n
                if (total > MAX_BYTES) throw IllegalStateException("فایل «$name» بیشتر از ۵ مگابایت است")
                out.write(buf, 0, n)
            }
            out.toByteArray()
        } ?: throw IllegalStateException("خواندن «$name» ممکن نشد")
        val o = JSObject()
        o.put("name", name)
        o.put("mime", activity.contentResolver.getType(u) ?: "application/octet-stream")
        o.put("size", bytes.size)
        o.put("uri", u.toString())
        o.put("content_b64", Base64.encodeToString(bytes, Base64.NO_WRAP))
        return o
    }

    /* ------------------------------------------------ camera */

    @Command
    fun cameraCapture(invoke: Invoke) {
        if (!ensure(invoke, Permissions.CAMERA, "cameraPerm")) return
        doCamera(invoke)
    }

    @PermissionCallback
    private fun cameraPerm(invoke: Invoke) {
        if (Permissions.check(activity, Permissions.CAMERA)) doCamera(invoke)
        else invoke.reject(Permissions.deniedMessage(Permissions.CAMERA))
    }

    private fun doCamera(invoke: Invoke) {
        val intent = Intent(MediaStore.ACTION_IMAGE_CAPTURE)
        pendingCaptureUri = null
        if (Build.VERSION.SDK_INT >= 29) {
            val values = ContentValues().apply {
                put(MediaStore.Images.Media.DISPLAY_NAME, "kaixi_${System.currentTimeMillis()}.jpg")
                put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg")
                put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/Kaixi")
            }
            val uri = activity.contentResolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
            if (uri != null) {
                pendingCaptureUri = uri
                intent.putExtra(MediaStore.EXTRA_OUTPUT, uri)
                intent.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
        }
        startActivityForResult(invoke, intent, "cameraResult")
    }

    @ActivityCallback
    @Suppress("DEPRECATION")
    private fun cameraResult(invoke: Invoke, result: ActivityResult) {
        val uri = pendingCaptureUri
        pendingCaptureUri = null
        if (result.resultCode != Activity.RESULT_OK) {
            if (uri != null) runCatching { activity.contentResolver.delete(uri, null, null) }
            invoke.reject("عکس گرفته نشد")
            return
        }
        bg(invoke) {
            if (uri != null) {
                val o = readUri(uri)
                o.put("path", uri.toString())
                invoke.resolve(o)
            } else {
                // API < 29: only a thumbnail bitmap is returned.
                val bmp = result.data?.extras?.get("data") as? Bitmap
                    ?: throw IllegalStateException("تصویری دریافت نشد")
                val out = ByteArrayOutputStream()
                bmp.compress(Bitmap.CompressFormat.JPEG, 90, out)
                val bytes = out.toByteArray()
                val o = JSObject()
                o.put("name", "kaixi_${System.currentTimeMillis()}.jpg")
                o.put("mime", "image/jpeg")
                o.put("size", bytes.size)
                o.put("path", "")
                o.put("content_b64", Base64.encodeToString(bytes, Base64.NO_WRAP))
                invoke.resolve(o)
            }
        }
    }

    /* ------------------------------------------------ share */

    @Command
    fun shareFile(invoke: Invoke) {
        val args = invoke.getArgs()
        val name = args.optString("name", "file.txt")
        val mime = args.optString("mime", "text/plain")
        val text = if (args.has("text")) args.optString("text", "") else null
        val b64 = if (args.has("content_b64")) args.optString("content_b64", "") else null
        bg(invoke) {
            val bytes: ByteArray = when {
                b64 != null && b64.isNotEmpty() -> Base64.decode(b64, Base64.DEFAULT)
                text != null -> text.toByteArray(Charsets.UTF_8)
                else -> throw IllegalStateException("محتوایی برای اشتراک نیست")
            }
            val send = Intent(Intent.ACTION_SEND)
            if (Build.VERSION.SDK_INT >= 29) {
                val values = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, name)
                    put(MediaStore.Downloads.MIME_TYPE, mime)
                    put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Kaixi")
                }
                val uri = activity.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                    ?: throw IllegalStateException("ساخت فایل اشتراک ممکن نشد")
                activity.contentResolver.openOutputStream(uri)?.use { it.write(bytes) }
                send.type = mime
                send.putExtra(Intent.EXTRA_STREAM, uri)
                send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            } else {
                if (!mime.startsWith("text/") && text == null) {
                    throw IllegalStateException("اشتراک فایل باینری روی این نسخهٔ اندروید پشتیبانی نمی‌شود")
                }
                send.type = "text/plain"
                send.putExtra(Intent.EXTRA_SUBJECT, name)
                send.putExtra(Intent.EXTRA_TEXT, String(bytes, Charsets.UTF_8))
            }
            main.post {
                try {
                    activity.startActivity(Intent.createChooser(send, "اشتراک «$name»"))
                    val ret = JSObject()
                    ret.put("shared", true)
                    invoke.resolve(ret)
                } catch (e: Exception) {
                    invoke.reject(e.message ?: "اشتراک ممکن نشد")
                }
            }
        }
    }
}
```

## فایل 8: `kaixi-tauri/src-tauri/gen/android/app/src/main/java/com/mahan/kaixi/Permissions.kt`

```kotlin
package com.mahan.kaixi

import android.Manifest
import android.app.Activity
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat

/**
 * Runtime-permission helper for the Kaixi device bridge.
 * Aliases match the @Permission aliases declared on DevicePlugin.
 * Uses ActivityCompat/ContextCompat on the host activity (WryActivity).
 */
object Permissions {
    const val CONTACTS = "contacts"
    const val SMS_READ = "smsRead"
    const val SMS_SEND = "smsSend"
    const val LOCATION = "location"
    const val CAMERA = "camera"
    const val MEDIA = "media"

    /** Android permission strings per alias. */
    fun strings(alias: String): Array<String> = when (alias) {
        CONTACTS -> arrayOf(Manifest.permission.READ_CONTACTS)
        SMS_READ -> arrayOf(Manifest.permission.READ_SMS)
        SMS_SEND -> arrayOf(Manifest.permission.SEND_SMS)
        LOCATION -> arrayOf(
            Manifest.permission.ACCESS_FINE_LOCATION,
            Manifest.permission.ACCESS_COARSE_LOCATION
        )
        CAMERA -> arrayOf(Manifest.permission.CAMERA)
        MEDIA -> if (Build.VERSION.SDK_INT >= 33) {
            arrayOf(Manifest.permission.READ_MEDIA_IMAGES)
        } else {
            arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE)
        }
        else -> emptyArray()
    }

    /** Persian label of each permission, used in messages. */
    fun label(alias: String): String = when (alias) {
        CONTACTS -> "مخاطبین"
        SMS_READ -> "خواندن پیامک"
        SMS_SEND -> "ارسال پیامک"
        LOCATION -> "موقعیت مکانی"
        CAMERA -> "دوربین"
        MEDIA -> "تصاویر"
        else -> alias
    }

    /** Persian message shown when the user denied a permission. */
    fun deniedMessage(alias: String): String =
        "دسترسی «${label(alias)}» داده نشد. برای استفاده از این قابلیت، از تنظیمات گوشی ← برنامه‌ها ← دستیار کیکسی ← مجوزها آن را فعال کنید."

    /** check_perm: true when every permission string of the alias is granted. */
    fun check(activity: Activity, alias: String): Boolean {
        val perms = strings(alias)
        if (perms.isEmpty()) return false
        // Location: coarse alone is enough.
        if (alias == LOCATION) {
            return perms.any {
                ContextCompat.checkSelfPermission(activity, it) == PackageManager.PERMISSION_GRANTED
            }
        }
        return perms.all {
            ContextCompat.checkSelfPermission(activity, it) == PackageManager.PERMISSION_GRANTED
        }
    }

    /** True when Android will show the rationale (user denied once before). */
    fun shouldExplain(activity: Activity, alias: String): Boolean =
        strings(alias).any { ActivityCompat.shouldShowRequestPermissionRationale(activity, it) }

    /**
     * request_perm (fire-and-forget variant). The plugin uses Tauri's
     * requestPermissionForAlias for request + callback; this is kept for
     * callers outside the plugin system.
     */
    fun request(activity: Activity, alias: String, requestCode: Int = 7301) {
        val perms = strings(alias)
        if (perms.isNotEmpty()) ActivityCompat.requestPermissions(activity, perms, requestCode)
    }
}
```

## فایل 9: `kaixi-tauri/src-tauri/capabilities/mobile.json`

```json
{
  "$schema": "../gen/schemas/mobile-schema.json",
  "identifier": "mobile",
  "description": "mobile-only plugins (barcode scanner)",
  "platforms": ["android", "iOS"],
  "windows": [
    "main"
  ],
  "permissions": [
    "barcode-scanner:default"
  ]
}
```

## تغییرات فایل‌های موجود

هر فایل موجود که تغییر کرده، **کامل** آمده تا فقط جایگزین کنی (بخش «بعد»). خلاصهٔ تغییر بالای هر فایل نوشته شده.

## فایل 10: `kaixi-bot/api/app.js` (جایگزینی کامل)

افزوده: require `agent` و `store`؛ actionهای `agent`، `agent_step`، `file_get` (POST {id})، `files` (GET)؛ فیلد `vision` در create/update providers؛ کد وضعیت 400/404/409 برای خطاهای ورودی ایجنت. بقیه بدون تغییر.

```js
'use strict';

// Personal-app API — used by the Android app (and any client with the token).
// Independent from Telegram: the bot keeps working through api/webhook.js.
//
//   POST /api/app?action=chat    {text}          -> {ok, reply}
//   POST /api/app?action=image   {prompt}        -> {ok, image(dataURL) | imageUrl}
//   GET  /api/app?action=history                 -> {ok, history[]}
//   POST /api/app?action=reset                   -> {ok}
//   POST /api/app?action=agent {text, session_id, history?, attachments?}
//        -> {ok, reply, trace} | {ok, reply:null, pending, session_id, local_calls, trace}
//   POST /api/app?action=agent_step {session_id, results:[{id, ok, value|error}]}
//   POST /api/app?action=file_get {id}           -> {ok, file}
//   GET  /api/app?action=files                   -> {ok, files[]}
//
// Auth: X-App-Token header (or ?token=) must equal env APP_TOKEN.

const cfg = require('../lib/config');
const ai = require('../lib/ai');
const db = require('../lib/db');
const providers = require('../lib/providers');
const tasksMod = require('../lib/tasks');
const { getSystem } = require('../lib/personas');
const agent = require('../lib/agent');
const store = require('../lib/store');

// chat_id column is bigint -> numeric bucket for the app (no collision with
// real Telegram chat ids).
const APP_CHAT = 8888888888;

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-App-Token');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
}

function parseBody(req) {
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body);
    } catch (_) {
      return {};
    }
  }
  return req.body || {};
}

module.exports = async (req, res) => {
  cors(res);
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  const token = req.headers['x-app-token'] || (req.query && req.query.token);
  if (!process.env.APP_TOKEN || token !== process.env.APP_TOKEN) {
    res.status(403).json({ ok: false, error: 'forbidden' });
    return;
  }

  const action = (req.query && req.query.action) || '';

  try {
    /* ---- chat ---- */
    if (action === 'chat' && req.method === 'POST') {
      const body = parseBody(req);
      const text = String(body.text || '').trim();
      if (!text) {
        res.status(400).json({ ok: false, error: 'empty text' });
        return;
      }

      let settings = null;
      try {
        settings = await db.getSettings(APP_CHAT);
      } catch (e) {
        console.error('app settings', e.message);
      }
      settings = settings || {};
      const model = settings.model || cfg.DEFAULT_MODEL;
      const provider = settings.provider || 'apinex';
      const thinking = settings.thinking || null;
      const temp = settings.temperature != null ? Number(settings.temperature) : 0.7;
      const system = getSystem(settings);

      let history = [];
      try {
        history = await db.getHistory(APP_CHAT, 30);
      } catch (e) {
        console.error('app history', e.message);
      }

      const messages = [{ role: 'system', content: system }];
      for (const h of history) {
        if (h.role === 'user' || h.role === 'assistant') {
          messages.push({ role: h.role, content: h.content });
        }
      }
      messages.push({ role: 'user', content: text });

      const reply = await ai.chat({
        messages,
        model,
        temperature: temp,
        provider,
        thinking,
        allowWait: true,
        tools: settings.tools || {},
      });

      try {
        await db.addMessages(APP_CHAT, APP_CHAT, [
          { role: 'user', content: text },
          { role: 'assistant', content: reply },
        ], model);
        await db.trimHistory(APP_CHAT, 40);
      } catch (e) {
        console.error('app save history', e.message); // reply still returned
      }

      res.status(200).json({ ok: true, reply });
      return;
    }

    /* ---- image ---- */
    if (action === 'image' && req.method === 'POST') {
      const body = parseBody(req);
      const prompt = String(body.prompt || '').trim();
      if (!prompt) {
        res.status(400).json({ ok: false, error: 'empty prompt' });
        return;
      }

      const out = await ai.image(prompt, { allowWait: true });
      if (out.buffer) {
        res.status(200).json({
          ok: true,
          image: 'data:' + (out.mime || 'image/jpeg') + ';base64,' + out.buffer.toString('base64'),
        });
      } else if (out.b64) {
        res.status(200).json({ ok: true, image: 'data:image/jpeg;base64,' + out.b64 });
      } else {
        res.status(200).json({ ok: true, imageUrl: out.url });
      }
      return;
    }

    /* ---- history ---- */
    if (action === 'history' && req.method === 'GET') {
      const rows = await db.getHistory(APP_CHAT, 100);
      res.status(200).json({ ok: true, history: rows || [] });
      return;
    }

    /* ---- reset ---- */
    if (action === 'reset' && req.method === 'POST') {
      await db.clearHistory(APP_CHAT);
      res.status(200).json({ ok: true });
      return;
    }

    /* ---- providers (AI chain) ---- */
    if (action === 'providers' && req.method === 'GET') {
      const rows = await db.listProviders();
      res.status(200).json({ ok: true, providers: rows || [] });
      return;
    }
    if (action === 'providers' && req.method === 'POST') {
      const b = parseBody(req);
      if (b.op === 'defaults') {
        res.status(200).json({
          ok: true,
          defaults: {
            apinex: {
              name: 'Apinex',
              kind: 'apinex',
              base_url: cfg.APINEX_BASE,
              api_key: cfg.APINEX_KEY,
              model: cfg.DEFAULT_MODEL,
            },
            openai: {
              name: 'OpenAI-compatible',
              kind: 'openai',
              base_url: cfg.AI_BASE,
              api_key: cfg.AI_KEY,
              model: cfg.DEFAULT_MODEL,
            },
            pollinations: {
              name: 'Pollinations (رایگان)',
              kind: 'pollinations',
              base_url: 'https://text.pollinations.ai',
              api_key: '',
              model: 'openai',
            },
          },
        });
        return;
      }
      if (b.op === 'create') {
        if (!b.name || !b.base_url || !b.model) {
          res.status(400).json({ ok: false, error: 'name/base_url/model لازم است' });
          return;
        }
        let row = await db.createProvider(b);
        if (row && b.vision !== undefined) {
          row = (await db.updateProvider(row.id, { vision: !!b.vision })) || row;
        }
        providers.invalidate();
        res.status(200).json({ ok: true, provider: row });
        return;
      }
      if (b.op === 'update') {
        const patch = {};
        for (const k of ['name', 'kind', 'base_url', 'api_key', 'model', 'enabled', 'priority', 'vision']) {
          if (b[k] !== undefined) patch[k] = b[k];
        }
        const row = await db.updateProvider(b.id, patch);
        providers.invalidate();
        res.status(200).json({ ok: true, provider: row });
        return;
      }
      if (b.op === 'delete') {
        await db.deleteProvider(b.id);
        providers.invalidate();
        res.status(200).json({ ok: true });
        return;
      }
      if (b.op === 'reorder') {
        const ids = Array.isArray(b.ids) ? b.ids : [];
        for (let i = 0; i < ids.length; i++) {
          await db.updateProvider(ids[i], { priority: i + 1 });
        }
        providers.invalidate();
        res.status(200).json({ ok: true });
        return;
      }
      if (b.op === 'test') {
        let row = b.provider && b.provider.base_url ? b.provider : null;
        if (!row) {
          const rows = await db.listProviders();
          row = rows.find((p) => p.id === b.id);
        }
        if (!row) {
          res.status(400).json({ ok: false, error: 'provider پیدا نشد' });
          return;
        }
        const result = await providers.test(row);
        res.status(200).json({ ok: true, result });
        return;
      }
      res.status(400).json({ ok: false, error: 'op نامعتبر' });
      return;
    }

    /* ---- skills (Hermes-style) ---- */
    if (action === 'skills' && req.method === 'GET') {
      res.status(200).json({ ok: true, skills: (await db.listSkills()) || [] });
      return;
    }
    if (action === 'skills' && req.method === 'POST') {
      const b = parseBody(req);
      if (b.op === 'create') {
        if (!b.name || !b.content) {
          res.status(400).json({ ok: false, error: 'name/content لازم است' });
          return;
        }
        res.status(200).json({ ok: true, skill: await db.createSkill(b) });
        return;
      }
      if (b.op === 'update') {
        const patch = {};
        for (const k of ['name', 'description', 'content', 'enabled']) {
          if (b[k] !== undefined) patch[k] = b[k];
        }
        res.status(200).json({ ok: true, skill: await db.updateSkill(b.id, patch) });
        return;
      }
      if (b.op === 'delete') {
        await db.deleteSkill(b.id);
        res.status(200).json({ ok: true });
        return;
      }
      res.status(400).json({ ok: false, error: 'op نامعتبر' });
      return;
    }

    /* ---- memory (Hermes-style MEMORY / USER) ---- */
    if (action === 'memory' && req.method === 'GET') {
      const m = await db.getMemory();
      res.status(200).json({ ok: true, memory: m.memory || '', user_profile: m.user_profile || '' });
      return;
    }
    if (action === 'memory' && req.method === 'POST') {
      const b = parseBody(req);
      const patch = {};
      if (b.memory !== undefined) patch.memory = String(b.memory).slice(0, 20000);
      if (b.user_profile !== undefined) patch.user_profile = String(b.user_profile).slice(0, 10000);
      const m = await db.saveMemory(patch);
      res.status(200).json({ ok: true, memory: m.memory || '', user_profile: m.user_profile || '' });
      return;
    }

    /* ---- scheduled tasks ---- */
    if (action === 'tasks' && req.method === 'GET') {
      res.status(200).json({ ok: true, tasks: (await db.listTasks()) || [] });
      return;
    }
    if (action === 'tasks' && req.method === 'POST') {
      const b = parseBody(req);
      if (b.op === 'create') {
        if (!b.name || !b.schedule || !b.instruction) {
          res.status(400).json({ ok: false, error: 'name/schedule/instruction لازم است' });
          return;
        }
        res.status(200).json({ ok: true, task: await db.createTask(b) });
        return;
      }
      if (b.op === 'update') {
        const patch = {};
        for (const k of ['name', 'schedule', 'instruction', 'enabled']) {
          if (b[k] !== undefined) patch[k] = b[k];
        }
        res.status(200).json({ ok: true, task: await db.updateTask(b.id, patch) });
        return;
      }
      if (b.op === 'delete') {
        await db.deleteTask(b.id);
        res.status(200).json({ ok: true });
        return;
      }
      if (b.op === 'run') {
        const list = await db.listTasks();
        const t = (list || []).find((x) => x.id === b.id);
        if (!t) {
          res.status(400).json({ ok: false, error: 'task پیدا نشد' });
          return;
        }
        const output = await tasksMod.runTask(t);
        res.status(200).json({ ok: true, output });
        return;
      }
      res.status(400).json({ ok: false, error: 'op نامعتبر' });
      return;
    }
    if (action === 'tasks_tick' && req.method === 'POST') {
      const ran = await tasksMod.tick();
      res.status(200).json({ ok: true, ran: ran || [] });
      return;
    }

    /* ---- agent loop (JSON protocol, remote + local tools) ---- */
    if (action === 'agent' && req.method === 'POST') {
      const out = await agent.runAgent(parseBody(req));
      res.status(200).json(out);
      return;
    }
    if (action === 'agent_step' && req.method === 'POST') {
      const out = await agent.agentStep(parseBody(req));
      res.status(200).json(out);
      return;
    }

    /* ---- files (attachments + file_save) ---- */
    if (action === 'file_get' && req.method === 'POST') {
      const b = parseBody(req);
      if (!b.id) {
        res.status(400).json({ ok: false, error: 'id لازم است' });
        return;
      }
      const f = await store.getFile(b.id);
      if (!f) {
        res.status(404).json({ ok: false, error: 'فایل پیدا نشد' });
        return;
      }
      res.status(200).json({ ok: true, file: f });
      return;
    }
    if (action === 'files' && req.method === 'GET') {
      res.status(200).json({ ok: true, files: await store.listFiles(null, 50) });
      return;
    }

    /* ---- tool toggles ---- */
    if (action === 'tools' && req.method === 'GET') {
      let s = null;
      try {
        s = await db.getSettings(APP_CHAT);
      } catch (_) { /* ignore */ }
      res.status(200).json({ ok: true, tools: (s && s.tools) || {} });
      return;
    }
    if (action === 'tools' && req.method === 'POST') {
      const b = parseBody(req);
      const src = b.enabled && typeof b.enabled === 'object' ? b.enabled : b;
      const tools = { time: !!src.time, search: !!src.search, fetch: !!src.fetch };
      await db.updateSettings(APP_CHAT, { tools });
      res.status(200).json({ ok: true, tools });
      return;
    }

    res.status(400).json({ ok: false, error: 'unknown action' });
  } catch (e) {
    console.error('app api error', e);
    const status = e && Number.isInteger(e.status) ? e.status : 500;
    res.status(status).json({ ok: false, error: status === 500 ? ai.humanize(e) : String(e.message || e) });
  }
};
```

## فایل 11: `kaixi-bot/package.json` (جایگزینی کامل)

افزوده: وابستگی `pdf-parse@1.1.1` (رایگان، بدون native).

```json
{
  "name": "kaixi-ai-bot",
  "version": "1.1.0",
  "private": true,
  "description": "Telegram AI chatbot + Kaixi app API (OpenAI-compatible providers) deployed on Vercel",
  "engines": {
    "node": ">=20"
  },
  "dependencies": {
    "pdf-parse": "1.1.1"
  }
}
```

## فایل 12: `kaixi-tauri/dist/app.js` (جایگزینی کامل)

افزوده: تب ورک‌اسپیس، ارسال چت از طریق `KaixiAgent.send` (حلقهٔ ایجنتی)، ارسال فقط-پیوست، چیپ «[پیوست: نام]» در تاریخچه، ریست session هنگام پاک کردن چت، کلید vision در فرم provider، اعلان بعد از اجرای دستی تسک. مسیر قدیمی `action=chat` به‌عنوان fallback باقی است.

```js
/* دستیار کیکسی — Tauri frontend · تم رسمی طراحی */
const g = window.__TAURI__;

async function call(action, method = 'GET', body = null) {
  const raw = await g.core.invoke('api', {
    action,
    method,
    body: body ? JSON.stringify(body) : null,
  });
  try { return JSON.parse(raw); } catch { return { ok: true, raw }; }
}

let toastTimer = null;
function toast(msg, type = '') {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = 'show ' + type;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = ''), 2800);
}
function errMsg(e) { return String(e || 'خطای ناشناخته').replace(/^.*?(".*?").*$/, '$1').slice(0, 180); }
function fa(n) { return String(n).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]); }
function esc(s) { const d = document.createElement('div'); d.textContent = s == null ? '' : String(s); return d.innerHTML; }

/* حذف دومرحله‌ای روی دکمه‌های آیکنی */
function armIa(btn, fn) {
  if (btn.dataset.armed === '1') { btn.dataset.armed = ''; btn.classList.remove('armed'); fn(); return; }
  btn.dataset.armed = '1';
  btn.classList.add('armed');
  setTimeout(() => {
    if (btn.dataset.armed === '1') { btn.dataset.armed = ''; btn.classList.remove('armed'); }
  }, 3000);
}

/* ---------- تب‌ها ---------- */
document.querySelectorAll('.ni').forEach((b) => {
  b.addEventListener('click', () => {
    document.querySelectorAll('.ni').forEach((x) => x.classList.remove('on'));
    document.querySelectorAll('.screen').forEach((x) => x.classList.remove('on'));
    b.classList.add('on');
    document.getElementById('screen-' + b.dataset.tab).classList.add('on');
    if (b.dataset.tab === 'tools') loadTools();
    if (b.dataset.tab === 'memory') loadMemory();
    if (b.dataset.tab === 'skills') loadSkills();
    if (b.dataset.tab === 'providers') loadProviders();
    if (b.dataset.tab === 'tasks') loadTasks();
    if (b.dataset.tab === 'workspace' && window.KaixiWS) KaixiWS.load();
  });
});

/* ---------- چت ---------- */
const messagesEl = document.getElementById('messages');
const chatInput = document.getElementById('chat-input');
const btnSend = document.getElementById('btn-send');
const chatSub = document.getElementById('chat-sub');
let busy = false;
let imageMode = false;

function nowTime() {
  const d = new Date();
  return fa(String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'));
}
function toolCardHtml(content) {
  /* «✅ نتیجهٔ ابزار X:» → کارت ابزار طراحی */
  const m = content.match(/^✅\s*نتیجهٔ ابزار\s*([^\s:]*)[:：]?\s*\n?([\s\S]*)$/);
  const name = m ? m[1] : 'result';
  const body = m ? m[2].trim() : content;
  return `<div class="toolcard">
    <div class="tch"><span class="tcb">✅ نتیجهٔ ابزار</span><span class="tcn">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>
      <code dir="ltr">${esc(name)}</code></span></div>
    <div class="tcr">${esc(body)}</div>
  </div>`;
}
/* «[پیوست: نام]» داخل متن ذخیره‌شده → چیپ کلیک‌خور */
function splitAttachTags(content) {
  const names = [];
  const text = String(content || '').replace(/\[پیوست:\s*([^\]]+)\]/g, (_, n) => { names.push(n.trim()); return ''; }).trim();
  return { text, names };
}
function renderMsg(role, content) {
  let attNames = [];
  if (role === 'user') { const sp = splitAttachTags(content); content = sp.text; attNames = sp.names; }
  const d = document.createElement('div');
  d.className = 'msg ' + (role === 'user' ? 'out' : 'in');
  const bub = document.createElement('div');
  bub.className = 'bub';
  let useBub = true;
  if (role === 'user') bub.textContent = content;
  else if (/^✅\s*نتیجهٔ ابزار/.test(content)) { bub.style.padding = '0'; bub.style.background = 'none'; bub.style.border = '0'; bub.style.boxShadow = 'none'; bub.innerHTML = toolCardHtml(content); }
  else if (/^https?:\/\/\S+\.(png|jpe?g|gif|webp)(\?\S*)?$/i.test(content.trim())) { const im = document.createElement('img'); im.src = content.trim(); im.alt = 'تصویر'; d.appendChild(im); useBub = false; }
  else bub.textContent = content;
  if (useBub) d.appendChild(bub);
  const ts = document.createElement('div');
  ts.className = 'ts';
  ts.textContent = nowTime() + (role === 'user' ? ' ✓✓' : '');
  d.appendChild(ts);
  messagesEl.appendChild(d);
  if (attNames.length) {
    if (window.KaixiAgent) KaixiAgent.decorate(d, attNames);
    else d.dataset.att = JSON.stringify(attNames); /* agent.js هنگام بارگذاری چیپ‌ها را می‌سازد */
  }
  messagesEl.scrollTop = messagesEl.scrollHeight;
  return d;
}
function setBusy(v) {
  busy = v;
  btnSend.disabled = v;
  chatSub.textContent = v ? 'در حال پردازش…' : chatSub.dataset.base || 'آنلاین · kaixi';
}

document.getElementById('btn-image').addEventListener('click', () => {
  imageMode = !imageMode;
  document.getElementById('btn-image').classList.toggle('on', imageMode);
  chatInput.placeholder = imageMode ? 'توضیح تصویر مورد نظر…' : 'پیام خود را بنویسید…';
  chatInput.focus();
});

document.getElementById('chat-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = chatInput.value.trim();
  const hasAtt = !!(window.KaixiAgent && KaixiAgent.hasPending());
  if ((!text && !hasAtt) || busy) return;
  chatInput.value = '';

  if (imageMode && text) {
    renderMsg('user', '🖼 ' + text);
    const holder = renderMsg('bot', 'در حال ساخت تصویر… (تا ۴۵ ثانیه)');
    setBusy(true);
    try {
      const r = await call('image', 'POST', { prompt: text });
      const url = r.image || r.imageUrl;
      if (!url) throw new Error('پاسخ تصویر خالی بود');
      holder.querySelector('.bub').innerHTML = `<img src="${esc(url)}" alt="تصویر">`;
    } catch (err) {
      const b = holder.querySelector('.bub'); b.classList.add('err'); b.textContent = errMsg(err);
    }
    setBusy(false);
    return;
  }

  const userEl = renderMsg('user', text || '📎');
  const holder = renderMsg('bot', '…');
  setBusy(true);
  try {
    if (window.KaixiAgent) {
      /* حلقهٔ ایجنتی: action=agent (+ agent_step برای ابزارهای گوشی) */
      const pendingNames = [...document.querySelectorAll('#att-chips .an')].map((x) => x.textContent);
      if (pendingNames.length) KaixiAgent.decorate(userEl, pendingNames);
      await KaixiAgent.send(text, holder);
    } else {
      const r = await call('chat', 'POST', { text });
      const reply = r.reply || JSON.stringify(r);
      const b = holder.querySelector('.bub');
      if (/^✅\s*نتیجهٔ ابزار/.test(reply)) { b.style.padding = '0'; b.style.background = 'none'; b.style.border = '0'; b.style.boxShadow = 'none'; b.innerHTML = toolCardHtml(reply); }
      else b.textContent = reply;
    }
    messagesEl.scrollTop = messagesEl.scrollHeight;
  } catch (err) {
    const b = holder.querySelector('.bub'); b.classList.add('err'); b.textContent = errMsg(err);
  }
  setBusy(false);
  chatInput.focus();
});

chatInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); document.getElementById('chat-form').requestSubmit(); }
});

/* پیشنهادها */
document.querySelectorAll('#sugg span').forEach((s) => {
  s.addEventListener('click', () => { chatInput.value = s.textContent; chatInput.focus(); });
});

/* دکمهٔ هدر چت: کلیک = تاریخچه · نگه‌داشتن = پاک کردن */
const histBtn = document.getElementById('btn-history');
let histTimer = null, histLong = false;
async function loadHistory() {
  try {
    const r = await call('history');
    const h = r.history || [];
    [...messagesEl.querySelectorAll('.msg')].forEach((x) => x.remove());
    if (!h.length) { renderMsg('bot', 'تاریخچه خالی است — اولین پیام را بفرستید ✍️'); return; }
    h.forEach((m) => renderMsg(m.role === 'user' ? 'user' : 'bot', m.content));
  } catch (e) { toast(errMsg(e), 'error'); }
}
histBtn.addEventListener('pointerdown', () => {
  histLong = false;
  histTimer = setTimeout(() => {
    histLong = true;
    toast('برای پاک کردن چت دوباره بزنید', 'error');
    histBtn.dataset.armed = '1';
    setTimeout(() => { histBtn.dataset.armed = ''; }, 3000);
  }, 650);
});
histBtn.addEventListener('pointerup', async () => {
  clearTimeout(histTimer);
  if (histBtn.dataset.armed === '1') {
    histBtn.dataset.armed = '';
    try { await call('reset', 'POST', {}); if (window.KaixiAgent) KaixiAgent.resetSession(); [...messagesEl.querySelectorAll('.msg')].forEach((x) => x.remove()); renderMsg('bot', 'چت پاک شد ✓'); toast('چت پاک شد', 'ok'); }
    catch (e) { toast(errMsg(e), 'error'); }
    return;
  }
  if (histLong) { histLong = false; return; }
  await loadHistory();
  toast('تاریخچه بارگذاری شد', 'ok');
});
histBtn.addEventListener('pointerleave', () => clearTimeout(histTimer));

/* ---------- ابزارها ---------- */
const TOOLS = [
  { k: 'search', name: 'جستجوی وب', desc: 'جستجو در اینترنت برای پاسخ‌های به‌روز', c: '#3B82F6',
    svg: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>' },
  { k: 'time', name: 'ساعت', desc: 'زمان و تاریخ دقیق در هر منطقهٔ زمانی', c: '#10B981',
    svg: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>' },
  { k: 'fetch', name: 'خواندن صفحه', desc: 'خواندن محتوای لینک و صفحهٔ وب', c: '#8B5CF6',
    svg: '<path d="M7 18a4 4 0 0 1-.5-8 6 6 0 0 1 11.6 1.5A3.3 3.3 0 0 1 17.5 18z"/>' },
];
let toolsState = {};
function renderTools() {
  const list = document.getElementById('tools-list');
  list.innerHTML = '';
  let on = 0;
  TOOLS.forEach((t) => {
    const v = !!toolsState[t.k];
    if (v) on++;
    const row = document.createElement('div');
    row.className = 'row' + (v ? '' : ' off');
    row.innerHTML = `
      <div class="ric" style="--c:${t.c}"><svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${t.svg}</svg></div>
      <div class="rt"><b>${t.name}</b><span>${t.desc}</span></div>
      <button type="button" class="tg${v ? ' on' : ''}"><i></i></button>`;
    row.querySelector('.tg').addEventListener('click', () => {
      toolsState[t.k] = !toolsState[t.k];
      saveTools();
    });
    list.appendChild(row);
  });
  const pct = Math.round((on / TOOLS.length) * 100);
  document.getElementById('tools-count').textContent = `${fa(on)} از ${fa(TOOLS.length)} ابزار فعال است`;
  document.getElementById('tools-bar').style.width = pct + '%';
  document.getElementById('tools-dot').className = 'dot ' + (on ? 'g' : 'r');
  document.getElementById('tools-master').classList.toggle('on', on === TOOLS.length);
}
async function loadTools() {
  try {
    const r = await call('tools');
    toolsState = r.tools || {};
    renderTools();
  } catch (e) { toast(errMsg(e), 'error'); }
}
async function saveTools() {
  renderTools();
  try {
    await call('tools', 'POST', { ...toolsState });
    toast('ابزارها ذخیره شد', 'ok');
  } catch (e) { toast(errMsg(e), 'error'); loadTools(); }
}
document.getElementById('tools-master').addEventListener('click', () => {
  const allOn = TOOLS.every((t) => toolsState[t.k]);
  TOOLS.forEach((t) => { toolsState[t.k] = !allOn; });
  saveTools();
});
document.getElementById('tools-refresh').addEventListener('click', loadTools);

/* ---------- حافظه ---------- */
function memCount(taId, nId, barId, cap) {
  const n = document.getElementById(taId).value.length;
  document.getElementById(nId).textContent = fa(n);
  document.getElementById(barId).style.width = Math.min(100, Math.round((n / cap) * 100)) + '%';
  document.getElementById(barId).style.background = n > cap ? 'var(--r)' : 'var(--ac)';
}
async function loadMemory() {
  try {
    const r = await call('memory');
    document.getElementById('mem-memory').value = r.memory || '';
    document.getElementById('mem-user').value = r.user_profile || '';
    memCount('mem-memory', 'mem-memory-n', 'mem-memory-bar', 2200);
    memCount('mem-user', 'mem-user-n', 'mem-user-bar', 1375);
    document.getElementById('mem-memory-edit').textContent = 'آخرین ویرایش: —';
    document.getElementById('mem-user-edit').textContent = 'آخرین ویرایش: —';
  } catch (e) { toast(errMsg(e), 'error'); }
}
['mem-memory', 'mem-user'].forEach((id, i) => {
  document.getElementById(id).addEventListener('input', () =>
    memCount(id, id + '-n', id + '-bar', i === 0 ? 2200 : 1375));
});
document.getElementById('mem-save').addEventListener('click', async () => {
  try {
    await call('memory', 'POST', {
      memory: document.getElementById('mem-memory').value,
      user_profile: document.getElementById('mem-user').value,
    });
    document.getElementById('mem-memory-edit').textContent = 'آخرین ویرایش: همین حالا';
    document.getElementById('mem-user-edit').textContent = 'آخرین ویرایش: همین حالا';
    toast('حافظه ذخیره شد', 'ok');
  } catch (e) { toast(errMsg(e), 'error'); }
});
document.getElementById('mem-reset').addEventListener('click', loadMemory);
document.getElementById('memory-reload').addEventListener('click', loadMemory);

/* ---------- مهارت‌ها ---------- */
const SK_EMO = ['📝', '🌐', '🦀', '🗓️', '📚', '⚙️', '🧩', '✉️', '🧠', '🎯'];
let skillsAll = [], skillsFilter = 'all', skillsQuery = '';
function skillCard(s) {
  const on = !!s.enabled;
  const d = document.createElement('div');
  d.className = 'card' + (on ? '' : ' off');
  d.innerHTML = `
    <div class="ch">
      <div class="emo">${SK_EMO[(Number(s.id) || 0) % SK_EMO.length]}</div>
      <div class="cht"><b>${esc(s.name)}</b>
        <span class="chip ${on ? 'g' : 'r'}"><span class="dot ${on ? 'g' : 'r'}"></span>${on ? 'فعال' : 'غیرفعال'}</span></div>
      <button type="button" class="tg sm${on ? ' on' : ''}"><i></i></button>
    </div>
    <p>${esc(s.description || String(s.content || '').slice(0, 140))}</p>
    <div class="cf"><span class="muted">${s.last_used ? 'استفاده: ' + esc(String(s.last_used).slice(0, 10)) : 'استفاده: —'}</span>
      <div class="acts">
        <button type="button" class="ia" title="ویرایش"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/></svg></button>
        <button type="button" class="ia del" title="حذف"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg></button>
      </div></div>`;
  d.querySelector('.tg').addEventListener('click', async () => {
    try { await call('skills', 'POST', { op: 'update', id: s.id, enabled: !s.enabled }); loadSkills(); }
    catch (e) { toast(errMsg(e), 'error'); }
  });
  const [btnEdit, btnDel] = d.querySelectorAll('.ia');
  btnEdit.addEventListener('click', () => editSkill(s));
  btnDel.addEventListener('click', () => armIa(btnDel, async () => {
    try { await call('skills', 'POST', { op: 'delete', id: s.id }); loadSkills(); toast('حذف شد', 'ok'); }
    catch (e) { toast(errMsg(e), 'error'); }
  }));
  return d;
}
function renderSkills() {
  const list = document.getElementById('skills-list');
  list.innerHTML = '';
  const onN = skillsAll.filter((s) => s.enabled).length;
  const seg = document.getElementById('skills-seg');
  seg.children[0].textContent = `همه (${fa(skillsAll.length)})`;
  seg.children[1].textContent = `فعال (${fa(onN)})`;
  seg.children[2].textContent = `غیرفعال (${fa(skillsAll.length - onN)})`;
  let rows = skillsAll;
  if (skillsFilter === 'on') rows = rows.filter((s) => s.enabled);
  if (skillsFilter === 'off') rows = rows.filter((s) => !s.enabled);
  if (skillsQuery) rows = rows.filter((s) => (s.name + ' ' + (s.description || '')).includes(skillsQuery));
  rows.forEach((s) => list.appendChild(skillCard(s)));
  if (!rows.length) list.innerHTML = '<div class="hint">مهارتی پیدا نشد.</div>';
}
async function loadSkills() {
  try {
    const r = await call('skills');
    skillsAll = r.skills || [];
    renderSkills();
  } catch (e) { toast(errMsg(e), 'error'); }
}
document.getElementById('skills-seg').addEventListener('click', (e) => {
  const sp = e.target.closest('span'); if (!sp) return;
  document.querySelectorAll('#skills-seg span').forEach((x) => x.classList.remove('on'));
  sp.classList.add('on');
  skillsFilter = sp.dataset.f;
  renderSkills();
});
document.getElementById('skills-search').addEventListener('click', () => {
  const q = prompt('جستجو در مهارت‌ها:', skillsQuery);
  if (q === null) return;
  skillsQuery = q.trim();
  renderSkills();
});
function editSkill(s) {
  const name = prompt('نام مهارت:', s.name);
  if (name === null) return;
  const desc = prompt('توضیح:', s.description || '');
  if (desc === null) return;
  const content = prompt('متن مهارت (SKILL.md):', s.content || '');
  if (content === null) return;
  if (!name.trim() || !content) return;
  call('skills', 'POST', { op: 'update', id: s.id, name: name.trim(), description: desc.trim(), content })
    .then(() => { toast('ذخیره شد', 'ok'); loadSkills(); })
    .catch((e) => toast(errMsg(e), 'error'));
}
document.getElementById('skills-add').addEventListener('click', () => {
  const name = prompt('نام مهارت جدید:');
  if (!name || !name.trim()) return;
  const desc = prompt('توضیح (اختیاری):', '') || '';
  const content = prompt('متن مهارت (SKILL.md):');
  if (!content || !content.trim()) return;
  call('skills', 'POST', { op: 'create', name: name.trim(), description: desc.trim(), content })
    .then(() => { toast('مهارت ساخته شد', 'ok'); loadSkills(); })
    .catch((e) => toast(errMsg(e), 'error'));
});

/* ---------- providers ---------- */
let provs = [], provTest = { ms: null, ok: 0, total: 0 };
function renderProviders() {
  const list = document.getElementById('prov-list');
  list.innerHTML = '';
  provs.forEach((p, i) => {
    const on = !!p.enabled;
    const row = document.createElement('div');
    row.className = 'prow' + (on ? '' : ' off');
    row.dataset.id = p.id;
    row.innerHTML = `
      <div class="drag" title="بکشید"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="6" r="1.2" fill="currentColor"/><circle cx="15" cy="6" r="1.2" fill="currentColor"/><circle cx="9" cy="12" r="1.2" fill="currentColor"/><circle cx="15" cy="12" r="1.2" fill="currentColor"/><circle cx="9" cy="18" r="1.2" fill="currentColor"/><circle cx="15" cy="18" r="1.2" fill="currentColor"/></svg></div>
      <div class="prio${i === 0 ? ' first' : ''}">${fa(i + 1)}</div>
      <div class="pt"><b><span class="dot ${on ? 'g' : 'r'}"></span>${esc(p.name)}${p.vision ? ' 👁' : ''}</b><span class="mchip" dir="ltr">${esc(p.model || '—')}</span></div>
      <button type="button" class="test"><svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 5v14l12-7z"/></svg> تست</button>`;
    row.querySelector('.test').addEventListener('click', (e) => { e.stopPropagation(); testProv(row.querySelector('.test'), p); });
    row.querySelector('.pt').addEventListener('click', () => fillProv(p));
    row.querySelector('.prio').addEventListener('click', async (e) => {
      e.stopPropagation();
      try { await call('providers', 'POST', { op: 'update', id: p.id, enabled: !p.enabled }); loadProviders(); }
      catch (err) { toast(errMsg(err), 'error'); }
    });
    list.appendChild(row);
  });
  /* کارت provider فعال */
  const act = provs.find((p) => p.enabled) || null;
  document.getElementById('active-name').textContent = act ? act.name : 'legacy (Apinex)';
  document.getElementById('active-model').textContent = act ? (act.model || '—') : 'پیش‌فرض';
  document.getElementById('st-lat').innerHTML = provTest.ms != null ? fa(provTest.ms) + '<small>ms</small>' : '—';
  document.getElementById('st-ok').textContent = provTest.total ? fa(Math.round((provTest.ok / provTest.total) * 100)) + '٪' : '—';
  document.getElementById('st-backup').textContent = fa(provs.filter((p) => p.enabled).length);
  if (act) { chatSub.dataset.base = 'آنلاین · ' + (act.model || act.name); if (!busy) chatSub.textContent = chatSub.dataset.base; }
  if (!provs.length) list.innerHTML = '<div class="hint" style="margin:10px">جدول خالی است — پیش‌فرض legacy (Apinex) استفاده می‌شود.</div>';
}
async function loadProviders() {
  try {
    const r = await call('providers');
    provs = r.providers || [];
    renderProviders();
  } catch (e) { toast(errMsg(e), 'error'); }
}
async function testProv(btn, p) {
  const old = btn.innerHTML;
  btn.innerHTML = '… تست';
  btn.style.pointerEvents = 'none';
  try {
    const r = await call('providers', 'POST', { op: 'test', id: p.id });
    provTest.total++;
    if (r.result && r.result.ok) {
      provTest.ok++; provTest.ms = r.result.ms;
      toast(`✅ سالم (${fa(r.result.ms)}ms): ${(r.result.sample || '').slice(0, 40)}`, 'ok');
    } else toast('❌ ' + ((r.result && r.result.error) || 'ناموفق'), 'error');
  } catch (e) { provTest.total++; toast(errMsg(e), 'error'); }
  btn.innerHTML = old;
  btn.style.pointerEvents = '';
  loadProviders();
}
/* درگ برای تغییر ترتیب */
let dragRow = null;
document.getElementById('prov-list').addEventListener('pointerdown', (e) => {
  const h = e.target.closest('.drag');
  if (!h) return;
  dragRow = h.closest('.prow');
  dragRow.classList.add('dragging');
  e.preventDefault();
});
window.addEventListener('pointermove', (e) => {
  if (!dragRow) return;
  const el = document.elementFromPoint(e.clientX, e.clientY);
  const row = el && el.closest && el.closest('.prow');
  if (row && row !== dragRow && row.parentElement === dragRow.parentElement) {
    const rows = [...dragRow.parentElement.children];
    if (rows.indexOf(row) < rows.indexOf(dragRow)) dragRow.parentElement.insertBefore(dragRow, row);
    else dragRow.parentElement.insertBefore(dragRow, row.nextSibling);
  }
});
window.addEventListener('pointerup', async () => {
  if (!dragRow) return;
  dragRow.classList.remove('dragging');
  dragRow = null;
  const ids = [...document.getElementById('prov-list').querySelectorAll('.prow')].map((r) => Number(r.dataset.id));
  try { await call('providers', 'POST', { op: 'reorder', ids }); toast('ترتیب ذخیره شد', 'ok'); loadProviders(); }
  catch (e) { toast(errMsg(e), 'error'); }
});
/* فرم */
const provForm = document.getElementById('prov-form');
const provVision = document.getElementById('prov-vision');
provVision.addEventListener('click', () => provVision.classList.toggle('on'));
function fillProv(p) {
  document.getElementById('prov-id-holder') || (() => { const h = document.createElement('input'); h.type = 'hidden'; h.id = 'prov-id-holder'; provForm.appendChild(h); })();
  document.getElementById('prov-id-holder').value = p.id;
  document.getElementById('prov-name').value = p.name || '';
  document.getElementById('prov-base').value = p.base_url || '';
  document.getElementById('prov-key').value = p.api_key || '';
  document.getElementById('prov-model').value = p.model || '';
  provVision.classList.toggle('on', !!p.vision);
  document.getElementById('prov-submit-t').textContent = 'ذخیرهٔ تغییرات';
  document.getElementById('prov-editrow').hidden = false;
  provForm.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
function provResetForm() {
  provForm.reset();
  provVision.classList.remove('on');
  const h = document.getElementById('prov-id-holder');
  if (h) h.value = '';
  document.getElementById('prov-submit-t').textContent = 'افزودن provider';
  document.getElementById('prov-editrow').hidden = true;
}
document.getElementById('prov-cancel').addEventListener('click', provResetForm);
document.getElementById('prov-del').addEventListener('click', function () {
  armIa(this, async () => {
    const h = document.getElementById('prov-id-holder');
    if (!h || !h.value) return;
    try { await call('providers', 'POST', { op: 'delete', id: Number(h.value) }); provResetForm(); loadProviders(); toast('حذف شد', 'ok'); }
    catch (e) { toast(errMsg(e), 'error'); }
  });
});
provForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const h = document.getElementById('prov-id-holder');
  const id = h ? h.value : '';
  const body = {
    name: document.getElementById('prov-name').value.trim(),
    base_url: document.getElementById('prov-base').value.trim(),
    api_key: document.getElementById('prov-key').value.trim(),
    model: document.getElementById('prov-model').value.trim(),
    vision: provVision.classList.contains('on'),
  };
  if (!body.name || !body.base_url || !body.model) { toast('نام، base_url و مدل لازم است', 'error'); return; }
  try {
    if (id) await call('providers', 'POST', { op: 'update', id: Number(id), ...body });
    else await call('providers', 'POST', { op: 'create', ...body });
    provResetForm();
    toast('ذخیره شد', 'ok');
    loadProviders();
  } catch (e2) { toast(errMsg(e2), 'error'); }
});
document.getElementById('prov-refresh').addEventListener('click', loadProviders);

/* ---------- تسک‌ها ---------- */
const TK_EMO = ['📰', '🔋', '💧', '📊', '⏰', '🗓️', '📬', '⚙️', '🌙', '📈'];
let tasksAll = [];
function taskStatus(t) {
  if (!t.last_run) return { cls: 'n', icon: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>', text: 'هنوز اجرا نشده' };
  const bad = /❌|خطا|error/i.test(String(t.last_output || ''));
  const when = String(t.last_run).slice(5, 16).replace('T', ' ');
  return bad
    ? { cls: 'r', icon: '<path d="M6 6l12 12M18 6 6 18"/>', text: 'خطا · ' + when }
    : { cls: 'g', icon: '<path d="m5 12 5 5 9-10"/>', text: 'موفق · ' + when };
}
function renderTasks() {
  const list = document.getElementById('tasks-list');
  list.innerHTML = '';
  const today = new Date().toISOString().slice(0, 10);
  document.getElementById('tk-on').textContent = fa(tasksAll.filter((t) => t.enabled).length);
  document.getElementById('tk-today').textContent = fa(tasksAll.filter((t) => String(t.last_run || '').startsWith(today)).length);
  document.getElementById('tk-err').textContent = fa(tasksAll.filter((t) => /❌|خطا|error/i.test(String(t.last_output || '')) && t.last_run).length);
  tasksAll.forEach((t, i) => {
    const on = !!t.enabled;
    const st = taskStatus(t);
    const d = document.createElement('div');
    d.className = 'card task' + (on ? '' : ' off');
    d.innerHTML = `
      <div class="ch">
        <div class="emo">${TK_EMO[i % TK_EMO.length]}</div>
        <div class="cht"><b>${esc(t.name)}</b>
          <span class="schip" title="اجرای الان"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg> ${esc(t.schedule)}</span></div>
        <button type="button" class="tg${on ? ' on' : ''}"><i></i></button>
      </div>
      <div class="cf">
        <span class="run ${st.cls}"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">${st.icon}</svg> ${st.text}</span>
        <div class="acts">
          <button type="button" class="ia" title="ویرایش"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/></svg></button>
          <button type="button" class="ia del" title="حذف"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="1.4" fill="currentColor"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/><circle cx="12" cy="19" r="1.4" fill="currentColor"/></svg></button>
        </div>
      </div>`;
    d.querySelector('.tg').addEventListener('click', async () => {
      try { await call('tasks', 'POST', { op: 'update', id: t.id, enabled: !t.enabled }); loadTasks(); }
      catch (e) { toast(errMsg(e), 'error'); }
    });
    d.querySelector('.schip').addEventListener('click', async () => {
      try {
        const r = await call('tasks', 'POST', { op: 'run', id: t.id });
        toast('✅ اجرا شد', 'ok');
        if (window.KaixiAgent) KaixiAgent.notify('⏰ ' + t.name, String(r.output || '').slice(0, 160));
        loadTasks();
      }
      catch (e) { toast(errMsg(e), 'error'); }
    });
    const [btnEdit, btnDel] = d.querySelectorAll('.ia');
    btnEdit.addEventListener('click', () => editTask(t));
    btnDel.addEventListener('click', () => armIa(btnDel, async () => {
      try { await call('tasks', 'POST', { op: 'delete', id: t.id }); loadTasks(); toast('حذف شد', 'ok'); }
      catch (e) { toast(errMsg(e), 'error'); }
    }));
    list.appendChild(d);
  });
  if (!tasksAll.length) list.innerHTML = '<div class="hint">وظیفه‌ای ثبت نشده — با + اضافه کن.</div>';
}
async function loadTasks() {
  try {
    const r = await call('tasks');
    tasksAll = r.tasks || [];
    renderTasks();
  } catch (e) { toast(errMsg(e), 'error'); }
}
function editTask(t) {
  const name = prompt('نام تسک:', t.name);
  if (name === null) return;
  const schedule = prompt('زمان‌بندی (مثلاً: هر ۵ دقیقه):', t.schedule);
  if (schedule === null) return;
  const instruction = prompt('دستور اجرا:', t.instruction || '');
  if (instruction === null) return;
  if (!name.trim() || !schedule.trim() || !instruction.trim()) return;
  call('tasks', 'POST', { op: 'update', id: t.id, name: name.trim(), schedule: schedule.trim(), instruction: instruction.trim() })
    .then(() => { toast('ذخیره شد', 'ok'); loadTasks(); })
    .catch((e) => toast(errMsg(e), 'error'));
}
document.getElementById('tasks-add').addEventListener('click', () => {
  const name = prompt('نام تسک جدید:');
  if (!name || !name.trim()) return;
  const schedule = prompt('زمان‌بندی (مثلاً: هر ۵ دقیقه):');
  if (!schedule || !schedule.trim()) return;
  const instruction = prompt('دستور اجرا (مثلاً: سطح باتری را گزارش کن):');
  if (!instruction || !instruction.trim()) return;
  call('tasks', 'POST', { op: 'create', name: name.trim(), schedule: schedule.trim(), instruction: instruction.trim() })
    .then(() => { toast('تسک ساخته شد', 'ok'); loadTasks(); })
    .catch((e) => toast(errMsg(e), 'error'));
});
document.getElementById('tasks-refresh').addEventListener('click', loadTasks);

/* ---------- شروع ---------- */
(async function boot() {
  renderMsg('bot', 'سلام کامیاب! 👋 من کیکسی‌ام. هر سؤالی داری بپرس، یا با دکمهٔ تصویر یه عکس بساز.');
  try {
    const r = await call('history');
    const h = r.history || [];
    if (h.length) {
      [...messagesEl.querySelectorAll('.msg')].forEach((x) => x.remove());
      h.forEach((m) => renderMsg(m.role === 'user' ? 'user' : 'bot', m.content));
    }
  } catch (e) { /* بدون شبکه — پیام خوش‌آمد می‌ماند */ }
  try {
    const r = await call('providers');
    provs = r.providers || [];
    const act = provs.find((p) => p.enabled);
    if (act) { chatSub.dataset.base = 'آنلاین · ' + (act.model || act.name); chatSub.textContent = chatSub.dataset.base; }
  } catch (e) { /* بی‌صدا */ }
})();
```

## فایل 13: `kaixi-tauri/dist/index.html` (جایگزینی کامل)

افزوده: دکمهٔ 📎 (کلاس `ib`) و ردیف چیپ پیوست، کارت‌های «دسترسی گوشی» در تب ابزارها، کلید vision در فرم provider، صفحهٔ «ورک‌اسپیس» و دکمهٔ هفتم nav (آیکن folder)، ظرف مودال، `<script src="agent.js">`.

```html
<!doctype html>
<html dir="rtl" lang="fa">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>دستیار کیکسی</title>
<link rel="stylesheet" href="style.css">
</head>
<body>
<div class="app">

<!-- ۱ · چت -->
<section class="screen on" id="screen-chat">
  <div class="hd chathd">
    <div class="hdl">
      <div class="av">ک<em></em></div>
      <div>
        <div class="ht">دستیار کیکسی</div>
        <div class="hs"><span class="dot g"></span><span id="chat-sub">آنلاین · kaixi</span></div>
      </div>
    </div>
    <div class="hdr"><div class="ib" id="btn-history" title="تاریخچه (نگه دار: پاک کردن)">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="1.4" fill="currentColor"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/><circle cx="12" cy="19" r="1.4" fill="currentColor"/></svg>
    </div></div>
  </div>
  <div class="body" id="messages">
    <div class="day"><span>امروز</span></div>
  </div>
  <div class="sugg" id="sugg">
    <span>فردا هوا چطوره؟</span>
    <span>یادآور ساعت ۹ بذار</span>
    <span>یه تصویر بساز</span>
  </div>
  <div class="attchips" id="att-chips" hidden></div>
  <form class="inp" id="chat-form" autocomplete="off">
    <button type="button" class="ib" id="btn-attach" title="پیوست فایل (نگه دار: دوربین)">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 7l-6.5 6.5a1.5 1.5 0 0 0 3 3L18 10a3 3 0 0 0-6-6l-6.5 6.5a4.5 4.5 0 0 0 9 9L21 13"/></svg>
    </button>
    <button type="button" class="imgt" id="btn-image" title="حالت تصویر">
      <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="1.8"/><path d="m21 16-5-5-9 9"/></svg>
    </button>
    <input class="field" id="chat-input" placeholder="پیام خود را بنویسید…">
    <button type="submit" class="sendb" id="btn-send">
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="#04140E" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11.5 21 3l-8.5 18-2-7.5z"/></svg>
    </button>
  </form>
</section>

<!-- ۲ · ابزارها -->
<section class="screen" id="screen-tools">
  <div class="hd">
    <div class="hdl">
      <div class="hic"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a4 4 0 0 0 5 5L21 13l-8 8-3.5-3.5 1-1L3 9l2-2 7.5 7.5 1-1z"/><path d="M14.7 6.3 17 4l3 3-2.3 2.3"/></svg></div>
      <div><div class="ht">ابزارها</div><div class="hs">قابلیت‌هایی که دستیار می‌تواند صدا بزند</div></div>
    </div>
    <div class="hdr"><div class="ib" id="tools-refresh" title="تازه‌سازی">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg>
    </div></div>
  </div>
  <div class="body">
    <div class="master">
      <div class="mrow">
        <div>
          <div class="mt">وضعیت ابزارها</div>
          <div class="ms"><span class="dot g" id="tools-dot"></span><span id="tools-count">…</span></div>
        </div>
        <button type="button" class="tg" id="tools-master"><i></i></button>
      </div>
      <div class="bar"><i id="tools-bar" style="width:0%"></i></div>
      <div class="mnote">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>
        دستیار فقط از ابزارهای فعال استفاده می‌کند.
      </div>
    </div>
    <div class="sect">ابزارهای در دسترس</div>
    <div class="list" id="tools-list"></div>
    <div class="sect">دسترسی گوشی</div>
    <div class="devgrid">
      <button type="button" class="card devc" id="dev-contacts">
        <div class="ric" style="--c:#3B82F6"><svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="7" r="4"/><path d="M3 21v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2M16 3.13a4 4 0 0 1 0 7.75M21 21v-2a4 4 0 0 0-3-3.85"/></svg></div>
        <b>مخاطبین</b><span>جستجو ←</span>
      </button>
      <button type="button" class="card devc" id="dev-location">
        <div class="ric" style="--c:#10B981"><svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="11" r="3"/><path d="M17.66 16.66 13.41 20.9a2 2 0 0 1-2.83 0l-4.24-4.24a8 8 0 1 1 11.32 0z"/></svg></div>
        <b>موقعیت</b><span>نمایش ←</span>
      </button>
      <button type="button" class="card devc" id="dev-scan">
        <div class="ric" style="--c:#F59E0B"><svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7V6a2 2 0 0 1 2-2h2M4 17v1a2 2 0 0 0 2 2h2M16 4h2a2 2 0 0 1 2 2v1M16 20h2a2 2 0 0 0 2-2v-1M5 12h14"/></svg></div>
        <b>اسکنر</b><span>QR و بارکد ←</span>
      </button>
      <button type="button" class="card devc" id="dev-clipboard">
        <div class="ric" style="--c:#EC4899"><svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/><rect x="9" y="3" width="6" height="4" rx="2"/></svg></div>
        <b>کلیپ‌بورد</b><span>خواندن ←</span>
      </button>
      <button type="button" class="card devc wide" id="dev-info">
        <div class="ric" style="--c:#8B5CF6"><svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="17" height="10" rx="2.5"/><path d="M22 11v2"/></svg></div>
        <b>اطلاعات گوشی</b><span>مدل، اندروید و باتری ←</span>
      </button>
    </div>
  </div>
</section>

<!-- ۳ · حافظه -->
<section class="screen" id="screen-memory">
  <div class="hd">
    <div class="hdl">
      <div class="hic"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="5" width="14" height="14" rx="3"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/><rect x="9" y="9" width="6" height="6" rx="1"/></svg></div>
      <div><div class="ht">حافظه</div><div class="hs">آنچه دستیار از تو به خاطر می‌سپارد</div></div>
    </div>
    <div class="hdr"><div class="ib" id="memory-reload" title="بازخوانی">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="1.4" fill="currentColor"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/><circle cx="12" cy="19" r="1.4" fill="currentColor"/></svg>
    </div></div>
  </div>
  <div class="body">
    <div class="hint">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>
      <span>این متن‌ها در ابتدای هر گفتگو به دستیار داده می‌شوند.</span>
    </div>
    <div class="fl">
      <div class="flh"><b>حافظهٔ دستیار</b><span class="tag">MEMORY</span></div>
      <textarea class="ta" id="mem-memory" spellcheck="false"></textarea>
      <div class="cc"><span id="mem-memory-edit">آخرین ویرایش: —</span><span><b id="mem-memory-n">۰</b> / ۲۲۰۰ نویسه</span></div>
      <div class="ccb"><i id="mem-memory-bar" style="width:0%"></i></div>
    </div>
    <div class="fl">
      <div class="flh"><b>دربارهٔ من</b><span class="tag">USER</span></div>
      <textarea class="ta" id="mem-user" spellcheck="false"></textarea>
      <div class="cc"><span id="mem-user-edit">آخرین ویرایش: —</span><span><b id="mem-user-n">۰</b> / ۱۳۷۵ نویسه</span></div>
      <div class="ccb"><i id="mem-user-bar" style="width:0%"></i></div>
    </div>
    <div class="btns">
      <button type="button" class="pbtn" id="mem-save">
        <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="#04140E" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4h11l3 3v13H5z"/><path d="M8 4v5h7V4M8 20v-6h8v6"/></svg>
        ذخیرهٔ تغییرات
      </button>
      <button type="button" class="gbtn" id="mem-reset">بازنشانی</button>
    </div>
  </div>
</section>

<!-- ۴ · مهارت‌ها -->
<section class="screen" id="screen-skills">
  <div class="hd">
    <div class="hdl">
      <div class="hic"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l2.2 5.3L20 9l-4.4 3.8L17 18.5 12 15.5 7 18.5l1.4-5.7L4 9l5.8-.7z"/></svg></div>
      <div><div class="ht">مهارت‌ها</div><div class="hs">دستورالعمل‌های آماده برای کارهای تکراری</div></div>
    </div>
    <div class="hdr"><div class="ib" id="skills-search" title="جستجو">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg>
    </div></div>
  </div>
  <div class="body">
    <div class="seg" id="skills-seg">
      <span class="on" data-f="all">همه (۰)</span>
      <span data-f="on">فعال (۰)</span>
      <span data-f="off">غیرفعال (۰)</span>
    </div>
    <div id="skills-list" style="display:flex;flex-direction:column;gap:12px"></div>
  </div>
  <button type="button" class="fab" id="skills-add" title="مهارت جدید">
    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#04140E" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14"/></svg>
  </button>
</section>

<!-- ۵ · AI Providers -->
<section class="screen" id="screen-providers">
  <div class="hd">
    <div class="hdl">
      <div class="hic"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/><path d="M7 7h.01M7 17h.01"/></svg></div>
      <div><div class="ht">AI Providers</div><div class="hs">ترتیب تلاش مدل‌ها هنگام خطا</div></div>
    </div>
    <div class="hdr"><div class="ib" id="prov-refresh" title="تازه‌سازی">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="1.4" fill="currentColor"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/><circle cx="12" cy="19" r="1.4" fill="currentColor"/></svg>
    </div></div>
  </div>
  <div class="body">
    <div class="active">
      <div class="al">
        <div class="aic"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#04140E" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg></div>
        <div><span class="muted sm">provider فعال</span><b><span id="active-name">—</span> <span class="mchip" dir="ltr" id="active-model">—</span></b></div>
      </div>
      <div class="stats">
        <div><b id="st-lat">—</b><span>تأخیر</span></div>
        <div><b id="st-ok">—</b><span>موفقیت</span></div>
        <div><b id="st-backup">۰</b><span>پشتیبان</span></div>
      </div>
    </div>
    <div class="sect sp"><span>زنجیرهٔ fallback</span><span class="muted sm">برای ترتیب، بکشید</span></div>
    <div class="list" id="prov-list"></div>
    <div class="sect">افزودن provider</div>
    <form class="form" id="prov-form" autocomplete="off">
      <div class="g2">
        <div class="fin"><label>نام</label><div><input id="prov-name" placeholder="DeepSeek"></div></div>
        <div class="fin"><label>مدل</label><div dir="ltr" class="ltr"><input id="prov-model" class="ltr" placeholder="deepseek-chat" dir="ltr"></div></div>
      </div>
      <div class="fin"><label>
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>
        base_url</label><div dir="ltr" class="ltr"><input id="prov-base" class="ltr" placeholder="https://api.deepseek.com/v1" dir="ltr"></div></div>
      <div class="fin"><label>
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M16 7l3 3"/></svg>
        api key</label><div dir="ltr" class="ltr"><input id="prov-key" class="ltr pw" type="password" placeholder="sk-…" dir="ltr"></div></div>
      <div class="form-row vrow">
        <span>پشتیبانی از تصویر (vision)</span>
        <button type="button" class="tg sm" id="prov-vision"><i></i></button>
      </div>
      <button type="submit" class="pbtn sm" id="prov-submit">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#04140E" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14"/></svg>
        <span id="prov-submit-t">افزودن provider</span>
      </button>
      <div class="form-row" id="prov-editrow" hidden>
        <button type="button" id="prov-cancel">لغو ویرایش</button>
        <button type="button" class="del" id="prov-del">حذف provider</button>
      </div>
    </form>
  </div>
</section>

<!-- ۶ · تسک‌ها -->
<section class="screen" id="screen-tasks">
  <div class="hd">
    <div class="hdl">
      <div class="hic"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5M9 2h6"/></svg></div>
      <div><div class="ht">تسک‌ها</div><div class="hs">کارهای زمان‌بندی‌شدهٔ خودکار</div></div>
    </div>
    <div class="hdr"><div class="ib" id="tasks-refresh" title="تازه‌سازی">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="1.4" fill="currentColor"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/><circle cx="12" cy="19" r="1.4" fill="currentColor"/></svg>
    </div></div>
  </div>
  <div class="body">
    <div class="sum">
      <div><b id="tk-on">۰</b><span>فعال</span></div>
      <div><b id="tk-today">۰</b><span>اجرای امروز</span></div>
      <div><b class="r" id="tk-err">۰</b><span>خطا</span></div>
    </div>
    <div class="sect">زمان‌بندی‌ها</div>
    <div id="tasks-list" style="display:flex;flex-direction:column;gap:12px"></div>
  </div>
  <button type="button" class="fab" id="tasks-add" title="تسک جدید">
    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#04140E" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14"/></svg>
  </button>
</section>

<!-- ۷ · ورک‌اسپیس -->
<section class="screen" id="screen-workspace">
  <div class="hd">
    <div class="hdl">
      <div class="hic"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4h4l3 3h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2"/></svg></div>
      <div><div class="ht">ورک‌اسپیس</div><div class="hs">فایل‌های داخل اپ (دستیار هم به آن دسترسی دارد)</div></div>
    </div>
    <div class="hdr"><div class="ib" id="ws-refresh" title="تازه‌سازی">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11A8.1 8.1 0 0 0 4.5 9M4 5v4h4M4 13a8.1 8.1 0 0 0 15.5 2m.5 4v-4h-4"/></svg>
    </div></div>
  </div>
  <div class="body">
    <div class="crumbs" id="ws-crumbs"></div>
    <div id="ws-list" style="display:flex;flex-direction:column;gap:10px"></div>
  </div>
  <button type="button" class="fab" id="ws-add" title="فایل یا پوشهٔ جدید">
    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#04140E" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14"/></svg>
  </button>
</section>

<!-- nav مشترک -->
<nav class="nav" id="nav">
  <button type="button" class="ni on" data-tab="chat">
    <div class="nip"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.9A8 8 0 1 1 21 12z"/></svg></div>
    <span>چت</span>
  </button>
  <button type="button" class="ni" data-tab="tools">
    <div class="nip"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a4 4 0 0 0 5 5L21 13l-8 8-3.5-3.5 1-1L3 9l2-2 7.5 7.5 1-1z"/><path d="M14.7 6.3 17 4l3 3-2.3 2.3"/></svg></div>
    <span>ابزارها</span>
  </button>
  <button type="button" class="ni" data-tab="memory">
    <div class="nip"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="5" width="14" height="14" rx="3"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/><rect x="9" y="9" width="6" height="6" rx="1"/></svg></div>
    <span>حافظه</span>
  </button>
  <button type="button" class="ni" data-tab="skills">
    <div class="nip"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l2.2 5.3L20 9l-4.4 3.8L17 18.5 12 15.5 7 18.5l1.4-5.7L4 9l5.8-.7z"/></svg></div>
    <span>مهارت‌ها</span>
  </button>
  <button type="button" class="ni" data-tab="providers">
    <div class="nip"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/><path d="M7 7h.01M7 17h.01"/></svg></div>
    <span>Providers</span>
  </button>
  <button type="button" class="ni" data-tab="tasks">
    <div class="nip"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5M9 2h6"/></svg></div>
    <span>تسک‌ها</span>
  </button>
  <button type="button" class="ni" data-tab="workspace">
    <div class="nip"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4h4l3 3h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2"/></svg></div>
    <span>ورک‌اسپیس</span>
  </button>
</nav>

<div class="modal" id="modal" hidden><div class="mcard" id="modal-card"></div></div>
<div id="toast"></div>
</div>
<script src="app.js"></script>
<script src="agent.js"></script>
</body>
</html>
```

## فایل 14: `kaixi-tauri/dist/style.css` (جایگزینی کامل)

افزوده در انتهای فایل (فقط توکن‌های موجود): nav قابل اسکرول، چیپ پیوست، toolcard خطا، مودال/مشاهده‌گر، breadcrumb و ردیف ورک‌اسپیس، کارت‌های دستگاه. قوانین قبلی دست نخورده.

```css
/* دستیار کیکسی — تم رسمی طراحی (design/index.html) · بدون تغییر در ظاهر */
@font-face{font-family:V;src:url(fonts/Vazirmatn-Regular.woff2);font-weight:400}
@font-face{font-family:V;src:url(fonts/Vazirmatn-Medium.woff2);font-weight:500}
@font-face{font-family:V;src:url(fonts/Vazirmatn-Bold.woff2);font-weight:700}
:root{--bg:#0B0F14;--s1:#121820;--s2:#18202A;--s3:#1F2935;--bd:rgba(255,255,255,.07);--bd2:rgba(255,255,255,.11);--tx:#E6EDF3;--mu:#8B98A5;--mu2:#5D6976;--ac:#10B981;--ac2:#34D399;--acd:rgba(16,185,129,.14);--r:#F43F5E}
*{box-sizing:border-box;margin:0;padding:0}
html,body{height:100%;overflow:hidden}
body{font-family:V,sans-serif;background:var(--bg);color:var(--tx);-webkit-font-smoothing:antialiased}
code,.ltr{font-family:ui-monospace,Menlo,monospace}
button{font-family:inherit;color:inherit;background:none;border:0;padding:0;cursor:pointer;-webkit-tap-highlight-color:transparent}
input,textarea{font-family:inherit}

/* شل اپ = فریم طراحی، تمام‌صفحه */
.app{width:100%;height:100vh;height:100dvh;display:flex;flex-direction:column;position:relative;background:var(--bg);overflow:hidden;padding-top:env(safe-area-inset-top,0px)}
.screen{display:none;flex:1;flex-direction:column;min-height:0;position:relative}
.screen.on{display:flex}

/* هدر */
.hd{display:flex;justify-content:space-between;align-items:center;padding:10px 18px 14px;flex:none}
.hdl{display:flex;align-items:center;gap:12px}.ht{font-size:21px;font-weight:700;line-height:1.3}.hs{font-size:12.5px;color:var(--mu);display:flex;align-items:center;gap:6px}
.hic{width:42px;height:42px;border-radius:14px;background:var(--acd);color:var(--ac2);display:grid;place-items:center;border:1px solid rgba(16,185,129,.22);flex:none}
.ib{width:40px;height:40px;border-radius:13px;background:var(--s1);border:1px solid var(--bd);display:grid;place-items:center;color:var(--mu);flex:none}
.ib:active{border-color:var(--bd2)}
.chathd{border-bottom:1px solid var(--bd);padding-bottom:12px;background:rgba(18,24,32,.6)}
.av{width:44px;height:44px;border-radius:50%;background:linear-gradient(140deg,#34D399,#059669);color:#04140E;font-weight:700;font-size:21px;display:grid;place-items:center;position:relative;flex:none}
.av em{position:absolute;bottom:1px;left:1px;width:12px;height:12px;border-radius:50%;background:#22C55E;border:2.5px solid var(--bg)}
.dot{width:7px;height:7px;border-radius:50%;display:inline-block;flex:none}.dot.g{background:#22C55E;box-shadow:0 0 0 3px rgba(34,197,94,.18)}.dot.r{background:var(--r);box-shadow:0 0 0 3px rgba(244,63,94,.18)}
.muted{color:var(--mu)}.sm{font-size:12px}

/* بدنهٔ اسکرول‌شونده */
.body{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:4px 16px 16px;display:flex;flex-direction:column;gap:12px;position:relative;scrollbar-width:thin;scrollbar-color:#2A3440 transparent}
.body::-webkit-scrollbar{width:6px}
.body::-webkit-scrollbar-thumb{background:#2A3440;border-radius:3px}
.body::-webkit-scrollbar-track{background:transparent}

/* nav پایین */
.nav{flex:none;height:78px;display:flex;justify-content:space-between;padding:8px 8px calc(14px + env(safe-area-inset-bottom,0px));background:rgba(14,19,26,.96);border-top:1px solid var(--bd)}
.ni{flex:1;display:flex;flex-direction:column;align-items:center;gap:3px;color:var(--mu2);font-size:11.5px;font-weight:500}
.nip{width:52px;height:30px;border-radius:15px;display:grid;place-items:center}
.ni.on{color:var(--ac2)}.ni.on .nip{background:var(--acd)}

/* کلید */
.tg{width:48px;height:28px;border-radius:14px;background:#2A3440;position:relative;flex:none;transition:.2s;box-shadow:inset 0 1px 2px rgba(0,0,0,.4)}
.tg i{position:absolute;top:3px;right:3px;width:22px;height:22px;border-radius:50%;background:#C5CED8;box-shadow:0 2px 5px rgba(0,0,0,.35);transition:.2s}
.tg.on{background:var(--ac)}.tg.on i{right:23px;background:#fff}
.tg.sm{width:40px;height:24px}.tg.sm i{width:18px;height:18px}.tg.sm.on i{right:19px}
.tg:disabled{opacity:.5}

/* چت */
.day{text-align:center;margin:8px 0 2px;flex:none}.day span{font-size:11.5px;color:var(--mu);background:var(--s1);border:1px solid var(--bd);padding:3px 12px;border-radius:20px}
.msg{display:flex;flex-direction:column;max-width:84%}
.msg.in{align-self:flex-start;align-items:flex-start}.msg.out{align-self:flex-end;align-items:flex-end}
.bub{padding:11px 15px;border-radius:20px;font-size:15px;line-height:1.75;word-break:break-word;white-space:pre-wrap}
.in .bub{background:var(--s2);border:1px solid var(--bd);border-top-right-radius:6px}
.out .bub{background:linear-gradient(160deg,#10B981,#059669);color:#03130C;font-weight:500;border-top-left-radius:6px;box-shadow:0 6px 18px rgba(16,185,129,.22)}
.bub.mt{margin-top:8px}.acc{color:var(--ac2)}
.in .bub.err{border-color:rgba(244,63,94,.4);color:#FDA4AF}
.ts{font-size:11px;color:var(--mu2);margin:4px 6px 0}.tick{color:var(--ac2);letter-spacing:-3px;margin-right:3px}
.msg img{max-width:100%;border-radius:16px;display:block;border:1px solid var(--bd)}
.toolcard{width:290px;max-width:84vw;border-radius:18px;background:linear-gradient(180deg,rgba(16,185,129,.10),rgba(16,185,129,.03));border:1px solid rgba(16,185,129,.30);overflow:hidden;border-top-right-radius:6px}
.tch{display:flex;justify-content:space-between;align-items:center;padding:10px 13px;border-bottom:1px dashed rgba(16,185,129,.25);gap:8px}
.tcb{font-size:13.5px;font-weight:700;color:var(--ac2)}.tcn{font-size:12px;color:var(--mu);display:flex;align-items:center;gap:4px}
.tcn code{font-size:11px;background:rgba(255,255,255,.06);padding:1px 6px;border-radius:6px;color:var(--tx)}
.tcr{padding:8px 13px;display:flex;flex-direction:column;gap:6px;font-size:13.5px;line-height:1.8;white-space:pre-wrap;word-break:break-word}
.kv{display:flex;justify-content:space-between;font-size:13px}.kv span{color:var(--mu)}.kv b{font-weight:500}
.tcf{font-size:11px;color:var(--mu2);padding:0 13px 10px}
.sugg{flex:none;display:flex;gap:8px;flex-wrap:wrap;padding:2px 16px 8px}
.sugg span{font-size:12.5px;padding:7px 12px;border-radius:14px;background:var(--s1);border:1px solid var(--bd2);color:var(--tx);cursor:pointer}
.sugg span:active{border-color:rgba(16,185,129,.4);color:var(--ac2)}
.inp{flex:none;display:flex;align-items:center;gap:8px;padding:10px 12px 12px;border-top:1px solid var(--bd)}
.imgt{width:44px;height:44px;border-radius:15px;display:grid;place-items:center;color:var(--mu);background:var(--s1);border:1px solid var(--bd);flex:none}
.imgt.on{background:var(--acd);color:var(--ac2);border-color:rgba(16,185,129,.35)}
.field{flex:1;height:46px;border-radius:23px;background:var(--s2);border:1px solid var(--bd2);display:flex;align-items:center;padding:0 16px;color:var(--tx);font-size:14.5px;outline:none;min-width:0}
.field::placeholder{color:var(--mu2)}
.field:focus{border-color:rgba(16,185,129,.45)}
.sendb{width:46px;height:46px;border-radius:50%;background:var(--ac);display:grid;place-items:center;box-shadow:0 6px 16px rgba(16,185,129,.35);flex:none}
.sendb:disabled{opacity:.55;box-shadow:none}
.sendb svg{transform:scaleX(-1)}

/* ابزارها */
.master{background:linear-gradient(150deg,var(--s2),var(--s1));border:1px solid var(--bd2);border-radius:20px;padding:16px;box-shadow:0 8px 24px rgba(0,0,0,.25);flex:none}
.mrow{display:flex;justify-content:space-between;align-items:center}.mt{font-size:16px;font-weight:700}.ms{font-size:13px;color:var(--mu);display:flex;gap:7px;align-items:center;margin-top:2px}
.bar,.ccb{height:6px;border-radius:3px;background:#24303C;margin-top:14px;overflow:hidden}.bar i,.ccb i{display:block;height:100%;background:var(--ac);border-radius:3px;transition:width .3s}
.mnote{display:flex;gap:6px;align-items:center;font-size:12px;color:var(--mu);margin-top:12px}
.sect{font-size:13px;color:var(--mu);font-weight:500;padding:6px 4px 0;flex:none}.sect.sp{display:flex;justify-content:space-between}
.list{background:var(--s1);border:1px solid var(--bd);border-radius:20px;overflow:hidden;flex:none}
.row{display:flex;align-items:center;gap:13px;padding:14px 15px;border-bottom:1px solid var(--bd)}.row:last-child{border:0}
.ric{width:42px;height:42px;border-radius:13px;display:grid;place-items:center;color:var(--c);background:color-mix(in srgb,var(--c) 15%,transparent);flex:none}
.rt{flex:1;display:flex;flex-direction:column}.rt b{font-size:15px;font-weight:500}.rt span{font-size:12.5px;color:var(--mu);line-height:1.6}
.off .ric,.off .rt,.off .ch .emo,.off .cht b,.off p,.prow.off .pt,.prow.off .mchip{opacity:.55}

/* حافظه */
.hint{display:flex;gap:8px;align-items:center;font-size:12.5px;color:var(--ac2);background:var(--acd);border:1px solid rgba(16,185,129,.2);padding:10px 12px;border-radius:14px;flex:none}
.fl{background:var(--s1);border:1px solid var(--bd);border-radius:20px;padding:14px;flex:none}
.flh{display:flex;justify-content:space-between;align-items:center;margin-bottom:10px}.flh b{font-size:15.5px}
.tag{font-family:ui-monospace,monospace;font-size:10.5px;letter-spacing:.08em;color:var(--mu);border:1px solid var(--bd2);padding:2px 8px;border-radius:8px}
.ta{background:var(--bg);border:1px solid var(--bd2);border-radius:14px;padding:12px 14px;font-size:14px;line-height:1.95;height:176px;width:100%;color:var(--tx);resize:none;outline:none;display:block}
.ta:focus{border-color:rgba(16,185,129,.55)}
.fl:first-of-type .ta{border-color:rgba(16,185,129,.55);box-shadow:0 0 0 4px rgba(16,185,129,.10)}
.cc{display:flex;justify-content:space-between;font-size:11.5px;color:var(--mu2);margin-top:10px}.cc b{color:var(--tx);font-weight:500}
.ccb{margin-top:7px;height:4px}
.btns{display:flex;gap:10px;margin-top:2px;flex:none}
.pbtn{flex:1;height:50px;border-radius:16px;background:var(--ac);color:#04140E;font-weight:700;font-size:15px;display:flex;align-items:center;justify-content:center;gap:8px;box-shadow:0 8px 20px rgba(16,185,129,.28)}
.pbtn:active{filter:brightness(1.08)}
.pbtn.sm{height:40px;font-size:14px;border-radius:14px;flex:none;margin-top:2px;width:100%}
.gbtn{width:110px;height:50px;border-radius:16px;border:1px solid var(--bd2);display:grid;place-items:center;color:var(--mu);font-size:14.5px;flex:none}
.gbtn:active{border-color:var(--bd2);color:var(--tx)}

/* کارت‌ها (مهارت‌ها/تسک‌ها) */
.seg{display:flex;background:var(--s1);border:1px solid var(--bd);border-radius:14px;padding:4px;flex:none}.seg span{flex:1;text-align:center;font-size:13px;padding:7px;border-radius:10px;color:var(--mu);cursor:pointer}.seg .on{background:var(--s3);color:var(--tx);font-weight:500}
.card{background:var(--s1);border:1px solid var(--bd);border-radius:20px;padding:14px 14px 12px;box-shadow:0 4px 14px rgba(0,0,0,.18);flex:none}
.ch{display:flex;align-items:center;gap:12px}.emo{width:42px;height:42px;border-radius:13px;background:var(--s3);display:grid;place-items:center;font-size:20px;flex:none}
.cht{flex:1;display:flex;flex-direction:column;gap:4px;align-items:flex-start;min-width:0}.cht b{font-size:15px;font-weight:500}
.chip{font-size:11px;display:flex;align-items:center;gap:6px;padding:1px 9px 1px 8px;border-radius:10px}.chip.g{color:#4ADE80;background:rgba(34,197,94,.10)}.chip.r{color:#FB7185;background:rgba(244,63,94,.10)}
.chip .dot{width:5px;height:5px;box-shadow:none}
.card p{font-size:13px;color:var(--mu);line-height:1.75;margin:10px 2px 8px}
.cf{display:flex;justify-content:space-between;align-items:center;border-top:1px solid var(--bd);padding-top:10px;font-size:12px;gap:8px}
.acts{display:flex;gap:6px}.ia{width:34px;height:34px;border-radius:11px;background:var(--s2);border:1px solid var(--bd);display:grid;place-items:center;color:var(--mu);flex:none}
.ia.del{color:#FB7185}
.ia.armed{border-color:rgba(244,63,94,.6);background:rgba(244,63,94,.12);animation:pulse 1s infinite}
@keyframes pulse{50%{box-shadow:0 0 0 4px rgba(244,63,94,.15)}}
.fab{position:absolute;left:20px;bottom:96px;width:58px;height:58px;border-radius:19px;background:linear-gradient(150deg,#34D399,#059669);display:grid;place-items:center;box-shadow:0 12px 28px rgba(16,185,129,.45);z-index:5}
.fab:active{filter:brightness(1.07)}

/* providers */
.active{background:linear-gradient(150deg,rgba(16,185,129,.16),var(--s1) 70%);border:1px solid rgba(16,185,129,.3);border-radius:20px;padding:12px 14px;flex:none}
.al{display:flex;gap:12px;align-items:center}.al b{font-size:17px;display:flex;align-items:center;gap:8px}.al span.muted{display:block}
.aic{width:42px;height:42px;border-radius:13px;background:var(--ac);display:grid;place-items:center;flex:none}
.stats{display:flex;margin-top:10px;background:rgba(0,0,0,.2);border-radius:14px;padding:5px 0}.stats div{flex:1;text-align:center;display:flex;flex-direction:column;border-left:1px solid var(--bd)}.stats div:last-child{border:0}
.stats b{font-size:16px}.stats small{font-size:11px;color:var(--mu);margin-right:2px}.stats span{font-size:11px;color:var(--mu)}
.mchip{font-family:ui-monospace,monospace;font-size:11px;font-weight:400;background:var(--s3);border:1px solid var(--bd2);color:#C9D4DE;padding:2px 8px;border-radius:8px;white-space:nowrap}
.prow{display:flex;align-items:center;gap:10px;padding:11px 12px;border-bottom:1px solid var(--bd);touch-action:pan-y}.prow:last-child{border:0}
.prow.dragging{opacity:.65;background:var(--s2)}
.drag{color:var(--mu2);display:grid;cursor:grab;touch-action:none;flex:none;padding:4px}
.prio{width:26px;height:26px;border-radius:9px;background:var(--s3);font-size:13px;font-weight:700;display:grid;place-items:center;color:var(--mu);flex:none;cursor:pointer}.prio.first{background:var(--ac);color:#04140E}
.pt{flex:1;display:flex;flex-direction:row;align-items:center;gap:8px;justify-content:space-between;padding-left:6px;min-width:0;cursor:pointer}
.pt b{font-size:14.5px;font-weight:500;display:flex;align-items:center;gap:8px;direction:ltr;min-width:0}
.test{font-size:12.5px;color:var(--ac2);border:1px solid rgba(16,185,129,.35);padding:5px 11px;border-radius:11px;display:flex;align-items:center;gap:5px;flex:none}
.test:active{background:var(--acd)}
.form{background:var(--s1);border:1px dashed var(--bd2);border-radius:20px;padding:10px 12px;display:flex;flex-direction:column;gap:6px;flex:none}
.g2{display:flex;gap:8px}.g2 .fin{flex:1}
.fin label{font-size:11px;color:var(--mu);display:flex;gap:4px;align-items:center;margin:0 4px 2px}
.fin div{height:34px;border-radius:12px;background:var(--bg);border:1px solid var(--bd2);display:flex;align-items:center;padding:0 12px;font-size:13px}
.fin div:focus-within{border-color:rgba(16,185,129,.5)}
.fin input{width:100%;background:transparent;border:0;outline:none;color:var(--tx);font-size:13px;min-width:0}
.fin input::placeholder{color:var(--mu2)}
.fin .ltr{font-size:12px;justify-content:flex-start}.fin .pw{letter-spacing:.04em;color:var(--mu)}
.form-row{display:flex;justify-content:space-between;align-items:center;font-size:12px;padding:2px 4px 0}
.form-row button{color:var(--mu);font-size:12.5px}
.form-row button.del{color:#FB7185}
.form-row button.del.armed{font-weight:700;animation:pulse 1s infinite}

/* تسک‌ها */
.sum{display:flex;gap:10px;flex:none}.sum div{flex:1;background:var(--s1);border:1px solid var(--bd);border-radius:18px;padding:12px;display:flex;flex-direction:column}
.sum b{font-size:22px}.sum b.r{color:#FB7185}.sum span{font-size:12px;color:var(--mu)}
.schip{font-size:12px;display:flex;gap:5px;align-items:center;color:#A5B4FC;background:rgba(99,102,241,.12);border:1px solid rgba(99,102,241,.25);padding:2px 9px;border-radius:10px;cursor:pointer;flex:none}
.task .cf{margin-top:12px}
.run{display:flex;align-items:center;gap:5px;font-size:12px}.run.g{color:#4ADE80}.run.r{color:#FB7185}.run.n{color:var(--mu2)}

/* toast */
#toast{position:fixed;left:50%;bottom:96px;transform:translate(-50%,14px);background:var(--s3);border:1px solid var(--bd2);color:var(--tx);font-size:13px;padding:10px 16px;border-radius:14px;box-shadow:0 10px 30px rgba(0,0,0,.45);opacity:0;pointer-events:none;transition:.25s;z-index:50;max-width:86vw;text-align:center}
#toast.show{opacity:1;transform:translate(-50%,0)}
#toast.ok{border-color:rgba(16,185,129,.45);color:var(--ac2)}
#toast.error{border-color:rgba(244,63,94,.5);color:#FDA4AF}

/* ===== v2.1 — ایجنت، پیوست، ورک‌اسپیس، دسترسی گوشی (فقط توکن‌های موجود) ===== */

/* nav: ۷ تب، اسکرول افقی در صورت نیاز */
.nav{overflow-x:auto;scrollbar-width:none;gap:2px}
.nav::-webkit-scrollbar{display:none}
.ni{min-width:56px}

/* پیوست‌ها */
.attchips{flex:none;display:flex;gap:6px;flex-wrap:wrap;padding:6px 14px 0}
.attchips.inmsg{padding:6px 2px 0}
.achip{display:inline-flex;align-items:center;gap:6px;font-size:12px;background:var(--s2);border:1px solid var(--bd2);color:var(--tx);padding:4px 10px;border-radius:12px;max-width:240px;cursor:pointer}
.achip .an{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.achip small{color:var(--mu);font-size:10.5px;flex:none}
.achip button{color:var(--mu);font-size:12px;flex:none}
.achip:active{border-color:rgba(16,185,129,.4)}
.inp .ib{height:44px;width:44px;border-radius:15px}
.toolcard.bad{background:linear-gradient(180deg,rgba(244,63,94,.10),rgba(244,63,94,.03));border-color:rgba(244,63,94,.35)}
.toolcard.bad .tcb{color:#FB7185}
.toolcard.bad .tch{border-bottom-color:rgba(244,63,94,.25)}

/* مودال (تأیید، مشاهده‌گر، ویرایشگر) */
.modal{position:fixed;inset:0;z-index:40;display:flex;align-items:flex-end;justify-content:center;background:color-mix(in srgb,var(--bg) 78%,transparent);padding:16px 12px calc(16px + env(safe-area-inset-bottom,0px))}
.modal[hidden]{display:none}
.mcard{width:100%;max-width:520px;max-height:88vh;overflow:auto;background:var(--s1);border:1px solid var(--bd2);border-radius:22px;padding:14px;display:flex;flex-direction:column;gap:12px;box-shadow:0 20px 50px rgba(0,0,0,.5)}
.mh{display:flex;justify-content:space-between;align-items:center;gap:10px}.mh b{font-size:16px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mb{font-size:14px;line-height:1.9;color:var(--tx)}
.viewer{width:100%;height:60vh;border:1px solid var(--bd2);border-radius:14px;background:var(--tx)}
.viewer-img{max-width:100%;border-radius:14px;display:block;border:1px solid var(--bd)}
.viewer-pre{background:var(--bg);border:1px solid var(--bd2);border-radius:14px;padding:12px;font-family:ui-monospace,Menlo,monospace;font-size:12.5px;line-height:1.7;white-space:pre-wrap;word-break:break-word;max-height:60vh;overflow:auto;direction:ltr;text-align:left;margin-top:8px}
.ta.editor{height:50vh;font-family:ui-monospace,Menlo,monospace;font-size:13px;line-height:1.7}
.pbtn.danger{background:var(--r);color:var(--tx);box-shadow:0 8px 20px rgba(244,63,94,.28)}
.mcard .fin input{font-size:14px}
.mcard .fin div{height:42px}

/* ورک‌اسپیس */
.crumbs{flex:none;display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:12.5px;color:var(--mu);background:var(--s1);border:1px solid var(--bd);border-radius:14px;padding:8px 12px}
.crumbs span{cursor:pointer;color:var(--ac2)}
.crumbs span:last-child{color:var(--tx);font-weight:500}
.crumbs i{font-style:normal;color:var(--mu2)}
.wsrow{padding:12px 14px;cursor:pointer;user-select:none;-webkit-user-select:none}
.wsrow .emo{color:var(--mu)}
.wsrow .emo.dir{color:var(--ac2);background:var(--acd)}
.wsrow .cht b{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

/* کارت‌های دسترسی گوشی (ابزارها) */
.devgrid{flex:none;display:grid;grid-template-columns:1fr 1fr;gap:10px}
.devc{display:flex;flex-direction:column;align-items:flex-start;gap:6px;text-align:right;padding:14px}
.devc.wide{grid-column:1 / -1}
.devc b{font-size:14.5px;font-weight:500}
.devc span{font-size:12px;color:var(--ac2)}
.devc:active{border-color:rgba(16,185,129,.35)}

/* فرم provider: کلید vision */
.vrow{padding:4px 4px 2px}
.vrow span{color:var(--mu);font-size:12.5px}
.ia[hidden]{display:none}
```

## فایل 15: `kaixi-tauri/src-tauri/src/lib.rs` (جایگزینی کامل)

فرمان `api` و توکن `__APP_TOKEN__` عیناً حفظ شده. افزوده: فرمان‌های ورک‌اسپیس با canonicalize و رد `../` و symlink، پل `device` به `DevicePlugin`، ثبت پلاگین‌های notification و barcode-scanner (فقط موبایل)، دو تست واحد امنیت مسیر.

```rust
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};

use base64::Engine as _;
use serde::Serialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Manager, Runtime};

// Backend lives in Rust: the token never enters the webview and there is no
// CORS concern (requests are made from the native side).
const BASE: &str = "https://kaixi-ai-bot.vercel.app";
const TOKEN: &str = "__APP_TOKEN__";

/// Max size for a single workspace file read/write (bytes).
const WS_MAX_FILE: u64 = 5 * 1024 * 1024;

/// Generic API bridge: action -> /api/app?action=..., method GET/POST,
/// body is the JSON payload (POST only). Returns the raw response body.
#[tauri::command]
async fn api(action: String, method: String, body: Option<String>) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(300)) // image generation can wait out rate limits
        .build()
        .map_err(|e| format!("client: {e}"))?;

    let url = format!("{BASE}/api/app?action={action}");
    let method = method.to_uppercase();
    let mut req = if method == "POST" {
        client
            .post(&url)
            .header("X-App-Token", TOKEN)
            .header("Content-Type", "application/json")
    } else {
        client.get(&url).header("X-App-Token", TOKEN)
    };

    if let Some(b) = body {
        req = req.body(b);
    }

    let resp = req.send().await.map_err(|e| format!("شبکه: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| format!("read: {e}"))?;
    if !status.is_success() {
        return Err(format!("HTTP {}: {}", status.as_u16(), text));
    }
    Ok(text)
}

/* ------------------------------------------------------------------ */
/*  Workspace: sandboxed file system under <app_data>/workspace        */
/* ------------------------------------------------------------------ */

fn ws_root<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("مسیر داده‌های اپ: {e}"))?
        .join("workspace");
    std::fs::create_dir_all(&dir).map_err(|e| format!("ساخت ورک‌اسپیس: {e}"))?;
    dir.canonicalize().map_err(|e| format!("ورک‌اسپیس: {e}"))
}

/// Lexically normalise a user-supplied relative path. Rejects absolute
/// paths, drive prefixes and any `..` that would climb above the root.
fn normalize_rel(rel: &str) -> Result<PathBuf, String> {
    let rel = rel.trim().replace('\\', "/");
    let rel = rel.trim_start_matches("./");
    let mut out = PathBuf::new();
    for comp in Path::new(rel).components() {
        match comp {
            Component::Normal(c) => out.push(c),
            Component::CurDir => {}
            Component::ParentDir => {
                if !out.pop() {
                    return Err("مسیر خارج از ورک‌اسپیس مجاز نیست".into());
                }
            }
            Component::RootDir | Component::Prefix(_) => {
                return Err("فقط مسیر نسبی داخل ورک‌اسپیس مجاز است".into());
            }
        }
    }
    Ok(out)
}

/// Resolve `rel` under the root and verify (after canonicalize) that the
/// result is still inside the root — also defeats symlink escapes.
/// For paths that do not exist yet, the nearest existing ancestor is checked.
fn safe_path(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let joined = root.join(normalize_rel(rel)?);
    let mut probe = joined.as_path();
    let mut suffix: Vec<std::ffi::OsString> = Vec::new();
    loop {
        if probe.exists() {
            let canon = probe.canonicalize().map_err(|e| format!("مسیر: {e}"))?;
            if !canon.starts_with(root) {
                return Err("مسیر خارج از ورک‌اسپیس مجاز نیست".into());
            }
            let mut full = canon;
            for s in suffix.iter().rev() {
                full.push(s);
            }
            return Ok(full);
        }
        match (probe.parent(), probe.file_name()) {
            (Some(parent), Some(name)) => {
                suffix.push(name.to_os_string());
                probe = parent;
            }
            _ => return Err("مسیر نامعتبر".into()),
        }
    }
}

fn rel_of(root: &Path, p: &Path) -> String {
    p.strip_prefix(root)
        .map(|r| r.to_string_lossy().replace('\\', "/"))
        .unwrap_or_default()
}

fn mtime_ms(meta: &std::fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn mime_of(name: &str) -> &'static str {
    let n = name.to_lowercase();
    let ext = n.rsplit('.').next().unwrap_or("");
    match ext {
        "html" | "htm" => "text/html",
        "md" | "markdown" => "text/markdown",
        "csv" => "text/csv",
        "json" => "application/json",
        "txt" | "log" => "text/plain",
        "js" => "text/javascript",
        "css" => "text/css",
        "xml" => "application/xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "pdf" => "application/pdf",
        _ => "application/octet-stream",
    }
}

#[derive(Serialize)]
struct WsEntry {
    name: String,
    path: String,
    is_dir: bool,
    size: u64,
    modified: u64,
}

#[tauri::command]
fn ws_list<R: Runtime>(app: AppHandle<R>, path: Option<String>) -> Result<Value, String> {
    let root = ws_root(&app)?;
    let dir = safe_path(&root, path.as_deref().unwrap_or(""))?;
    if !dir.is_dir() {
        return Err("پوشه پیدا نشد".into());
    }
    let mut items: Vec<WsEntry> = Vec::new();
    for entry in std::fs::read_dir(&dir).map_err(|e| format!("خواندن پوشه: {e}"))? {
        let entry = entry.map_err(|e| format!("خواندن پوشه: {e}"))?;
        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        let p = entry.path();
        items.push(WsEntry {
            name: entry.file_name().to_string_lossy().to_string(),
            path: rel_of(&root, &p),
            is_dir: meta.is_dir(),
            size: if meta.is_dir() { 0 } else { meta.len() },
            modified: mtime_ms(&meta),
        });
    }
    items.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then(a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(json!({ "path": rel_of(&root, &dir), "items": items }))
}

#[tauri::command]
fn ws_read<R: Runtime>(app: AppHandle<R>, path: String) -> Result<Value, String> {
    let root = ws_root(&app)?;
    let p = safe_path(&root, &path)?;
    let meta = std::fs::metadata(&p).map_err(|_| "فایل پیدا نشد".to_string())?;
    if meta.is_dir() {
        return Err("این مسیر پوشه است".into());
    }
    if meta.len() > WS_MAX_FILE {
        return Err("فایل بزرگ‌تر از ۵ مگابایت است".into());
    }
    let bytes = std::fs::read(&p).map_err(|e| format!("خواندن فایل: {e}"))?;
    let name = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let mime = mime_of(&name);
    match String::from_utf8(bytes) {
        Ok(text) => Ok(json!({
            "path": rel_of(&root, &p), "name": name, "size": meta.len(),
            "modified": mtime_ms(&meta), "mime": mime, "text": text
        })),
        Err(e) => Ok(json!({
            "path": rel_of(&root, &p), "name": name, "size": meta.len(),
            "modified": mtime_ms(&meta), "mime": mime,
            "b64": base64::engine::general_purpose::STANDARD.encode(e.into_bytes())
        })),
    }
}

#[tauri::command]
fn ws_write<R: Runtime>(
    app: AppHandle<R>,
    path: String,
    content: String,
    b64: Option<bool>,
) -> Result<Value, String> {
    let root = ws_root(&app)?;
    let rel = normalize_rel(&path)?;
    if rel.as_os_str().is_empty() {
        return Err("نام فایل لازم است".into());
    }
    let p = safe_path(&root, &path)?;
    if p.is_dir() {
        return Err("این مسیر پوشه است".into());
    }
    let data: Vec<u8> = if b64.unwrap_or(false) {
        base64::engine::general_purpose::STANDARD
            .decode(content.as_bytes())
            .map_err(|e| format!("base64: {e}"))?
    } else {
        content.into_bytes()
    };
    if data.len() as u64 > WS_MAX_FILE {
        return Err("فایل بزرگ‌تر از ۵ مگابایت است".into());
    }
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("ساخت پوشه: {e}"))?;
        // Re-check after creating parents (defence in depth).
        let canon = parent.canonicalize().map_err(|e| format!("مسیر: {e}"))?;
        if !canon.starts_with(&root) {
            return Err("مسیر خارج از ورک‌اسپیس مجاز نیست".into());
        }
    }
    std::fs::write(&p, &data).map_err(|e| format!("نوشتن فایل: {e}"))?;
    Ok(json!({ "path": rel_of(&root, &p), "size": data.len() }))
}

#[tauri::command]
fn ws_mkdir<R: Runtime>(app: AppHandle<R>, path: String) -> Result<Value, String> {
    let root = ws_root(&app)?;
    let rel = normalize_rel(&path)?;
    if rel.as_os_str().is_empty() {
        return Err("نام پوشه لازم است".into());
    }
    let p = safe_path(&root, &path)?;
    std::fs::create_dir_all(&p).map_err(|e| format!("ساخت پوشه: {e}"))?;
    let canon = p.canonicalize().map_err(|e| format!("مسیر: {e}"))?;
    if !canon.starts_with(&root) {
        let _ = std::fs::remove_dir(&p);
        return Err("مسیر خارج از ورک‌اسپیس مجاز نیست".into());
    }
    Ok(json!({ "path": rel_of(&root, &canon) }))
}

#[tauri::command]
fn ws_delete<R: Runtime>(app: AppHandle<R>, path: String) -> Result<Value, String> {
    let root = ws_root(&app)?;
    let rel = normalize_rel(&path)?;
    if rel.as_os_str().is_empty() {
        return Err("حذف ریشهٔ ورک‌اسپیس مجاز نیست".into());
    }
    let p = safe_path(&root, &path)?;
    if p == root {
        return Err("حذف ریشهٔ ورک‌اسپیس مجاز نیست".into());
    }
    let meta = std::fs::symlink_metadata(&p).map_err(|_| "فایل پیدا نشد".to_string())?;
    if meta.is_dir() {
        std::fs::remove_dir_all(&p).map_err(|e| format!("حذف پوشه: {e}"))?;
    } else {
        std::fs::remove_file(&p).map_err(|e| format!("حذف فایل: {e}"))?;
    }
    Ok(json!({ "deleted": rel_of(&root, &p) }))
}

/* ------------------------------------------------------------------ */
/*  Device bridge: Kotlin plugin (gen/android/.../DevicePlugin.kt)     */
/* ------------------------------------------------------------------ */

#[cfg(target_os = "android")]
struct DeviceHandle<R: Runtime>(tauri::plugin::PluginHandle<R>);

fn device_plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::<R, ()>::new("kaixi-device")
        .setup(|_app, _api| {
            #[cfg(target_os = "android")]
            {
                let handle = _api.register_android_plugin("com.mahan.kaixi", "DevicePlugin")?;
                _app.manage(DeviceHandle(handle));
            }
            Ok(())
        })
        .build()
}

/// Calls a @Command method of DevicePlugin. `method` examples:
/// contacts, smsRead, smsSend, location, deviceInfo, clipboardRead,
/// clipboardWrite, pickFiles, cameraCapture, shareFile, checkPerm, requestPerm.
#[tauri::command]
async fn device<R: Runtime>(app: AppHandle<R>, method: String, args: Option<Value>) -> Result<Value, String> {
    #[cfg(target_os = "android")]
    {
        let handle = app
            .try_state::<DeviceHandle<R>>()
            .ok_or_else(|| "پل بومی آماده نیست".to_string())?
            .0
            .clone();
        let payload = args.unwrap_or_else(|| json!({}));
        tauri::async_runtime::spawn_blocking(move || {
            handle
                .run_mobile_plugin::<Value>(&method, payload)
                .map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| format!("اجرای پل: {e}"))?
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, method, args);
        Err("این قابلیت فقط روی اندروید در دسترس است".into())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(device_plugin());

    #[cfg(mobile)]
    let builder = builder.plugin(tauri_plugin_barcode_scanner::init());

    builder
        .invoke_handler(tauri::generate_handler![
            api, ws_list, ws_read, ws_write, ws_mkdir, ws_delete, device
        ])
        .run(tauri::generate_context!())
        .expect("error while building tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_rejects_escape() {
        assert!(normalize_rel("../etc/passwd").is_err());
        assert!(normalize_rel("a/../../b").is_err());
        assert!(normalize_rel("/abs").is_err());
        assert_eq!(normalize_rel("a/./b/../c").unwrap(), PathBuf::from("a/c"));
        assert_eq!(normalize_rel("").unwrap(), PathBuf::new());
    }

    #[test]
    fn safe_path_stays_inside() {
        let base = std::env::temp_dir().join(format!("kaixi-ws-test-{}", std::process::id()));
        std::fs::create_dir_all(base.join("sub")).unwrap();
        let root = base.canonicalize().unwrap();
        assert!(safe_path(&root, "sub/new/file.txt").unwrap().starts_with(&root));
        assert!(safe_path(&root, "../x").is_err());
        #[cfg(unix)]
        {
            let outside = std::env::temp_dir();
            let link = root.join("escape");
            let _ = std::os::unix::fs::symlink(&outside, &link);
            assert!(safe_path(&root, "escape/x.txt").is_err());
        }
        let _ = std::fs::remove_dir_all(&base);
    }
}
```

## فایل 16: `kaixi-tauri/src-tauri/Cargo.toml` (جایگزینی کامل)

نسخه 2.1.0؛ افزوده: `base64`، `tauri-plugin-notification`، و `tauri-plugin-barcode-scanner` فقط برای موبایل.

```toml
[package]
name = "app"
version = "2.1.0"
description = "دستیار کیکسی — Kaixi Assistant"
authors = ["mahan"]
license = ""
repository = ""
edition = "2024"
rust-version = "1.92"

[lib]
name = "app_lib"
crate-type = ["staticlib", "cdylib", "rlib"]

[build-dependencies]
tauri-build = { version = "2.8.0", features = [] }

[dependencies]
serde_json = "1.0"
serde = { version = "1.0", features = ["derive"] }
tauri = { version = "2.13.0", features = [] }
reqwest = { version = "0.12", default-features = false, features = ["json", "rustls-tls"] }
base64 = "0.22"
tauri-plugin-notification = "2.3.3"

[target.'cfg(any(target_os = "android", target_os = "ios"))'.dependencies]
tauri-plugin-barcode-scanner = "2.4.2"
```

## فایل 17: `kaixi-tauri/src-tauri/capabilities/default.json` (جایگزینی کامل)

افزوده: `notification:default`.

```json
{
  "$schema": "../gen/schemas/desktop-schema.json",
  "identifier": "default",
  "description": "enables the default permissions",
  "windows": [
    "main"
  ],
  "permissions": [
    "core:default",
    "notification:default"
  ]
}
```

## فایل 18: `kaixi-tauri/package.json` (جایگزینی کامل)

نسخه 2.1.0؛ افزوده: بسته‌های JS دو پلاگین (برای هم‌خوانی نسخه؛ کد بدون باندلر مستقیماً با invoke صدا می‌زند).

```json
{
  "name": "kaixi-tauri",
  "private": true,
  "version": "2.1.0",
  "type": "module",
  "scripts": {
    "tauri": "tauri"
  },
  "dependencies": {
    "@tauri-apps/plugin-barcode-scanner": "~2.5.3",
    "@tauri-apps/plugin-notification": "~2.8.1"
  },
  "devDependencies": {
    "@tauri-apps/cli": "^2.13.0"
  }
}
```

### `src-tauri/gen/android/app/src/main/AndroidManifest.xml` (درج بلوک)

این خط‌ها را **دقیقاً زیر** خط موجود `<uses-permission android:name="android.permission.INTERNET" />` اضافه کن؛ بقیهٔ مانیفست دست نمی‌خورد (FileProvider لازم نیست):

```xml
<uses-permission android:name="android.permission.READ_CONTACTS" />
<uses-permission android:name="android.permission.READ_SMS" />
<uses-permission android:name="android.permission.SEND_SMS" />
<uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />
<uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" />
<uses-permission android:name="android.permission.CAMERA" />
<uses-permission android:name="android.permission.READ_MEDIA_IMAGES" />
<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />
<uses-feature android:name="android.hardware.camera" android:required="false" />
<uses-feature android:name="android.hardware.telephony" android:required="false" />
<uses-feature android:name="android.hardware.location.gps" android:required="false" />
```

### `kaixi-bot/vercel.json` (درج بلوک)

داخل شیء اصلی، کنار `crons` موجود اضافه کن تا حلقهٔ ایجنت تا ۳۰۰ ثانیه وقت داشته باشد:

```json
"functions": {
  "api/app.js": { "maxDuration": 300 }
}
```

### `src-tauri/tauri.conf.json`

تغییری لازم نیست (capabilities از پوشهٔ `capabilities/` خوانده می‌شوند). فقط `"version": "2.1.0"` را خودت بگذار.

## نکات بیلد

1. **Supabase:** محتوای `kaixi-bot/supabase/agent.sql` را یک بار در SQL Editor اجرا کن.
2. **سرور:** در `kaixi-bot` دستور `npm install` (برای `pdf-parse`)، بلوک `functions` را به `vercel.json` اضافه کن و deploy کن. env جدیدی لازم نیست.
3. **اپ:** فایل‌ها را جایگذاری کن، بلوک مانیفست را اضافه کن، بعد:
   ```bash
   cd kaixi-tauri
   npm install
   cargo update -p tauri-plugin-notification -p tauri-plugin-barcode-scanner --manifest-path src-tauri/Cargo.toml
   npx tauri android build --apk --target aarch64
   ```
   امضا با همان `release.keystore` فعلی (چیزی در تنظیمات امضا عوض نشده).
4. **تست سریع بعد از نصب:** در چت بنویس «ساعت چنده و باتری گوشیم چقدره؟» → باید دو کارت ابزار (`time` روی سرور و `device_info` روی گوشی) و بعد جواب نهایی ببینی.
5. **vision:** برای فهم تصویر، در Providers کلید «پشتیبانی از تصویر» را برای providerی که مدل vision دارد روشن کن.

### آنچه تست شد
- سرور: `node --check` همهٔ فایل‌ها؛ تست حلقه با fetch شبیه‌سازی‌شده (ابزار remote + local، `agent_step`، سقف ۶ مرحله، ذخیرهٔ تاریخچه با `[پیوست: …]`، حافظهٔ خودکار، مرحله‌بندی مهارت)؛ پارسر روی ۷ حالت خراب/سالم؛ استخراج متن PDF واقعی.
- رست: `cargo test` روی دسکتاپ (۲ تست امنیت مسیر سبز) و `cargo check --target aarch64-linux-android` برای کد مخصوص اندروید.
- فرانت: اجرای کامل در Chromium با `__TAURI__` شبیه‌سازی‌شده، بدون خطای JS (چت ایجنتی، پیوست، ورک‌اسپیس، ویرایشگر و پیش‌نمایش HTML).
- **Kotlin اینجا کامپایل نشد** (SDK اندروید در دسترس نبود)؛ API آن با سورس `tauri-android` (Plugin، Invoke، JSObject، `@Permission`، `@ActivityCallback`) تطبیق داده شده. اگر Gradle خطایی داد، متن خطا را بفرست.
