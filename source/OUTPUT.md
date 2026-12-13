# خروجی پیاده‌سازی — دستیار کیکسی v3 (رابط کامل + استریم + توقف واقعی + انیمیشن‌ها)

> این فایل جایگزین خروجی v2.1 است. فایل‌های v2.1 که در v3 تغییر نکرده‌اند (parse.js، files.js، DevicePlugin.kt، Permissions.kt، capabilities، Cargo.toml، package.json و …) همان نسخهٔ شاخهٔ `agent-v2.1` هستند. توضیح کامل طراحی و قابلیت‌ها: `design/v3/README.md`.

## جدول مشخصات

| # | مسیر | وضعیت | نقش |
|---|---|---|---|
| 1 | `kaixi-bot/supabase/v3.sql` | جدید | جدول‌های ai_conversations / ai_messages، app_prefs، cancelled (idempotent) |
| 2 | `kaixi-bot/lib/stream.js` | جدید | استریم provider (SSE)، زنجیرهٔ fallback با reset، ReplyExtractor، نویسندهٔ SSE |
| 3 | `kaixi-bot/lib/convos.js` | جدید | گفتگوها، پیام‌ها، جستجو، خروجی، انتقال تاریخچه، تنظیمات اپ |
| 4 | `kaixi-bot/lib/chat.js` | جدید | چت ساده با گفتگو و استریم (+ حلقهٔ ابزار marker) |
| 5 | `kaixi-bot/lib/agent.js` | جایگزینی کامل | hooks استریم/لغو، گفتگو، regenerate/edit، عنوان خودکار، سبک پاسخ |
| 6 | `kaixi-bot/lib/store.js` | جایگزینی کامل | + cancelSession / isCancelled |
| 7 | `kaixi-bot/api/app.js` | جایگزینی کامل | actionهای جدید v3 (همه پشت X-App-Token)، سازگار با قبل |
| 8 | `kaixi-bot/test/v3-api.test.js` | جدید | ۱۷ تست بدون شبکه |
| 9 | `kaixi-tauri/src-tauri/src/lib.rs` | جایگزینی کامل | api قابل لغو، api_stream با Channel، api_cancel |
| 10 | `kaixi-tauri/src-tauri/gen/android/app/src/main/AndroidManifest.additions.xml` | جایگزینی کامل | + مجوز VIBRATE |
| 11 | `kaixi-tauri/dist/index.html` | جایگزینی کامل | هدر گفتگو، aurora، تنظیمات جدید، اسکریپت‌های جدید |
| 12 | `kaixi-tauri/dist/style.css` | جایگزینی کامل | بخش ۱۷: ripple، مورف، موج، استریم، گفتگوها، تنظیمات، aurora |
| 13 | `kaixi-tauri/dist/theme.js` | بدون تغییر (برای کامل بودن) | اعمال تم پیش از رنگ‌آمیزی |
| 14 | `kaixi-tauri/dist/net.js` | جدید | لایهٔ شبکه: call / stream / cancel / Run / probe |
| 15 | `kaixi-tauri/dist/app.js` | جایگزینی کامل | رندر استریم و اقدام‌های پیام، توقف واقعی، تنظیمات |
| 16 | `kaixi-tauri/dist/agent.js` | جایگزینی کامل | نوبت استریم ایجنت/چت، ابزارهای محلی، ورک‌اسپیس، گوشی |
| 17 | `kaixi-tauri/dist/convo.js` | جدید | گفتگوها، جستجو، خروجی، اقدام‌ها، Prefs |
| 18 | `kaixi-tauri/dist/fx.js` | جدید | ripple، لرزش، کشیدن شیت، مورف |

## قرارداد API (افزوده؛ همهٔ actionهای قبلی بدون تغییر)

```
{BASE}/api/app?action=<action>   + هدر X-App-Token
GET  ping                                            -> {ok, version:"3.0", features[]}
POST chat_stream  {text, conversation_id?|new_conversation, regenerate?, edit_message_id?}  -> SSE
POST agent_stream {text, session_id, conversation_id?, attachments?, regenerate?, edit_message_id?} -> SSE
POST agent_step_stream {session_id, results[]}       -> SSE
     SSE: data: {"type":"conversation|user_message|status|step|delta|reset|pending|done|title|final|error|end", ...}
POST agent_cancel {session_id}                       -> {ok, cancelled:true}
GET  conversations[&archived=1]                      -> {ok, conversations[]}
POST conversations {op:create|rename|pin|archive|delete|delete_all(confirm:true)|clear|export|autotitle|import_legacy, id?, title?, pinned?}
GET  messages&conversation_id=..[&before=id]         -> {ok, conversation, messages[]}
POST messages {op:delete|feedback|update, id, feedback?, content?}
GET  search&q=..                                     -> {ok, conversations[], messages[{id,conversation_id,title,role,snippet}]}
GET  settings | POST settings {persona?, temperature?, system_prompt?, thinking?, model?, prefs?}
chat / agent / image / history: conversation_id اختیاری (بدون آن رفتار قدیمی)
```

## رست — فرمان‌ها
- `api(action, method, body, id?, query?)` — مثل قبل؛ با `id` قابل لغو است و `query` پارامتر URL اضافه می‌کند.
- `api_stream(id, action, body, onEvent: Channel)` — بدنهٔ SSE را chunk به chunk می‌فرستد: `{t:"open"|"chunk"|"error"|"end", d?}`.
- `api_cancel(id) -> bool` — تسک در حال اجرا را abort می‌کند.


## فایل 1: `kaixi-bot/supabase/v3.sql` (جدید)

`````sql
-- Kaixi v3 — conversations, messages, synced settings, agent cancel flag.
-- Idempotent: safe to run more than once (Supabase SQL editor).
-- Requires agent.sql (v2.1) to have been run first.
create extension if not exists pgcrypto;

-- Multiple conversations with titles (rename / pin / archive / delete).
create table if not exists ai_conversations (
  id uuid primary key default gen_random_uuid(),
  title text not null default 'گفتگوی جدید',
  pinned boolean not null default false,
  archived boolean not null default false,
  last_preview text default '',
  message_count int not null default 0,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
alter table ai_conversations add column if not exists pinned boolean not null default false;
alter table ai_conversations add column if not exists archived boolean not null default false;
alter table ai_conversations add column if not exists last_preview text default '';
alter table ai_conversations add column if not exists message_count int not null default 0;
create index if not exists ai_conversations_list_idx on ai_conversations (archived, pinned desc, updated_at desc);

-- Messages of a conversation. meta holds the agent trace, attachments,
-- saved files, image file id, stopped/edited flags.
create table if not exists ai_messages (
  id bigserial primary key,
  conversation_id uuid not null references ai_conversations(id) on delete cascade,
  role text not null,
  content text not null default '',
  meta jsonb not null default '{}'::jsonb,
  feedback smallint not null default 0,
  created_at timestamptz default now()
);
alter table ai_messages add column if not exists meta jsonb not null default '{}'::jsonb;
alter table ai_messages add column if not exists feedback smallint not null default 0;
create index if not exists ai_messages_conv_idx on ai_messages (conversation_id, id desc);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'ai_messages_role_chk') then
    alter table ai_messages add constraint ai_messages_role_chk check (role in ('user', 'assistant', 'system'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'ai_messages_feedback_chk') then
    alter table ai_messages add constraint ai_messages_feedback_chk check (feedback between -1 and 1);
  end if;
end $$;

-- Fast ILIKE search over titles and message text.
create extension if not exists pg_trgm;
create index if not exists ai_messages_content_trgm on ai_messages using gin (content gin_trgm_ops);
create index if not exists ai_conversations_title_trgm on ai_conversations using gin (title gin_trgm_ops);

-- Synced app preferences (name, mode, streaming, send-on-enter, haptics, auto title, theme).
alter table ai_bot_settings add column if not exists app_prefs jsonb default '{}'::jsonb;

-- Stop button: the agent loop checks this flag between steps.
alter table ai_agent_sessions add column if not exists cancelled boolean default false;

-- Server uses the service key (bypasses RLS); keep anon locked out.
alter table ai_conversations enable row level security;
alter table ai_messages enable row level security;
`````

## فایل 2: `kaixi-bot/lib/stream.js` (جدید)

`````javascript
'use strict';

// Token streaming for the app API (v3).
//
//  - streamCompatible(): one OpenAI-compatible provider with `stream:true`,
//    parsing the provider's SSE (`data: {...}` / `data: [DONE]`). Providers
//    that ignore `stream` and answer with plain JSON are handled too (the
//    whole answer arrives as a single delta).
//  - streamChain(): walks the enabled provider rows (priority order) exactly
//    like ai.js / agent.js do, falling back to the free Pollinations tier.
//    A provider that fails before its first token is skipped silently; one
//    that fails mid-answer triggers onReset() so the client clears the text
//    before the next provider starts.
//  - ReplyExtractor: incremental decoder for the agent JSON protocol. It
//    streams the value of {"reply":"..."} while it is still being generated,
//    stays silent for {"tool_calls":[...]}, and streams plain-text answers
//    from models that ignore the protocol.
//  - sse(): Server-Sent Events writer for a Vercel Node response.

const cfg = require('./config');
const db = require('./db');
const ai = require('./ai');

const POLLINATIONS_URL = 'https://text.pollinations.ai/openai';
const FIRST_BYTE_TIMEOUT_MS = 60000; // provider must start answering within this
const IDLE_TIMEOUT_MS = 45000; // max silence between two chunks

function abortError() {
  const e = new Error('aborted');
  e.name = 'AbortError';
  e.aborted = true;
  return e;
}

/** Links an outer AbortSignal to a fresh controller with idle timeouts. */
function linkedController(outer) {
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (outer) {
    if (outer.aborted) ctrl.abort();
    else outer.addEventListener('abort', onAbort, { once: true });
  }
  let timer = null;
  const arm = (ms) => {
    clearTimeout(timer);
    timer = setTimeout(() => ctrl.abort(), ms);
  };
  const done = () => {
    clearTimeout(timer);
    if (outer) outer.removeEventListener('abort', onAbort);
  };
  return { ctrl, arm, done };
}

/** Extracts the text delta from one parsed SSE JSON chunk. */
function deltaOf(obj) {
  if (!obj || typeof obj !== 'object') return '';
  if (obj.error) {
    const e = new Error((obj.error && obj.error.message) || JSON.stringify(obj.error));
    e.type = obj.error && obj.error.type;
    throw e;
  }
  const ch = obj.choices && obj.choices[0];
  if (!ch) return '';
  if (ch.delta && typeof ch.delta.content === 'string') return ch.delta.content;
  if (ch.message && typeof ch.message.content === 'string') return ch.message.content; // non-standard
  if (typeof ch.text === 'string') return ch.text;
  return '';
}

/**
 * Streams one OpenAI-compatible chat completion.
 * Returns the full text. Calls onDelta(text) for every token chunk.
 */
async function streamCompatible({
  base,
  key,
  model,
  kind,
  messages,
  temperature = 0.7,
  maxTokens = 4096,
  thinking,
  signal,
  onDelta,
  fetchImpl,
}) {
  const doFetch = fetchImpl || fetch;
  let url;
  const headers = { 'Content-Type': 'application/json', Accept: 'text/event-stream' };
  const body = { messages, temperature, max_tokens: maxTokens, stream: true };
  if (kind === 'pollinations') {
    url = POLLINATIONS_URL;
    body.model = model && model !== cfg.DEFAULT_MODEL ? model : 'openai';
  } else {
    const root = String(base || '').replace(/\/+$/, '');
    url = /\/chat\/completions$/.test(root) ? root : `${root}/chat/completions`;
    if (key) headers.Authorization = `Bearer ${key}`;
    body.model = model || cfg.DEFAULT_MODEL;
    if (thinking) body.reasoning_effort = thinking;
  }

  const link = linkedController(signal);
  link.arm(FIRST_BYTE_TIMEOUT_MS);
  let full = '';
  try {
    const res = await doFetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: link.ctrl.signal });
    const ctype = String((res.headers && res.headers.get && res.headers.get('content-type')) || '');
    if (!res.ok) {
      let detail = '';
      try {
        detail = await res.text();
      } catch (_) { /* ignore */ }
      let msg = `HTTP ${res.status}`;
      try {
        const j = JSON.parse(detail);
        if (j && j.error) msg = (j.error.message || JSON.stringify(j.error)) + ` (${res.status})`;
      } catch (_) {
        if (detail) msg += ': ' + detail.slice(0, 300);
      }
      throw new Error(msg);
    }

    // Provider ignored stream:true -> classic JSON body.
    if (!/event-stream/i.test(ctype) || !res.body) {
      const text = await res.text();
      let data = null;
      try {
        data = JSON.parse(text);
      } catch (_) {
        data = null;
      }
      let content = '';
      if (data) {
        if (data.error) throw new Error(data.error.message || JSON.stringify(data.error));
        const ch = data.choices && data.choices[0];
        content = ch && ch.message ? ch.message.content : '';
      } else if (/^\s*data:/m.test(text)) {
        // SSE body with a wrong content-type: parse it in one go.
        for (const line of text.split('\n')) {
          const m = /^data:\s?(.*)$/.exec(line.trim());
          if (!m || m[1] === '[DONE]') continue;
          try {
            content += deltaOf(JSON.parse(m[1]));
          } catch (e) {
            if (e && e.type) throw e;
          }
        }
      } else {
        content = text;
      }
      if (!content || !String(content).trim()) throw new Error('پاسخ خالی از مدل');
      full = String(content);
      if (onDelta) onDelta(full);
      return full;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buf = '';
    let finished = false;
    while (!finished) {
      link.arm(full ? IDLE_TIMEOUT_MS : FIRST_BYTE_TIMEOUT_MS);
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).replace(/\r$/, '');
        buf = buf.slice(nl + 1);
        if (!line || line.startsWith(':')) continue;
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') {
          finished = true;
          break;
        }
        let obj;
        try {
          obj = JSON.parse(payload);
        } catch (_) {
          continue; // partial / keep-alive garbage
        }
        const d = deltaOf(obj);
        if (d) {
          full += d;
          if (onDelta) onDelta(d);
        }
      }
    }
    try {
      reader.cancel().catch(() => {});
    } catch (_) { /* ignore */ }
    if (!full.trim()) throw new Error('پاسخ خالی از مدل');
    return full;
  } catch (e) {
    if (signal && signal.aborted) throw abortError();
    if (e && e.name === 'AbortError') {
      const t = new Error('timeout: provider stopped responding');
      t.partial = full;
      throw t;
    }
    if (e) e.partial = full;
    throw e;
  } finally {
    link.done();
  }
}

/** The enabled provider list for streaming, same order as the non-stream chain. */
async function providerRows({ vision = false } = {}) {
  let rows = [];
  try {
    rows = ((await db.listProviders()) || []).filter((p) => p.enabled);
  } catch (e) {
    console.error('stream providers:', e.message);
  }
  if (vision) rows = rows.filter((p) => p.vision);
  if (!rows.length && !vision) {
    // Legacy env chain (identical to agent.legacyChain).
    if (cfg.APINEX_KEY) rows.push({ name: 'Apinex', base_url: cfg.APINEX_BASE, api_key: cfg.APINEX_KEY, model: cfg.DEFAULT_MODEL, kind: 'openai' });
    if (cfg.AI_KEY) rows.push({ name: 'AI', base_url: cfg.AI_BASE, api_key: cfg.AI_KEY, model: cfg.DEFAULT_MODEL, kind: 'openai' });
  }
  return rows;
}

/**
 * Streams through the provider chain.
 * opts: {messages, temperature, maxTokens, thinking, vision, signal, onDelta, onReset, onProvider}
 * Returns {text, provider}.
 */
async function streamChain(opts) {
  const rows = await providerRows({ vision: !!opts.vision });
  if (opts.vision && !rows.length) throw new Error('NO_VISION');
  const chain = rows.slice();
  if (!opts.vision) chain.push({ name: 'Pollinations', kind: 'pollinations', model: 'openai' });

  let last = null;
  let emitted = false;
  for (const p of chain) {
    if (opts.signal && opts.signal.aborted) throw abortError();
    if (emitted && opts.onReset) opts.onReset();
    emitted = false;
    try {
      if (opts.onProvider) opts.onProvider(p);
      const text = await streamCompatible({
        base: p.base_url,
        key: p.api_key,
        model: p.model || opts.model,
        kind: p.kind,
        messages: opts.messages,
        temperature: opts.temperature != null ? opts.temperature : 0.7,
        maxTokens: opts.maxTokens || 4096,
        thinking: opts.thinking,
        signal: opts.signal,
        fetchImpl: opts.fetchImpl,
        onDelta: (d) => {
          emitted = true;
          if (opts.onDelta) opts.onDelta(d);
        },
      });
      if (p.id) db.touchProvider(p.id, { ok: true }).catch(() => {});
      return { text, provider: p.name || p.kind };
    } catch (e) {
      if (e && e.aborted) throw e;
      last = e;
      if (p.id) db.touchProvider(p.id, { error: e.message }).catch(() => {});
      console.error(`stream provider "${p.name || p.kind}" failed:`, e.message);
    }
  }

  // Every streaming attempt failed: one last non-streaming try (Pollinations
  // with its rate-limit wait) so a stream request is never worse than `chat`.
  if (!opts.vision) {
    if (emitted && opts.onReset) opts.onReset();
    const text = await ai.callCompatible({
      kind: 'pollinations',
      messages: opts.messages,
      temperature: opts.temperature != null ? opts.temperature : 0.7,
      maxTokens: opts.maxTokens || 4096,
      allowWait: true,
    });
    if (opts.onDelta) opts.onDelta(text);
    return { text, provider: 'Pollinations' };
  }
  throw last || new Error('هیچ providerی پاسخ نداد');
}

/* ------------------------------------------------------------------ */
/*  Incremental reply extractor for the agent JSON protocol            */
/* ------------------------------------------------------------------ */

class ReplyExtractor {
  constructor(onText) {
    this.onText = onText;
    this.raw = '';
    this.mode = 'detect'; // detect | json | text | silent
    this.pos = 0; // scan position inside raw (json mode)
    this.inReply = false;
    this.done = false;
    this.emitted = '';
  }

  emit(s) {
    if (!s) return;
    this.emitted += s;
    if (this.onText) this.onText(s);
  }

  /** Strips a leading <think> block and ``` fence; returns the usable start index or -1 (need more data). */
  startIndex() {
    let s = this.raw;
    let off = 0;
    const lead = s.match(/^\s*/)[0].length;
    off += lead;
    if (/^<think>/i.test(s.slice(off))) {
      const end = s.toLowerCase().indexOf('</think>', off);
      if (end === -1) return -1;
      off = end + 8;
      off += s.slice(off).match(/^\s*/)[0].length;
    }
    const rest = s.slice(off);
    if (/^```/.test(rest)) {
      const nl = rest.indexOf('\n');
      if (nl === -1) return -1;
      off += nl + 1;
      off += s.slice(off).match(/^\s*/)[0].length;
    }
    if (off >= s.length) return -1;
    return off;
  }

  push(chunk) {
    if (this.done || !chunk) return;
    this.raw += chunk;
    if (this.mode === 'detect') {
      const i = this.startIndex();
      if (i === -1) return;
      if (this.raw[i] === '{') {
        this.mode = 'json';
        this.pos = i;
      } else {
        this.mode = 'text';
        this.emit(this.raw.slice(i));
        return;
      }
    }
    if (this.mode === 'text') {
      this.emit(chunk);
      return;
    }
    if (this.mode === 'json') this.scanJson();
  }

  scanJson() {
    const s = this.raw;
    if (!this.inReply) {
      const tc = s.indexOf('"tool_calls"', this.pos);
      const rk = s.indexOf('"reply"', this.pos);
      if (tc !== -1 && (rk === -1 || tc < rk)) {
        this.mode = 'silent';
        return;
      }
      if (rk === -1) return;
      const m = /^"reply"\s*:\s*"/.exec(s.slice(rk));
      if (!m) {
        // Key found but the opening quote of the value has not arrived yet.
        if (/^"reply"\s*:?\s*$/.test(s.slice(rk))) return;
        this.mode = 'silent'; // reply is not a string (null/number) -> final parse decides
        return;
      }
      this.inReply = true;
      this.pos = rk + m[0].length;
    }
    let out = '';
    let i = this.pos;
    while (i < s.length) {
      const c = s[i];
      if (c === '\\') {
        if (i + 1 >= s.length) break; // escape split across chunks
        const n = s[i + 1];
        if (n === 'u') {
          if (i + 6 > s.length) break;
          const hex = s.slice(i + 2, i + 6);
          if (/^[0-9a-fA-F]{4}$/.test(hex)) out += String.fromCharCode(parseInt(hex, 16));
          i += 6;
          continue;
        }
        const map = { n: '\n', t: '\t', r: '', b: '', f: '', '"': '"', '\\': '\\', '/': '/' };
        out += Object.prototype.hasOwnProperty.call(map, n) ? map[n] : n;
        i += 2;
        continue;
      }
      if (c === '"') {
        this.done = true;
        i++;
        break;
      }
      out += c;
      i++;
    }
    this.pos = i;
    this.emit(out);
  }

  /** True when the streamed text is the user-visible reply (not a tool call). */
  get streamed() {
    return this.mode === 'text' || (this.mode === 'json' && this.inReply);
  }
}

/* ------------------------------------------------------------------ */
/*  SSE writer                                                         */
/* ------------------------------------------------------------------ */

/**
 * Starts an SSE response. Returns {send(obj), close(), signal, closed()}.
 * `signal` aborts when the client disconnects (Stop button / app closed).
 */
function sse(req, res) {
  const ctrl = new AbortController();
  let ended = false;
  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  const onClose = () => {
    if (!ended) ctrl.abort();
  };
  res.on('close', onClose);

  const write = (s) => {
    if (ended || ctrl.signal.aborted) return;
    try {
      res.write(s);
      if (typeof res.flush === 'function') res.flush();
    } catch (_) {
      ctrl.abort();
    }
  };
  // Padding comment: some proxies buffer the first KB before forwarding.
  write(':' + ' '.repeat(2048) + '\n\n');
  const ping = setInterval(() => write(': ping\n\n'), 15000);

  return {
    signal: ctrl.signal,
    send(obj) {
      write('data: ' + JSON.stringify(obj) + '\n\n');
    },
    close() {
      clearInterval(ping);
      if (ended) return;
      ended = true;
      try {
        res.end();
      } catch (_) { /* ignore */ }
    },
    closed: () => ended || ctrl.signal.aborted,
  };
}

module.exports = { streamCompatible, streamChain, ReplyExtractor, sse, deltaOf, abortError, providerRows };
`````

## فایل 3: `kaixi-bot/lib/convos.js` (جدید)

`````javascript
'use strict';

// v3: multiple conversations for the app (ai_conversations + ai_messages),
// message actions (delete / edit / feedback), search, export, and the app
// settings row. Same Supabase REST style as db.js / store.js.
// The legacy single history (ai_bot_history, chat_id=APP_CHAT) is untouched;
// `importLegacy` copies it into a first conversation once.

const cfg = require('./config');

const APP_CHAT = 8888888888;
const TITLE_MAX = 80;
const PREVIEW_MAX = 140;
const DEFAULT_TITLE = 'گفتگوی جدید';

function headers(prefer) {
  const h = {
    apikey: cfg.SB_KEY,
    Authorization: `Bearer ${cfg.SB_KEY}`,
    'Content-Type': 'application/json',
  };
  if (prefer) h.Prefer = prefer;
  return h;
}

async function rest(path, { method = 'GET', body, prefer, extraHeaders } = {}) {
  const res = await fetch(`${cfg.SB_URL}/rest/v1${path}`, {
    method,
    headers: { ...headers(prefer), ...(extraHeaders || {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text().catch(() => '');
  if (!res.ok) throw new Error(`db ${res.status}: ${text.slice(0, 200)}`);
  if (!text) return { data: null, res };
  try {
    return { data: JSON.parse(text), res };
  } catch (_) {
    return { data: null, res };
  }
}
const q = async (path, opts) => (await rest(path, opts)).data;

const enc = (v) => encodeURIComponent(String(v));
const isUuid = (v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v || ''));

function badRequest(msg, status = 400) {
  const e = new Error(msg);
  e.status = status;
  return e;
}

function requireConv(id) {
  if (!isUuid(id)) throw badRequest('conversation_id نامعتبر است');
  return String(id);
}

function cleanTitle(t) {
  const s = String(t || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/^["'«»\s#*-]+|["'«»\s.!؟?*]+$/g, '')
    .trim();
  return s.slice(0, TITLE_MAX) || DEFAULT_TITLE;
}

/** Title from the first user message (instant, no model call). */
function titleFromText(text) {
  const s = String(text || '')
    .replace(/\[پیوست:[^\]]*\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return DEFAULT_TITLE;
  return s.length > 48 ? s.slice(0, 46).trim() + '…' : s;
}

function previewOf(text) {
  const s = String(text || '').replace(/```[\s\S]*?```/g, ' [کد] ').replace(/[#*_`>|]/g, '').replace(/\s+/g, ' ').trim();
  return s.length > PREVIEW_MAX ? s.slice(0, PREVIEW_MAX - 1) + '…' : s;
}

/* ------------------------------------------------------- conversations */

async function listConversations({ limit = 100, archived = false } = {}) {
  return (
    (await q(
      `/ai_conversations?archived=eq.${archived ? 'true' : 'false'}&select=*&order=pinned.desc,updated_at.desc&limit=${Math.min(Number(limit) || 100, 500)}`
    )) || []
  );
}

async function getConversation(id) {
  const rows = await q(`/ai_conversations?id=eq.${enc(requireConv(id))}&select=*`);
  return rows && rows[0] ? rows[0] : null;
}

async function createConversation({ title } = {}) {
  const rows = await q('/ai_conversations', {
    method: 'POST',
    prefer: 'return=representation',
    body: { title: title ? cleanTitle(title) : DEFAULT_TITLE },
  });
  return rows && rows[0];
}

async function updateConversation(id, patch) {
  const body = {};
  if (patch.title !== undefined) body.title = cleanTitle(patch.title);
  if (patch.pinned !== undefined) body.pinned = !!patch.pinned;
  if (patch.archived !== undefined) body.archived = !!patch.archived;
  if (patch.last_preview !== undefined) body.last_preview = String(patch.last_preview || '').slice(0, PREVIEW_MAX);
  if (patch.message_count !== undefined) body.message_count = Number(patch.message_count) || 0;
  if (patch.touch) body.updated_at = new Date().toISOString();
  const rows = await q(`/ai_conversations?id=eq.${enc(requireConv(id))}`, {
    method: 'PATCH',
    prefer: 'return=representation',
    body,
  });
  return rows && rows[0];
}

async function deleteConversation(id) {
  // ai_messages rows go with it (on delete cascade).
  await q(`/ai_conversations?id=eq.${enc(requireConv(id))}`, { method: 'DELETE' });
}

async function deleteAllConversations() {
  await q('/ai_conversations?id=not.is.null', { method: 'DELETE' });
}

/** Ensures a conversation exists; creates one when id is missing/unknown. */
async function ensureConversation(id, firstText) {
  if (id && isUuid(id)) {
    const c = await getConversation(id);
    if (c) return c;
  }
  return createConversation({ title: titleFromText(firstText) });
}

/* ------------------------------------------------------------ messages */

function rowOut(m) {
  return {
    id: m.id,
    conversation_id: m.conversation_id,
    role: m.role,
    content: m.content,
    meta: m.meta || {},
    feedback: m.feedback || 0,
    created_at: m.created_at,
  };
}

async function listMessages(convId, { limit = 200, beforeId } = {}) {
  const lim = Math.min(Number(limit) || 200, 500);
  const before = beforeId ? `&id=lt.${Number(beforeId)}` : '';
  const rows =
    (await q(
      `/ai_messages?conversation_id=eq.${enc(requireConv(convId))}${before}&select=*&order=id.desc&limit=${lim}`
    )) || [];
  return rows.reverse().map(rowOut);
}

async function getMessage(id) {
  const rows = await q(`/ai_messages?id=eq.${Number(id)}&select=*`);
  return rows && rows[0] ? rowOut(rows[0]) : null;
}

async function countMessages(convId) {
  const { res } = await rest(`/ai_messages?conversation_id=eq.${enc(convId)}&select=id`, {
    extraHeaders: { Prefer: 'count=exact', Range: '0-0' },
  });
  const cr = res.headers.get('content-range');
  if (!cr) return null;
  const total = cr.split('/')[1];
  return total === '*' ? null : parseInt(total, 10);
}

/** Refreshes preview / count / updated_at of a conversation (best effort). */
async function touchConversation(convId) {
  try {
    const last = await q(
      `/ai_messages?conversation_id=eq.${enc(convId)}&select=content,role&order=id.desc&limit=1`
    );
    const n = await countMessages(convId);
    await updateConversation(convId, {
      last_preview: last && last[0] ? previewOf(last[0].content) : '',
      message_count: n == null ? undefined : n,
      touch: true,
    });
  } catch (e) {
    console.error('touch conversation:', e.message);
  }
}

/** items: [{role, content, meta}] -> inserted rows (with ids). */
async function addMessages(convId, items) {
  if (!items || !items.length) return [];
  const rows =
    (await q('/ai_messages', {
      method: 'POST',
      prefer: 'return=representation',
      body: items.map((it) => ({
        conversation_id: requireConv(convId),
        role: it.role,
        content: String(it.content == null ? '' : it.content),
        meta: it.meta || {},
      })),
    })) || [];
  await touchConversation(convId);
  return rows.map(rowOut);
}

async function updateMessage(id, patch) {
  const body = {};
  if (patch.content !== undefined) body.content = String(patch.content);
  if (patch.meta !== undefined) body.meta = patch.meta;
  if (patch.feedback !== undefined) body.feedback = Math.max(-1, Math.min(1, Number(patch.feedback) || 0));
  const rows = await q(`/ai_messages?id=eq.${Number(id)}`, {
    method: 'PATCH',
    prefer: 'return=representation',
    body,
  });
  return rows && rows[0] ? rowOut(rows[0]) : null;
}

async function deleteMessage(id) {
  const m = await getMessage(id);
  if (!m) return null;
  await q(`/ai_messages?id=eq.${Number(id)}`, { method: 'DELETE' });
  await touchConversation(m.conversation_id);
  return m;
}

/** Deletes every message of a conversation with id > afterId. */
async function deleteAfter(convId, afterId) {
  await q(`/ai_messages?conversation_id=eq.${enc(requireConv(convId))}&id=gt.${Number(afterId)}`, { method: 'DELETE' });
}

async function clearConversation(convId) {
  await q(`/ai_messages?conversation_id=eq.${enc(requireConv(convId))}`, { method: 'DELETE' });
  await touchConversation(convId);
}

/**
 * Model history for a conversation: last N user/assistant messages, optionally
 * only those before message id `beforeId`. Contents are the stored text.
 */
async function historyFor(convId, { limit = 20, beforeId } = {}) {
  const rows = await listMessages(convId, { limit: limit * 2 + 4, beforeId });
  return rows
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && String(m.content || '').trim() && !(m.meta && m.meta.image_file_id))
    .slice(-limit)
    .map((m) => ({ role: m.role, content: String(m.content).slice(0, 4000) }));
}

/** Last user message of a conversation (for regenerate). */
async function lastUserMessage(convId) {
  const rows = await q(
    `/ai_messages?conversation_id=eq.${enc(requireConv(convId))}&role=eq.user&select=*&order=id.desc&limit=1`
  );
  return rows && rows[0] ? rowOut(rows[0]) : null;
}

/* -------------------------------------------------------------- search */

function likePattern(s) {
  // PostgREST ilike: `*` is the wildcard; strip characters that would break the filter.
  return '*' + String(s).replace(/[*%,()\\]/g, ' ').trim() + '*';
}

async function search(text, { limit = 30 } = {}) {
  const term = String(text || '').trim().slice(0, 100);
  if (term.length < 2) return { conversations: [], messages: [] };
  const pat = enc(likePattern(term));
  const [convs, msgs] = await Promise.all([
    q(`/ai_conversations?title=ilike.${pat}&select=id,title,updated_at,pinned,last_preview&order=updated_at.desc&limit=20`),
    q(
      `/ai_messages?content=ilike.${pat}&select=id,conversation_id,role,content,created_at&order=id.desc&limit=${Math.min(Number(limit) || 30, 100)}`
    ),
  ]);
  const ids = [...new Set((msgs || []).map((m) => m.conversation_id))];
  let titles = {};
  if (ids.length) {
    const rows = await q(`/ai_conversations?id=in.(${ids.map(enc).join(',')})&select=id,title`);
    titles = Object.fromEntries((rows || []).map((r) => [r.id, r.title]));
  }
  const lower = term.toLowerCase();
  const snippet = (content) => {
    const s = String(content || '').replace(/\s+/g, ' ');
    const i = s.toLowerCase().indexOf(lower);
    const from = Math.max(0, i - 40);
    return (from > 0 ? '…' : '') + s.slice(from, from + 140) + (s.length > from + 140 ? '…' : '');
  };
  return {
    conversations: convs || [],
    messages: (msgs || [])
      .filter((m) => titles[m.conversation_id] !== undefined)
      .map((m) => ({
        id: m.id,
        conversation_id: m.conversation_id,
        title: titles[m.conversation_id],
        role: m.role,
        snippet: snippet(m.content),
        created_at: m.created_at,
      })),
  };
}

/* -------------------------------------------------------------- export */

async function exportConversation(convId) {
  const c = await getConversation(convId);
  if (!c) throw badRequest('گفتگو پیدا نشد', 404);
  const msgs = await listMessages(convId, { limit: 500 });
  const lines = [`# ${c.title}`, '', `> خروجی از دستیار کیکسی — ${new Date().toLocaleString('fa-IR', { timeZone: 'Asia/Tehran' })}`, ''];
  for (const m of msgs) {
    const who = m.role === 'user' ? '🧑 کاربر' : '✨ کیکسی';
    const when = m.created_at ? new Date(m.created_at).toLocaleString('fa-IR', { timeZone: 'Asia/Tehran' }) : '';
    lines.push(`## ${who}${when ? ` · ${when}` : ''}`, '');
    if (m.meta && m.meta.image_file_id) lines.push(`(تصویر ساخته‌شده — فایل ${m.meta.image_file_id})`, '');
    if (m.meta && Array.isArray(m.meta.trace) && m.meta.trace.length) {
      lines.push('<details><summary>مراحل ایجنت</summary>', '');
      m.meta.trace.forEach((t) => lines.push(`- ${t.ok ? '✅' : '❌'} \`${t.name}\` — ${String(t.summary || '').replace(/\n/g, ' ')}`));
      lines.push('', '</details>', '');
    }
    lines.push(String(m.content || ''), '');
  }
  const safe = String(c.title || 'chat').replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 50) || 'chat';
  return { filename: `kaixi-${safe}.md`, markdown: lines.join('\n'), conversation: c, messages: msgs };
}

/* ---------------------------------------------------- legacy migration */

async function importLegacy() {
  const existing = await q('/ai_conversations?select=id&limit=1');
  if (existing && existing.length) return { imported: 0, conversation: null };
  const rows =
    (await q(`/ai_bot_history?chat_id=eq.${APP_CHAT}&select=role,content,id&order=id.asc&limit=200`)) || [];
  const msgs = rows.filter((r) => r.role === 'user' || r.role === 'assistant');
  if (!msgs.length) return { imported: 0, conversation: null };
  const firstUser = msgs.find((m) => m.role === 'user');
  const conv = await createConversation({ title: titleFromText(firstUser ? firstUser.content : 'گفتگوی قبلی') });
  await addMessages(
    conv.id,
    msgs.map((m) => ({ role: m.role, content: m.content, meta: { legacy_id: m.id } }))
  );
  return { imported: msgs.length, conversation: await getConversation(conv.id) };
}

/* ------------------------------------------------------------ settings */

const PERSONA_KEYS = ['default', 'translator', 'coder', 'teacher', 'writer'];
const THINKING = ['low', 'medium', 'high'];

function sanitizePrefs(p) {
  const src = p && typeof p === 'object' ? p : {};
  const out = {};
  if (src.name !== undefined) out.name = String(src.name || '').trim().slice(0, 40);
  if (src.mode !== undefined) out.mode = src.mode === 'chat' ? 'chat' : 'agent';
  if (src.stream !== undefined) out.stream = !!src.stream;
  if (src.send_on_enter !== undefined) out.send_on_enter = !!src.send_on_enter;
  if (src.haptics !== undefined) out.haptics = !!src.haptics;
  if (src.auto_title !== undefined) out.auto_title = !!src.auto_title;
  if (src.theme !== undefined) out.theme = ['system', 'dark', 'light'].includes(src.theme) ? src.theme : 'system';
  return out;
}

function settingsOut(row) {
  const r = row || {};
  const prefs = r.app_prefs && typeof r.app_prefs === 'object' ? r.app_prefs : {};
  return {
    persona: r.persona || 'default',
    temperature: r.temperature != null ? Number(r.temperature) : 0.7,
    system_prompt: r.system_prompt || '',
    thinking: r.thinking || '',
    model: r.model || '',
    prefs: {
      name: prefs.name || '',
      mode: prefs.mode === 'chat' ? 'chat' : 'agent',
      stream: prefs.stream !== false,
      send_on_enter: prefs.send_on_enter !== false,
      haptics: prefs.haptics !== false,
      auto_title: prefs.auto_title !== false,
      theme: prefs.theme || 'system',
    },
  };
}

async function getSettingsRow() {
  const rows = await q(`/ai_bot_settings?chat_id=eq.${APP_CHAT}&select=*`);
  return rows && rows[0] ? rows[0] : null;
}

async function getAppSettings() {
  return settingsOut(await getSettingsRow());
}

/** Partial upsert of the app settings row (only provided columns change). */
async function saveAppSettings(b) {
  const body = { chat_id: APP_CHAT, updated_at: new Date().toISOString() };
  if (b.persona !== undefined) body.persona = PERSONA_KEYS.includes(b.persona) ? b.persona : 'default';
  if (b.temperature !== undefined) {
    const t = Number(b.temperature);
    body.temperature = Number.isFinite(t) ? Math.max(0, Math.min(2, Math.round(t * 100) / 100)) : 0.7;
  }
  if (b.system_prompt !== undefined) body.system_prompt = String(b.system_prompt || '').slice(0, 4000) || null;
  if (b.thinking !== undefined) body.thinking = THINKING.includes(b.thinking) ? b.thinking : null;
  if (b.model !== undefined) body.model = String(b.model || '').slice(0, 120) || null;
  if (b.prefs !== undefined) {
    const cur = (await getSettingsRow()) || {};
    const merged = { ...(cur.app_prefs && typeof cur.app_prefs === 'object' ? cur.app_prefs : {}), ...sanitizePrefs(b.prefs) };
    body.app_prefs = merged;
  }
  await q(`/ai_bot_settings?on_conflict=chat_id`, {
    method: 'POST',
    prefer: 'resolution=merge-duplicates,return=minimal',
    body,
  });
  return getAppSettings();
}

module.exports = {
  APP_CHAT,
  DEFAULT_TITLE,
  isUuid,
  cleanTitle,
  titleFromText,
  previewOf,
  listConversations,
  getConversation,
  createConversation,
  updateConversation,
  deleteConversation,
  deleteAllConversations,
  ensureConversation,
  listMessages,
  getMessage,
  addMessages,
  updateMessage,
  deleteMessage,
  deleteAfter,
  clearConversation,
  historyFor,
  lastUserMessage,
  search,
  exportConversation,
  importLegacy,
  getAppSettings,
  saveAppSettings,
  sanitizePrefs,
  settingsOut,
};
`````

## فایل 4: `kaixi-bot/lib/chat.js` (جدید)

`````javascript
'use strict';

// v3: plain chat (no agent loop) with conversations and optional streaming.
// Used by action=chat when a conversation is involved, and by
// action=chat_stream. The legacy action=chat (no conversation fields) keeps
// its original code path in api/app.js.
//
// Same behaviour as ai.chat(): persona/system prompt from settings, Hermes
// memory + skills in the system message, and the lightweight
// [[tool:name:arg]] marker loop (max 2 rounds) when tools are enabled.

const cfg = require('./config');
const db = require('./db');
const ai = require('./ai');
const hermes = require('./hermes');
const convos = require('./convos');
const streamMod = require('./stream');
const { getSystem } = require('./personas');

const APP_CHAT = convos.APP_CHAT;

function emit(hooks, obj) {
  if (hooks && typeof hooks.onEvent === 'function') {
    try {
      hooks.onEvent(obj);
    } catch (e) {
      console.error('chat event:', e.message);
    }
  }
}

function httpError(msg, status) {
  const e = new Error(msg);
  e.status = status;
  return e;
}

function summarize(v, n = 140) {
  const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '…' : s;
}

/** Resolves the conversation + the user message (new / edited / regenerated). */
async function resolveTurn(body) {
  const text = String(body.text || '').trim();
  if (body.regenerate || body.edit_message_id) {
    if (!convos.isUuid(body.conversation_id)) throw httpError('conversation_id لازم است', 400);
    const conversation = await convos.getConversation(body.conversation_id);
    if (!conversation) throw httpError('گفتگو پیدا نشد', 404);
    let row;
    if (body.edit_message_id) {
      row = await convos.getMessage(body.edit_message_id);
      if (!row || row.conversation_id !== conversation.id || row.role !== 'user') throw httpError('پیام برای ویرایش پیدا نشد', 404);
      if (!text) throw httpError('متن خالی است', 400);
      row = await convos.updateMessage(row.id, { content: text, meta: { ...(row.meta || {}), edited: true } });
    } else {
      row = await convos.lastUserMessage(conversation.id);
      if (!row) throw httpError('پیامی برای تولید دوباره نیست', 409);
    }
    await convos.deleteAfter(conversation.id, row.id);
    const userText = String(row.content || '').trim();
    const extra = row.meta && row.meta.att_text ? '\n\n' + row.meta.att_text : '';
    return { conversation, userMessage: row, userText, modelText: userText + extra };
  }
  if (!text) throw httpError('empty text', 400);
  const conversation = await convos.ensureConversation(body.conversation_id, text);
  const rows = await convos.addMessages(conversation.id, [{ role: 'user', content: text, meta: { mode: 'chat' } }]);
  return { conversation, userMessage: rows[0] || null, userText: text, modelText: text };
}

/**
 * Runs one chat turn.
 * hooks: {onEvent, onDone, signal, stream, fetchImpl}
 */
async function runChat(body, hooks = {}) {
  let settings = null;
  try {
    settings = await db.getSettings(APP_CHAT);
  } catch (e) {
    console.error('chat settings', e.message);
  }
  settings = settings || {};
  const prefs = settings.app_prefs && typeof settings.app_prefs === 'object' ? settings.app_prefs : {};
  const model = settings.model || cfg.DEFAULT_MODEL;
  const provider = settings.provider || 'apinex';
  const thinking = settings.thinking || null;
  const temp = settings.temperature != null ? Number(settings.temperature) : 0.7;
  const tools = settings.tools || {};

  const turn = await resolveTurn(body);
  emit(hooks, { type: 'conversation', conversation: turn.conversation });
  if (turn.userMessage) emit(hooks, { type: 'user_message', message: turn.userMessage });

  const history = await convos.historyFor(turn.conversation.id, {
    limit: 30,
    beforeId: turn.userMessage ? turn.userMessage.id : undefined,
  });
  const messages = [{ role: 'system', content: getSystem(settings) }, ...history, { role: 'user', content: turn.modelText }];

  const trace = [];
  let reply = '';
  let stoppedFlag = false;

  if (!hooks.stream) {
    reply = await ai.chat({ messages, model, temperature: temp, provider, thinking, allowWait: true, tools });
  } else {
    // Same system extras + tool reminder as ai.chat(), then a streamed turn.
    try {
      const extra = await hermes.systemExtras(tools);
      if (extra) messages[0].content = String(messages[0].content) + '\n\n' + extra;
    } catch (e) {
      console.error('chat extras:', e.message);
    }
    const wantTools = Object.values(tools).some(Boolean);
    if (wantTools) {
      const reminder = hermes.toolReminder(tools);
      if (reminder) messages[messages.length - 1].content += '\n\n' + reminder;
    }
    let partial = '';
    const streamTurn = async () => {
      partial = '';
      const out = await streamMod.streamChain({
        messages,
        model,
        temperature: temp,
        thinking,
        signal: hooks.signal,
        fetchImpl: hooks.fetchImpl,
        onDelta: (d) => {
          partial += d;
          emit(hooks, { type: 'delta', text: d });
        },
        onReset: () => {
          partial = '';
          emit(hooks, { type: 'reset' });
        },
      });
      return out.text;
    };
    try {
      reply = await streamTurn();
      if (wantTools) {
        for (let round = 0; round < 2; round++) {
          let call = hermes.extractTool(reply);
          if (!call && round === 0) call = hermes.inferTool(messages);
          if (!call) break;
          emit(hooks, { type: 'status', tool: call.name, step: round + 1 });
          let result;
          let ok = true;
          try {
            result = await hermes.runTool(call.name, call.arg);
          } catch (e) {
            ok = false;
            result = 'ابزار خطا داد: ' + String(e.message || e).slice(0, 300);
          }
          const step = { name: call.name, ok, summary: summarize(result), step: round + 1 };
          trace.push(step);
          emit(hooks, { type: 'step', step, index: trace.length - 1 });
          messages.push(
            { role: 'assistant', content: reply },
            {
              role: 'system',
              content:
                `نتیجهٔ واقعی ابزار ${call.name} که همین حالا سیستم اجرا کرد:\n${String(result).slice(0, 6000)}\n\n` +
                'اکنون فقط بر اساس این نتیجه، پاسخ نهایی کوتاه و طبیعی به پرسش کاربر بنویس.',
            }
          );
          emit(hooks, { type: 'reset' });
          reply = await streamTurn();
        }
      }
    } catch (e) {
      if ((e && e.aborted) || (hooks.signal && hooks.signal.aborted)) {
        stoppedFlag = true;
        reply = partial.trim() ? partial.trim() + '\n\n⏹ (متوقف شد)' : '⏹ متوقف شد';
      } else {
        throw e;
      }
    }
    if (!stoppedFlag) reply = hermes.stripToolMarkers(reply) || reply;
  }

  const meta = { mode: 'chat' };
  if (trace.length) meta.trace = trace;
  if (stoppedFlag) meta.stopped = true;
  let assistantMessage = null;
  try {
    const rows = await convos.addMessages(turn.conversation.id, [{ role: 'assistant', content: reply, meta }]);
    assistantMessage = rows[0] || null;
  } catch (e) {
    console.error('chat save:', e.message);
  }

  const out = {
    ok: true,
    reply,
    trace,
    conversation_id: turn.conversation.id,
    user_message: turn.userMessage,
    assistant_message: assistantMessage,
  };
  if (stoppedFlag) out.stopped = true;
  if (typeof hooks.onDone === 'function') {
    try {
      hooks.onDone(out);
    } catch (e) {
      console.error('chat onDone:', e.message);
    }
  }

  // Instant title -> nicer model title after the first exchange.
  if (!stoppedFlag && prefs.auto_title !== false) {
    try {
      const c = await convos.getConversation(turn.conversation.id);
      if (c && (c.message_count || 0) <= 2 && (c.title === convos.DEFAULT_TITLE || c.title === convos.titleFromText(turn.userText))) {
        const title = await titleFor(turn.userText, reply);
        if (title) {
          await convos.updateConversation(c.id, { title });
          out.title = title;
          emit(hooks, { type: 'title', conversation_id: c.id, title });
        }
      }
    } catch (e) {
      console.error('chat title:', e.message);
    }
  }
  try {
    out.conversation = await convos.getConversation(turn.conversation.id);
  } catch (_) { /* optional */ }
  return out;
}

/** Short model-generated title (15 s cap, null on failure). */
async function titleFor(userText, reply) {
  const work = streamMod
    .streamChain({
      messages: [
        { role: 'system', content: 'برای این گفتگو یک عنوان کوتاه فارسی (۲ تا ۶ کلمه) بنویس. فقط خود عنوان.' },
        { role: 'user', content: `کاربر: ${String(userText).slice(0, 800)}\n\nدستیار: ${String(reply).slice(0, 800)}` },
      ],
      temperature: 0.3,
      maxTokens: 40,
    })
    .then((o) => {
      const t = convos.cleanTitle(String(o.text || '').split('\n').find((l) => l.trim()) || '');
      return t && t !== convos.DEFAULT_TITLE ? t : null;
    })
    .catch(() => null);
  const timeout = new Promise((resolve) => setTimeout(() => resolve(null), 15000));
  return Promise.race([work, timeout]);
}

module.exports = { runChat, titleFor, resolveTurn };
`````

## فایل 5: `kaixi-bot/lib/agent.js` (جایگزینی کامل)

`````javascript
'use strict';

// Real agent loop (Hermes-style) over a strict JSON protocol.
//
// The model answers with exactly one JSON object:
//   {"reply":"..."}  or  {"tool_calls":[{"id":"..","name":"..","args":{}}]}
// Remote tools run here on the server; local tools (workspace/device) are
// handed to the app, which runs them and posts results to action=agent_step.
// Session state lives in ai_agent_sessions so the loop survives the round trip.
//
// v3 additions (all optional, old callers are unaffected):
//  - hooks {onEvent, onDone, signal, stream}: live events for action=agent_stream
//    (step / status / delta / reset / pending / title), token streaming of the
//    final reply, and cancellation when the client disconnects.
//  - conversation_id / regenerate / edit_message_id: messages are stored in
//    ai_messages (multi-conversation) instead of the legacy ai_bot_history.
//  - action=agent_cancel marks the session cancelled; the loop stops at the
//    next step boundary.

const cfg = require('./config');
const db = require('./db');
const ai = require('./ai');
const store = require('./store');
const files = require('./files');
const hermes = require('./hermes');
const tasksMod = require('./tasks');
const { parseAgentOutput } = require('./parse');
const convos = require('./convos');
const streamMod = require('./stream');
const { PERSONAS } = require('./personas');

const APP_CHAT = 8888888888;
const MAX_STEPS = 6;
const TIME_BUDGET_MS = 240000; // stay below the 300s function limit
const MEMORY_CAP = 2200;
const PROFILE_CAP = 1375;
const RESULT_CAP = 6000;
const ATT_TEXT_CAP = 12000; // attachment text kept on the user message (regenerate/edit)

/* ------------------------------------------------------------- events */

function emit(hooks, obj) {
  if (hooks && typeof hooks.onEvent === 'function') {
    try {
      hooks.onEvent(obj);
    } catch (e) {
      console.error('agent event:', e.message);
    }
  }
}

function pushTrace(trace, t, hooks) {
  trace.push(t);
  emit(hooks, { type: 'step', step: t, index: trace.length - 1 });
}

function aborted(hooks) {
  return !!(hooks && hooks.signal && hooks.signal.aborted);
}

async function cancelledInDb(sessionId) {
  try {
    return await store.isCancelled(sessionId);
  } catch (_) {
    return false;
  }
}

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

  if (state.style) parts.push('## سبک پاسخ (تنظیمات کاربر)\n' + String(state.style).slice(0, 2000));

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

/* ---------------------------------------------------------- auto title */

async function autoTitle(convId, userText, reply) {
  const work = (async () => {
    const out = await chainRaw([
      {
        role: 'system',
        content:
          'برای این گفتگو یک عنوان کوتاه فارسی (۲ تا ۶ کلمه) بنویس. فقط خود عنوان، بدون نقل‌قول، شماره یا توضیح.',
      },
      { role: 'user', content: `کاربر: ${String(userText).slice(0, 800)}\n\nدستیار: ${String(reply).slice(0, 800)}` },
    ]);
    const title = convos.cleanTitle(String(out || '').split('\n').find((l) => l.trim()) || '');
    if (!title || title === convos.DEFAULT_TITLE || /^[{\[]/.test(title)) return null;
    const row = await convos.updateConversation(convId, { title });
    return row ? row.title : null;
  })();
  const timeout = new Promise((resolve) => setTimeout(() => resolve(null), 15000));
  try {
    return await Promise.race([work, timeout]);
  } catch (e) {
    console.error('auto title failed:', e.message);
    return null;
  }
}

/** True when the conversation still carries the instant (first-message) title. */
async function wantsTitle(state) {
  if (!state.conversation_id || state.auto_title === false) return false;
  try {
    const c = await convos.getConversation(state.conversation_id);
    if (!c) return false;
    if ((c.message_count || 0) > 2) return false;
    return c.title === convos.DEFAULT_TITLE || c.title === convos.titleFromText(state.user_text);
  } catch (_) {
    return false;
  }
}

/* ---------------------------------------------------------- the loop */

async function finish(state, trace, reply, hooks, extra = {}) {
  let finalReply = String(reply || '').trim() || '…';
  if (state.vision_missing && !extra.stopped) {
    finalReply = 'پیوست تصویری دریافت شد ولی مدل فعلی تصویر نمی‌فهمد.\n\n' + finalReply;
  }
  state.done = true;
  state.pending = [];
  state.final_reply = finalReply;

  let assistantMessage = null;
  if (state.conversation_id) {
    try {
      const meta = { mode: 'agent' };
      if (trace.length) meta.trace = trace;
      if (state.saved && state.saved.length) meta.files = state.saved;
      if (extra.stopped) meta.stopped = true;
      const rows = await convos.addMessages(state.conversation_id, [{ role: 'assistant', content: finalReply, meta }]);
      assistantMessage = rows[0] || null;
    } catch (e) {
      console.error('agent save conversation:', e.message);
    }
  } else {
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
  }

  await store.saveSession(state.session_id, {
    state: slim(state),
    trace,
    skill_step: state.skill_step || 0,
  }).catch((e) => console.error('agent save session:', e.message));

  const out = {
    ok: true,
    reply: finalReply,
    session_id: state.session_id,
    trace,
    files: state.saved || [],
    notify: state.notify || [],
  };
  if (extra.stopped) out.stopped = true;
  if (state.conversation_id) {
    out.conversation_id = state.conversation_id;
    out.user_message = state.user_message || null;
    out.assistant_message = assistantMessage;
  }

  // The client can render the answer now; the rest is housekeeping.
  if (hooks && typeof hooks.onDone === 'function') {
    try {
      hooks.onDone(out);
    } catch (e) {
      console.error('agent onDone:', e.message);
    }
  }

  if (!extra.stopped) {
    const jobs = [autoMemory(state.user_text, finalReply)];
    if (await wantsTitle(state)) {
      jobs.push(
        autoTitle(state.conversation_id, state.user_text, finalReply).then((title) => {
          if (title) {
            out.title = title;
            emit(hooks, { type: 'title', conversation_id: state.conversation_id, title });
          }
        })
      );
    }
    await Promise.all(jobs);
  }
  if (state.conversation_id) {
    try {
      out.conversation = await convos.getConversation(state.conversation_id);
    } catch (_) { /* optional */ }
  }
  return out;
}

// Keep the stored state small (cap message sizes).
function slim(state) {
  const s = { ...state };
  delete s.partial;
  delete s._streamed;
  s.messages = (state.messages || []).slice(-24).map((m) => {
    if (typeof m.content === 'string') return { role: m.role, content: m.content.slice(0, 16000) };
    return m;
  });
  return s;
}

/** One model turn: streamed (hooks.stream) or classic. Returns the raw text. */
async function modelTurn(msgs, wantVision, state, hooks) {
  if (!hooks || !hooks.stream) return chainRaw(msgs, { vision: wantVision });
  let ex = null;
  const fresh = () => {
    ex = new streamMod.ReplyExtractor((t) => {
      state.partial = (state.partial || '') + t;
      emit(hooks, { type: 'delta', text: t });
    });
  };
  fresh();
  state.partial = '';
  try {
    const out = await streamMod.streamChain({
      messages: msgs,
      temperature: 0.3,
      maxTokens: 4096,
      vision: wantVision,
      signal: hooks.signal,
      fetchImpl: hooks.fetchImpl,
      onDelta: (d) => ex.push(d),
      onReset: () => {
        if (ex.emitted) emit(hooks, { type: 'reset' });
        state.partial = '';
        fresh();
      },
    });
    state._streamed = ex.emitted;
    return out.text;
  } catch (e) {
    if (ex && ex.emitted && !(e && e.aborted)) emit(hooks, { type: 'reset' });
    throw e;
  }
}

async function stopped(state, trace, hooks) {
  const partial = String(state.partial || '').trim();
  return finish(state, trace, partial ? partial + '\n\n⏹ (متوقف شد)' : '⏹ متوقف شد', hooks, { stopped: true });
}

async function loop(state, trace, t0, hooks) {
  while (state.steps < MAX_STEPS) {
    if (Date.now() - t0 > TIME_BUDGET_MS) break;
    if (aborted(hooks)) return stopped(state, trace, hooks);
    if (state.steps > 0 && (await cancelledInDb(state.session_id))) return stopped(state, trace, hooks);

    const system = await buildSystem(state, state.skill_step || 0);
    const wantVision = !!state.has_images && !state.vision_missing;
    const msgs = [{ role: 'system', content: system }, ...(await hydrate(state.messages, wantVision))];

    let raw;
    try {
      raw = await modelTurn(msgs, wantVision, state, hooks);
    } catch (e) {
      if ((e && e.aborted) || aborted(hooks)) return stopped(state, trace, hooks);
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
    if (parsed.type === 'reply') {
      state.partial = '';
      delete state._streamed;
      return finish(state, trace, parsed.reply, hooks);
    }
    if (state._streamed) emit(hooks, { type: 'reset' }); // text preface before a tool call
    state.partial = '';
    delete state._streamed;

    const calls = parsed.tool_calls.slice(0, 6);
    state.messages.push({ role: 'assistant', content: JSON.stringify({ tool_calls: calls }) });

    const remoteResults = [];
    const local = [];
    for (const c of calls) {
      if (aborted(hooks)) return stopped(state, trace, hooks);
      if (isLocal(c.name)) {
        local.push(c);
        continue;
      }
      if (!isRemote(c.name)) {
        remoteResults.push({ id: c.id, name: c.name, ok: false, error: 'ابزار ناشناخته است' });
        pushTrace(trace, { name: c.name, ok: false, summary: 'ابزار ناشناخته', step: state.steps }, hooks);
        continue;
      }
      emit(hooks, { type: 'status', tool: c.name, step: state.steps });
      try {
        const value = await runRemote(c, state);
        remoteResults.push({ id: c.id, name: c.name, ok: true, value });
        pushTrace(trace, { name: c.name, ok: true, summary: summarize(value), step: state.steps }, hooks);
      } catch (e) {
        remoteResults.push({ id: c.id, name: c.name, ok: false, error: String(e.message || e) });
        pushTrace(trace, { name: c.name, ok: false, summary: summarize(e.message || e), step: state.steps }, hooks);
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
      const out = {
        ok: true,
        reply: null,
        pending: true,
        session_id: state.session_id,
        local_calls: local.map((c) => ({ id: c.id, name: c.name, args: c.args || {} })),
        trace,
      };
      if (state.conversation_id) {
        out.conversation_id = state.conversation_id;
        out.user_message = state.user_message || null;
      }
      return out;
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
    `⚠️ به سقف ${String(MAX_STEPS).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d])} مرحلهٔ ایجنت رسیدم و کار کامل نشد. لطفاً درخواست را دقیق‌تر یا کوچک‌تر بفرست.` + tail,
    hooks
  );
}

function newSessionId() {
  return 's_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

/** Persona / custom system prompt from the app settings, as an extra style block. */
async function styleFromSettings() {
  try {
    const s = await db.getSettings(APP_CHAT);
    if (!s) return { style: '', autoTitle: true };
    const prefs = s.app_prefs && typeof s.app_prefs === 'object' ? s.app_prefs : {};
    let style = '';
    if (s.system_prompt && String(s.system_prompt).trim()) style = String(s.system_prompt).trim();
    else if (s.persona && s.persona !== 'default' && PERSONAS[s.persona]) style = PERSONAS[s.persona].sys;
    return { style, autoTitle: prefs.auto_title !== false };
  } catch (e) {
    console.error('agent style:', e.message);
    return { style: '', autoTitle: true };
  }
}

/** Rebuilds the model-facing user message from a stored ai_messages row. */
function userMsgFromStored(row) {
  const meta = (row && row.meta) || {};
  const text = String(row.content || '').replace(/\[پیوست:\s*[^\]]+\]/g, '').trim() || 'این پیوست‌ها را بررسی کن.';
  const attText = meta.att_text ? String(meta.att_text) : '';
  const imageIds = Array.isArray(meta.image_ids) ? meta.image_ids.filter(Boolean) : [];
  const body = text + (attText ? '\n\n' + attText : '');
  const attachments = Array.isArray(meta.attachments) ? meta.attachments : [];
  if (imageIds.length) {
    return {
      text,
      msg: { role: 'user', content: [{ type: 'text', text: body }, ...imageIds.map((id) => ({ type: 'image_ref', file_id: id }))] },
      hasImages: true,
      attachments,
    };
  }
  return { text, msg: { role: 'user', content: body }, hasImages: false, attachments };
}

function httpError(msg, status) {
  const e = new Error(msg);
  e.status = status;
  return e;
}

// action=agent (and agent_stream with hooks)
async function runAgent(body, hooks) {
  const t0 = Date.now();
  const text = String(body.text || '').trim();
  const sessionId = String(body.session_id || '').trim().slice(0, 80) || newSessionId();
  const atts = Array.isArray(body.attachments) ? body.attachments : [];
  const convMode = !!(body.conversation_id || body.new_conversation || body.regenerate || body.edit_message_id);
  if (!text && !atts.length && !body.regenerate) throw httpError('متن خالی است', 400);

  const { style, autoTitle: autoTitlePref } = await styleFromSettings();

  let userMsg;
  let userText;
  let hasImages = false;
  let processed = [];
  let history = [];
  let conversation = null;
  let userMessage = null;

  if (body.regenerate || body.edit_message_id) {
    /* ---- regenerate the last answer / edit a user message and re-run ---- */
    if (!convos.isUuid(body.conversation_id)) throw httpError('conversation_id لازم است', 400);
    conversation = await convos.getConversation(body.conversation_id);
    if (!conversation) throw httpError('گفتگو پیدا نشد', 404);
    let row;
    if (body.edit_message_id) {
      row = await convos.getMessage(body.edit_message_id);
      if (!row || row.conversation_id !== conversation.id || row.role !== 'user') throw httpError('پیام برای ویرایش پیدا نشد', 404);
      if (!text) throw httpError('متن خالی است', 400);
      const tags = ((row.meta && row.meta.attachments) || []).map((a) => `[پیوست: ${a.name}]`).join(' ');
      row = await convos.updateMessage(row.id, {
        content: (text + (tags ? '\n' + tags : '')).trim(),
        meta: { ...(row.meta || {}), edited: true },
      });
    } else {
      row = await convos.lastUserMessage(conversation.id);
      if (!row) throw httpError('پیامی برای تولید دوباره نیست', 409);
    }
    await convos.deleteAfter(conversation.id, row.id);
    const rebuilt = userMsgFromStored(row);
    userMsg = rebuilt.msg;
    userText = rebuilt.text;
    hasImages = rebuilt.hasImages;
    processed = rebuilt.attachments;
    userMessage = row;
    history = await convos.historyFor(conversation.id, { beforeId: row.id });
  } else {
    processed = await files.processAttachments(atts, sessionId);
    hasImages = processed.some((f) => f.kind === 'image');
    userText = text || 'این پیوست‌ها را بررسی کن.';
    const attText = files.attachmentsPrompt(processed);
    if (hasImages) {
      const parts = [{ type: 'text', text: userText + (attText ? '\n\n' + attText : '') }];
      processed
        .filter((f) => f.kind === 'image' && f.id)
        .forEach((f) => parts.push({ type: 'image_ref', file_id: f.id }));
      userMsg = { role: 'user', content: parts };
    } else {
      userMsg = { role: 'user', content: userText + (attText ? '\n\n' + attText : '') };
    }

    if (convMode) {
      conversation = await convos.ensureConversation(body.conversation_id, userText);
      history = await convos.historyFor(conversation.id, { limit: 20 });
      const tags = files.historyTags(processed);
      const meta = {};
      if (processed.length) {
        meta.attachments = processed.map((f) => ({ id: f.id, name: f.name, mime: f.mime, size: f.size, kind: f.kind }));
        if (attText) meta.att_text = attText.slice(0, ATT_TEXT_CAP);
        const imageIds = processed.filter((f) => f.kind === 'image' && f.id).map((f) => f.id);
        if (imageIds.length) meta.image_ids = imageIds;
      }
      try {
        const rows = await convos.addMessages(conversation.id, [
          { role: 'user', content: (text + (tags ? '\n' + tags : '')).trim() || tags || '📎', meta },
        ]);
        userMessage = rows[0] || null;
      } catch (e) {
        console.error('agent save user message:', e.message);
      }
    } else if (Array.isArray(body.history) && body.history.length) {
      // Conversation history: prefer what the app sends, else the server copy.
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
  }

  if (conversation) emit(hooks, { type: 'conversation', conversation });
  if (userMessage) emit(hooks, { type: 'user_message', message: userMessage });

  // Skill activation by name mention.
  let skill = null;
  try {
    const skills = (await db.listSkills()) || [];
    const s = findSkillInText(skills, userText);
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
    style,
    auto_title: autoTitlePref,
    conversation_id: conversation ? conversation.id : null,
    user_message: userMessage
      ? { id: userMessage.id, content: userMessage.content, meta: userMessage.meta || {}, created_at: userMessage.created_at }
      : null,
    done: false,
  };
  const trace = [];
  store.pruneSessions(7).catch(() => {});
  const out = await loop(state, trace, t0, hooks);
  out.attachments = state.attachments;
  return out;
}

// action=agent_step (and agent_step_stream with hooks)
async function agentStep(body, hooks) {
  const t0 = Date.now();
  const sessionId = String(body.session_id || '').trim();
  if (!sessionId) throw httpError('session_id لازم است', 400);
  const row = await store.getSession(sessionId);
  if (!row || !row.state) throw httpError('جلسهٔ ایجنت پیدا نشد', 404);
  const state = row.state;
  const trace = Array.isArray(row.trace) ? row.trace : [];
  if (state.done || !Array.isArray(state.pending) || !state.pending.length) {
    if (state.done) {
      return { ok: true, reply: state.final_reply || '', session_id: sessionId, trace, files: state.saved || [], notify: [] };
    }
    throw httpError('این جلسه منتظر نتیجهٔ ابزار نیست', 409);
  }
  if (row.cancelled || body.cancel) {
    state.pending = [];
    state.partial_results = [];
    return stopped(state, trace, hooks);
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
      pushTrace(trace, { name: c.name, ok: false, summary: 'بدون نتیجه از اپ', step: state.steps }, hooks);
    } else if (r.ok) {
      results.push({ id: c.id, name: c.name, ok: true, value: r.value });
      pushTrace(trace, { name: c.name, ok: true, summary: summarize(r.value), step: state.steps }, hooks);
    } else {
      results.push({ id: c.id, name: c.name, ok: false, error: String(r.error || 'خطا') });
      pushTrace(trace, { name: c.name, ok: false, summary: summarize(r.error || 'خطا'), step: state.steps }, hooks);
    }
  }
  state.pending = [];
  state.partial_results = [];
  state.messages = Array.isArray(state.messages) ? state.messages : [];
  state.messages.push(resultsMessage(results));
  state.notify = [];
  return loop(state, trace, t0, hooks);
}

// action=agent_cancel
async function cancelAgent(body) {
  const sessionId = String((body && body.session_id) || '').trim();
  if (!sessionId) throw httpError('session_id لازم است', 400);
  await store.cancelSession(sessionId, true);
  return { ok: true, session_id: sessionId, cancelled: true };
}

module.exports = {
  runAgent,
  agentStep,
  cancelAgent,
  skillSteps,
  REMOTE_TOOLS,
  LOCAL_TOOLS,
  MAX_STEPS,
  // exported for tests
  userMsgFromStored,
};
`````

## فایل 6: `kaixi-bot/lib/store.js` (جایگزینی کامل)

`````javascript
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

// v3: cancellation flag (separate column so saveSession never overwrites it).
async function cancelSession(sessionId, cancelled = true) {
  await rest('/ai_agent_sessions?on_conflict=session_id', {
    method: 'POST',
    prefer: 'resolution=merge-duplicates,return=minimal',
    body: { session_id: String(sessionId), cancelled: !!cancelled, updated_at: new Date().toISOString() },
  });
  return true;
}

async function isCancelled(sessionId) {
  const rows = await rest(`/ai_agent_sessions?session_id=eq.${enc(sessionId)}&select=cancelled`);
  return !!(rows && rows[0] && rows[0].cancelled);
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

module.exports = { getSession, saveSession, pruneSessions, cancelSession, isCancelled, saveFile, getFile, listFiles };
`````

## فایل 7: `kaixi-bot/api/app.js` (جایگزینی کامل)

`````javascript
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
// v3 (additive — every action above keeps its exact contract):
//   GET  ping                                     -> {ok, version, features[]}
//   POST chat_stream  {text, conversation_id?, regenerate?, edit_message_id?}   -> SSE
//   POST agent_stream {text, session_id, conversation_id?, attachments?, regenerate?, edit_message_id?} -> SSE
//   POST agent_step_stream {session_id, results[]}                              -> SSE
//        SSE events (data: {...}): conversation, user_message, status, step,
//        delta, reset, pending, done, title, final, error, end
//   POST agent_cancel {session_id}                -> {ok, cancelled}
//   GET  conversations[&archived=1]               -> {ok, conversations[]}
//   POST conversations {op: create|rename|pin|archive|delete|delete_all|clear|export|autotitle|import_legacy, id?, ...}
//   GET  messages&conversation_id=..[&before=id]  -> {ok, messages[], conversation}
//   POST messages {op: delete|feedback|update, id, feedback?, content?}
//   GET  search&q=..                              -> {ok, conversations[], messages[]}
//   GET  settings / POST settings {persona?, temperature?, system_prompt?, thinking?, model?, prefs?}
//   chat / image / history accept an optional conversation_id (stored in ai_messages).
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
const convos = require('../lib/convos');
const chatFlow = require('../lib/chat');
const streamMod = require('../lib/stream');

const API_VERSION = '3.0';
const FEATURES = [
  'stream', 'agent_stream', 'agent_cancel', 'conversations', 'messages', 'search',
  'settings', 'regenerate', 'edit', 'feedback', 'export', 'image_conversation',
];

/** Runs `runner(hooks)` as a Server-Sent Events response. */
async function streamAction(req, res, runner) {
  const s = streamMod.sse(req, res);
  let doneSent = false;
  const hooks = {
    stream: true,
    signal: s.signal,
    onEvent: (o) => s.send(o),
    onDone: (out) => {
      doneSent = true;
      s.send({ ...out, type: 'done' });
    },
  };
  try {
    const out = await runner(hooks);
    if (!doneSent) s.send({ ...out, type: out && out.pending ? 'pending' : 'done' });
    else s.send({ type: 'final', title: out.title || null, conversation: out.conversation || null });
  } catch (e) {
    if (!s.closed()) {
      console.error('stream action error', e);
      const status = e && Number.isInteger(e.status) ? e.status : 500;
      s.send({ type: 'error', status, error: status === 500 ? ai.humanize(e) : String(e.message || e) });
    }
  }
  s.send({ type: 'end' });
  s.close();
}

const wantsConversation = (b) => !!(b && (b.conversation_id || b.new_conversation || b.regenerate || b.edit_message_id));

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
    if (action === 'chat' && req.method === 'POST' && wantsConversation(parseBody(req))) {
      res.status(200).json(await chatFlow.runChat(parseBody(req)));
      return;
    }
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
      if (wantsConversation(body)) {
        let dataUrl = null;
        if (out.buffer) dataUrl = 'data:' + (out.mime || 'image/jpeg') + ';base64,' + out.buffer.toString('base64');
        else if (out.b64) dataUrl = 'data:image/jpeg;base64,' + out.b64;
        const conv = await convos.ensureConversation(body.conversation_id, prompt);
        let fileRow = null;
        if (dataUrl) {
          try {
            fileRow = await store.saveFile({
              session_id: 'conv_' + conv.id,
              name: 'kaixi-image.jpg',
              mime: dataUrl.slice(5, dataUrl.indexOf(';')),
              size: Math.round((dataUrl.length - dataUrl.indexOf(',') - 1) * 0.75),
              content: dataUrl,
            });
          } catch (e) {
            console.error('image file save', e.message);
          }
        }
        const meta = { mode: 'image' };
        if (fileRow) meta.image_file_id = fileRow.id;
        if (!dataUrl && out.url) meta.image_url = out.url;
        const rows = await convos.addMessages(conv.id, [
          { role: 'user', content: '🖼 ' + prompt, meta: { mode: 'image' } },
          { role: 'assistant', content: out.url && !dataUrl ? out.url : '', meta },
        ]);
        const payload = { ok: true, conversation_id: conv.id, user_message: rows[0] || null, assistant_message: rows[1] || null };
        if (dataUrl) payload.image = dataUrl;
        else payload.imageUrl = out.url;
        res.status(200).json(payload);
        return;
      }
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
    if (action === 'history' && req.method === 'GET' && req.query && req.query.conversation_id) {
      const msgs = await convos.listMessages(req.query.conversation_id, { limit: 200 });
      res.status(200).json({
        ok: true,
        history: msgs.map((m) => ({ id: m.id, role: m.role, content: m.content, meta: m.meta, feedback: m.feedback, created_at: m.created_at })),
      });
      return;
    }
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
      res.status(200).json({ ok: true, memory: m.memory || '', user_profile: m.user_profile || '', updated_at: m.updated_at || null });
      return;
    }
    if (action === 'memory' && req.method === 'POST') {
      const b = parseBody(req);
      const patch = {};
      if (b.memory !== undefined) patch.memory = String(b.memory).slice(0, 20000);
      if (b.user_profile !== undefined) patch.user_profile = String(b.user_profile).slice(0, 10000);
      const m = (await db.saveMemory(patch)) || {};
      res.status(200).json({ ok: true, memory: m.memory || '', user_profile: m.user_profile || '', updated_at: m.updated_at || null });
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

    /* ================= v3 actions ================= */

    if (action === 'ping' && req.method === 'GET') {
      res.status(200).json({ ok: true, version: API_VERSION, features: FEATURES });
      return;
    }

    /* ---- streaming ---- */
    if (action === 'chat_stream' && req.method === 'POST') {
      const body = parseBody(req);
      await streamAction(req, res, (hooks) => chatFlow.runChat({ ...body, new_conversation: true }, hooks));
      return;
    }
    if (action === 'agent_stream' && req.method === 'POST') {
      const body = parseBody(req);
      await streamAction(req, res, (hooks) => agent.runAgent({ ...body, new_conversation: true }, hooks));
      return;
    }
    if (action === 'agent_step_stream' && req.method === 'POST') {
      const body = parseBody(req);
      await streamAction(req, res, (hooks) => agent.agentStep(body, hooks));
      return;
    }
    if (action === 'agent_cancel' && req.method === 'POST') {
      res.status(200).json(await agent.cancelAgent(parseBody(req)));
      return;
    }

    /* ---- conversations ---- */
    if (action === 'conversations' && req.method === 'GET') {
      const archived = req.query && (req.query.archived === '1' || req.query.archived === 'true');
      res.status(200).json({ ok: true, conversations: await convos.listConversations({ archived }) });
      return;
    }
    if (action === 'conversations' && req.method === 'POST') {
      const b = parseBody(req);
      switch (b.op) {
        case 'create': {
          res.status(200).json({ ok: true, conversation: await convos.createConversation({ title: b.title }) });
          return;
        }
        case 'rename': {
          if (!String(b.title || '').trim()) {
            res.status(400).json({ ok: false, error: 'عنوان لازم است' });
            return;
          }
          res.status(200).json({ ok: true, conversation: await convos.updateConversation(b.id, { title: b.title }) });
          return;
        }
        case 'pin': {
          res.status(200).json({ ok: true, conversation: await convos.updateConversation(b.id, { pinned: b.pinned !== false }) });
          return;
        }
        case 'archive': {
          res.status(200).json({ ok: true, conversation: await convos.updateConversation(b.id, { archived: b.archived !== false }) });
          return;
        }
        case 'delete': {
          await convos.deleteConversation(b.id);
          res.status(200).json({ ok: true });
          return;
        }
        case 'delete_all': {
          if (b.confirm !== true) {
            res.status(400).json({ ok: false, error: 'تأیید لازم است' });
            return;
          }
          await convos.deleteAllConversations();
          await db.clearHistory(APP_CHAT);
          res.status(200).json({ ok: true });
          return;
        }
        case 'clear': {
          await convos.clearConversation(b.id);
          res.status(200).json({ ok: true, conversation: await convos.getConversation(b.id) });
          return;
        }
        case 'export': {
          const out = await convos.exportConversation(b.id);
          res.status(200).json({ ok: true, filename: out.filename, markdown: out.markdown, conversation: out.conversation });
          return;
        }
        case 'autotitle': {
          const msgs = await convos.listMessages(b.id, { limit: 6 });
          const u = msgs.find((m) => m.role === 'user');
          const a = msgs.find((m) => m.role === 'assistant');
          if (!u) {
            res.status(409).json({ ok: false, error: 'گفتگو هنوز پیامی ندارد' });
            return;
          }
          const title = (await chatFlow.titleFor(u.content, a ? a.content : '')) || convos.titleFromText(u.content);
          res.status(200).json({ ok: true, conversation: await convos.updateConversation(b.id, { title }) });
          return;
        }
        case 'import_legacy': {
          res.status(200).json({ ok: true, ...(await convos.importLegacy()) });
          return;
        }
        default:
          res.status(400).json({ ok: false, error: 'op نامعتبر' });
          return;
      }
    }

    /* ---- messages ---- */
    if (action === 'messages' && req.method === 'GET') {
      const id = req.query && req.query.conversation_id;
      const conversation = await convos.getConversation(id);
      if (!conversation) {
        res.status(404).json({ ok: false, error: 'گفتگو پیدا نشد' });
        return;
      }
      const messages = await convos.listMessages(id, { limit: Number(req.query.limit) || 200, beforeId: req.query.before });
      res.status(200).json({ ok: true, conversation, messages });
      return;
    }
    if (action === 'messages' && req.method === 'POST') {
      const b = parseBody(req);
      if (!b.id) {
        res.status(400).json({ ok: false, error: 'id لازم است' });
        return;
      }
      if (b.op === 'delete') {
        const m = await convos.deleteMessage(b.id);
        res.status(m ? 200 : 404).json(m ? { ok: true, deleted: m.id, conversation_id: m.conversation_id } : { ok: false, error: 'پیام پیدا نشد' });
        return;
      }
      if (b.op === 'feedback') {
        const m = await convos.updateMessage(b.id, { feedback: b.feedback });
        res.status(m ? 200 : 404).json(m ? { ok: true, message: m } : { ok: false, error: 'پیام پیدا نشد' });
        return;
      }
      if (b.op === 'update') {
        if (b.content === undefined) {
          res.status(400).json({ ok: false, error: 'content لازم است' });
          return;
        }
        const cur = await convos.getMessage(b.id);
        if (!cur) {
          res.status(404).json({ ok: false, error: 'پیام پیدا نشد' });
          return;
        }
        const m = await convos.updateMessage(b.id, { content: String(b.content), meta: { ...(cur.meta || {}), edited: true } });
        res.status(200).json({ ok: true, message: m });
        return;
      }
      res.status(400).json({ ok: false, error: 'op نامعتبر' });
      return;
    }

    /* ---- search ---- */
    if (action === 'search' && req.method === 'GET') {
      const out = await convos.search((req.query && req.query.q) || '');
      res.status(200).json({ ok: true, ...out });
      return;
    }

    /* ---- settings (synced app preferences) ---- */
    if (action === 'settings' && req.method === 'GET') {
      res.status(200).json({ ok: true, settings: await convos.getAppSettings() });
      return;
    }
    if (action === 'settings' && req.method === 'POST') {
      res.status(200).json({ ok: true, settings: await convos.saveAppSettings(parseBody(req)) });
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
`````

## فایل 8: `kaixi-bot/test/v3-api.test.js` (جدید)

`````javascript
'use strict';

// v3 server tests — no network. `fetch` is replaced by:
//   * an in-memory PostgREST emulator for Supabase (http://sb.test/rest/v1/...)
//   * a scripted OpenAI-compatible provider that streams SSE chunks.
// Run: node --test test/v3-api.test.js

process.env.SUPABASE_URL = 'http://sb.test';
process.env.SUPABASE_SERVICE_KEY = 'service-key';
process.env.APP_TOKEN = 'app-token';
process.env.APINEX_API_KEY = '';
process.env.AI_API_KEY = '';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const crypto = require('node:crypto');

/* ------------------------------------------------------------------ */
/*  In-memory PostgREST                                                */
/* ------------------------------------------------------------------ */

const DB = {};
const SEQ = {};
const PK = { ai_bot_settings: 'chat_id', ai_agent_sessions: 'session_id', ai_memory: 'id' };
function table(name) {
  if (!DB[name]) DB[name] = [];
  return DB[name];
}
function resetDb() {
  for (const k of Object.keys(DB)) delete DB[k];
  for (const k of Object.keys(SEQ)) delete SEQ[k];
  table('ai_memory').push({ id: 1, memory: '', user_profile: '', updated_at: new Date().toISOString() });
  table('ai_providers').push({ id: 1, name: 'P1', kind: 'openai', base_url: 'http://p1.test/v1', api_key: 'k1', model: 'm1', enabled: true, priority: 1 });
}
function defaults(name, row) {
  const now = new Date().toISOString();
  if (name === 'ai_conversations') {
    return { id: crypto.randomUUID(), title: 'گفتگوی جدید', pinned: false, archived: false, last_preview: '', message_count: 0, created_at: now, updated_at: now, ...row };
  }
  if (name === 'ai_messages' || name === 'ai_bot_history' || name === 'ai_providers' || name === 'ai_skills' || name === 'ai_tasks') {
    SEQ[name] = (SEQ[name] || 0) + 1;
    return { id: SEQ[name], meta: {}, feedback: 0, created_at: now, ...row };
  }
  if (name === 'ai_files') return { id: crypto.randomUUID(), created_at: now, ...row };
  if (name === 'ai_agent_sessions') return { state: {}, trace: [], skill_step: 0, cancelled: false, ...row };
  return { ...row };
}
function castCmp(a, b) {
  if (typeof a === 'number') return a - Number(b);
  if (typeof a === 'boolean') return (a ? 1 : 0) - (b === 'true' ? 1 : 0);
  return String(a).localeCompare(String(b));
}
function matchFilter(row, key, expr) {
  const v = row[key];
  let m;
  if ((m = /^eq\.(.*)$/.exec(expr))) return v != null && castCmp(v, m[1]) === 0;
  if ((m = /^lt\.(.*)$/.exec(expr))) return v != null && castCmp(v, m[1]) < 0;
  if ((m = /^gt\.(.*)$/.exec(expr))) return v != null && castCmp(v, m[1]) > 0;
  if ((m = /^in\.\((.*)\)$/.exec(expr))) return m[1].split(',').map((x) => x.trim()).some((x) => String(v) === x);
  if (expr === 'is.null') return v == null;
  if (expr === 'not.is.null') return v != null;
  if ((m = /^ilike\.(.*)$/.exec(expr))) {
    const pat = m[1].replace(/\*/g, '').trim().toLowerCase();
    return String(v || '').toLowerCase().includes(pat);
  }
  throw new Error('unsupported filter ' + key + '=' + expr);
}
const RESERVED = new Set(['select', 'order', 'limit', 'on_conflict']);
function sbHandle(url, init) {
  const u = new URL(url);
  const name = u.pathname.replace('/rest/v1/', '');
  const method = (init.method || 'GET').toUpperCase();
  const prefer = (init.headers && init.headers.Prefer) || '';
  const rows = table(name);
  const filters = [];
  for (const [k, v] of u.searchParams.entries()) if (!RESERVED.has(k)) filters.push([k, v]);
  const sel = (r) => filters.every(([k, v]) => matchFilter(r, k, v));
  const json = (data, extra = {}) =>
    new Response(data === undefined ? '' : JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json', ...extra } });

  if (method === 'GET') {
    let out = rows.filter(sel);
    const order = u.searchParams.get('order');
    if (order) {
      const keys = order.split(',').map((o) => o.split('.'));
      out = out.slice().sort((a, b) => {
        for (const [k, dir] of keys) {
          const av = a[k];
          const bv = b[k];
          if (av === bv) continue;
          const c = typeof av === 'number' || typeof av === 'boolean' ? (av > bv ? 1 : -1) : String(av).localeCompare(String(bv));
          return dir === 'desc' ? -c : c;
        }
        return 0;
      });
    }
    const total = out.length;
    const lim = u.searchParams.get('limit');
    if (lim) out = out.slice(0, Number(lim));
    if (/count=exact/.test(prefer)) return json(out.slice(0, 1), { 'content-range': `0-0/${total}` });
    return json(out.map((r) => JSON.parse(JSON.stringify(r))));
  }
  if (method === 'POST') {
    const body = JSON.parse(init.body);
    const list = Array.isArray(body) ? body : [body];
    const conflict = u.searchParams.get('on_conflict') || PK[name];
    const merge = /merge-duplicates/.test(prefer);
    const outRows = [];
    for (const item of list) {
      const existing = merge && conflict ? rows.find((r) => String(r[conflict]) === String(item[conflict])) : null;
      if (existing) {
        Object.assign(existing, item);
        outRows.push(existing);
      } else {
        const r = defaults(name, item);
        rows.push(r);
        outRows.push(r);
      }
    }
    return /return=representation/.test(prefer) ? json(JSON.parse(JSON.stringify(outRows))) : json(undefined);
  }
  if (method === 'PATCH') {
    const body = JSON.parse(init.body);
    const hit = rows.filter(sel);
    hit.forEach((r) => Object.assign(r, body));
    return /return=representation/.test(prefer) ? json(JSON.parse(JSON.stringify(hit))) : json(undefined);
  }
  if (method === 'DELETE') {
    DB[name] = rows.filter((r) => !sel(r));
    return json(undefined);
  }
  throw new Error('unsupported method');
}

/* ------------------------------------------------------------------ */
/*  Scripted provider                                                  */
/* ------------------------------------------------------------------ */

let script = []; // queue of {chunks:[..]} | {fail:'msg'} | {failAfter:[chunks], error}
const providerCalls = [];
function sseStream(chunks, { failAt = -1, delay = 2, signal } = {}) {
  const enc = new TextEncoder();
  let i = 0;
  return new ReadableStream({
    async pull(ctrl) {
      await new Promise((r) => setTimeout(r, delay));
      if (signal && signal.aborted) {
        ctrl.error(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        return;
      }
      if (i === failAt) {
        ctrl.error(new Error('connection reset'));
        return;
      }
      if (i < chunks.length) {
        const payload = { choices: [{ delta: { content: chunks[i] } }] };
        ctrl.enqueue(enc.encode('data: ' + JSON.stringify(payload) + '\n\n'));
        i++;
        return;
      }
      ctrl.enqueue(enc.encode('data: [DONE]\n\n'));
      ctrl.close();
    },
  });
}
function providerHandle(url, init) {
  const body = JSON.parse(init.body);
  providerCalls.push({ url, body });
  const sys = String((body.messages[0] && body.messages[0].content) || '');
  // Housekeeping calls (non-stream, from agent.chainRaw).
  if (/نکتهٔ ماندگار/.test(sys)) return jsonCompletion('NONE');
  if (/عنوان کوتاه/.test(sys)) {
    if (body.stream) return new Response(sseStream(['عنوان ', 'تست']), { headers: { 'content-type': 'text/event-stream' } });
    return jsonCompletion('عنوان تست');
  }
  const next = script.shift();
  if (!next) throw new Error('provider script empty for ' + url);
  if (next.fail) return new Response(JSON.stringify({ error: { message: next.fail } }), { status: 500, headers: { 'content-type': 'application/json' } });
  if (!body.stream) return jsonCompletion(next.chunks.join(''));
  return new Response(sseStream(next.chunks, { failAt: next.failAt == null ? -1 : next.failAt, delay: next.delay || 2, signal: init.signal }), {
    headers: { 'content-type': 'text/event-stream' },
  });
}
function jsonCompletion(text) {
  return new Response(JSON.stringify({ choices: [{ message: { content: text }, finish_reason: 'stop' }] }), {
    headers: { 'content-type': 'application/json' },
  });
}

global.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.startsWith('http://sb.test/')) return sbHandle(u, init);
  if (/chat\/completions$|pollinations\.ai\/openai$/.test(u)) return providerHandle(u, init);
  throw new Error('unexpected fetch ' + u);
};

const handler = require('../api/app');
const stream = require('../lib/stream');

/* ------------------------------------------------------------------ */
/*  Vercel-like req/res                                                */
/* ------------------------------------------------------------------ */

function call(action, { method = 'POST', body, query = {}, token = 'app-token', onWrite } = {}) {
  return new Promise((resolve) => {
    const res = new EventEmitter();
    res.statusCode = 200;
    res.headers = {};
    res.chunks = [];
    res.writableEnded = false;
    res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
    res.flushHeaders = () => {};
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (o) => { res.body = o; res.writableEnded = true; resolve(res); return res; };
    res.end = () => { res.writableEnded = true; resolve(res); };
    res.write = (s) => { res.chunks.push(String(s)); if (onWrite) onWrite(String(s), res); return true; };
    const req = { method, headers: { 'x-app-token': token }, query: { action, ...query }, body: body || {} };
    handler(req, res);
  });
}
function events(res) {
  return res.chunks
    .join('')
    .split('\n\n')
    .map((b) => b.trim())
    .filter((b) => b.startsWith('data:'))
    .map((b) => JSON.parse(b.slice(5)));
}
const deltas = (evs) => evs.filter((e) => e.type === 'delta').map((e) => e.text).join('');

test.beforeEach(() => {
  resetDb();
  script = [];
  providerCalls.length = 0;
});

/* ------------------------------------------------------------------ */
/*  Unit: ReplyExtractor                                               */
/* ------------------------------------------------------------------ */

test('ReplyExtractor streams the reply value across split escapes', () => {
  const raw = '{"reply":"سلام \\"دنیا\\"\\nخط دوم \\u06F1 \\\\ تمام"}';
  for (const size of [1, 2, 3, 7]) {
    let got = '';
    const ex = new stream.ReplyExtractor((t) => { got += t; });
    for (let i = 0; i < raw.length; i += size) ex.push(raw.slice(i, i + size));
    assert.equal(got, 'سلام "دنیا"\nخط دوم ۱ \\ تمام', `chunk size ${size}`);
    assert.ok(ex.streamed);
  }
});

test('ReplyExtractor is silent for tool calls and handles think/fence/plain text', () => {
  let got = '';
  const ex = new stream.ReplyExtractor((t) => { got += t; });
  ex.push('{"tool_calls":[{"id":"c1","name":"time","args":{}}], "reply":"x"}');
  assert.equal(got, '');
  assert.equal(ex.streamed, false);

  got = '';
  const ex2 = new stream.ReplyExtractor((t) => { got += t; });
  ['<think>hm', 'm</think>\n```json\n', '{"reply":', ' "ok"}\n```'].forEach((c) => ex2.push(c));
  assert.equal(got, 'ok');

  got = '';
  const ex3 = new stream.ReplyExtractor((t) => { got += t; });
  ['سلام', ' دوست', ' من'].forEach((c) => ex3.push(c));
  assert.equal(got, 'سلام دوست من');
});

/* ------------------------------------------------------------------ */
/*  Auth + ping + legacy                                               */
/* ------------------------------------------------------------------ */

test('every action requires X-App-Token, including the new ones', async () => {
  for (const a of ['ping', 'chat_stream', 'agent_stream', 'conversations', 'settings', 'search']) {
    const r = await call(a, { method: a === 'ping' || a === 'search' ? 'GET' : 'POST', token: 'wrong' });
    assert.equal(r.statusCode, 403, a);
  }
  const p = await call('ping', { method: 'GET' });
  assert.equal(p.body.ok, true);
  assert.equal(p.body.version, '3.0');
  assert.ok(p.body.features.includes('stream'));
});

test('legacy chat (no conversation fields) still uses ai_bot_history', async () => {
  script.push({ chunks: ['پاسخ قدیمی'] });
  const r = await call('chat', { body: { text: 'سلام' } });
  assert.equal(r.body.ok, true);
  assert.equal(r.body.reply, 'پاسخ قدیمی');
  assert.equal(table('ai_bot_history').length, 2);
  assert.equal(table('ai_messages').length, 0);
});

/* ------------------------------------------------------------------ */
/*  Streaming                                                          */
/* ------------------------------------------------------------------ */

test('chat_stream creates a conversation, streams tokens, persists both messages and titles it', async () => {
  script.push({ chunks: ['سلام', '! ', 'چطور ', 'کمکت کنم؟'] });
  const r = await call('chat_stream', { body: { text: 'سلام کیکسی' } });
  assert.match(r.headers['content-type'], /text\/event-stream/);
  const evs = events(r);
  const types = evs.map((e) => e.type);
  assert.equal(types[0], 'conversation');
  assert.equal(types[1], 'user_message');
  assert.equal(deltas(evs), 'سلام! چطور کمکت کنم؟');
  const done = evs.find((e) => e.type === 'done');
  assert.equal(done.reply, 'سلام! چطور کمکت کنم؟');
  assert.ok(done.user_message.id && done.assistant_message.id);
  assert.ok(types.indexOf('done') < types.indexOf('end'));
  assert.ok(evs.find((e) => e.type === 'title' && e.title === 'عنوان تست'));
  assert.equal(types[types.length - 1], 'end');
  const msgs = table('ai_messages');
  assert.equal(msgs.length, 2);
  assert.equal(table('ai_conversations')[0].title, 'عنوان تست');
  assert.equal(table('ai_conversations')[0].message_count, 2);
  // the provider really received stream:true
  assert.equal(providerCalls[0].body.stream, true);
});

test('agent_stream streams only the reply value of the JSON protocol', async () => {
  const raw = '{"reply":"فردا هوا **آفتابی** است.\\nدمای بیشینه ۱۴ درجه."}';
  const chunks = [];
  for (let i = 0; i < raw.length; i += 5) chunks.push(raw.slice(i, i + 5));
  script.push({ chunks });
  const r = await call('agent_stream', { body: { text: 'هوای فردا؟', session_id: 's_test1' } });
  const evs = events(r);
  assert.equal(deltas(evs), 'فردا هوا **آفتابی** است.\nدمای بیشینه ۱۴ درجه.');
  const done = evs.find((e) => e.type === 'done');
  assert.equal(done.reply, 'فردا هوا **آفتابی** است.\nدمای بیشینه ۱۴ درجه.');
  assert.ok(done.conversation_id);
  assert.equal(table('ai_messages').length, 2);
});

test('agent_stream: remote tool -> status + step events, tool JSON never streamed', async () => {
  script.push({ chunks: ['{"tool_calls":[{"id":"c1",', '"name":"time","args":{}}]}'] });
  script.push({ chunks: ['{"reply":"ساعت ', 'را گفتم"}'] });
  const r = await call('agent_stream', { body: { text: 'ساعت چنده؟', session_id: 's_test2' } });
  const evs = events(r);
  assert.ok(evs.find((e) => e.type === 'status' && e.tool === 'time'));
  const step = evs.find((e) => e.type === 'step');
  assert.equal(step.step.name, 'time');
  assert.equal(step.step.ok, true);
  assert.equal(deltas(evs), 'ساعت را گفتم');
  const asst = table('ai_messages').find((m) => m.role === 'assistant');
  assert.equal(asst.meta.trace.length, 1);
});

test('agent_stream: local tool -> pending, then agent_step_stream finishes', async () => {
  script.push({ chunks: ['{"tool_calls":[{"id":"w1","name":"workspace_list","args":{}}]}'] });
  const r = await call('agent_stream', { body: { text: 'فایل‌هام؟', session_id: 's_test3' } });
  const pending = events(r).find((e) => e.type === 'pending');
  assert.ok(pending, 'pending event');
  assert.equal(pending.local_calls[0].name, 'workspace_list');
  assert.equal(pending.session_id, 's_test3');

  script.push({ chunks: ['{"reply":"دو فایل داری"}'] });
  const r2 = await call('agent_step_stream', { body: { session_id: 's_test3', results: [{ id: 'w1', ok: true, value: { items: [1, 2] } }] } });
  const evs2 = events(r2);
  assert.ok(evs2.find((e) => e.type === 'step' && e.step.name === 'workspace_list'));
  assert.equal(evs2.find((e) => e.type === 'done').reply, 'دو فایل داری');
  assert.equal(table('ai_messages').filter((m) => m.role === 'assistant').length, 1);
});

test('stop: client disconnect aborts the provider stream and saves the partial answer', async () => {
  script.push({ chunks: ['{"reply":"', 'یک ', 'دو ', 'سه ', 'چهار ', 'پنج ', 'شش"}'], delay: 15 });
  let closed = false;
  const r = await call('agent_stream', {
    body: { text: 'بشمار', session_id: 's_stop' },
    onWrite: (s, res) => {
      if (!closed && s.includes('"delta"') && s.includes('دو')) {
        closed = true;
        setTimeout(() => res.emit('close'), 1);
      }
    },
  });
  assert.ok(closed);
  assert.ok(r.writableEnded);
  const asst = table('ai_messages').find((m) => m.role === 'assistant');
  assert.ok(asst, 'assistant message saved');
  assert.equal(asst.meta.stopped, true);
  assert.match(asst.content, /یک دو/);
  assert.match(asst.content, /متوقف شد/);
  assert.doesNotMatch(asst.content, /شش/);
});

test('agent_cancel stops a session that is waiting for local tools', async () => {
  script.push({ chunks: ['{"tool_calls":[{"id":"x1","name":"device_info","args":{}}]}'] });
  await call('agent_stream', { body: { text: 'باتری؟', session_id: 's_cancel' } });
  const c = await call('agent_cancel', { body: { session_id: 's_cancel' } });
  assert.equal(c.body.cancelled, true);
  const r = await call('agent_step', { body: { session_id: 's_cancel', results: [{ id: 'x1', ok: true, value: {} }] } });
  assert.equal(r.body.stopped, true);
  assert.match(r.body.reply, /متوقف/);
});

test('provider failing mid-stream -> reset event, next provider answers', async () => {
  table('ai_providers').push({ id: 2, name: 'P2', kind: 'openai', base_url: 'http://p2.test/v1', api_key: 'k2', model: 'm2', enabled: true, priority: 2 });
  script.push({ chunks: ['نیمه', 'کاره', 'xx'], failAt: 2 });
  script.push({ chunks: ['پاسخ ', 'کامل'] });
  const r = await call('chat_stream', { body: { text: 'تست' } });
  const evs = events(r);
  const iReset = evs.findIndex((e) => e.type === 'reset');
  assert.ok(iReset > 0);
  const after = evs.slice(iReset + 1).filter((e) => e.type === 'delta').map((e) => e.text).join('');
  assert.equal(after, 'پاسخ کامل');
  assert.equal(evs.find((e) => e.type === 'done').reply, 'پاسخ کامل');
});

/* ------------------------------------------------------------------ */
/*  Regenerate / edit / message actions                                */
/* ------------------------------------------------------------------ */

test('regenerate replaces the last answer; edit rewrites a user message and truncates after it', async () => {
  script.push({ chunks: ['{"reply":"اول"}'] });
  const r1 = events(await call('agent_stream', { body: { text: 'سؤال یک', session_id: 's_r1' } })).find((e) => e.type === 'done');
  const conv = r1.conversation_id;
  script.push({ chunks: ['{"reply":"دوم"}'] });
  await call('agent_stream', { body: { text: 'سؤال دو', session_id: 's_r2', conversation_id: conv } });
  assert.equal(table('ai_messages').length, 4);

  script.push({ chunks: ['{"reply":"دوم-جدید"}'] });
  const rg = events(await call('agent_stream', { body: { regenerate: true, conversation_id: conv, session_id: 's_r3' } }));
  assert.equal(rg.find((e) => e.type === 'done').reply, 'دوم-جدید');
  let msgs = table('ai_messages');
  assert.equal(msgs.length, 4);
  assert.deepEqual(msgs.map((m) => m.content), ['سؤال یک', 'اول', 'سؤال دو', 'دوم-جدید']);
  // the model saw the earlier exchange as history
  const lastCall = providerCalls.filter((c) => c.body.stream).pop();
  assert.ok(lastCall.body.messages.some((m) => m.content === 'اول'));

  const firstUser = msgs[0];
  script.push({ chunks: ['{"reply":"پاسخ ویرایش"}'] });
  await call('agent_stream', { body: { edit_message_id: firstUser.id, text: 'سؤال یک (ویرایش)', conversation_id: conv, session_id: 's_r4' } });
  msgs = table('ai_messages');
  assert.deepEqual(msgs.map((m) => m.content), ['سؤال یک (ویرایش)', 'پاسخ ویرایش']);
  assert.equal(msgs[0].meta.edited, true);
});

test('messages: list, feedback, update, delete', async () => {
  script.push({ chunks: ['جواب'] });
  const done = events(await call('chat_stream', { body: { text: 'سلام' } })).find((e) => e.type === 'done');
  const list = await call('messages', { method: 'GET', query: { conversation_id: done.conversation_id } });
  assert.equal(list.body.messages.length, 2);
  const fb = await call('messages', { body: { op: 'feedback', id: done.assistant_message.id, feedback: 1 } });
  assert.equal(fb.body.message.feedback, 1);
  const up = await call('messages', { body: { op: 'update', id: done.assistant_message.id, content: 'جواب اصلاح‌شده' } });
  assert.equal(up.body.message.content, 'جواب اصلاح‌شده');
  const del = await call('messages', { body: { op: 'delete', id: done.user_message.id } });
  assert.equal(del.body.ok, true);
  assert.equal(table('ai_messages').length, 1);
  assert.equal(table('ai_conversations')[0].message_count, 1);
});

/* ------------------------------------------------------------------ */
/*  Conversations, search, export, settings, image, legacy import      */
/* ------------------------------------------------------------------ */

test('conversations: create, rename, pin, list order, export, search, delete', async () => {
  const a = (await call('conversations', { body: { op: 'create' } })).body.conversation;
  const b = (await call('conversations', { body: { op: 'create', title: 'سفر شیراز' } })).body.conversation;
  await call('conversations', { body: { op: 'rename', id: a.id, title: '  برنامهٔ هفته  ' } });
  await call('conversations', { body: { op: 'pin', id: a.id } });
  const list = (await call('conversations', { method: 'GET' })).body.conversations;
  assert.equal(list[0].id, a.id);
  assert.equal(list[0].title, 'برنامهٔ هفته');
  assert.equal(list[0].pinned, true);

  script.push({ chunks: ['حافظ و سعدی'] });
  await call('chat_stream', { body: { text: 'جاهای دیدنی شیراز', conversation_id: b.id } });
  const s = (await call('search', { method: 'GET', query: { q: 'شیراز' } })).body;
  assert.ok(s.conversations.some((c) => c.id === b.id));
  assert.ok(s.messages.some((m) => m.conversation_id === b.id && /شیراز/.test(m.snippet)));

  const ex = (await call('conversations', { body: { op: 'export', id: b.id } })).body;
  assert.match(ex.filename, /\.md$/);
  assert.match(ex.markdown, /جاهای دیدنی شیراز/);
  assert.match(ex.markdown, /حافظ و سعدی/);

  const bad = await call('conversations', { body: { op: 'rename', id: a.id, title: ' ' } });
  assert.equal(bad.statusCode, 400);
  const noConfirm = await call('conversations', { body: { op: 'delete_all' } });
  assert.equal(noConfirm.statusCode, 400);

  await call('conversations', { body: { op: 'delete', id: b.id } });
  assert.equal(table('ai_conversations').length, 1);
});

test('settings: partial upsert merges prefs and validates values', async () => {
  let s = (await call('settings', { method: 'GET' })).body.settings;
  assert.equal(s.prefs.stream, true);
  assert.equal(s.prefs.mode, 'agent');
  s = (await call('settings', { body: { persona: 'coder', temperature: 5, prefs: { name: 'کامیاب', mode: 'chat' } } })).body.settings;
  assert.equal(s.persona, 'coder');
  assert.equal(s.temperature, 2);
  assert.equal(s.prefs.name, 'کامیاب');
  assert.equal(s.prefs.mode, 'chat');
  s = (await call('settings', { body: { prefs: { stream: false }, persona: 'nope' } })).body.settings;
  assert.equal(s.prefs.name, 'کامیاب', 'earlier prefs kept');
  assert.equal(s.prefs.stream, false);
  assert.equal(s.persona, 'default');
});

test('legacy history is imported once into a first conversation', async () => {
  table('ai_bot_history').push(
    { id: 1, chat_id: 8888888888, role: 'user', content: 'پیام قدیمی' },
    { id: 2, chat_id: 8888888888, role: 'assistant', content: 'پاسخ قدیمی' }
  );
  const r = (await call('conversations', { body: { op: 'import_legacy' } })).body;
  assert.equal(r.imported, 2);
  assert.equal(r.conversation.title, 'پیام قدیمی');
  const again = (await call('conversations', { body: { op: 'import_legacy' } })).body;
  assert.equal(again.imported, 0);
});

test('history with conversation_id returns ai_messages with ids and meta', async () => {
  script.push({ chunks: ['ok'] });
  const done = events(await call('chat_stream', { body: { text: 'hi' } })).find((e) => e.type === 'done');
  const h = (await call('history', { method: 'GET', query: { conversation_id: done.conversation_id } })).body.history;
  assert.equal(h.length, 2);
  assert.ok(h[0].id && h[1].meta);
});
`````

## فایل 9: `kaixi-tauri/src-tauri/src/lib.rs` (جایگزینی کامل)

`````rust
use std::collections::HashMap;
use std::future::Future;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, UNIX_EPOCH};

use base64::Engine as _;
use serde::Serialize;
use serde_json::{Value, json};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, Runtime, State};

// Backend lives in Rust: the token never enters the webview and there is no
// CORS concern (requests are made from the native side).
const BASE: &str = "https://kaixi-ai-bot.vercel.app";
const TOKEN: &str = "__APP_TOKEN__";

/// Max size for a single workspace file read/write (bytes).
const WS_MAX_FILE: u64 = 5 * 1024 * 1024;

/// In-flight requests that the webview can cancel (Stop button).
/// Key = request id chosen by the JS side; value = the spawned task.
#[derive(Default)]
struct Inflight(Mutex<HashMap<String, tauri::async_runtime::JoinHandle<()>>>);

impl Inflight {
    fn insert(&self, id: String, handle: tauri::async_runtime::JoinHandle<()>) {
        if let Ok(mut map) = self.0.lock() {
            if let Some(old) = map.insert(id, handle) {
                old.abort();
            }
        }
    }
    fn remove(&self, id: &str) -> Option<tauri::async_runtime::JoinHandle<()>> {
        self.0.lock().ok().and_then(|mut map| map.remove(id))
    }
}

const CANCELLED: &str = "cancelled";

/// Runs `fut` on its own task so `api_cancel(id)` can abort it. Without an id
/// the future simply runs inline (old callers are unaffected).
async fn cancellable<T, F>(inflight: &Inflight, id: Option<String>, fut: F) -> Result<T, String>
where
    T: Send + 'static,
    F: Future<Output = Result<T, String>> + Send + 'static,
{
    let id = match id {
        Some(i) if !i.trim().is_empty() => i,
        _ => return fut.await,
    };
    let (tx, mut rx) = tauri::async_runtime::channel::<Result<T, String>>(1);
    let handle = tauri::async_runtime::spawn(async move {
        let _ = tx.send(fut.await).await;
    });
    inflight.insert(id.clone(), handle);
    let out = rx.recv().await;
    inflight.remove(&id);
    // Sender dropped without a value => the task was aborted by api_cancel.
    out.unwrap_or_else(|| Err(CANCELLED.to_string()))
}

fn http_client(timeout_secs: u64) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| format!("client: {e}"))
}

fn api_url(action: &str) -> String {
    // Action names are plain identifiers; anything else is rejected so the
    // query string cannot be tampered with from the webview.
    let clean: String = action.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').collect();
    format!("{BASE}/api/app?action={clean}")
}

/// Appends extra query parameters (e.g. conversation_id) as `&k=v`, URL-encoded.
fn with_query(mut url: String, query: Option<&Value>) -> String {
    if let Some(Value::Object(map)) = query {
        for (k, v) in map {
            let val = match v {
                Value::String(s) => s.clone(),
                Value::Null => continue,
                other => other.to_string(),
            };
            let key: String = k.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').collect();
            if key.is_empty() {
                continue;
            }
            url.push('&');
            url.push_str(&key);
            url.push('=');
            url.push_str(&urlencode(&val));
        }
    }
    url
}

fn urlencode(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 3);
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

async fn do_request(url: String, method: String, body: Option<String>) -> Result<String, String> {
    let client = http_client(300)?; // image generation can wait out rate limits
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

/// Generic API bridge: action -> /api/app?action=..., method GET/POST,
/// body is the JSON payload (POST only). Returns the raw response body.
/// v3: optional `id` makes the request cancellable via `api_cancel`, and
/// optional `query` adds URL parameters for GET actions.
#[tauri::command]
async fn api(
    inflight: State<'_, Inflight>,
    action: String,
    method: String,
    body: Option<String>,
    id: Option<String>,
    query: Option<Value>,
) -> Result<String, String> {
    let url = with_query(api_url(&action), query.as_ref());
    cancellable(&inflight, id, do_request(url, method, body)).await
}

/// Splits `buf` into the longest valid UTF-8 prefix (returned as String) and
/// keeps the incomplete tail bytes in `buf` (a multi-byte char cut by a chunk).
fn take_utf8(buf: &mut Vec<u8>) -> String {
    match std::str::from_utf8(buf) {
        Ok(s) => {
            let out = s.to_string();
            buf.clear();
            out
        }
        Err(e) => {
            let valid = e.valid_up_to();
            if e.error_len().is_some() {
                // Truly invalid bytes: decode lossily so the stream keeps going.
                let out = String::from_utf8_lossy(buf).to_string();
                buf.clear();
                return out;
            }
            let out = String::from_utf8_lossy(&buf[..valid]).to_string();
            buf.drain(..valid);
            out
        }
    }
}

async fn do_stream(url: String, body: Option<String>, on_event: Channel<Value>) -> Result<(), String> {
    // No overall timeout: answers stream for as long as the server function
    // runs (<= 300 s on Vercel). Connect errors still fail fast.
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| format!("client: {e}"))?;
    let resp = client
        .post(&url)
        .header("X-App-Token", TOKEN)
        .header("Content-Type", "application/json")
        .header("Accept", "text/event-stream")
        .body(body.unwrap_or_else(|| "{}".into()))
        .send()
        .await
        .map_err(|e| format!("شبکه: {e}"))?;
    let status = resp.status();
    if !status.is_success() {
        let text = resp.text().await.unwrap_or_default();
        let _ = on_event.send(json!({ "t": "error", "status": status.as_u16(), "body": text }));
        return Err(format!("HTTP {}: {}", status.as_u16(), text));
    }
    let _ = on_event.send(json!({ "t": "open", "status": status.as_u16() }));
    let mut resp = resp;
    let mut pending: Vec<u8> = Vec::new();
    loop {
        match resp.chunk().await {
            Ok(Some(bytes)) => {
                pending.extend_from_slice(&bytes);
                let text = take_utf8(&mut pending);
                if !text.is_empty() {
                    on_event
                        .send(json!({ "t": "chunk", "d": text }))
                        .map_err(|e| format!("channel: {e}"))?;
                }
            }
            Ok(None) => break,
            Err(e) => {
                let _ = on_event.send(json!({ "t": "error", "status": 0, "body": format!("شبکه: {e}") }));
                return Err(format!("شبکه: {e}"));
            }
        }
    }
    if !pending.is_empty() {
        let _ = on_event.send(json!({ "t": "chunk", "d": String::from_utf8_lossy(&pending).to_string() }));
    }
    let _ = on_event.send(json!({ "t": "end" }));
    Ok(())
}

/// Streaming bridge (v3): POSTs to a streaming action (chat_stream,
/// agent_stream, agent_step_stream) and forwards the raw SSE text to the
/// webview chunk by chunk over a Tauri Channel. Cancel with `api_cancel(id)`.
#[tauri::command]
async fn api_stream(
    inflight: State<'_, Inflight>,
    id: String,
    action: String,
    body: Option<String>,
    on_event: Channel<Value>,
) -> Result<(), String> {
    let url = api_url(&action);
    cancellable(&inflight, Some(id), do_stream(url, body, on_event)).await
}

/// Aborts an in-flight `api` / `api_stream` call. Returns true if one was running.
#[tauri::command]
fn api_cancel(inflight: State<'_, Inflight>, id: String) -> bool {
    match inflight.remove(&id) {
        Some(handle) => {
            handle.abort();
            true
        }
        None => false,
    }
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
        .manage(Inflight::default())
        .invoke_handler(tauri::generate_handler![
            api, api_stream, api_cancel, ws_list, ws_read, ws_write, ws_mkdir, ws_delete, device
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
    fn utf8_chunks_are_reassembled() {
        let text = "سلام دنیا ✓";
        let bytes = text.as_bytes();
        for cut in 1..bytes.len() {
            let mut buf: Vec<u8> = bytes[..cut].to_vec();
            let mut out = take_utf8(&mut buf);
            buf.extend_from_slice(&bytes[cut..]);
            out.push_str(&take_utf8(&mut buf));
            assert_eq!(out, text, "cut at {cut}");
            assert!(buf.is_empty());
        }
    }

    #[test]
    fn api_url_and_query_are_sanitised() {
        assert_eq!(api_url("chat_stream"), format!("{BASE}/api/app?action=chat_stream"));
        assert_eq!(api_url("x&token=1"), format!("{BASE}/api/app?action=xtoken1"));
        let q = json!({ "conversation_id": "a b/ج", "n": 3, "bad&": "x", "skip": null });
        let url = with_query(api_url("messages"), Some(&q));
        assert!(url.contains("&conversation_id=a%20b%2F%D8%AC"));
        assert!(url.contains("&n=3"));
        assert!(url.contains("&bad=x"));
        assert!(!url.contains("skip"));
    }

    #[test]
    fn cancellable_aborts_and_passes_through() {
        tauri::async_runtime::block_on(async {
            let inflight = std::sync::Arc::new(Inflight::default());
            // Without an id the future runs inline.
            let v: Result<u8, String> = cancellable(&inflight, None, async { Ok(7u8) }).await;
            assert_eq!(v.unwrap(), 7);
            // With an id: a long task, cancelled from another task.
            let inf2 = inflight.clone();
            let canceller = tauri::async_runtime::spawn(async move {
                for _ in 0..200 {
                    if let Some(h) = inf2.remove("r1") {
                        h.abort();
                        return true;
                    }
                    std::thread::sleep(Duration::from_millis(5));
                }
                false
            });
            let r: Result<(), String> = cancellable(&inflight, Some("r1".into()), async {
                for _ in 0..2000 {
                    tauri::async_runtime::spawn(async {}).await.ok();
                    std::thread::sleep(Duration::from_millis(5));
                }
                Ok(())
            })
            .await;
            assert!(canceller.await.unwrap());
            assert_eq!(r.unwrap_err(), CANCELLED);
        });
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
`````

## فایل 10: `kaixi-tauri/src-tauri/gen/android/app/src/main/AndroidManifest.additions.xml` (جایگزینی کامل)

`````xml
<!--
  Kaixi v2.1 / v3 — paste these lines into
  src-tauri/gen/android/app/src/main/AndroidManifest.xml
  directly under the existing  <uses-permission android:name="android.permission.INTERNET" />
  (nothing else in the manifest changes).
-->
<uses-permission android:name="android.permission.READ_CONTACTS" />
<uses-permission android:name="android.permission.READ_SMS" />
<uses-permission android:name="android.permission.SEND_SMS" />
<uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />
<uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" />
<uses-permission android:name="android.permission.CAMERA" />
<uses-permission android:name="android.permission.READ_MEDIA_IMAGES" />
<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />
<!-- v3: short haptic tick on button press (normal permission, no runtime prompt) -->
<uses-permission android:name="android.permission.VIBRATE" />
<uses-feature android:name="android.hardware.camera" android:required="false" />
<uses-feature android:name="android.hardware.telephony" android:required="false" />
<uses-feature android:name="android.hardware.location.gps" android:required="false" />
`````

## فایل 11: `kaixi-tauri/dist/index.html` (جایگزینی کامل)

`````html
<!doctype html>
<html dir="rtl" lang="fa" data-theme="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">
<meta name="theme-color" content="#0A0C11">
<meta name="color-scheme" content="dark light">
<title>دستیار کیکسی</title>
<link rel="preload" href="fonts/Vazirmatn-Regular.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="fonts/Vazirmatn-Bold.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="style.css">
<script src="theme.js"></script>
</head>
<body>

<!-- ============ Inline SVG icon set (24×24, stroke = currentColor) ============ -->
<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false">
  <defs>
    <linearGradient id="g-brand" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#9B8CFF"/><stop offset=".55" stop-color="#5B8CFF"/><stop offset="1" stop-color="#34D3B0"/>
    </linearGradient>
  </defs>
  <symbol id="i-logo" viewBox="0 0 24 24"><path d="M12 2.6c.7 5 3.4 7.7 8.4 8.4-5 .7-7.7 3.4-8.4 8.4-.7-5-3.4-7.7-8.4-8.4 5-.7 7.7-3.4 8.4-8.4z" fill="currentColor" stroke="none"/><path d="M19 16.5c.2 1.5 1 2.3 2.5 2.5-1.5.2-2.3 1-2.5 2.5-.2-1.5-1-2.3-2.5-2.5 1.5-.2 2.3-1 2.5-2.5z" fill="currentColor" stroke="none" opacity=".7"/></symbol>
  <symbol id="i-chat" viewBox="0 0 24 24"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.9A8 8 0 1 1 21 12z"/><path d="M8.5 12h.01M12 12h.01M15.5 12h.01"/></symbol>
  <symbol id="i-tools" viewBox="0 0 24 24"><path d="M14.7 6.3a4 4 0 0 0 5 5L21 13l-8 8-3.5-3.5 1-1L3 9l2-2 7.5 7.5 1-1z"/><path d="M14.7 6.3 17 4l3 3-2.3 2.3"/></symbol>
  <symbol id="i-memory" viewBox="0 0 24 24"><rect x="5" y="5" width="14" height="14" rx="3"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/><rect x="9" y="9" width="6" height="6" rx="1"/></symbol>
  <symbol id="i-skills" viewBox="0 0 24 24"><path d="M11 3.5l1.9 4.9 4.9 1.9-4.9 1.9L11 17.1l-1.9-4.9-4.9-1.9 4.9-1.9z"/><path d="M18.5 14.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/></symbol>
  <symbol id="i-providers" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/><path d="M7 7h.01M7 17h.01M11 7h2M11 17h2"/></symbol>
  <symbol id="i-tasks" viewBox="0 0 24 24"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5M9 2h6"/></symbol>
  <symbol id="i-folder" viewBox="0 0 24 24"><path d="M5 4h4l3 3h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2"/></symbol>
  <symbol id="i-folder-plus" viewBox="0 0 24 24"><path d="M12 19H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h4l3 3h7a2 2 0 0 1 2 2v3.5"/><path d="M16 19h6M19 16v6"/></symbol>
  <symbol id="i-settings" viewBox="0 0 24 24"><path d="M10.3 4.3c.4-1.7 2.9-1.7 3.4 0a1.7 1.7 0 0 0 2.6 1.1c1.5-.9 3.3.8 2.4 2.4a1.7 1.7 0 0 0 1 2.5c1.8.4 1.8 2.9 0 3.4a1.7 1.7 0 0 0-1 2.6c.9 1.5-.8 3.3-2.4 2.4a1.7 1.7 0 0 0-2.6 1c-.4 1.8-2.9 1.8-3.4 0a1.7 1.7 0 0 0-2.5-1c-1.6.9-3.3-.8-2.4-2.4a1.7 1.7 0 0 0-1.1-2.6c-1.7-.4-1.7-2.9 0-3.4a1.7 1.7 0 0 0 1.1-2.5c-.9-1.6.8-3.3 2.4-2.4a1.7 1.7 0 0 0 2.5-1.1z"/><circle cx="12" cy="12" r="3"/></symbol>
  <symbol id="i-grid" viewBox="0 0 24 24"><rect x="4" y="4" width="6.5" height="6.5" rx="2"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="2"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="2"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="2"/></symbol>
  <symbol id="i-arrow-up" viewBox="0 0 24 24"><path d="M12 19V5M6 11l6-6 6 6"/></symbol>
  <symbol id="i-arrow-down" viewBox="0 0 24 24"><path d="M12 5v14M6 13l6 6 6-6"/></symbol>
  <symbol id="i-stop" viewBox="0 0 24 24"><rect x="7" y="7" width="10" height="10" rx="2.5" fill="currentColor" stroke="none"/></symbol>
  <symbol id="i-clip" viewBox="0 0 24 24"><path d="M15 7l-6.5 6.5a1.5 1.5 0 0 0 3 3L18 10a3 3 0 0 0-6-6l-6.5 6.5a4.5 4.5 0 0 0 9 9L21 13"/></symbol>
  <symbol id="i-photo" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="1.8"/><path d="m21 16-5-5-9 9"/></symbol>
  <symbol id="i-camera" viewBox="0 0 24 24"><path d="M5 7h1a2 2 0 0 0 2-2 1 1 0 0 1 1-1h6a1 1 0 0 1 1 1 2 2 0 0 0 2 2h1a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2"/><circle cx="12" cy="13" r="3"/></symbol>
  <symbol id="i-plus" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></symbol>
  <symbol id="i-search" viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></symbol>
  <symbol id="i-refresh" viewBox="0 0 24 24"><path d="M20 11A8.1 8.1 0 0 0 4.5 9M4 5v4h4M4 13a8.1 8.1 0 0 0 15.5 2m.5 4v-4h-4"/></symbol>
  <symbol id="i-dots" viewBox="0 0 24 24"><circle cx="12" cy="5" r="1.3" fill="currentColor"/><circle cx="12" cy="12" r="1.3" fill="currentColor"/><circle cx="12" cy="19" r="1.3" fill="currentColor"/></symbol>
  <symbol id="i-x" viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></symbol>
  <symbol id="i-check" viewBox="0 0 24 24"><path d="m5 12 5 5L20 7"/></symbol>
  <symbol id="i-copy" viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></symbol>
  <symbol id="i-trash" viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></symbol>
  <symbol id="i-edit" viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/></symbol>
  <symbol id="i-play" viewBox="0 0 24 24"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></symbol>
  <symbol id="i-info" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></symbol>
  <symbol id="i-sun" viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v1.5M12 20v1.5M2.5 12H4M20 12h1.5M5.3 5.3l1 1M17.7 17.7l1 1M5.3 18.7l1-1M17.7 6.3l1-1"/></symbol>
  <symbol id="i-moon" viewBox="0 0 24 24"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z"/></symbol>
  <symbol id="i-monitor" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="12" rx="2.5"/><path d="M8 20h8M12 16v4"/></symbol>
  <symbol id="i-chev-down" viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></symbol>
  <symbol id="i-chev-left" viewBox="0 0 24 24"><path d="m15 6-6 6 6 6"/></symbol>
  <symbol id="i-globe" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8M11.5 3a17 17 0 0 0 0 18M12.5 3a17 17 0 0 1 0 18"/></symbol>
  <symbol id="i-clock" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></symbol>
  <symbol id="i-cloud" viewBox="0 0 24 24"><path d="M7 18a4 4 0 0 1-.5-8 6 6 0 0 1 11.6 1.5A3.3 3.3 0 0 1 17.5 18z"/></symbol>
  <symbol id="i-file" viewBox="0 0 24 24"><path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M17 21H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2z"/></symbol>
  <symbol id="i-file-text" viewBox="0 0 24 24"><path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M17 21H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2zM9 9h1M9 13h6M9 17h6"/></symbol>
  <symbol id="i-file-plus" viewBox="0 0 24 24"><path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M17 21H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2zM12 11v6M9 14h6"/></symbol>
  <symbol id="i-code" viewBox="0 0 24 24"><path d="m7 8-4 4 4 4M17 8l4 4-4 4M14 4l-4 16"/></symbol>
  <symbol id="i-users" viewBox="0 0 24 24"><circle cx="9" cy="7" r="4"/><path d="M3 21v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2M16 3.13a4 4 0 0 1 0 7.75M21 21v-2a4 4 0 0 0-3-3.85"/></symbol>
  <symbol id="i-pin" viewBox="0 0 24 24"><circle cx="12" cy="11" r="3"/><path d="M17.66 16.66 13.41 20.9a2 2 0 0 1-2.83 0l-4.24-4.24a8 8 0 1 1 11.32 0z"/></symbol>
  <symbol id="i-scan" viewBox="0 0 24 24"><path d="M4 7V6a2 2 0 0 1 2-2h2M4 17v1a2 2 0 0 0 2 2h2M16 4h2a2 2 0 0 1 2 2v1M16 20h2a2 2 0 0 0 2-2v-1M5 12h14"/></symbol>
  <symbol id="i-clipboard" viewBox="0 0 24 24"><path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/><rect x="9" y="3" width="6" height="4" rx="2"/></symbol>
  <symbol id="i-device" viewBox="0 0 24 24"><rect x="6" y="2.5" width="12" height="19" rx="3"/><path d="M11 18h2"/></symbol>
  <symbol id="i-battery" viewBox="0 0 24 24"><rect x="2" y="7" width="17" height="10" rx="2.5"/><path d="M22 11v2M6 10v4M9.5 10v4"/></symbol>
  <symbol id="i-sms" viewBox="0 0 24 24"><path d="M8 9h8M8 13h5"/><path d="M18 4a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-5l-5 3v-3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3z"/></symbol>
  <symbol id="i-bolt" viewBox="0 0 24 24"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></symbol>
  <symbol id="i-eye" viewBox="0 0 24 24"><circle cx="12" cy="12" r="2.5"/><path d="M22 12c-2.7 4.7-6 7-10 7s-7.3-2.3-10-7c2.7-4.7 6-7 10-7s7.3 2.3 10 7"/></symbol>
  <symbol id="i-grip" viewBox="0 0 24 24"><circle cx="9" cy="6" r="1.2" fill="currentColor"/><circle cx="15" cy="6" r="1.2" fill="currentColor"/><circle cx="9" cy="12" r="1.2" fill="currentColor"/><circle cx="15" cy="12" r="1.2" fill="currentColor"/><circle cx="9" cy="18" r="1.2" fill="currentColor"/><circle cx="15" cy="18" r="1.2" fill="currentColor"/></symbol>
  <symbol id="i-key" viewBox="0 0 24 24"><circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M16 7l3 3"/></symbol>
  <symbol id="i-link" viewBox="0 0 24 24"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></symbol>
  <symbol id="i-shield" viewBox="0 0 24 24"><path d="M12 3a12 12 0 0 0 8.5 3A12 12 0 0 1 12 21 12 12 0 0 1 3.5 6 12 12 0 0 0 12 3"/><path d="m9 12 2 2 4-4"/></symbol>
  <symbol id="i-history" viewBox="0 0 24 24"><path d="M12 8v4l2 2"/><path d="M3.05 11a9 9 0 1 1 .5 4m-.5 5v-5h5"/></symbol>
  <symbol id="i-alert" viewBox="0 0 24 24"><path d="M12 9v4M12 17h.01"/><path d="M10.4 3.9 2.6 17.5A1.8 1.8 0 0 0 4.2 20h15.6a1.8 1.8 0 0 0 1.6-2.5L13.6 3.9a1.8 1.8 0 0 0-3.2 0"/></symbol>
  <symbol id="i-save" viewBox="0 0 24 24"><path d="M5 4h11l3 3v13H5z"/><path d="M8 4v5h7V4M8 20v-6h8v6"/></symbol>
  <symbol id="i-share" viewBox="0 0 24 24"><circle cx="6" cy="12" r="3"/><circle cx="18" cy="6" r="3"/><circle cx="18" cy="18" r="3"/><path d="m8.7 10.7 6.6-3.4M8.7 13.3l6.6 3.4"/></symbol>
  <symbol id="i-download" viewBox="0 0 24 24"><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2M7 11l5 5 5-5M12 4v12"/></symbol>
  <symbol id="i-new-chat" viewBox="0 0 24 24"><path d="M12 20H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v5"/><path d="M16 19h6M19 16v6"/></symbol>
  <symbol id="i-lock" viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="10" rx="2.5"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></symbol>
  <symbol id="i-thumb-up" viewBox="0 0 24 24"><path d="M7 11v9H4.5A1.5 1.5 0 0 1 3 18.5v-6A1.5 1.5 0 0 1 4.5 11z"/><path d="M7 11l4-7a2.5 2.5 0 0 1 2.5 2.5V10h5.3a2 2 0 0 1 2 2.3l-1.1 6.5a2 2 0 0 1-2 1.7H7"/></symbol>
  <symbol id="i-thumb-down" viewBox="0 0 24 24"><path d="M7 13V4H4.5A1.5 1.5 0 0 0 3 5.5v6A1.5 1.5 0 0 0 4.5 13z"/><path d="M7 13l4 7a2.5 2.5 0 0 0 2.5-2.5V14h5.3a2 2 0 0 0 2-2.3l-1.1-6.5a2 2 0 0 0-2-1.7H7"/></symbol>
  <symbol id="i-list" viewBox="0 0 24 24"><path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1" fill="currentColor"/><circle cx="4.5" cy="12" r="1" fill="currentColor"/><circle cx="4.5" cy="18" r="1" fill="currentColor"/></symbol>
  <symbol id="i-bookmark" viewBox="0 0 24 24"><path d="M6 4h12v17l-6-4-6 4z"/></symbol>
  <symbol id="i-user" viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1"/></symbol>
  <symbol id="i-sliders" viewBox="0 0 24 24"><path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/></symbol>
  <symbol id="i-wave" viewBox="0 0 24 24"><path d="M3 12h2M7 8v8M11 5v14M15 9v6M19 11v2"/></symbol>
  <symbol id="i-hand" viewBox="0 0 24 24"><path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V11m0-6.5a1.5 1.5 0 0 1 3 0V11m0-4.5a1.5 1.5 0 0 1 3 0V11m0-2.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-1.5a6 6 0 0 1-4.6-2.2L4.6 15a1.6 1.6 0 0 1 2.4-2.1L8 14"/></symbol>
  <symbol id="i-wand" viewBox="0 0 24 24"><path d="M6 21 21 6l-3-3L3 18z"/><path d="m15 6 3 3M9 3a2 2 0 0 0 2 2 2 2 0 0 0-2 2 2 2 0 0 0-2-2 2 2 0 0 0 2-2M19 13a2 2 0 0 0 2 2 2 2 0 0 0-2 2 2 2 0 0 0-2-2 2 2 0 0 0 2-2"/></symbol>
</svg>

<div class="app" id="app">

<!-- ================= Navigation (bottom bar on mobile · sidebar on desktop) ================= -->
<nav class="nav" id="nav" aria-label="بخش‌های اپ">
  <div class="brand" aria-hidden="true">
    <span class="brand-mark"><svg class="ic" width="22" height="22"><use href="#i-logo"/></svg></span>
    <span class="brand-t"><b>کیکسی</b><small>دستیار شخصی</small></span>
  </div>
  <div class="nav-items" role="tablist">
    <button type="button" class="ni on" data-tab="chat" role="tab" aria-selected="true" aria-controls="screen-chat"><span class="nip"><svg class="ic" width="22" height="22"><use href="#i-chat"/></svg></span><span class="nl">چت</span></button>
    <button type="button" class="ni" data-tab="workspace" role="tab" aria-selected="false" aria-controls="screen-workspace"><span class="nip"><svg class="ic" width="22" height="22"><use href="#i-folder"/></svg></span><span class="nl">ورک‌اسپیس</span></button>
    <button type="button" class="ni" data-tab="tasks" role="tab" aria-selected="false" aria-controls="screen-tasks"><span class="nip"><svg class="ic" width="22" height="22"><use href="#i-tasks"/></svg></span><span class="nl">تسک‌ها</span></button>
    <button type="button" class="ni" data-tab="tools" role="tab" aria-selected="false" aria-controls="screen-tools"><span class="nip"><svg class="ic" width="22" height="22"><use href="#i-tools"/></svg></span><span class="nl">ابزارها</span></button>
    <button type="button" class="ni ni-sec" data-tab="memory" role="tab" aria-selected="false" aria-controls="screen-memory"><span class="nip"><svg class="ic" width="22" height="22"><use href="#i-memory"/></svg></span><span class="nl">حافظه</span></button>
    <button type="button" class="ni ni-sec" data-tab="skills" role="tab" aria-selected="false" aria-controls="screen-skills"><span class="nip"><svg class="ic" width="22" height="22"><use href="#i-skills"/></svg></span><span class="nl">مهارت‌ها</span></button>
    <button type="button" class="ni ni-sec" data-tab="providers" role="tab" aria-selected="false" aria-controls="screen-providers"><span class="nip"><svg class="ic" width="22" height="22"><use href="#i-providers"/></svg></span><span class="nl">مدل‌ها</span></button>
    <button type="button" class="ni ni-sec" data-tab="settings" role="tab" aria-selected="false" aria-controls="screen-settings"><span class="nip"><svg class="ic" width="22" height="22"><use href="#i-settings"/></svg></span><span class="nl">تنظیمات</span></button>
    <button type="button" class="ni ni-more" id="nav-more" aria-haspopup="dialog" aria-label="بخش‌های بیشتر"><span class="nip"><svg class="ic" width="22" height="22"><use href="#i-grid"/></svg></span><span class="nl">بیشتر</span></button>
  </div>
  <div class="nav-foot">
    <button type="button" class="theme-btn" id="nav-theme" aria-label="تغییر تم">
      <svg class="ic" width="18" height="18"><use href="#i-moon"/></svg><span>تم تیره</span>
    </button>
    <div class="nav-ver">نسخهٔ ۳٫۰ · کیکسی</div>
  </div>
</nav>

<main class="main" id="main">

<!-- ۱ · چت -->
<section class="screen on" id="screen-chat" aria-label="چت" role="tabpanel">
  <header class="hd">
    <div class="hdl">
      <div class="av" aria-hidden="true"><svg class="ic" width="22" height="22"><use href="#i-logo"/></svg><em></em></div>
      <div class="hdt">
        <h1 class="ht" id="chat-title">دستیار کیکسی</h1>
        <div class="hs"><span class="dot g" id="chat-dot"></span><span class="wave" id="chat-wave" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span><span id="chat-sub" aria-live="polite">آنلاین · kaixi</span></div>
      </div>
    </div>
    <div class="hdr">
      <button type="button" class="ib" id="btn-convs" aria-label="همهٔ گفتگوها" title="گفتگوها" aria-haspopup="dialog"><svg class="ic" width="20" height="20"><use href="#i-list"/></svg></button>
      <button type="button" class="ib" id="btn-newchat" aria-label="گفتگوی جدید" title="گفتگوی جدید"><svg class="ic" width="20" height="20"><use href="#i-new-chat"/></svg></button>
      <button type="button" class="ib" id="btn-history" aria-label="منوی گفتگو" title="تاریخچه و گزینه‌ها" aria-haspopup="dialog"><svg class="ic" width="20" height="20"><use href="#i-dots"/></svg></button>
    </div>
  </header>

  <div class="body chat-body" id="messages" role="log" aria-live="polite" aria-relevant="additions" tabindex="-1">
    <div class="empty" id="chat-empty">
      <div class="aurora" aria-hidden="true"><i></i><i></i><i></i>
        <div class="waves"><svg class="w1" viewBox="0 0 2880 160" preserveAspectRatio="none"><path d="M0 84 Q 360 34 720 84 T 1440 84 T 2160 84 T 2880 84 V160 H0Z"/></svg><svg class="w2" viewBox="0 0 2880 160" preserveAspectRatio="none"><path d="M0 104 Q 360 64 720 104 T 1440 104 T 2160 104 T 2880 104 V160 H0Z"/></svg></div>
      </div>
      <div class="empty-orb" aria-hidden="true"><svg class="ic" width="34" height="34"><use href="#i-logo"/></svg></div>
      <h2 class="empty-t" id="empty-greet">سلام <span aria-hidden="true">👋</span></h2>
      <p class="empty-s">من کیکسی‌ام؛ جستجو می‌کنم، فایل می‌خوانم، تصویر می‌سازم و با اجازهٔ تو با گوشی کار می‌کنم.</p>
      <div class="sugg" id="sugg">
        <button type="button" class="sg" data-q="فردا هوای تهران چطوره؟"><span class="sg-ic" style="--c:var(--info)"><svg class="ic" width="18" height="18"><use href="#i-globe"/></svg></span><span class="sg-t"><b>فردا هوا چطوره؟</b><small>جستجوی وب</small></span></button>
        <button type="button" class="sg" data-q="هر روز ساعت ۹ صبح خلاصهٔ اخبار رو برام بفرست"><span class="sg-ic" style="--c:var(--warn)"><svg class="ic" width="18" height="18"><use href="#i-tasks"/></svg></span><span class="sg-t"><b>یادآور ساعت ۹</b><small>تسک زمان‌بندی‌شده</small></span></button>
        <button type="button" class="sg" data-image="1" data-q="یک گربهٔ فضانورد روی ماه، سبک آبرنگ"><span class="sg-ic" style="--c:var(--pink)"><svg class="ic" width="18" height="18"><use href="#i-photo"/></svg></span><span class="sg-t"><b>یه تصویر بساز</b><small>حالت تصویر</small></span></button>
        <button type="button" class="sg" data-q="فایل‌های ورک‌اسپیسم رو فهرست کن و خلاصه بگو"><span class="sg-ic" style="--c:var(--mint)"><svg class="ic" width="18" height="18"><use href="#i-folder"/></svg></span><span class="sg-t"><b>خلاصهٔ ورک‌اسپیس</b><small>فایل‌های داخل اپ</small></span></button>
      </div>
    </div>
  </div>

  <div class="dock">
    <button type="button" class="scroll-fab" id="scroll-fab" aria-label="رفتن به آخرین پیام" hidden><svg class="ic" width="20" height="20"><use href="#i-arrow-down"/></svg></button>
    <div class="attchips" id="att-chips" hidden aria-label="پیوست‌ها"></div>
    <form class="composer" id="chat-form" autocomplete="off">
      <div class="composer-tools">
        <button type="button" class="cb" id="btn-attach" aria-label="پیوست فایل (نگه‌داشتن: دوربین)" title="پیوست فایل · نگه دار: دوربین"><svg class="ic" width="20" height="20"><use href="#i-clip"/></svg></button>
        <button type="button" class="cb" id="btn-image" aria-pressed="false" aria-label="حالت ساخت تصویر" title="حالت تصویر"><svg class="ic" width="20" height="20"><use href="#i-photo"/></svg></button>
      </div>
      <label class="sr-only" for="chat-input">پیام</label>
      <textarea class="field" id="chat-input" rows="1" placeholder="پیام خود را بنویسید…" enterkeyhint="send" dir="auto"></textarea>
      <button type="submit" class="sendb" id="btn-send" aria-label="ارسال">
        <svg class="ic i-send" width="20" height="20"><use href="#i-arrow-up"/></svg>
        <svg class="ic i-stop" width="20" height="20"><use href="#i-stop"/></svg>
      </button>
    </form>
    <div class="mode-pill" id="mode-pill" hidden><svg class="ic" width="14" height="14"><use href="#i-photo"/></svg> حالت ساخت تصویر فعال است</div>
  </div>
</section>

<!-- ۲ · ابزارها -->
<section class="screen" id="screen-tools" aria-label="ابزارها" role="tabpanel">
  <header class="hd">
    <div class="hdl">
      <div class="hic"><svg class="ic" width="20" height="20"><use href="#i-tools"/></svg></div>
      <div class="hdt"><h1 class="ht">ابزارها</h1><p class="hs">قابلیت‌هایی که دستیار می‌تواند صدا بزند</p></div>
    </div>
    <div class="hdr"><button type="button" class="ib" id="tools-refresh" aria-label="تازه‌سازی"><svg class="ic" width="20" height="20"><use href="#i-refresh"/></svg></button></div>
  </header>
  <div class="body">
    <div class="wrap">
      <div class="master">
        <div class="mrow">
          <div>
            <div class="mt">وضعیت ابزارها</div>
            <div class="ms"><span class="dot g" id="tools-dot"></span><span id="tools-count">…</span></div>
          </div>
          <button type="button" class="tg" id="tools-master" role="switch" aria-checked="false" aria-label="فعال‌سازی همهٔ ابزارها"><i></i></button>
        </div>
        <div class="bar"><i id="tools-bar" style="width:0%"></i></div>
        <div class="mnote"><svg class="ic" width="15" height="15"><use href="#i-info"/></svg>دستیار فقط از ابزارهای فعال استفاده می‌کند.</div>
      </div>
      <h2 class="sect">ابزارهای در دسترس</h2>
      <div class="list" id="tools-list"></div>
      <h2 class="sect">دسترسی گوشی <span class="sect-note"><svg class="ic" width="13" height="13"><use href="#i-shield"/></svg> ارسال پیامک، موقعیت و حذف همیشه تأیید می‌خواهد</span></h2>
      <div class="devgrid">
        <button type="button" class="card devc" id="dev-contacts"><span class="ric" style="--c:var(--info)"><svg class="ic" width="21" height="21"><use href="#i-users"/></svg></span><b>مخاطبین</b><span>جستجو</span></button>
        <button type="button" class="card devc" id="dev-location"><span class="ric" style="--c:var(--mint)"><svg class="ic" width="21" height="21"><use href="#i-pin"/></svg></span><b>موقعیت</b><span>نمایش روی نقشه</span></button>
        <button type="button" class="card devc" id="dev-scan"><span class="ric" style="--c:var(--warn)"><svg class="ic" width="21" height="21"><use href="#i-scan"/></svg></span><b>اسکنر</b><span>QR و بارکد</span></button>
        <button type="button" class="card devc" id="dev-clipboard"><span class="ric" style="--c:var(--pink)"><svg class="ic" width="21" height="21"><use href="#i-clipboard"/></svg></span><b>کلیپ‌بورد</b><span>خواندن</span></button>
        <button type="button" class="card devc wide" id="dev-info"><span class="ric" style="--c:var(--primary)"><svg class="ic" width="21" height="21"><use href="#i-device"/></svg></span><b>اطلاعات گوشی</b><span>مدل، اندروید و باتری</span></button>
      </div>
    </div>
  </div>
</section>

<!-- ۳ · حافظه -->
<section class="screen" id="screen-memory" aria-label="حافظه" role="tabpanel">
  <header class="hd">
    <div class="hdl">
      <div class="hic"><svg class="ic" width="20" height="20"><use href="#i-memory"/></svg></div>
      <div class="hdt"><h1 class="ht">حافظه</h1><p class="hs">آنچه دستیار از تو به خاطر می‌سپارد</p></div>
    </div>
    <div class="hdr"><button type="button" class="ib" id="memory-reload" aria-label="بازخوانی"><svg class="ic" width="20" height="20"><use href="#i-refresh"/></svg></button></div>
  </header>
  <div class="body">
    <div class="wrap">
      <div class="hint"><svg class="ic" width="16" height="16"><use href="#i-info"/></svg><span>این متن‌ها در ابتدای هر گفتگو به دستیار داده می‌شوند. «دربارهٔ من» بعد از هر گفتگو خودکار به‌روز می‌شود.</span></div>
      <div class="fl">
        <div class="flh"><label for="mem-memory"><b>حافظهٔ دستیار</b></label><span class="tag">MEMORY</span></div>
        <textarea class="ta" id="mem-memory" spellcheck="false" dir="auto"></textarea>
        <div class="cc"><span id="mem-memory-edit">آخرین ویرایش: —</span><span><b id="mem-memory-n">۰</b> / ۲۲۰۰ نویسه</span></div>
        <div class="ccb"><i id="mem-memory-bar" style="width:0%"></i></div>
      </div>
      <div class="fl">
        <div class="flh"><label for="mem-user"><b>دربارهٔ من</b></label><span class="tag">USER</span></div>
        <textarea class="ta" id="mem-user" spellcheck="false" dir="auto"></textarea>
        <div class="cc"><span id="mem-user-edit">آخرین ویرایش: —</span><span><b id="mem-user-n">۰</b> / ۱۳۷۵ نویسه</span></div>
        <div class="ccb"><i id="mem-user-bar" style="width:0%"></i></div>
      </div>
      <div class="btns">
        <button type="button" class="pbtn" id="mem-save"><svg class="ic" width="19" height="19"><use href="#i-save"/></svg>ذخیرهٔ تغییرات</button>
        <button type="button" class="gbtn" id="mem-reset">بازنشانی</button>
      </div>
    </div>
  </div>
</section>

<!-- ۴ · مهارت‌ها -->
<section class="screen" id="screen-skills" aria-label="مهارت‌ها" role="tabpanel">
  <header class="hd">
    <div class="hdl">
      <div class="hic"><svg class="ic" width="20" height="20"><use href="#i-skills"/></svg></div>
      <div class="hdt"><h1 class="ht">مهارت‌ها</h1><p class="hs">دستورالعمل‌های آماده برای کارهای تکراری</p></div>
    </div>
    <div class="hdr"><button type="button" class="ib" id="skills-search" aria-label="جستجو در مهارت‌ها" aria-expanded="false"><svg class="ic" width="20" height="20"><use href="#i-search"/></svg></button></div>
  </header>
  <div class="body">
    <div class="wrap">
      <div class="searchbar" id="skills-searchbar" hidden>
        <svg class="ic" width="18" height="18"><use href="#i-search"/></svg>
        <input id="skills-q" type="search" placeholder="جستجو در نام و توضیح…" aria-label="جستجو در مهارت‌ها">
      </div>
      <div class="seg" id="skills-seg" role="tablist" aria-label="فیلتر مهارت‌ها">
        <button type="button" class="on" data-f="all" role="tab" aria-selected="true">همه (۰)</button>
        <button type="button" data-f="on" role="tab" aria-selected="false">فعال (۰)</button>
        <button type="button" data-f="off" role="tab" aria-selected="false">غیرفعال (۰)</button>
      </div>
      <div class="stack" id="skills-list"></div>
    </div>
  </div>
  <button type="button" class="fab" id="skills-add" aria-label="مهارت جدید"><svg class="ic" width="24" height="24"><use href="#i-plus"/></svg><span>مهارت جدید</span></button>
</section>

<!-- ۵ · Providers -->
<section class="screen" id="screen-providers" aria-label="مدل‌ها و Providerها" role="tabpanel">
  <header class="hd">
    <div class="hdl">
      <div class="hic"><svg class="ic" width="20" height="20"><use href="#i-providers"/></svg></div>
      <div class="hdt"><h1 class="ht">AI Providers</h1><p class="hs">ترتیب تلاش مدل‌ها هنگام خطا</p></div>
    </div>
    <div class="hdr"><button type="button" class="ib" id="prov-refresh" aria-label="تازه‌سازی"><svg class="ic" width="20" height="20"><use href="#i-refresh"/></svg></button></div>
  </header>
  <div class="body">
    <div class="wrap">
      <div class="active">
        <div class="al">
          <div class="aic"><svg class="ic" width="20" height="20"><use href="#i-bolt"/></svg></div>
          <div class="alt"><span class="muted sm">provider فعال</span><b><span id="active-name">—</span> <span class="mchip" dir="ltr" id="active-model">—</span></b></div>
        </div>
        <div class="stats">
          <div><b id="st-lat">—</b><span>تأخیر</span></div>
          <div><b id="st-ok">—</b><span>موفقیت</span></div>
          <div><b id="st-backup">۰</b><span>فعال</span></div>
        </div>
      </div>
      <h2 class="sect sp"><span>زنجیرهٔ fallback</span><span class="muted sm">برای ترتیب، دستگیره را بکشید</span></h2>
      <div class="list" id="prov-list"></div>
      <h2 class="sect" id="prov-form-title">افزودن provider</h2>
      <form class="form" id="prov-form" autocomplete="off">
        <div class="g2">
          <div class="fin"><label for="prov-name">نام</label><div><input id="prov-name" placeholder="DeepSeek"></div></div>
          <div class="fin"><label for="prov-model">مدل</label><div class="ltr"><input id="prov-model" class="ltr" placeholder="deepseek-chat" dir="ltr"></div></div>
        </div>
        <div class="fin"><label for="prov-base"><svg class="ic" width="13" height="13"><use href="#i-link"/></svg>base_url</label><div class="ltr"><input id="prov-base" class="ltr" placeholder="https://api.deepseek.com/v1" dir="ltr" inputmode="url"></div></div>
        <div class="fin"><label for="prov-key"><svg class="ic" width="13" height="13"><use href="#i-key"/></svg>api key</label><div class="ltr"><input id="prov-key" class="ltr pw" type="password" placeholder="sk-…" dir="ltr"></div></div>
        <div class="form-row vrow">
          <span id="prov-vision-l"><svg class="ic" width="15" height="15"><use href="#i-eye"/></svg> پشتیبانی از تصویر (vision)</span>
          <button type="button" class="tg sm" id="prov-vision" role="switch" aria-checked="false" aria-labelledby="prov-vision-l"><i></i></button>
        </div>
        <button type="submit" class="pbtn sm" id="prov-submit"><svg class="ic" width="18" height="18"><use href="#i-plus"/></svg><span id="prov-submit-t">افزودن provider</span></button>
        <div class="form-row" id="prov-editrow" hidden>
          <button type="button" class="link" id="prov-cancel">لغو ویرایش</button>
          <button type="button" class="link del" id="prov-del"><svg class="ic" width="15" height="15"><use href="#i-trash"/></svg> حذف provider</button>
        </div>
      </form>
    </div>
  </div>
</section>

<!-- ۶ · تسک‌ها -->
<section class="screen" id="screen-tasks" aria-label="تسک‌ها" role="tabpanel">
  <header class="hd">
    <div class="hdl">
      <div class="hic"><svg class="ic" width="20" height="20"><use href="#i-tasks"/></svg></div>
      <div class="hdt"><h1 class="ht">تسک‌ها</h1><p class="hs">کارهای زمان‌بندی‌شدهٔ خودکار</p></div>
    </div>
    <div class="hdr"><button type="button" class="ib" id="tasks-refresh" aria-label="تازه‌سازی"><svg class="ic" width="20" height="20"><use href="#i-refresh"/></svg></button></div>
  </header>
  <div class="body">
    <div class="wrap">
      <div class="sum">
        <div><b id="tk-on">۰</b><span>فعال</span></div>
        <div><b id="tk-today">۰</b><span>اجرای امروز</span></div>
        <div><b class="r" id="tk-err">۰</b><span>خطا</span></div>
      </div>
      <h2 class="sect">زمان‌بندی‌ها</h2>
      <div class="stack" id="tasks-list"></div>
    </div>
  </div>
  <button type="button" class="fab" id="tasks-add" aria-label="تسک جدید"><svg class="ic" width="24" height="24"><use href="#i-plus"/></svg><span>تسک جدید</span></button>
</section>

<!-- ۷ · ورک‌اسپیس -->
<section class="screen" id="screen-workspace" aria-label="ورک‌اسپیس" role="tabpanel">
  <header class="hd">
    <div class="hdl">
      <div class="hic"><svg class="ic" width="20" height="20"><use href="#i-folder"/></svg></div>
      <div class="hdt"><h1 class="ht">ورک‌اسپیس</h1><p class="hs">فایل‌های داخل اپ · دستیار هم به آن دسترسی دارد</p></div>
    </div>
    <div class="hdr"><button type="button" class="ib" id="ws-refresh" aria-label="تازه‌سازی"><svg class="ic" width="20" height="20"><use href="#i-refresh"/></svg></button></div>
  </header>
  <div class="body">
    <div class="wrap">
      <nav class="crumbs" id="ws-crumbs" aria-label="مسیر"></nav>
      <div class="stack tight" id="ws-list"></div>
    </div>
  </div>
  <button type="button" class="fab" id="ws-add" aria-label="فایل یا پوشهٔ جدید"><svg class="ic" width="24" height="24"><use href="#i-plus"/></svg><span>جدید</span></button>
</section>

<!-- ۸ · تنظیمات -->
<section class="screen" id="screen-settings" aria-label="تنظیمات" role="tabpanel">
  <header class="hd">
    <div class="hdl">
      <div class="hic"><svg class="ic" width="20" height="20"><use href="#i-settings"/></svg></div>
      <div class="hdt"><h1 class="ht">تنظیمات</h1><p class="hs">ظاهر، مدل و گفتگو</p></div>
    </div>
  </header>
  <div class="body">
    <div class="wrap">
      <h2 class="sect">ظاهر</h2>
      <div class="card set-card">
        <div class="set-row">
          <span class="ric" style="--c:var(--primary)"><svg class="ic" width="20" height="20"><use href="#i-moon"/></svg></span>
          <div class="rt"><b>تم</b><span>تیره، روشن یا هماهنگ با سیستم</span></div>
        </div>
        <div class="seg theme-seg" id="theme-seg" role="radiogroup" aria-label="انتخاب تم">
          <button type="button" data-theme-pref="system" role="radio" aria-checked="false"><svg class="ic" width="16" height="16"><use href="#i-monitor"/></svg> سیستم</button>
          <button type="button" data-theme-pref="dark" role="radio" aria-checked="false"><svg class="ic" width="16" height="16"><use href="#i-moon"/></svg> تیره</button>
          <button type="button" data-theme-pref="light" role="radio" aria-checked="false"><svg class="ic" width="16" height="16"><use href="#i-sun"/></svg> روشن</button>
        </div>
      </div>

      <h2 class="sect">شخصی‌سازی</h2>
      <div class="card set-card">
        <div class="fin"><label for="set-name"><svg class="ic" width="13" height="13"><use href="#i-user"/></svg>اسم تو (برای خوش‌آمد)</label><div><input id="set-name" dir="auto" maxlength="40" placeholder="مثلاً: کامیاب"></div></div>
        <div class="set-row"><span class="ric" style="--c:var(--pink)"><svg class="ic" width="20" height="20"><use href="#i-skills"/></svg></span><div class="rt"><b>شخصیت دستیار</b><span>لحن و نقش پاسخ‌ها</span></div></div>
        <div class="chips" id="set-persona" role="radiogroup" aria-label="شخصیت دستیار">
          <button type="button" data-v="default" role="radio" aria-checked="true">پیش‌فرض</button>
          <button type="button" data-v="translator" role="radio" aria-checked="false">مترجم</button>
          <button type="button" data-v="coder" role="radio" aria-checked="false">برنامه‌نویس</button>
          <button type="button" data-v="teacher" role="radio" aria-checked="false">معلم</button>
          <button type="button" data-v="writer" role="radio" aria-checked="false">نویسنده</button>
        </div>
        <div class="set-row"><span class="ric" style="--c:var(--warn)"><svg class="ic" width="20" height="20"><use href="#i-sliders"/></svg></span><div class="rt"><b>خلاقیت (temperature)</b><span>کم = دقیق‌تر · زیاد = خلاق‌تر (حالت چت)</span></div><output class="range-v" id="set-temp-v" for="set-temp">۰٫۷</output></div>
        <input type="range" class="range" id="set-temp" min="0" max="2" step="0.1" value="0.7" aria-label="temperature">
        <button type="button" class="row row-btn inset" id="set-sysprompt">
          <span class="ric" style="--c:var(--info)"><svg class="ic" width="20" height="20"><use href="#i-edit"/></svg></span>
          <span class="rt"><b>دستور سفارشی سیستم</b><span id="set-sysprompt-s">تعریف نشده — از شخصیت انتخاب‌شده استفاده می‌شود</span></span>
          <svg class="ic chev" width="18" height="18"><use href="#i-chev-left"/></svg>
        </button>
      </div>

      <h2 class="sect">رفتار گفتگو</h2>
      <div class="card set-card">
        <div class="set-row"><span class="ric" style="--c:var(--primary)"><svg class="ic" width="20" height="20"><use href="#i-bolt"/></svg></span><div class="rt"><b>حالت پاسخ</b><span>ایجنت ابزار می‌زند؛ چت ساده سریع‌تر است</span></div></div>
        <div class="seg" id="set-mode" role="radiogroup" aria-label="حالت پاسخ">
          <button type="button" data-v="agent" role="radio" aria-checked="true">ایجنت</button>
          <button type="button" data-v="chat" role="radio" aria-checked="false">چت ساده</button>
        </div>
        <div class="list flat">
          <div class="row"><span class="ric" style="--c:var(--mint)"><svg class="ic" width="20" height="20"><use href="#i-wave"/></svg></span><div class="rt"><b id="set-stream-l">پاسخ زنده (استریم)</b><span>نمایش کلمه‌به‌کلمهٔ پاسخ</span></div><button type="button" class="tg" id="set-stream" role="switch" aria-checked="true" aria-labelledby="set-stream-l"><i></i></button></div>
          <div class="row"><span class="ric" style="--c:var(--info)"><svg class="ic" width="20" height="20"><use href="#i-arrow-up"/></svg></span><div class="rt"><b id="set-enter-l">ارسال با Enter</b><span>Shift+Enter برای خط جدید (صفحه‌کلید سخت‌افزاری)</span></div><button type="button" class="tg" id="set-enter" role="switch" aria-checked="true" aria-labelledby="set-enter-l"><i></i></button></div>
          <div class="row"><span class="ric" style="--c:var(--warn)"><svg class="ic" width="20" height="20"><use href="#i-wand"/></svg></span><div class="rt"><b id="set-title-l">عنوان خودکار</b><span>نام‌گذاری گفتگو بعد از اولین پاسخ</span></div><button type="button" class="tg" id="set-autotitle" role="switch" aria-checked="true" aria-labelledby="set-title-l"><i></i></button></div>
          <div class="row"><span class="ric" style="--c:var(--pink)"><svg class="ic" width="20" height="20"><use href="#i-hand"/></svg></span><div class="rt"><b id="set-hap-l">لرزش لمسی</b><span>بازخورد کوتاه هنگام لمس دکمه‌ها</span></div><button type="button" class="tg" id="set-haptics" role="switch" aria-checked="true" aria-labelledby="set-hap-l"><i></i></button></div>
        </div>
      </div>

      <h2 class="sect">مدل</h2>
      <button type="button" class="card set-link" id="set-provider">
        <span class="ric" style="--c:var(--mint)"><svg class="ic" width="20" height="20"><use href="#i-bolt"/></svg></span>
        <span class="rt"><b id="set-prov-name">provider فعال</b><span id="set-prov-model" dir="auto">—</span></span>
        <svg class="ic chev" width="18" height="18"><use href="#i-chev-left"/></svg>
      </button>

      <h2 class="sect">گفتگو</h2>
      <div class="list">
        <button type="button" class="row row-btn" id="set-history">
          <span class="ric" style="--c:var(--info)"><svg class="ic" width="20" height="20"><use href="#i-list"/></svg></span>
          <span class="rt"><b>همهٔ گفتگوها</b><span>جستجو، تغییر نام، سنجاق و حذف</span></span>
          <svg class="ic chev" width="18" height="18"><use href="#i-chev-left"/></svg>
        </button>
        <button type="button" class="row row-btn" id="set-export">
          <span class="ric" style="--c:var(--mint)"><svg class="ic" width="20" height="20"><use href="#i-download"/></svg></span>
          <span class="rt"><b>خروجی گفتگوی فعلی</b><span>Markdown — ذخیره در ورک‌اسپیس یا اشتراک</span></span>
          <svg class="ic chev" width="18" height="18"><use href="#i-chev-left"/></svg>
        </button>
        <button type="button" class="row row-btn danger" id="set-clear">
          <span class="ric" style="--c:var(--danger)"><svg class="ic" width="20" height="20"><use href="#i-trash"/></svg></span>
          <span class="rt"><b>پاک کردن گفتگوی فعلی</b><span>پیام‌های همین گفتگو حذف می‌شود</span></span>
          <svg class="ic chev" width="18" height="18"><use href="#i-chev-left"/></svg>
        </button>
        <button type="button" class="row row-btn danger" id="set-delete-all">
          <span class="ric" style="--c:var(--danger)"><svg class="ic" width="20" height="20"><use href="#i-alert"/></svg></span>
          <span class="rt"><b>حذف همهٔ گفتگوها</b><span>همهٔ گفتگوها و تاریخچهٔ سرور، برگشت‌ناپذیر</span></span>
          <svg class="ic chev" width="18" height="18"><use href="#i-chev-left"/></svg>
        </button>
      </div>

      <h2 class="sect">حریم خصوصی</h2>
      <div class="hint neutral"><svg class="ic" width="16" height="16"><use href="#i-shield"/></svg><span>ارسال پیامک، ارسال موقعیت و حذف فایل بدون تأیید صریح تو انجام نمی‌شود. فایل‌ها فقط داخل ورک‌اسپیس اپ نوشته می‌شوند.</span></div>

      <h2 class="sect">درباره</h2>
      <div class="list">
        <button type="button" class="row row-btn" id="set-onboarding">
          <span class="ric" style="--c:var(--warn)"><svg class="ic" width="20" height="20"><use href="#i-wand"/></svg></span>
          <span class="rt"><b>نمایش دوبارهٔ راهنما</b><span>معرفی قابلیت‌ها</span></span>
          <svg class="ic chev" width="18" height="18"><use href="#i-chev-left"/></svg>
        </button>
        <div class="row">
          <span class="ric" style="--c:var(--text-2)"><svg class="ic" width="20" height="20"><use href="#i-info"/></svg></span>
          <span class="rt"><b>دستیار کیکسی · نسخهٔ ۳٫۰</b><span id="set-about-s">رایگان، شخصی، فونت وزیرمتن (OFL)</span></span>
        </div>
      </div>
    </div>
  </div>
</section>

</main>

<!-- Onboarding (first run) -->
<div class="onb" id="onboarding" tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="onb-title" hidden>
  <div class="aurora onb-aurora" aria-hidden="true"><i></i><i></i><i></i>
        <div class="waves"><svg class="w1" viewBox="0 0 2880 160" preserveAspectRatio="none"><path d="M0 84 Q 360 34 720 84 T 1440 84 T 2160 84 T 2880 84 V160 H0Z"/></svg><svg class="w2" viewBox="0 0 2880 160" preserveAspectRatio="none"><path d="M0 104 Q 360 64 720 104 T 1440 104 T 2160 104 T 2880 104 V160 H0Z"/></svg></div>
      </div>
  <div class="onb-card">
    <div class="onb-view">
    <div class="onb-track" id="onb-track">
      <div class="onb-slide">
        <div class="onb-art"><span class="onb-orb"><svg class="ic" width="46" height="46"><use href="#i-logo"/></svg></span></div>
        <h2 id="onb-title">به کیکسی خوش آمدی</h2>
        <p>دستیار شخصی تو، روی گوشی خودت. فارسی حرف بزن؛ کیکسی می‌فهمد، جستجو می‌کند و کار را جلو می‌برد.</p>
      </div>
      <div class="onb-slide">
        <div class="onb-art feats">
          <span style="--c:var(--info)"><svg class="ic" width="22" height="22"><use href="#i-globe"/></svg></span>
          <span style="--c:var(--mint)"><svg class="ic" width="22" height="22"><use href="#i-folder"/></svg></span>
          <span style="--c:var(--pink)"><svg class="ic" width="22" height="22"><use href="#i-photo"/></svg></span>
          <span style="--c:var(--warn)"><svg class="ic" width="22" height="22"><use href="#i-tasks"/></svg></span>
        </div>
        <h2>ایجنت چندمرحله‌ای</h2>
        <p>خودش تصمیم می‌گیرد کدام ابزار را بزند: وب، ورک‌اسپیس، تسک‌ها و ساخت تصویر. هر مرحله را در یک خط زمانی می‌بینی.</p>
      </div>
      <div class="onb-slide">
        <div class="onb-art"><span class="onb-orb alt"><svg class="ic" width="42" height="42"><use href="#i-shield"/></svg></span></div>
        <h2>کنترل دست توست</h2>
        <p>پیامک، موقعیت و حذف فایل فقط با تأیید صریح تو. اسمت و تم را هم انتخاب کن:</p>
        <div class="fin onb-name"><label for="onb-name-in" class="sr-only">اسم تو</label><div><input id="onb-name-in" dir="auto" maxlength="40" placeholder="اسمت چیه؟ (اختیاری)" autocomplete="given-name"></div></div>
        <div class="seg theme-seg onb-theme" role="radiogroup" aria-label="انتخاب تم">
          <button type="button" data-theme-pref="system" role="radio" aria-checked="false">سیستم</button>
          <button type="button" data-theme-pref="dark" role="radio" aria-checked="false">تیره</button>
          <button type="button" data-theme-pref="light" role="radio" aria-checked="false">روشن</button>
        </div>
      </div>
    </div>
    </div>
    <div class="onb-dots" id="onb-dots" aria-hidden="true"><i class="on"></i><i></i><i></i></div>
    <div class="onb-actions">
      <button type="button" class="gbtn" id="onb-skip">رد کردن</button>
      <button type="button" class="pbtn" id="onb-next">بعدی</button>
    </div>
  </div>
</div>

<!-- Sheet / dialog host (confirm, viewer, editor, forms) -->
<div class="modal" id="modal" hidden><div class="mcard" id="modal-card" role="dialog" aria-modal="true"></div></div>
<div id="toast" role="status" aria-live="polite"></div>
</div>
<script src="net.js"></script>
<script src="app.js"></script>
<script src="agent.js"></script>
<script src="convo.js"></script>
<script src="fx.js"></script>
</body>
</html>
`````

## فایل 12: `kaixi-tauri/dist/style.css` (جایگزینی کامل)

`````css
/* ==========================================================================
   Kaixi v3 — design system + components
   Mobile-first (Android APK), RTL, Vazirmatn bundled locally (OFL).
   Sections: 1 fonts · 2 tokens · 3 themes · 4 base · 5 layout/nav · 6 header
             7 controls · 8 chat · 9 lists/cards · 10 screens · 11 sheet/modal
             12 toast · 13 onboarding · 14 skeleton · 15 desktop · 16 motion
             17 v3 interactions (ripple, streaming, conversations, settings, aurora)
   ========================================================================== */

/* ---------- 1. Fonts (local, offline) ---------- */
@font-face{font-family:Vazirmatn;src:url(fonts/Vazirmatn-Regular.woff2) format("woff2");font-weight:400;font-display:swap}
@font-face{font-family:Vazirmatn;src:url(fonts/Vazirmatn-Medium.woff2) format("woff2");font-weight:500;font-display:swap}
@font-face{font-family:Vazirmatn;src:url(fonts/Vazirmatn-SemiBold.woff2) format("woff2");font-weight:600;font-display:swap}
@font-face{font-family:Vazirmatn;src:url(fonts/Vazirmatn-Bold.woff2) format("woff2");font-weight:700;font-display:swap}
@font-face{font-family:Vazirmatn;src:url(fonts/Vazirmatn-ExtraBold.woff2) format("woff2");font-weight:800;font-display:swap}

/* ---------- 2. Tokens (theme-independent scales) ---------- */
:root{
  --font:Vazirmatn,system-ui,-apple-system,"Segoe UI",Tahoma,sans-serif;
  --mono:ui-monospace,"SF Mono","JetBrains Mono",Menlo,Consolas,monospace;
  /* type scale (1.125 minor-third-ish) */
  --fs-2xs:11px;--fs-xs:12px;--fs-sm:13px;--fs-md:14.5px;--fs-base:15px;--fs-lg:16.5px;--fs-xl:19px;--fs-2xl:23px;--fs-3xl:29px;
  --fw-r:400;--fw-m:500;--fw-sb:600;--fw-b:700;--fw-xb:800;
  --lh-tight:1.35;--lh:1.8;
  /* spacing (4pt grid) */
  --sp-1:4px;--sp-2:8px;--sp-3:12px;--sp-4:16px;--sp-5:20px;--sp-6:24px;--sp-7:28px;--sp-8:32px;--sp-10:40px;
  /* radius */
  --r-xs:8px;--r-sm:12px;--r-md:16px;--r-lg:20px;--r-xl:26px;--r-full:999px;
  /* motion */
  --dur-1:120ms;--dur-2:200ms;--dur-3:320ms;--dur-4:480ms;
  --ease:cubic-bezier(.2,.8,.2,1);--ease-in:cubic-bezier(.4,0,1,1);--spring:cubic-bezier(.34,1.56,.64,1);
  /* layout */
  --hd-h:64px;--nav-h:64px;--sidebar-w:252px;--content-w:760px;
  --safe-t:env(safe-area-inset-top,0px);--safe-b:env(safe-area-inset-bottom,0px);
  --safe-l:env(safe-area-inset-left,0px);--safe-r:env(safe-area-inset-right,0px);
  /* fixed accent hues (shared by both themes) */
  --brand-grad:linear-gradient(135deg,#9B8CFF 0%,#5B8CFF 55%,#34D3B0 100%);
  --bubble-out:linear-gradient(140deg,#6B58F2 0%,#4766E8 100%);
}

/* ---------- 3. Themes ---------- */
:root,[data-theme=dark]{
  --bg:#0A0C11;--bg-2:#0D1016;
  --surface:#13161E;--surface-2:#1A1E28;--surface-3:#232837;--surface-inv:#ECEEF4;
  --line:rgba(255,255,255,.07);--line-2:rgba(255,255,255,.12);--line-3:rgba(255,255,255,.18);
  --text:#ECEEF4;--text-2:#A6ADBD;--text-3:#7C8394;
  --primary:#9384FF;--primary-2:#B4A9FF;--on-primary:#0E0A2A;--primary-soft:rgba(147,132,255,.14);--primary-line:rgba(147,132,255,.36);
  --mint:#3DD9B6;--mint-soft:rgba(61,217,182,.13);
  --info:#62B2FF;--warn:#FFB84D;--pink:#FF7AB8;
  --success:#3DD68C;--success-soft:rgba(61,214,140,.13);
  --danger:#FF6383;--danger-strong:#D92E55;--danger-soft:rgba(255,99,131,.13);--danger-line:rgba(255,99,131,.42);
  --glass:rgba(12,14,20,.72);--glass-line:rgba(255,255,255,.08);
  --scrim:rgba(4,5,9,.62);
  --sh-1:0 1px 2px rgba(0,0,0,.35),0 2px 8px rgba(0,0,0,.18);
  --sh-2:0 6px 20px rgba(0,0,0,.32);
  --sh-3:0 20px 50px rgba(0,0,0,.5);
  --sh-primary:0 10px 26px rgba(107,88,242,.38);
  --glow:radial-gradient(600px 300px at 85% -10%,rgba(147,132,255,.16),transparent 70%),radial-gradient(500px 260px at 0% 0%,rgba(61,217,182,.08),transparent 70%);
  --code-bg:#0B0D12;
}
[data-theme=light]{
  --bg:#F5F6FA;--bg-2:#EEF0F6;
  --surface:#FFFFFF;--surface-2:#F2F3F8;--surface-3:#E6E8F0;--surface-inv:#14161D;
  --line:rgba(18,22,36,.08);--line-2:rgba(18,22,36,.13);--line-3:rgba(18,22,36,.2);
  --text:#14161D;--text-2:#4B5263;--text-3:#6B7283;
  --primary:#5845E0;--primary-2:#4433C7;--on-primary:#FFFFFF;--primary-soft:rgba(88,69,224,.09);--primary-line:rgba(88,69,224,.32);
  --mint:#0B8F73;--mint-soft:rgba(11,143,115,.1);
  --info:#1F6FC9;--warn:#985800;--pink:#C02C74;
  --success:#0B7A48;--success-soft:rgba(11,122,72,.1);
  --danger:#D91E4A;--danger-strong:#C81A44;--danger-soft:rgba(217,30,74,.08);--danger-line:rgba(217,30,74,.36);
  --glass:rgba(250,251,254,.78);--glass-line:rgba(18,22,36,.07);
  --scrim:rgba(20,22,32,.38);
  --sh-1:0 1px 2px rgba(20,24,40,.06),0 2px 8px rgba(20,24,40,.05);
  --sh-2:0 8px 24px rgba(20,24,40,.09);
  --sh-3:0 24px 60px rgba(20,24,40,.18);
  --sh-primary:0 10px 24px rgba(88,69,224,.28);
  --glow:radial-gradient(600px 300px at 85% -10%,rgba(88,69,224,.08),transparent 70%),radial-gradient(500px 260px at 0% 0%,rgba(11,143,115,.06),transparent 70%);
  --code-bg:#F3F4F9;
}

/* ---------- 4. Base ---------- */
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
html,body{height:100%;overflow:hidden}
body{font-family:var(--font);font-size:var(--fs-base);line-height:var(--lh);background:var(--bg);color:var(--text);-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale;text-rendering:optimizeLegibility;-webkit-tap-highlight-color:transparent;transition:background-color var(--dur-3) var(--ease),color var(--dur-3) var(--ease)}
code,pre,.ltr{font-family:var(--mono)}
button{font:inherit;color:inherit;background:none;border:0;padding:0;cursor:pointer;-webkit-tap-highlight-color:transparent;touch-action:manipulation}
input,textarea{font:inherit;color:inherit}
a{color:var(--primary-2)}
[data-theme=light] a{color:var(--primary)}
[hidden]{display:none!important}
h1,h2,h3,h4{font-weight:var(--fw-b);line-height:var(--lh-tight)}
.ic{fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;flex:none;display:block}
.sr-only{position:absolute!important;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
:focus{outline:none}
:focus-visible{outline:2px solid var(--primary);outline-offset:2px;border-radius:var(--r-sm)}
::selection{background:var(--primary-soft)}
.muted{color:var(--text-2)}.sm{font-size:var(--fs-xs)}
.dot{width:8px;height:8px;border-radius:50%;display:inline-block;flex:none}
.dot.g{background:var(--success);box-shadow:0 0 0 3px var(--success-soft)}
.dot.r{background:var(--danger);box-shadow:0 0 0 3px var(--danger-soft)}
.dot.busy{background:var(--warn);box-shadow:0 0 0 3px color-mix(in srgb,var(--warn) 20%,transparent);animation:pulse-dot 1.2s var(--ease) infinite}

/* ---------- 5. Layout + navigation ---------- */
.app{position:relative;height:100vh;height:100dvh;display:grid;grid-template-rows:1fr auto;grid-template-areas:"main" "nav";background:var(--bg);background-image:var(--glow);overflow:hidden}
.main{grid-area:main;position:relative;min-height:0;min-width:0;overflow:hidden}
.screen{position:absolute;inset:0;display:none;flex-direction:column;min-height:0}
.screen.on{display:flex;animation:screen-in var(--dur-3) var(--ease)}
.body{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:calc(var(--hd-h) + var(--safe-t) + var(--sp-2)) calc(var(--sp-4) + var(--safe-r)) calc(var(--sp-10) + 72px) calc(var(--sp-4) + var(--safe-l));scrollbar-width:thin;scrollbar-color:var(--surface-3) transparent;scroll-behavior:smooth}
.body::-webkit-scrollbar{width:6px}.body::-webkit-scrollbar-thumb{background:var(--surface-3);border-radius:3px}
.wrap{max-width:var(--content-w);margin:0 auto;display:flex;flex-direction:column;gap:var(--sp-3)}
.stack{display:flex;flex-direction:column;gap:var(--sp-3)}.stack.tight{gap:var(--sp-2)}

.nav{grid-area:nav;position:relative;z-index:20;background:var(--glass);-webkit-backdrop-filter:saturate(1.6) blur(18px);backdrop-filter:saturate(1.6) blur(18px);border-top:1px solid var(--glass-line);padding:6px calc(6px + var(--safe-r)) calc(6px + var(--safe-b)) calc(6px + var(--safe-l))}
.brand,.nav-foot{display:none}
.nav-items{display:flex;justify-content:space-around;gap:2px}
.ni{flex:1;min-width:0;max-width:96px;height:var(--nav-h);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;color:var(--text-3);font-size:var(--fs-2xs);font-weight:var(--fw-m);border-radius:var(--r-md);transition:color var(--dur-2) var(--ease)}
.ni-sec{display:none}
.nip{width:56px;height:32px;border-radius:var(--r-full);display:grid;place-items:center;transition:background-color var(--dur-2) var(--ease),transform var(--dur-2) var(--spring)}
.nl{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
.ni.on,.ni-more.on{color:var(--text)}
.ni.on .nip,.ni-more.on .nip{background:var(--primary-soft);color:var(--primary-2)}
[data-theme=light] .ni.on .nip,[data-theme=light] .ni-more.on .nip{color:var(--primary)}
.ni:active .nip{transform:scale(.9)}

/* ---------- 6. Header (glass) ---------- */
.hd{position:absolute;top:0;inset-inline:0;z-index:10;height:calc(var(--hd-h) + var(--safe-t));padding:var(--safe-t) calc(var(--sp-4) + var(--safe-r)) 0 calc(var(--sp-4) + var(--safe-l));display:flex;justify-content:space-between;align-items:center;gap:var(--sp-3);background:var(--glass);-webkit-backdrop-filter:saturate(1.6) blur(18px);backdrop-filter:saturate(1.6) blur(18px);border-bottom:1px solid var(--glass-line)}
.hdl{display:flex;align-items:center;gap:var(--sp-3);min-width:0}
.hdt{min-width:0}
.ht{font-size:var(--fs-lg);font-weight:var(--fw-xb);line-height:1.3;letter-spacing:-.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.hs{font-size:var(--fs-xs);color:var(--text-2);display:flex;align-items:center;gap:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1.5}
.hdr{display:flex;gap:var(--sp-2);flex:none}
.hic{width:40px;height:40px;border-radius:var(--r-sm);display:grid;place-items:center;flex:none;color:var(--primary-2);background:var(--primary-soft);border:1px solid var(--primary-line)}
[data-theme=light] .hic{color:var(--primary)}
.av{width:42px;height:42px;border-radius:14px;background:var(--brand-grad);color:#fff;display:grid;place-items:center;position:relative;flex:none;box-shadow:var(--sh-primary)}
.av em{position:absolute;bottom:-2px;left:-2px;width:13px;height:13px;border-radius:50%;background:var(--success);border:2.5px solid var(--bg)}
.ib{width:40px;height:40px;border-radius:var(--r-sm);display:grid;place-items:center;color:var(--text-2);background:var(--surface);border:1px solid var(--line);flex:none;transition:transform var(--dur-1) var(--ease),background-color var(--dur-2),color var(--dur-2)}
.ib:hover{color:var(--text);background:var(--surface-2)}
.ib:active{transform:scale(.92)}

/* ---------- 7. Controls ---------- */
.tg{width:48px;height:28px;border-radius:var(--r-full);background:var(--surface-3);position:relative;flex:none;transition:background-color var(--dur-2) var(--ease);box-shadow:inset 0 0 0 1px var(--line-2)}
.tg i{position:absolute;top:3px;right:3px;width:22px;height:22px;border-radius:50%;background:#fff;box-shadow:0 2px 6px rgba(0,0,0,.3);transition:right var(--dur-2) var(--spring),width var(--dur-1)}
.tg:active i{width:26px}
.tg.on{background:var(--primary);box-shadow:none}
.tg.on i{right:23px}.tg.on:active i{right:19px}
.tg.sm{width:40px;height:24px}.tg.sm i{width:18px;height:18px}.tg.sm.on i{right:19px}
.tg:disabled{opacity:.5}

.pbtn{flex:1;height:50px;padding:0 var(--sp-5);border-radius:var(--r-md);background:var(--primary);color:var(--on-primary);font-weight:var(--fw-b);font-size:var(--fs-base);display:inline-flex;align-items:center;justify-content:center;gap:var(--sp-2);box-shadow:var(--sh-primary);transition:transform var(--dur-1) var(--ease),filter var(--dur-2)}
.pbtn:hover{filter:brightness(1.06)}
.pbtn:active{transform:scale(.97)}
.pbtn.sm{height:44px;font-size:var(--fs-md);border-radius:var(--r-sm);flex:none;width:100%}
.pbtn.danger{background:var(--danger-strong);color:#fff;box-shadow:0 10px 24px color-mix(in srgb,var(--danger) 30%,transparent)}
.gbtn{min-width:104px;height:50px;padding:0 var(--sp-4);border-radius:var(--r-md);border:1px solid var(--line-2);background:var(--surface);display:inline-flex;align-items:center;justify-content:center;gap:6px;color:var(--text);font-size:var(--fs-md);font-weight:var(--fw-m);flex:none;transition:transform var(--dur-1) var(--ease),background-color var(--dur-2)}
.gbtn:hover{background:var(--surface-2)}
.gbtn:active{transform:scale(.97)}
.btns{display:flex;gap:var(--sp-2);flex-wrap:wrap}
.btns .gbtn{flex:1 0 auto}
.link{color:var(--text-2);font-size:var(--fs-sm);display:inline-flex;align-items:center;gap:4px;padding:6px 4px}
.link.del{color:var(--danger)}

.seg{display:flex;background:var(--surface);border:1px solid var(--line);border-radius:var(--r-md);padding:4px;gap:4px;flex:none}
.seg button{flex:1;display:flex;align-items:center;justify-content:center;gap:6px;font-size:var(--fs-sm);padding:8px 6px;border-radius:var(--r-sm);color:var(--text-2);transition:background-color var(--dur-2) var(--ease),color var(--dur-2);white-space:nowrap}
.seg button.on{background:var(--surface-3);color:var(--text);font-weight:var(--fw-sb);box-shadow:var(--sh-1)}
[data-theme=light] .seg button.on{background:var(--surface);box-shadow:0 1px 2px rgba(20,24,40,.08),0 0 0 1px var(--line)}
[data-theme=light] .seg{background:var(--surface-2)}

.searchbar{display:flex;align-items:center;gap:var(--sp-2);height:46px;padding:0 var(--sp-4);background:var(--surface);border:1px solid var(--line-2);border-radius:var(--r-md);color:var(--text-3);animation:pop-in var(--dur-2) var(--ease)}
.searchbar:focus-within{border-color:var(--primary-line);box-shadow:0 0 0 4px var(--primary-soft)}
.searchbar input{flex:1;background:none;border:0;outline:none;min-width:0;color:var(--text);font-size:var(--fs-md)}

.fab{position:absolute;left:calc(var(--sp-5) + var(--safe-l));bottom:var(--sp-5);z-index:8;height:56px;min-width:56px;padding:0 var(--sp-5) 0 var(--sp-4);border-radius:18px;background:var(--brand-grad);color:#fff;display:inline-flex;align-items:center;justify-content:center;gap:var(--sp-2);font-weight:var(--fw-b);font-size:var(--fs-md);box-shadow:var(--sh-primary),inset 0 1px 0 rgba(255,255,255,.25);transition:transform var(--dur-2) var(--spring),filter var(--dur-2)}
.fab:hover{filter:brightness(1.06)}
.fab:active{transform:scale(.93)}
.fab .ic{stroke-width:2.4}

/* ---------- 8. Chat ---------- */
.chat-body{display:flex;flex-direction:column;gap:var(--sp-3);padding-bottom:var(--sp-6)}
.chat-body>*{width:100%;max-width:var(--content-w);margin-inline:auto}
.day{text-align:center;margin:var(--sp-2) auto 0;flex:none}
.day span{font-size:var(--fs-2xs);color:var(--text-2);background:var(--surface);border:1px solid var(--line);padding:3px 12px;border-radius:var(--r-full)}

/* empty state */
.empty{margin:auto;display:flex;flex-direction:column;align-items:center;text-align:center;padding:var(--sp-6) var(--sp-2);gap:var(--sp-2);animation:fade-up var(--dur-4) var(--ease)}
.empty-orb{width:84px;height:84px;border-radius:28px;display:grid;place-items:center;color:#fff;background:var(--brand-grad);box-shadow:var(--sh-primary),inset 0 1px 0 rgba(255,255,255,.3);margin-bottom:var(--sp-3);animation:float 6s ease-in-out infinite}
.empty-t{font-size:var(--fs-2xl);font-weight:var(--fw-xb)}
.empty-s{font-size:var(--fs-md);color:var(--text-2);max-width:380px;line-height:1.9}
.sugg{display:grid;grid-template-columns:1fr 1fr;gap:var(--sp-2);width:100%;max-width:520px;margin-top:var(--sp-5)}
.sg{display:flex;align-items:center;gap:var(--sp-3);padding:var(--sp-3);text-align:start;background:var(--surface);border:1px solid var(--line);border-radius:var(--r-md);box-shadow:var(--sh-1);transition:transform var(--dur-1) var(--ease),border-color var(--dur-2),background-color var(--dur-2);min-width:0}
.sg:hover{border-color:var(--primary-line);background:var(--surface-2)}
.sg:active{transform:scale(.97)}
.sg-ic{width:36px;height:36px;border-radius:11px;display:grid;place-items:center;flex:none;color:var(--c);background:color-mix(in srgb,var(--c) 14%,transparent)}
.sg-t{display:flex;flex-direction:column;min-width:0;line-height:1.5}
.sg-t b{font-size:var(--fs-sm);font-weight:var(--fw-sb);line-height:1.5}
.sg-t small{font-size:var(--fs-2xs);color:var(--text-2)}

/* messages */
.msg{display:flex;flex-direction:column;gap:6px;animation:msg-in var(--dur-3) var(--ease)}
.msg.out{align-items:flex-end}
.msg.in{align-items:flex-start}
.bub{max-width:min(86%,620px);padding:10px 15px;border-radius:20px;font-size:var(--fs-base);line-height:1.85;word-break:break-word;overflow-wrap:anywhere}
.out .bub{background:var(--bubble-out);color:#fff;border-end-end-radius:6px;white-space:pre-wrap;box-shadow:0 6px 18px rgba(71,102,232,.22)}
.in .bub{background:var(--surface);border:1px solid var(--line);border-end-start-radius:6px;box-shadow:var(--sh-1)}
.in .bub.plain{white-space:pre-wrap}
.in .bub.err{border-color:var(--danger-line);background:var(--danger-soft);color:var(--danger);display:flex;gap:8px;align-items:flex-start}
.in .bub.stopped{color:var(--text-2);font-size:var(--fs-sm);background:var(--surface-2)}
.bub.img-bub{padding:6px;background:var(--surface)}
.meta{display:flex;align-items:center;gap:6px;padding:0 6px;font-size:var(--fs-2xs);color:var(--text-3);min-height:20px}
.meta .tick{color:var(--primary-2);display:inline-flex}
.mact{width:28px;height:28px;border-radius:9px;display:grid;place-items:center;color:var(--text-3);opacity:.85;transition:background-color var(--dur-2),color var(--dur-2)}
.mact:hover{background:var(--surface-2);color:var(--text)}
.mact.done{color:var(--success)}

/* markdown inside assistant bubbles */
.md>*+*{margin-top:.55em}
.md p{margin:0}
.md strong{font-weight:var(--fw-b)}
.md h4{font-size:var(--fs-lg);font-weight:var(--fw-b);margin-top:.8em}
.md ul,.md ol{padding-inline-start:1.3em}
.md li+li{margin-top:.2em}
.md li::marker{color:var(--primary-2)}
.md blockquote{border-inline-start:3px solid var(--primary-line);padding-inline-start:var(--sp-3);color:var(--text-2)}
.md hr{border:0;border-top:1px solid var(--line-2);margin:.8em 0}
.md :not(pre)>code{font-size:.86em;background:var(--surface-3);border:1px solid var(--line);padding:1px 6px;border-radius:6px;direction:ltr;unicode-bidi:isolate}
.md a{text-decoration:underline;text-underline-offset:3px;word-break:break-all}
.tbl{overflow-x:auto;border:1px solid var(--line-2);border-radius:var(--r-sm)}
.tbl table{border-collapse:collapse;width:100%;font-size:var(--fs-sm)}
.tbl th,.tbl td{padding:6px 10px;border-bottom:1px solid var(--line);text-align:start;white-space:nowrap}
.tbl th{background:var(--surface-2);font-weight:var(--fw-sb)}
.codeblk{border:1px solid var(--line-2);border-radius:var(--r-sm);overflow:hidden;background:var(--code-bg);direction:ltr}
.codeblk-hd{display:flex;justify-content:space-between;align-items:center;padding:4px 6px 4px 12px;background:var(--surface-2);border-bottom:1px solid var(--line);font-family:var(--mono);font-size:var(--fs-2xs);color:var(--text-2)}
.copybtn{display:inline-flex;align-items:center;gap:5px;font-family:var(--font);font-size:var(--fs-2xs);color:var(--text-2);padding:4px 8px;border-radius:8px;transition:background-color var(--dur-2),color var(--dur-2)}
.copybtn:hover{background:var(--surface-3);color:var(--text)}
.copybtn.done{color:var(--success)}
.codeblk pre{margin:0;padding:12px;overflow-x:auto;font-size:12.5px;line-height:1.65;text-align:left;white-space:pre}
.caret::after{content:"";display:inline-block;width:2px;height:1em;background:var(--primary-2);margin-inline-start:2px;vertical-align:-2px;animation:blink 1s steps(2) infinite}

/* typing / status */
.typing{display:inline-flex;gap:5px;padding:6px 2px;align-items:center}
.typing i{width:7px;height:7px;border-radius:50%;background:var(--text-3);animation:typing 1.2s var(--ease) infinite}
.typing i:nth-child(2){animation-delay:.15s}.typing i:nth-child(3){animation-delay:.3s}
.status{display:inline-flex;align-items:center;gap:10px;font-size:var(--fs-sm);color:var(--text-2)}
.spin{width:16px;height:16px;border-radius:50%;border:2px solid var(--line-3);border-top-color:var(--primary);animation:spin .8s linear infinite;flex:none}

/* agent steps timeline */
.steps{width:min(86%,620px);background:var(--surface);border:1px solid var(--line);border-radius:var(--r-md);overflow:hidden;box-shadow:var(--sh-1)}
.steps summary{list-style:none;display:flex;align-items:center;gap:var(--sp-2);padding:9px 12px;cursor:pointer;font-size:var(--fs-sm);color:var(--text-2);user-select:none}
.steps summary::-webkit-details-marker{display:none}
.steps summary .chev{margin-inline-start:auto;transition:transform var(--dur-2) var(--ease)}
.steps[open] summary .chev{transform:rotate(180deg)}
.steps summary b{color:var(--text);font-weight:var(--fw-sb)}
.steps-ic{width:24px;height:24px;border-radius:8px;display:grid;place-items:center;background:var(--primary-soft);color:var(--primary-2);flex:none}
[data-theme=light] .steps-ic{color:var(--primary)}
.steps.done .steps-ic{background:var(--success-soft);color:var(--success)}
.steps.has-bad .steps-ic{background:var(--danger-soft);color:var(--danger)}
.tl{list-style:none;padding:2px 12px 10px;border-top:1px solid var(--line)}
.st{position:relative;display:flex;gap:var(--sp-3);padding:8px 0 4px;animation:fade-up var(--dur-3) var(--ease)}
.st:not(:last-child)::before{content:"";position:absolute;top:38px;bottom:-6px;inset-inline-start:15px;width:2px;background:var(--line-2);border-radius:2px}
.st-dot{width:32px;height:32px;border-radius:10px;display:grid;place-items:center;flex:none;color:var(--success);background:var(--success-soft);border:1px solid color-mix(in srgb,var(--success) 30%,transparent)}
.st.bad .st-dot{color:var(--danger);background:var(--danger-soft);border-color:var(--danger-line)}
.st.run .st-dot{color:var(--primary-2);background:var(--primary-soft);border-color:var(--primary-line)}
.st-b{flex:1;min-width:0}
.st-h{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:var(--fs-sm);line-height:1.6}
.st-h b{font-weight:var(--fw-sb)}
.st-h code{font-size:10.5px;color:var(--text-2);background:var(--surface-2);border:1px solid var(--line);padding:0 6px;border-radius:6px;direction:ltr}
.st-n{margin-inline-start:auto;font-size:var(--fs-2xs);color:var(--text-3)}
.st-s{font-size:var(--fs-xs);color:var(--text-2);line-height:1.7;white-space:pre-wrap;word-break:break-word;overflow-wrap:anywhere;max-height:7.2em;overflow:hidden;position:relative}
.st-s.full{max-height:none}

/* image generation */
.imgcard{display:flex;flex-direction:column;gap:6px;max-width:min(86%,400px)}
.imgcard img{width:100%;border-radius:16px;display:block;border:1px solid var(--line);cursor:zoom-in;background:var(--surface-2)}
.imgcard .img-acts{display:flex;gap:6px}
.imgsk{width:min(72vw,320px);aspect-ratio:1;border-radius:18px;display:grid;place-items:center;color:var(--text-3);font-size:var(--fs-xs)}
.imgsk>div{display:flex;flex-direction:column;align-items:center;gap:8px}

/* composer dock */
.dock{flex:none;position:relative;z-index:6;padding:var(--sp-2) calc(var(--sp-3) + var(--safe-r)) var(--sp-3) calc(var(--sp-3) + var(--safe-l));background:linear-gradient(to top,var(--bg) 60%,transparent)}
.dock>*{max-width:var(--content-w);margin-inline:auto}
.composer{display:flex;align-items:flex-end;gap:6px;padding:6px;background:var(--surface);border:1px solid var(--line-2);border-radius:26px;box-shadow:var(--sh-2);transition:border-color var(--dur-2),box-shadow var(--dur-2)}
.composer:focus-within{border-color:var(--primary-line);box-shadow:var(--sh-2),0 0 0 4px var(--primary-soft)}
.composer-tools{display:flex;gap:2px;flex:none}
.cb{width:40px;height:40px;border-radius:50%;display:grid;place-items:center;color:var(--text-2);transition:background-color var(--dur-2),color var(--dur-2),transform var(--dur-1) var(--ease)}
.cb:hover{background:var(--surface-2);color:var(--text)}
.cb:active{transform:scale(.9)}
.cb.on{background:var(--primary-soft);color:var(--primary-2)}
[data-theme=light] .cb.on{color:var(--primary)}
.cb.pressing{animation:press-ring .65s linear forwards}
.field{flex:1;min-width:0;min-height:40px;max-height:160px;resize:none;border:0;outline:none;background:none;color:var(--text);font-size:var(--fs-base);line-height:1.6;padding:8px 6px;overflow-y:auto;scrollbar-width:thin}
.field::placeholder{color:var(--text-3)}
.sendb{width:40px;height:40px;border-radius:50%;background:var(--primary);color:var(--on-primary);display:grid;place-items:center;flex:none;box-shadow:var(--sh-primary);transition:transform var(--dur-2) var(--spring),opacity var(--dur-2),background-color var(--dur-2)}
.sendb .ic{stroke-width:2.4}
.sendb .i-stop{display:none}
.sendb:disabled{opacity:.4;box-shadow:none}
.sendb:not(:disabled):active{transform:scale(.88)}
.sendb.stop{background:var(--surface-inv);color:var(--bg);box-shadow:none}
.sendb.stop .i-send{display:none}.sendb.stop .i-stop{display:block}
.mode-pill{display:flex;align-items:center;justify-content:center;gap:6px;width:max-content;margin:6px auto 0;font-size:var(--fs-2xs);color:var(--primary-2);background:var(--primary-soft);border:1px solid var(--primary-line);padding:2px 10px;border-radius:var(--r-full)}
[data-theme=light] .mode-pill{color:var(--primary)}

/* attachments */
.attchips{display:flex;gap:var(--sp-2);overflow-x:auto;padding:2px 2px var(--sp-2);scrollbar-width:none}
.attchips::-webkit-scrollbar{display:none}
.achip{display:inline-flex;align-items:center;gap:var(--sp-2);flex:none;max-width:230px;padding:5px 6px 5px 10px;background:var(--surface);border:1px solid var(--line-2);border-radius:var(--r-sm);cursor:pointer;box-shadow:var(--sh-1);animation:pop-in var(--dur-2) var(--spring);transition:border-color var(--dur-2)}
.achip:hover{border-color:var(--primary-line)}
.achip .thumb{width:34px;height:34px;border-radius:9px;flex:none;display:grid;place-items:center;overflow:hidden;color:var(--primary-2);background:var(--primary-soft);font-family:var(--mono);font-size:9px;font-weight:700;text-transform:uppercase}
[data-theme=light] .achip .thumb{color:var(--primary)}
.achip .thumb img{width:100%;height:100%;object-fit:cover}
.achip .ainfo{display:flex;flex-direction:column;min-width:0;line-height:1.4}
.achip .an{font-size:var(--fs-xs);font-weight:var(--fw-m);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;direction:ltr;text-align:right}
.achip small{color:var(--text-3);font-size:10.5px}
.achip .ax{width:26px;height:26px;border-radius:8px;display:grid;place-items:center;color:var(--text-3);flex:none}
.achip .ax:hover{background:var(--danger-soft);color:var(--danger)}
.attchips.inmsg{padding:0;flex-wrap:wrap;overflow:visible;max-width:min(86%,620px)}
.out .attchips.inmsg{justify-content:flex-end}
.attchips.inmsg .achip{box-shadow:none;background:var(--surface-2)}

.scroll-fab{position:absolute;left:50%;top:-48px;margin-left:-20px;z-index:7;width:40px;height:40px;border-radius:50%;display:grid;place-items:center;color:var(--text);background:var(--surface);border:1px solid var(--line-2);box-shadow:var(--sh-2);animation:pop-in var(--dur-2) var(--spring)}
.scroll-fab .badge{position:absolute;top:-2px;right:-2px;width:10px;height:10px;border-radius:50%;background:var(--primary);border:2px solid var(--surface)}

/* ---------- 9. Lists, rows, cards ---------- */
.sect{font-size:var(--fs-sm);color:var(--text-2);font-weight:var(--fw-sb);padding:var(--sp-3) 4px 0;display:flex;align-items:center;gap:var(--sp-2);flex-wrap:wrap}
.sect.sp{justify-content:space-between}
.sect .muted{font-weight:var(--fw-r)}
.sect-note{font-weight:var(--fw-r);font-size:var(--fs-2xs);color:var(--text-3);display:inline-flex;align-items:center;gap:4px}
.list{background:var(--surface);border:1px solid var(--line);border-radius:var(--r-lg);overflow:hidden;box-shadow:var(--sh-1)}
.row{display:flex;align-items:center;gap:var(--sp-3);padding:14px var(--sp-4);border-bottom:1px solid var(--line);width:100%;text-align:start;transition:background-color var(--dur-2)}
.row:last-child{border-bottom:0}
.row-btn:hover{background:var(--surface-2)}
.row-btn:active{background:var(--surface-3)}
.row .chev{color:var(--text-3)}
.row.danger .rt b{color:var(--danger)}
.ric{width:42px;height:42px;border-radius:13px;display:grid;place-items:center;flex:none;color:var(--c);background:color-mix(in srgb,var(--c) 14%,transparent)}
.rt{flex:1;display:flex;flex-direction:column;min-width:0}
.rt b{font-size:var(--fs-base);font-weight:var(--fw-sb);line-height:1.5}
.rt span{font-size:var(--fs-xs);color:var(--text-2);line-height:1.6}
.off .ric,.off .rt,.off .emo,.off .cht b,.off .card-p,.prow.off .pt{opacity:.5}

.card{background:var(--surface);border:1px solid var(--line);border-radius:var(--r-lg);padding:var(--sp-4);box-shadow:var(--sh-1);transition:border-color var(--dur-2),transform var(--dur-1) var(--ease),box-shadow var(--dur-2);animation:fade-up var(--dur-3) var(--ease) both}
.ch{display:flex;align-items:center;gap:var(--sp-3)}
.emo{width:44px;height:44px;border-radius:14px;display:grid;place-items:center;flex:none;color:var(--c,var(--text-2));background:color-mix(in srgb,var(--c,var(--text-2)) 13%,transparent);border:1px solid color-mix(in srgb,var(--c,var(--text-2)) 22%,transparent)}
.cht{flex:1;display:flex;flex-direction:column;gap:4px;align-items:flex-start;min-width:0}
.cht b{font-size:var(--fs-base);font-weight:var(--fw-sb);max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.chip{font-size:var(--fs-2xs);display:inline-flex;align-items:center;gap:6px;padding:1px 9px;border-radius:var(--r-full);font-weight:var(--fw-m)}
.chip.g{color:var(--success);background:var(--success-soft)}
.chip.r{color:var(--danger);background:var(--danger-soft)}
.chip .dot{width:6px;height:6px;box-shadow:none}
.card-p{font-size:var(--fs-sm);color:var(--text-2);line-height:1.85;margin:var(--sp-3) 2px var(--sp-2);display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.cf{display:flex;justify-content:space-between;align-items:center;border-top:1px solid var(--line);padding-top:var(--sp-3);margin-top:var(--sp-2);font-size:var(--fs-xs);gap:var(--sp-2);color:var(--text-2)}
.acts{display:flex;gap:6px}
.ia{width:36px;height:36px;border-radius:11px;background:var(--surface-2);border:1px solid var(--line);display:grid;place-items:center;color:var(--text-2);flex:none;transition:background-color var(--dur-2),color var(--dur-2),transform var(--dur-1) var(--ease)}
.ia:hover{color:var(--text);background:var(--surface-3)}
.ia:active{transform:scale(.9)}
.ia.del{color:var(--danger)}
.ia.del:hover{background:var(--danger-soft)}

.hint{display:flex;gap:var(--sp-2);align-items:flex-start;font-size:var(--fs-sm);line-height:1.8;color:var(--primary-2);background:var(--primary-soft);border:1px solid var(--primary-line);padding:10px 12px;border-radius:var(--r-md)}
[data-theme=light] .hint{color:var(--primary-2)}
.hint .ic{margin-top:4px}
.hint.neutral{color:var(--text-2);background:var(--surface);border-color:var(--line)}
.emptybox{display:flex;flex-direction:column;align-items:center;gap:var(--sp-2);text-align:center;padding:var(--sp-8) var(--sp-4);color:var(--text-2);font-size:var(--fs-sm);border:1.5px dashed var(--line-2);border-radius:var(--r-lg)}
.emptybox .eic{width:52px;height:52px;border-radius:16px;display:grid;place-items:center;background:var(--surface-2);color:var(--text-3)}
.emptybox b{color:var(--text);font-size:var(--fs-base)}

/* ---------- 10. Screens ---------- */
/* tools */
.master{background:linear-gradient(150deg,var(--surface-2),var(--surface));border:1px solid var(--line-2);border-radius:var(--r-lg);padding:var(--sp-4);box-shadow:var(--sh-2);position:relative;overflow:hidden}
.master::after{content:"";position:absolute;inset:auto -40px -60px auto;width:180px;height:180px;border-radius:50%;background:radial-gradient(closest-side,var(--primary-soft),transparent);pointer-events:none}
.mrow{display:flex;justify-content:space-between;align-items:center;gap:var(--sp-3)}
.mt{font-size:var(--fs-lg);font-weight:var(--fw-b)}
.ms{font-size:var(--fs-sm);color:var(--text-2);display:flex;gap:8px;align-items:center;margin-top:2px}
.bar,.ccb{height:6px;border-radius:3px;background:var(--surface-3);margin-top:var(--sp-4);overflow:hidden}
.bar i,.ccb i{display:block;height:100%;background:var(--brand-grad);border-radius:3px;transition:width var(--dur-4) var(--ease)}
.ccb i.over{background:var(--danger)}
.mnote{display:flex;gap:6px;align-items:center;font-size:var(--fs-xs);color:var(--text-2);margin-top:var(--sp-3)}
.devgrid{display:grid;grid-template-columns:1fr 1fr;gap:var(--sp-2)}
.devc{display:flex;flex-direction:column;align-items:flex-start;gap:4px;text-align:start;padding:var(--sp-4)}
.devc .ric{margin-bottom:6px}
.devc.wide{grid-column:1/-1;flex-direction:row;align-items:center;gap:var(--sp-3)}
.devc.wide .ric{margin:0}
.devc.wide span:last-child{margin-inline-start:auto}
.devc b{font-size:var(--fs-base);font-weight:var(--fw-sb)}
.devc>span:last-child{font-size:var(--fs-xs);color:var(--text-2)}
.devc:hover{border-color:var(--line-3)}
.devc:active{transform:scale(.97)}

/* memory */
.fl{background:var(--surface);border:1px solid var(--line);border-radius:var(--r-lg);padding:var(--sp-4);box-shadow:var(--sh-1)}
.flh{display:flex;justify-content:space-between;align-items:center;margin-bottom:var(--sp-3)}
.flh b{font-size:var(--fs-base);font-weight:var(--fw-sb)}
.tag{font-family:var(--mono);font-size:10.5px;letter-spacing:.08em;color:var(--text-2);border:1px solid var(--line-2);padding:2px 8px;border-radius:8px}
.ta{display:block;width:100%;height:180px;resize:vertical;background:var(--bg-2);border:1px solid var(--line-2);border-radius:var(--r-md);padding:12px 14px;font-size:var(--fs-md);line-height:1.95;color:var(--text);outline:none;transition:border-color var(--dur-2),box-shadow var(--dur-2)}
[data-theme=light] .ta{background:var(--surface-2)}
.ta:focus{border-color:var(--primary-line);box-shadow:0 0 0 4px var(--primary-soft)}
.cc{display:flex;justify-content:space-between;font-size:var(--fs-2xs);color:var(--text-3);margin-top:10px;gap:var(--sp-2)}
.cc b{color:var(--text);font-weight:var(--fw-m)}
.ccb{margin-top:6px;height:4px}

/* providers */
.active{background:linear-gradient(150deg,var(--primary-soft),var(--surface) 75%);border:1px solid var(--primary-line);border-radius:var(--r-lg);padding:var(--sp-4);box-shadow:var(--sh-2)}
.al{display:flex;gap:var(--sp-3);align-items:center}
.alt{min-width:0}
.al b{font-size:var(--fs-lg);display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.al .muted{display:block}
.aic{width:44px;height:44px;border-radius:14px;background:var(--brand-grad);color:#fff;display:grid;place-items:center;flex:none;box-shadow:var(--sh-primary)}
.stats{display:flex;margin-top:var(--sp-4);background:var(--surface-2);border:1px solid var(--line);border-radius:var(--r-md);padding:8px 0}
.stats div{flex:1;text-align:center;display:flex;flex-direction:column;border-inline-start:1px solid var(--line)}
.stats div:first-child{border:0}
.stats b{font-size:var(--fs-lg);font-weight:var(--fw-b)}
.stats small{font-size:var(--fs-2xs);color:var(--text-2);margin-inline-start:2px}
.stats span{font-size:var(--fs-2xs);color:var(--text-2)}
.mchip{font-family:var(--mono);font-size:var(--fs-2xs);font-weight:400;background:var(--surface-3);border:1px solid var(--line-2);color:var(--text-2);padding:1px 8px;border-radius:7px;white-space:nowrap;max-width:100%;overflow:hidden;text-overflow:ellipsis;display:inline-block;vertical-align:middle;direction:ltr}
.prow{display:flex;align-items:center;gap:var(--sp-2);padding:12px;border-bottom:1px solid var(--line);touch-action:pan-y;background:var(--surface);transition:background-color var(--dur-2),box-shadow var(--dur-2),transform var(--dur-2)}
.prow:last-child{border:0}
.prow.dragging{background:var(--surface-2);box-shadow:var(--sh-3);transform:scale(1.02);position:relative;z-index:2}
.drag{color:var(--text-3);display:grid;cursor:grab;touch-action:none;flex:none;padding:4px;border-radius:8px}
.prio{width:28px;height:28px;border-radius:9px;background:var(--surface-3);font-size:var(--fs-sm);font-weight:var(--fw-b);display:grid;place-items:center;color:var(--text-2);flex:none}
.prio.first{background:var(--primary);color:var(--on-primary)}
.pt{flex:1;display:flex;flex-direction:column;gap:2px;min-width:0;cursor:pointer;text-align:start;padding:2px 4px;border-radius:8px}
.pt b{font-size:var(--fs-md);font-weight:var(--fw-sb);display:flex;align-items:center;gap:6px;min-width:0}
.pt b .nm{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pt .mchip{align-self:flex-start}
.vis{display:inline-grid;place-items:center;width:20px;height:20px;border-radius:6px;color:var(--info);background:color-mix(in srgb,var(--info) 14%,transparent);flex:none}
.test{font-size:var(--fs-xs);color:var(--primary-2);border:1px solid var(--primary-line);height:32px;padding:0 10px;border-radius:10px;display:inline-flex;align-items:center;gap:5px;flex:none;transition:background-color var(--dur-2)}
[data-theme=light] .test{color:var(--primary)}
.test:hover{background:var(--primary-soft)}
.test .spin{width:12px;height:12px}
.form{background:var(--surface);border:1px solid var(--line);border-radius:var(--r-lg);padding:var(--sp-4);display:flex;flex-direction:column;gap:var(--sp-3);box-shadow:var(--sh-1)}
.form.editing{border-color:var(--primary-line);box-shadow:0 0 0 4px var(--primary-soft)}
.g2{display:flex;gap:var(--sp-2)}.g2 .fin{flex:1;min-width:0}
.fin label{font-size:var(--fs-xs);color:var(--text-2);display:flex;gap:4px;align-items:center;margin:0 4px 4px;font-weight:var(--fw-m)}
.fin>div{height:44px;border-radius:var(--r-sm);background:var(--bg-2);border:1px solid var(--line-2);display:flex;align-items:center;padding:0 12px;transition:border-color var(--dur-2),box-shadow var(--dur-2)}
[data-theme=light] .fin>div{background:var(--surface-2)}
.fin>div:focus-within{border-color:var(--primary-line);box-shadow:0 0 0 4px var(--primary-soft)}
.fin input{width:100%;background:transparent;border:0;outline:none;color:var(--text);font-size:var(--fs-md);min-width:0}
.fin input::placeholder,.fin textarea::placeholder{color:var(--text-3)}
.fin .ltr input{font-size:var(--fs-sm)}
.fin textarea{width:100%;min-height:140px;resize:vertical;background:var(--bg-2);border:1px solid var(--line-2);border-radius:var(--r-sm);padding:10px 12px;outline:none;color:var(--text);font-size:var(--fs-md);line-height:1.8}
[data-theme=light] .fin textarea{background:var(--surface-2)}
.fin textarea:focus{border-color:var(--primary-line);box-shadow:0 0 0 4px var(--primary-soft)}
.fin .help{font-size:var(--fs-2xs);color:var(--text-3);margin:4px 4px 0}
.form-row{display:flex;justify-content:space-between;align-items:center;gap:var(--sp-2);font-size:var(--fs-sm)}
.vrow span{color:var(--text-2);display:inline-flex;align-items:center;gap:6px}

/* tasks */
.sum{display:grid;grid-template-columns:repeat(3,1fr);gap:var(--sp-2)}
.sum div{background:var(--surface);border:1px solid var(--line);border-radius:var(--r-md);padding:var(--sp-3) var(--sp-4);display:flex;flex-direction:column;box-shadow:var(--sh-1)}
.sum b{font-size:var(--fs-2xl);font-weight:var(--fw-xb);line-height:1.3}
.sum b.r{color:var(--danger)}
.sum span{font-size:var(--fs-xs);color:var(--text-2)}
.schip{font-size:var(--fs-2xs);display:inline-flex;gap:5px;align-items:center;color:var(--info);background:color-mix(in srgb,var(--info) 12%,transparent);border:1px solid color-mix(in srgb,var(--info) 28%,transparent);padding:1px 9px;border-radius:var(--r-full);max-width:100%;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.run{display:inline-flex;align-items:center;gap:5px;font-size:var(--fs-xs);min-width:0}
.run.g{color:var(--success)}.run.r{color:var(--danger)}.run.n{color:var(--text-3)}
.runbtn{display:inline-flex;align-items:center;gap:5px;height:36px;padding:0 12px;border-radius:11px;font-size:var(--fs-xs);font-weight:var(--fw-sb);color:var(--on-primary);background:var(--primary);transition:transform var(--dur-1) var(--ease)}
.runbtn:active{transform:scale(.94)}
.runbtn .spin{width:13px;height:13px;border-color:color-mix(in srgb,var(--on-primary) 30%,transparent);border-top-color:var(--on-primary)}
.task-out{margin-top:var(--sp-2);font-size:var(--fs-xs);color:var(--text-2);background:var(--surface-2);border-radius:var(--r-sm);padding:8px 10px;line-height:1.75;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}

/* workspace */
.crumbs{display:flex;flex-wrap:wrap;align-items:center;gap:4px;font-size:var(--fs-sm);background:var(--surface);border:1px solid var(--line);border-radius:var(--r-md);padding:6px 8px}
.crumbs button{color:var(--primary-2);padding:3px 8px;border-radius:8px}
[data-theme=light] .crumbs button{color:var(--primary)}
.crumbs button:hover{background:var(--surface-2)}
.crumbs button:last-child{color:var(--text);font-weight:var(--fw-sb)}
.crumbs .sep{color:var(--text-3);display:inline-flex}
.wsrow{display:flex;align-items:center;gap:var(--sp-3);padding:10px 12px;cursor:pointer;user-select:none;-webkit-user-select:none;border-radius:var(--r-md)}
.wsrow:hover{border-color:var(--line-3)}
.wsrow:active{transform:scale(.985)}
.wsrow.pressing{animation:press-shrink .65s var(--ease) forwards}
.fic{width:42px;height:42px;border-radius:12px;display:grid;place-items:center;flex:none;color:var(--c,var(--text-2));background:color-mix(in srgb,var(--c,var(--text-2)) 13%,transparent);position:relative}
.fic small{position:absolute;bottom:-3px;inset-inline-end:-4px;font-family:var(--mono);font-size:8.5px;font-weight:700;text-transform:uppercase;padding:0 4px;border-radius:5px;background:var(--surface);border:1px solid var(--line-2);color:var(--text-2);line-height:14px}
.wsrow .ia.del{color:var(--text-3);background:transparent;border-color:transparent}
.wsrow .ia.del:hover,.wsrow .ia.del:focus-visible{color:var(--danger);background:var(--danger-soft)}
.wsrow .rt b{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--fs-md)}

/* settings */
.set-card{display:flex;flex-direction:column;gap:var(--sp-3)}
.set-row{display:flex;align-items:center;gap:var(--sp-3)}
.set-link{display:flex;align-items:center;gap:var(--sp-3);text-align:start;width:100%}
.set-link:hover{border-color:var(--line-3)}
.set-link .chev{color:var(--text-3)}

/* ---------- 11. Sheet / modal ---------- */
.modal{position:fixed;inset:0;z-index:40;display:flex;align-items:flex-end;justify-content:center;background:var(--scrim);-webkit-backdrop-filter:blur(4px);backdrop-filter:blur(4px);animation:fade var(--dur-2) var(--ease)}
.modal.closing{animation:fade-out var(--dur-2) var(--ease) forwards}
.mcard{position:relative;width:100%;max-width:560px;max-height:min(90dvh,90vh);overflow:auto;overscroll-behavior:contain;background:var(--surface);border:1px solid var(--line-2);border-bottom:0;border-radius:var(--r-xl) var(--r-xl) 0 0;padding:var(--sp-6) var(--sp-4) calc(var(--sp-4) + var(--safe-b));display:flex;flex-direction:column;gap:var(--sp-3);box-shadow:var(--sh-3);animation:sheet-in var(--dur-3) var(--ease)}
.modal.closing .mcard{animation:sheet-out var(--dur-2) var(--ease-in) forwards}
.mcard::before{content:"";position:absolute;top:8px;left:50%;transform:translateX(-50%);width:40px;height:4px;border-radius:2px;background:var(--line-3)}
.mh{display:flex;justify-content:space-between;align-items:center;gap:var(--sp-3)}
.mh b,.mh h2{font-size:var(--fs-lg);font-weight:var(--fw-b);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;display:flex;align-items:center;gap:var(--sp-2)}
.mh .ib{width:36px;height:36px}
.mb{font-size:var(--fs-md);line-height:1.9;color:var(--text)}
.mic{width:56px;height:56px;border-radius:18px;display:grid;place-items:center;margin:0 auto var(--sp-1);color:var(--c);background:color-mix(in srgb,var(--c) 14%,transparent)}
.confirm .mh{justify-content:center;text-align:center}
.confirm .mb{text-align:center;color:var(--text-2)}
.viewer{width:100%;height:62vh;border:1px solid var(--line-2);border-radius:var(--r-md);background:#fff}
.viewer-img{max-width:100%;max-height:70vh;margin:0 auto;border-radius:var(--r-md);display:block;border:1px solid var(--line)}
.viewer-pre{background:var(--code-bg);border:1px solid var(--line-2);border-radius:var(--r-md);padding:12px;font-family:var(--mono);font-size:12.5px;line-height:1.7;white-space:pre-wrap;word-break:break-word;max-height:60vh;overflow:auto;direction:ltr;text-align:left;margin-top:var(--sp-2);color:var(--text)}
.viewer-pre[dir=auto]{text-align:start}
.ta.editor{height:50vh;font-family:var(--mono);font-size:13px;line-height:1.7;resize:none}
.mfoot{display:flex;justify-content:space-between;font-size:var(--fs-2xs);color:var(--text-3)}
.menu{display:flex;flex-direction:column;gap:2px}
.menu button{display:flex;align-items:center;gap:var(--sp-3);padding:12px;border-radius:var(--r-md);text-align:start;font-size:var(--fs-base);transition:background-color var(--dur-2)}
.menu button:hover{background:var(--surface-2)}
.menu button.on{background:var(--primary-soft)}
.menu button .rt span{font-size:var(--fs-xs)}
.menu button.danger b{color:var(--danger)}
.kv-list{display:flex;flex-direction:column;border:1px solid var(--line);border-radius:var(--r-md);overflow:hidden}
.kv-list div{display:flex;justify-content:space-between;gap:var(--sp-3);padding:10px 12px;border-bottom:1px solid var(--line);font-size:var(--fs-sm)}
.kv-list div:last-child{border:0}
.kv-list span{color:var(--text-2)}
.kv-list b{font-weight:var(--fw-sb);text-align:end;overflow-wrap:anywhere}

/* ---------- 12. Toast ---------- */
#toast{position:fixed;left:50%;bottom:calc(var(--nav-h) + var(--safe-b) + 100px);transform:translate(-50%,16px) scale(.96);z-index:60;display:flex;align-items:center;gap:var(--sp-2);max-width:min(92vw,440px);padding:10px 16px 10px 14px;border-radius:var(--r-md);background:var(--surface-inv);color:var(--bg);font-size:var(--fs-sm);font-weight:var(--fw-m);box-shadow:var(--sh-3);opacity:0;pointer-events:none;transition:opacity var(--dur-2) var(--ease),transform var(--dur-3) var(--spring)}
#toast.show{opacity:1;transform:translate(-50%,0) scale(1)}
#toast .tic{width:22px;height:22px;border-radius:50%;display:grid;place-items:center;flex:none}
#toast.ok .tic{background:var(--success);color:#fff}
#toast.error .tic{background:var(--danger);color:#fff}
#toast.info .tic{background:var(--primary);color:#fff}

/* ---------- 13. Onboarding ---------- */
.onb:focus{outline:none}
.onb{position:fixed;inset:0;z-index:70;display:grid;place-items:center;padding:calc(var(--sp-4) + var(--safe-t)) var(--sp-4) calc(var(--sp-4) + var(--safe-b));background:var(--bg);background-image:var(--glow);animation:fade var(--dur-3) var(--ease)}
.onb.closing{animation:fade-out var(--dur-3) var(--ease) forwards}
.onb-card{width:100%;max-width:440px;display:flex;flex-direction:column;align-items:center;gap:var(--sp-5)}
.onb-view{width:100%;overflow:hidden}
.onb-track{display:flex;width:100%;transition:transform var(--dur-4) var(--ease)}
.onb-slide{flex:0 0 100%;display:flex;flex-direction:column;align-items:center;text-align:center;gap:var(--sp-3);padding:0 var(--sp-3)}
.onb-slide h2{font-size:var(--fs-3xl);font-weight:var(--fw-xb);letter-spacing:-.01em}
.onb-slide p{font-size:var(--fs-base);color:var(--text-2);line-height:1.95;max-width:360px}
.onb-art{height:180px;display:grid;place-items:center}
.onb-orb{width:120px;height:120px;border-radius:38px;display:grid;place-items:center;color:#fff;background:var(--brand-grad);box-shadow:var(--sh-primary),0 0 0 14px var(--primary-soft),0 0 0 30px color-mix(in srgb,var(--primary-soft) 45%,transparent);animation:float 6s ease-in-out infinite}
.onb-orb.alt{background:linear-gradient(135deg,#34D3B0,#3D8BFF)}
.onb-art.feats{grid-template-columns:repeat(2,64px);gap:var(--sp-3)}
.onb-art.feats span{width:64px;height:64px;border-radius:20px;display:grid;place-items:center;color:var(--c);background:color-mix(in srgb,var(--c) 15%,var(--surface));border:1px solid var(--line);box-shadow:var(--sh-2);animation:float 5s ease-in-out infinite}
.onb-art.feats span:nth-child(2){animation-delay:-1.2s}.onb-art.feats span:nth-child(3){animation-delay:-2.4s}.onb-art.feats span:nth-child(4){animation-delay:-3.6s}
.onb-theme{width:100%;max-width:320px;margin-top:var(--sp-2)}
.onb-dots{display:flex;gap:6px}
.onb-dots i{width:8px;height:8px;border-radius:4px;background:var(--line-3);transition:width var(--dur-3) var(--spring),background-color var(--dur-2)}
.onb-dots i.on{width:26px;background:var(--primary)}
.onb-actions{display:flex;gap:var(--sp-2);width:100%;padding:0 var(--sp-3)}

/* ---------- 14. Skeleton ---------- */
.sk{position:relative;overflow:hidden;background:var(--surface-2);border-radius:var(--r-sm)}
.sk::after{content:"";position:absolute;inset:0;transform:translateX(100%);background:linear-gradient(90deg,transparent,color-mix(in srgb,var(--text) 7%,transparent),transparent);animation:shimmer 1.4s infinite}
.sk-row{display:flex;align-items:center;gap:var(--sp-3);padding:14px var(--sp-4)}
.sk-row+.sk-row{border-top:1px solid var(--line)}
.sk-av{width:42px;height:42px;border-radius:13px;flex:none}
.sk-lines{flex:1;display:flex;flex-direction:column;gap:8px}
.sk-l{height:11px;border-radius:6px}
.sk-l.w60{width:60%}.sk-l.w40{width:40%}.sk-l.w80{width:80%}
.sk-card{background:var(--surface);border:1px solid var(--line);border-radius:var(--r-lg);overflow:hidden}

/* ---------- 15. Wider screens: sidebar layout ---------- */
@media (min-width:600px){
  .sugg{grid-template-columns:1fr 1fr}
  .devgrid{grid-template-columns:repeat(auto-fit,minmax(136px,1fr))}
  .devc.wide{grid-column:auto;flex-direction:column;align-items:flex-start}
  .devc.wide .ric{margin-bottom:6px}
  .devc.wide span:last-child{margin-inline-start:0}
  .modal{align-items:center;padding:var(--sp-6)}
  .mcard{border-radius:var(--r-xl);border-bottom:1px solid var(--line-2);padding:var(--sp-5);animation:dialog-in var(--dur-3) var(--spring)}
  .modal.closing .mcard{animation:dialog-out var(--dur-2) var(--ease-in) forwards}
  .mcard::before{display:none}
}
@media (min-width:900px){
  .app{grid-template-columns:var(--sidebar-w) 1fr;grid-template-rows:1fr;grid-template-areas:"nav main"}
  .nav{border-top:0;border-inline-end:1px solid var(--glass-line);display:flex;flex-direction:column;gap:var(--sp-4);padding:calc(var(--sp-5) + var(--safe-t)) var(--sp-3) var(--sp-4);background:color-mix(in srgb,var(--surface) 55%,transparent)}
  .brand{display:flex;align-items:center;gap:var(--sp-3);padding:0 var(--sp-2) var(--sp-2)}
  .brand-mark{width:40px;height:40px;border-radius:13px;display:grid;place-items:center;color:#fff;background:var(--brand-grad);box-shadow:var(--sh-primary)}
  .brand-t{display:flex;flex-direction:column;line-height:1.4}
  .brand-t b{font-size:var(--fs-lg);font-weight:var(--fw-xb)}
  .brand-t small{font-size:var(--fs-xs);color:var(--text-2)}
  .nav-items{flex-direction:column;justify-content:flex-start;gap:2px}
  .ni,.ni-sec{display:flex;flex-direction:row;justify-content:flex-start;gap:var(--sp-3);height:46px;max-width:none;padding:0 var(--sp-2);font-size:var(--fs-md);color:var(--text-2);flex:none}
  .ni:hover{background:var(--surface-2);color:var(--text)}
  .ni.on{background:var(--primary-soft);color:var(--text)}
  .ni.on .nip{background:none}
  .nip{width:32px;height:32px}
  .ni-more{display:none}
  .nav-foot{display:flex;flex-direction:column;gap:var(--sp-2);margin-top:auto}
  .theme-btn{display:flex;align-items:center;gap:var(--sp-2);height:42px;padding:0 var(--sp-3);border-radius:var(--r-sm);border:1px solid var(--line);background:var(--surface);color:var(--text-2);font-size:var(--fs-sm)}
  .theme-btn:hover{color:var(--text);background:var(--surface-2)}
  .nav-ver{font-size:var(--fs-2xs);color:var(--text-3);padding:0 var(--sp-2)}
  .hd{height:calc(72px + var(--safe-t));padding-inline:var(--sp-6)}
  .body{padding:calc(72px + var(--safe-t) + var(--sp-4)) var(--sp-6) calc(var(--sp-10) + 80px)}
  .chat-body{padding-bottom:var(--sp-6)}
  .dock{padding:var(--sp-2) var(--sp-6) var(--sp-5)}
  .fab{left:var(--sp-8);bottom:var(--sp-8)}
  #toast{bottom:32px;left:calc(50% - var(--sidebar-w) / 2)}
  .bub,.steps,.attchips.inmsg{max-width:min(80%,640px)}
  .sugg{grid-template-columns:repeat(4,1fr);max-width:var(--content-w)}
  .sg{flex-direction:column;align-items:flex-start;padding:var(--sp-4)}
}
@media (min-width:1280px){
  :root{--sidebar-w:272px}
}

/* ---------- 16. Motion ---------- */
@keyframes screen-in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
@keyframes msg-in{from{opacity:0;transform:translateY(8px) scale(.98)}to{opacity:1;transform:none}}
@keyframes fade-up{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
@keyframes pop-in{from{opacity:0;transform:scale(.9)}to{opacity:1;transform:none}}
@keyframes fade{from{opacity:0}to{opacity:1}}
@keyframes fade-out{to{opacity:0}}
@keyframes sheet-in{from{transform:translateY(100%)}to{transform:none}}
@keyframes sheet-out{to{transform:translateY(100%)}}
@keyframes dialog-in{from{opacity:0;transform:translateY(12px) scale(.96)}to{opacity:1;transform:none}}
@keyframes dialog-out{to{opacity:0;transform:scale(.97)}}
@keyframes typing{0%,60%,100%{transform:translateY(0);opacity:.45}30%{transform:translateY(-4px);opacity:1}}
@keyframes spin{to{transform:rotate(360deg)}}
@keyframes blink{50%{opacity:0}}
@keyframes shimmer{to{transform:translateX(-100%)}}
@keyframes float{0%,100%{transform:translateY(0)}50%{transform:translateY(-6px)}}
@keyframes pulse-dot{50%{box-shadow:0 0 0 6px transparent}}
@keyframes press-ring{from{box-shadow:inset 0 0 0 0 var(--primary-soft)}to{box-shadow:inset 0 0 0 20px var(--primary-soft)}}
@keyframes press-shrink{to{transform:scale(.97);border-color:var(--danger-line)}}
@keyframes nudge{0%,100%{transform:none}25%{transform:translateX(-3px)}75%{transform:translateX(3px)}}
.nudge{animation:nudge .3s var(--ease)}

@media (prefers-reduced-motion:reduce){
  *,*::before,*::after{animation-duration:1ms!important;animation-iteration-count:1!important;transition-duration:1ms!important;scroll-behavior:auto!important}
  .typing i,.spin,.sk::after{animation-duration:1.2s!important;animation-iteration-count:infinite!important}
}

/* ==========================================================================
   17. v3 interactions — ripple waves, press, streaming, conversations,
       message actions, settings controls, ambient backgrounds.
   All animations use transform / opacity only (compositor friendly, 60fps).
   ========================================================================== */
:root{--spring-soft:cubic-bezier(.22,1.25,.36,1);--rpl:currentColor;--rpl-o:.2}
[data-theme=light]{--rpl-o:.12}

/* ---- ripple ---- */
.rpl-host{position:absolute;inset:0;border-radius:inherit;overflow:hidden;pointer-events:none;z-index:0;contain:strict}
.rpl{position:absolute;border-radius:50%;background:var(--rpl);opacity:var(--rpl-o);transform:scale(0);will-change:transform,opacity;animation:rpl-grow var(--rpl-dur,450ms) cubic-bezier(.25,.6,.35,1) forwards}
.rpl.light{background:#fff;opacity:.28}
.rpl.out{animation:rpl-grow var(--rpl-dur,450ms) cubic-bezier(.2,.7,.3,1) forwards,rpl-fade .4s var(--ease) forwards}
@keyframes rpl-grow{to{transform:scale(1)}}
@keyframes rpl-fade{to{opacity:0}}
/* cards and list rows get a brand-tinted wave */
.sg .rpl,.devc .rpl,.wsrow .rpl,.conv-main .rpl,.hit .rpl,.menu button .rpl,.row-btn .rpl,.set-link .rpl,.ni .rpl{background:var(--primary);opacity:.2}
[data-theme=light] .sg .rpl,[data-theme=light] .devc .rpl,[data-theme=light] .wsrow .rpl,[data-theme=light] .conv-main .rpl,[data-theme=light] .menu button .rpl,[data-theme=light] .row-btn .rpl{opacity:.14}

/* ---- press micro-interactions (spring back) ---- */
.menu button,.row-btn,.conv-main,.hit,.set-link,.achip,.chips button,.seg button,.crumbs button,.mact,.ia,.test,.runbtn,.copybtn,.retry{transition:transform var(--dur-2) var(--spring),background-color var(--dur-2),color var(--dur-2)}
.menu button.is-pressed,.row-btn.is-pressed,.conv-main.is-pressed,.hit.is-pressed,.set-link.is-pressed{transform:scale(.985)}
.achip.is-pressed,.chips button.is-pressed,.seg button.is-pressed,.crumbs button.is-pressed{transform:scale(.95)}
.mact.is-pressed,.ia.is-pressed,.test.is-pressed,.runbtn.is-pressed,.copybtn.is-pressed,.retry.is-pressed{transform:scale(.86)}
.ni.is-pressed .nip{transform:scale(.88)}
.nip{transition:transform var(--dur-2) var(--spring),background-color var(--dur-2)}
.ni.on .nip{animation:nav-pop .42s var(--spring)}
@keyframes nav-pop{0%{transform:scale(.8)}60%{transform:scale(1.08)}100%{transform:scale(1)}}
.tg i{transition:transform var(--dur-3) var(--spring)!important}

/* ---- send button morph (send <-> stop) ---- */
.sendb{position:relative;isolation:isolate}
.sendb .ic{transition:transform var(--dur-3) var(--spring),opacity var(--dur-2)}
.sendb.morph .ic{animation:icon-morph .42s var(--spring)}
@keyframes icon-morph{0%{transform:scale(.3) rotate(-90deg);opacity:0}100%{transform:none;opacity:1}}
.sendb::before{content:"";position:absolute;inset:-4px;border-radius:50%;border:2px solid transparent;border-top-color:var(--primary);border-inline-start-color:var(--primary);opacity:0;transform:rotate(0);transition:opacity var(--dur-2);pointer-events:none}
.sendb.stop::before{opacity:1;animation:spin 1s linear infinite}
.sendb::after{content:"";position:absolute;inset:0;border-radius:50%;background:var(--primary);opacity:0;z-index:-1;pointer-events:none}
.sendb.stop::after{animation:send-pulse 1.8s var(--ease) infinite}
@keyframes send-pulse{0%{transform:scale(1);opacity:.35}100%{transform:scale(1.7);opacity:0}}
.sendb:not(:disabled):not(.stop):hover{transform:translateY(-1px)}

/* ---- thinking wave (replaces the three dots visually; dots stay for screen readers) ---- */
.bub>.typing{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
.think-wave{display:inline-flex;align-items:center;gap:3px;height:22px;padding:2px 4px}
.think-wave i{width:3px;height:20px;border-radius:2px;background:var(--brand-grad);transform:scaleY(.25);transform-origin:center;animation:think 1.1s var(--ease) infinite}
.think-wave i:nth-child(2){animation-delay:.08s}.think-wave i:nth-child(3){animation-delay:.16s}.think-wave i:nth-child(4){animation-delay:.24s}
.think-wave i:nth-child(5){animation-delay:.32s}.think-wave i:nth-child(6){animation-delay:.4s}.think-wave i:nth-child(7){animation-delay:.48s}
@keyframes think{0%,100%{transform:scaleY(.25);opacity:.5}45%{transform:scaleY(1);opacity:1}}

/* ---- header waveform: visible while busy, voice-like while tokens stream ---- */
.wave{display:none;align-items:center;gap:2px;height:14px;flex:none}
.wave i{width:2.5px;height:14px;border-radius:2px;background:var(--primary-2);transform:scaleY(.3);transform-origin:center}
.busy .wave{display:inline-flex}
.busy .wave i{animation:wave-idle 1.4s var(--ease) infinite}
.streaming .wave i{animation:wave-talk .62s ease-in-out infinite}
.wave i:nth-child(2){animation-delay:.1s!important}.wave i:nth-child(3){animation-delay:.2s!important}.wave i:nth-child(4){animation-delay:.05s!important}.wave i:nth-child(5){animation-delay:.15s!important}
.busy #chat-dot{display:none}
@keyframes wave-idle{0%,100%{transform:scaleY(.3)}50%{transform:scaleY(.6)}}
@keyframes wave-talk{0%,100%{transform:scaleY(.35)}25%{transform:scaleY(1)}50%{transform:scaleY(.55)}75%{transform:scaleY(.85)}}

/* ---- streaming bubble ---- */
.bub{position:relative}
.bub.streaming{border-color:var(--primary-line)}
.bub.streaming::before{content:"";position:absolute;inset:-1px;border-radius:inherit;box-shadow:0 0 0 1px var(--primary-line),0 0 24px var(--primary-soft);opacity:0;pointer-events:none;animation:stream-glow 1.6s ease-in-out infinite}
@keyframes stream-glow{50%{opacity:1}}
.bub.streaming .md-tail,.bub.streaming>:last-child{animation:token-in .18s var(--ease)}
@keyframes token-in{from{opacity:.55}to{opacity:1}}

/* ---- message meta: actions, tags ---- */
.meta{flex-wrap:wrap}
.macts{display:inline-flex;align-items:center;gap:2px;opacity:.9}
.msg:not([data-id]) [data-need-id]{display:none}
.msg.in:not(.last-bot) .mact.regen{display:none}
.msg.is-streaming .macts,.msg .bub.err~.meta .macts .fb{display:none}
.mact.fb.on{color:var(--primary-2);background:var(--primary-soft)}
.mact.fb.on .ic{animation:fb-pop .45s var(--spring)}
@keyframes fb-pop{0%{transform:scale(.6) rotate(-12deg)}60%{transform:scale(1.25)}100%{transform:none}}
.edited-tag{display:none;font-size:var(--fs-2xs);color:var(--text-3)}
.msg.edited .edited-tag{display:inline}
.stop-tag{display:inline-flex;align-items:center;gap:3px;padding:1px 7px;border-radius:var(--r-full);background:var(--surface-2);color:var(--text-2);font-size:var(--fs-2xs)}
@media (hover:hover) and (min-width:600px){
  .macts{opacity:0;transition:opacity var(--dur-2)}
  .msg:hover .macts,.msg:focus-within .macts,.msg.last-bot .macts{opacity:1}
}
.msg.leaving{animation:msg-out .22s var(--ease-in) forwards}
@keyframes msg-out{to{opacity:0;transform:translateY(-6px) scale(.97)}}
.msg.flash .bub::after{content:"";position:absolute;inset:-3px;border-radius:inherit;box-shadow:0 0 0 3px var(--primary);opacity:0;animation:flash 1.6s var(--ease)}
@keyframes flash{15%,55%{opacity:1}100%{opacity:0}}
.retry{display:inline-flex;align-items:center;gap:4px;margin-inline-start:auto;padding:4px 10px;border-radius:var(--r-full);background:var(--surface);color:var(--text);font-size:var(--fs-xs);border:1px solid var(--line-2);flex:none}
.in .bub.err{flex-wrap:wrap}

/* staggered entrance for freshly loaded lists */
.msg[style*="--i"],.conv,.hit,.menu button,.chips button,.list .row,.devgrid .devc,.sum>div{animation:fade-up var(--dur-3) var(--ease) both;animation-delay:calc(var(--i,0) * 32ms)}
.menu button:nth-child(1){--i:0}.menu button:nth-child(2){--i:1}.menu button:nth-child(3){--i:2}.menu button:nth-child(4){--i:3}
.menu button:nth-child(5){--i:4}.menu button:nth-child(6){--i:5}.menu button:nth-child(7){--i:6}.menu button:nth-child(8){--i:7}
.list .row:nth-child(1){--i:0}.list .row:nth-child(2){--i:1}.list .row:nth-child(3){--i:2}.list .row:nth-child(4){--i:3}.list .row:nth-child(5){--i:4}
.devgrid .devc:nth-child(1){--i:0}.devgrid .devc:nth-child(2){--i:1}.devgrid .devc:nth-child(3){--i:2}.devgrid .devc:nth-child(4){--i:3}.devgrid .devc:nth-child(5){--i:4}
.sum>div:nth-child(2){--i:1}.sum>div:nth-child(3){--i:2}

/* ---- tab transitions (direction-aware; RTL: forward slides in from the left) ---- */
.screen.on{animation:screen-fwd var(--dur-3) var(--ease)}
[data-tab-dir=back] .screen.on{animation-name:screen-back}
@keyframes screen-fwd{from{opacity:0;transform:translateX(-18px)}to{opacity:1;transform:none}}
@keyframes screen-back{from{opacity:0;transform:translateX(18px)}to{opacity:1;transform:none}}
#chat-title.title-in{animation:fade-up var(--dur-3) var(--ease)}

/* ---- toast + sheet spring ---- */
#toast.show{animation:toast-in .52s var(--spring-soft)}
@keyframes toast-in{0%{opacity:0;transform:translate(-50%,22px) scale(.9)}60%{opacity:1;transform:translate(-50%,-3px) scale(1.02)}100%{opacity:1;transform:translate(-50%,0) scale(1)}}
.mcard{animation:sheet-in .44s var(--spring-soft);box-shadow:var(--sh-3),0 60px 0 var(--surface)}
.mcard.dragging{animation:none;transition:none;user-select:none}
.mcard:not(.dragging){transition:transform var(--dur-3) var(--spring-soft)}
.mcard.tall{min-height:min(72dvh,640px)}
@media (min-width:600px){.mcard{box-shadow:var(--sh-3)}}

/* ---- ambient aurora + waves (empty chat, onboarding) ---- */
.chat-body{position:relative}
.empty{position:static;isolation:auto}
.empty>*:not(.aurora){position:relative;z-index:1}
.aurora{position:absolute;inset:0;overflow:hidden;pointer-events:none;z-index:0}
.aurora>i{position:absolute;width:62vmax;height:62vmax;max-width:720px;max-height:720px;border-radius:50%;opacity:.22;filter:blur(60px);will-change:transform}
.aurora>i:nth-child(1){background:radial-gradient(circle,#9B8CFF 0,transparent 65%);top:-22%;inset-inline-end:-18%;animation:blob-a 18s ease-in-out infinite alternate}
.aurora>i:nth-child(2){background:radial-gradient(circle,#34D3B0 0,transparent 65%);bottom:-26%;inset-inline-start:-20%;animation:blob-b 22s ease-in-out infinite alternate}
.aurora>i:nth-child(3){background:radial-gradient(circle,#5B8CFF 0,transparent 65%);top:30%;inset-inline-start:30%;width:40vmax;height:40vmax;opacity:.14;animation:blob-c 26s ease-in-out infinite alternate}
[data-theme=light] .aurora>i{opacity:.16}
@keyframes blob-a{to{transform:translate(-12%,14%) scale(1.15)}}
@keyframes blob-b{to{transform:translate(14%,-12%) scale(1.1)}}
@keyframes blob-c{to{transform:translate(-18%,-10%) scale(.85)}}
.waves{position:absolute;inset-inline:0;bottom:0;height:120px;overflow:hidden;opacity:.5;direction:ltr}
.waves svg{position:absolute;left:0;bottom:0;width:200%;height:100%;will-change:transform}
.waves .w1{fill:var(--primary-soft);animation:wave-slide 16s linear infinite}
.waves .w2{fill:color-mix(in srgb,var(--mint) 12%,transparent);animation:wave-slide 11s linear infinite reverse;height:80%}
@keyframes wave-slide{to{transform:translateX(-50%)}}
.onb{overflow:hidden}
.onb-card{position:relative;z-index:1}
.onb-aurora>i{opacity:.32}
.onb-name{width:100%;max-width:300px;margin:var(--sp-2) auto 0}
.wave-hand{display:inline-block;transform-origin:70% 80%;animation:hand 2.4s ease-in-out 1}
@keyframes hand{0%,60%,100%{transform:none}10%,30%{transform:rotate(16deg)}20%,40%{transform:rotate(-8deg)}}

/* ---- chat skeleton while a conversation loads ---- */
.chat-sk{display:flex;flex-direction:column;gap:var(--sp-3);padding-top:var(--sp-4)}
.sk-bub{height:54px;width:62%;border-radius:20px}
.sk-bub.r{align-self:flex-end;width:48%;height:40px}
.sk-bub.short{width:30%}

/* ---- conversation list sheet ---- */
.conv-tools{display:flex;gap:var(--sp-2);align-items:center}
.conv-tools .searchbar{flex:1 1 auto;min-width:0;height:44px;width:auto}
.conv-tools .pbtn{flex:0 0 auto;width:auto!important;height:44px;padding:0 14px;white-space:nowrap;font-size:var(--fs-sm)}
.conv-list{display:flex;flex-direction:column;gap:4px;min-height:120px}
.conv-sect{font-size:var(--fs-2xs);font-weight:var(--fw-b);color:var(--text-3);margin:var(--sp-3) var(--sp-2) 2px;letter-spacing:.02em}
.conv{display:flex;align-items:center;gap:4px;border-radius:var(--r-md);background:transparent;transition:background-color var(--dur-2)}
.conv.on{background:var(--primary-soft)}
.conv-main,.hit{flex:1;min-width:0;display:flex;align-items:center;gap:var(--sp-3);padding:10px;border-radius:var(--r-md);text-align:start}
.conv-main:hover,.hit:hover{background:var(--surface-2)}
.conv-ic{width:36px;height:36px;border-radius:12px;display:grid;place-items:center;flex:none;color:var(--primary-2);background:var(--primary-soft)}
.conv .rt,.hit .rt{min-width:0}
.conv .rt b,.hit .rt b{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:block}
.conv .rt span,.hit .rt span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:block}
.conv-t{font-size:var(--fs-2xs);color:var(--text-3);flex:none}
.conv-more{flex:none}

/* ---- settings controls ---- */
.chips{display:flex;flex-wrap:wrap;gap:6px}
.chips button{padding:7px 14px;border-radius:var(--r-full);border:1px solid var(--line-2);background:var(--bg-2);color:var(--text-2);font-size:var(--fs-sm)}
.chips button.on{background:var(--primary-soft);border-color:var(--primary-line);color:var(--text);font-weight:var(--fw-sb)}
.range-v{margin-inline-start:auto;font-weight:var(--fw-b);color:var(--primary-2);font-size:var(--fs-md);min-width:2.4em;text-align:center}
.range{-webkit-appearance:none;appearance:none;width:100%;height:28px;background:transparent;direction:ltr}
.range::-webkit-slider-runnable-track{height:6px;border-radius:3px;background:linear-gradient(90deg,var(--mint),var(--primary),var(--pink))}
.range::-moz-range-track{height:6px;border-radius:3px;background:linear-gradient(90deg,var(--mint),var(--primary),var(--pink))}
.range::-webkit-slider-thumb{-webkit-appearance:none;width:22px;height:22px;margin-top:-8px;border-radius:50%;background:#fff;border:3px solid var(--primary);box-shadow:var(--sh-2);transition:transform var(--dur-2) var(--spring)}
.range::-moz-range-thumb{width:18px;height:18px;border-radius:50%;background:#fff;border:3px solid var(--primary);box-shadow:var(--sh-2)}
.range:active::-webkit-slider-thumb{transform:scale(1.2)}
.range:focus-visible{outline:none}
.range:focus-visible::-webkit-slider-thumb{box-shadow:0 0 0 5px var(--primary-soft)}
.row-btn.inset{border:1px solid var(--line);border-radius:var(--r-md);background:var(--bg-2)}
.list.flat{border:0;box-shadow:none;background:transparent;border-radius:0}
.list.flat .row{padding-inline:0}
.list.flat .row:last-child{border-bottom:0}
.btns.three>*{flex:1 1 0;justify-content:center}
.export-pre{max-height:38vh;overflow:auto}

@media (prefers-reduced-motion:reduce){
  .rpl,.aurora>i,.waves svg,.think-wave i,.wave i,.sendb::before,.sendb::after,.bub.streaming::before,.wave-hand{animation:none!important}
  .think-wave i{transform:scaleY(.6)}
  .waves{display:none}
}
/* toasts move to the top while a sheet is open so they never cover its content */
body:has(.modal:not([hidden])) #toast{bottom:auto;top:calc(var(--safe-t) + 14px)}
@keyframes toast-in-top{0%{opacity:0;transform:translate(-50%,-22px) scale(.9)}60%{opacity:1;transform:translate(-50%,3px) scale(1.02)}100%{opacity:1;transform:translate(-50%,0) scale(1)}}
body:has(.modal:not([hidden])) #toast.show{animation-name:toast-in-top}
`````

## فایل 13: `kaixi-tauri/dist/theme.js` (بدون تغییر (برای کامل بودن))

`````javascript
/* Kaixi v3 — theme bootstrap.
 * Loaded synchronously in <head> so the correct theme is applied before first paint (no flash).
 * Preference is stored in localStorage('kaixi.theme') as 'system' | 'dark' | 'light'. */
(function () {
  'use strict';
  var KEY = 'kaixi.theme';
  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;

  function pref() {
    try { var v = localStorage.getItem(KEY); return v === 'dark' || v === 'light' ? v : 'system'; }
    catch (e) { return 'system'; }
  }
  function resolved(p) {
    p = p || pref();
    if (p === 'system') return mq && mq.matches ? 'light' : 'dark';
    return p;
  }
  function apply(p) {
    var t = resolved(p);
    var root = document.documentElement;
    root.setAttribute('data-theme', t);
    root.style.colorScheme = t;
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', t === 'light' ? '#F5F6FA' : '#0A0C11');
    return t;
  }
  function set(p) {
    try { localStorage.setItem(KEY, p); } catch (e) { /* storage unavailable */ }
    var t = apply(p);
    document.dispatchEvent(new CustomEvent('kaixi:theme', { detail: { pref: p, theme: t } }));
    return t;
  }

  apply();
  if (mq) {
    var onChange = function () { if (pref() === 'system') set('system'); };
    if (mq.addEventListener) mq.addEventListener('change', onChange); else if (mq.addListener) mq.addListener(onChange);
  }
  window.KaixiTheme = { pref: pref, resolved: resolved, set: set, apply: apply };
})();
`````

## فایل 14: `kaixi-tauri/dist/net.js` (جدید)

`````javascript
/* Kaixi v3 — network layer (loaded before app.js).
 * Every request goes through the Rust side (the X-App-Token never enters the webview):
 *   Net.call(action, method, body, {id, query})  -> invoke('api')         JSON response
 *   Net.stream(action, body, {id, onEvent})      -> invoke('api_stream')  SSE events over a Tauri Channel
 *   Net.cancel(id)                               -> invoke('api_cancel')  aborts either of the above
 * A Run groups the requests of one chat turn so the Stop button can cancel all of them. */
(function () {
  'use strict';

  const T = () => window.__TAURI__;
  let seq = 0;
  const newId = () => 'r' + Date.now().toString(36) + '_' + (++seq).toString(36);

  /** Turns a Rust error string ("HTTP 400: {json}", "cancelled", "شبکه: …") into an Error with fields. */
  function normalize(e) {
    if (e && e.__net) return e;
    const raw = String((e && e.message) || e || 'خطای ناشناخته');
    const err = new Error(raw);
    err.__net = true;
    if (raw === 'cancelled') {
      err.cancelled = true;
      err.message = 'متوقف شد';
      return err;
    }
    const m = /^HTTP (\d{3}):\s*([\s\S]*)$/.exec(raw);
    if (m) {
      err.status = Number(m[1]);
      let msg = m[2];
      try {
        const j = JSON.parse(m[2]);
        if (j && j.error) msg = String(j.error);
      } catch (_) { /* not JSON */ }
      err.message = msg.slice(0, 300) || 'HTTP ' + err.status;
      err.unknownAction = err.status === 400 && /unknown action/i.test(msg);
    }
    return err;
  }

  async function call(action, method = 'GET', body = null, opts = {}) {
    const args = { action, method, body: body ? JSON.stringify(body) : null };
    if (opts.id) args.id = opts.id;
    if (opts.query) args.query = opts.query;
    let raw;
    try {
      raw = await T().core.invoke('api', args);
    } catch (e) {
      throw normalize(e);
    }
    try { return JSON.parse(raw); } catch (_) { return { ok: true, raw }; }
  }

  function canStream() {
    const t = T();
    return !!(t && t.core && typeof t.core.Channel === 'function');
  }

  /**
   * POSTs to a streaming action and feeds every SSE `data:` JSON object to onEvent.
   * Resolves {events} when the stream ends; rejects with a normalized error
   * (err.cancelled after Net.cancel(id), err.noStream when streaming is unavailable).
   */
  function stream(action, body, { id, onEvent } = {}) {
    if (!canStream()) {
      const e = new Error('stream unavailable');
      e.noStream = true;
      return Promise.reject(e);
    }
    id = id || newId();
    return new Promise((resolve, reject) => {
      const ch = new (T().core.Channel)();
      let buf = '';
      let count = 0;
      let settled = false;
      let httpErr = null;
      const done = (err) => {
        if (settled) return;
        settled = true;
        if (err) reject(err); else resolve({ events: count });
      };
      const feed = (txt) => {
        buf += txt;
        let i;
        while ((i = buf.indexOf('\n\n')) !== -1) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          for (const line of block.split('\n')) {
            if (!line.startsWith('data:')) continue;
            let obj;
            try { obj = JSON.parse(line.slice(5)); } catch (_) { continue; }
            count++;
            try { onEvent && onEvent(obj); } catch (err) { console.error('stream handler', err); }
          }
        }
      };
      ch.onmessage = (m) => {
        if (!m || settled) return;
        if (m.t === 'chunk') feed(String(m.d || ''));
        else if (m.t === 'end') { if (buf.trim()) feed(buf + '\n\n'); done(); }
        else if (m.t === 'error') httpErr = m;
      };
      T().core.invoke('api_stream', { id, action, body: JSON.stringify(body || {}), onEvent: ch })
        .then(() => setTimeout(() => done(), 1500)) /* 'end' normally arrives first */
        .catch((e) => {
          const err = normalize(httpErr && httpErr.status ? `HTTP ${httpErr.status}: ${httpErr.body || ''}` : e);
          if (String((e && e.message) || e) === 'cancelled') { err.cancelled = true; err.message = 'متوقف شد'; }
          err.events = count;
          done(err);
        });
    });
  }

  function cancel(id) {
    try { return T().core.invoke('api_cancel', { id }).catch(() => false); } catch (_) { return Promise.resolve(false); }
  }

  /** One chat turn: tracks request ids + agent session so Stop can cancel everything. */
  class Run {
    constructor() {
      this.cancelled = false;
      this.ids = new Set();
      this.sessionId = null;
      this.holder = null;
      this.listeners = [];
    }
    id() { const i = newId(); this.ids.add(i); return i; }
    release(i) { this.ids.delete(i); }
    onCancel(fn) { this.listeners.push(fn); }
    async cancel() {
      if (this.cancelled) return;
      this.cancelled = true;
      const jobs = [...this.ids].map((i) => cancel(i));
      this.ids.clear();
      if (this.sessionId) jobs.push(call('agent_cancel', 'POST', { session_id: this.sessionId }).catch(() => null));
      this.listeners.forEach((fn) => { try { fn(); } catch (_) { /* ignore */ } });
      await Promise.all(jobs);
    }
  }

  /** Server capability probe (action=ping, v3). Old servers answer 400 unknown action. */
  let features = null;
  async function probe() {
    if (features) return features;
    try {
      const r = await call('ping');
      features = new Set((r && r.features) || []);
      features.version = r && r.version;
    } catch (e) {
      if (e && (e.unknownAction || e.status === 400 || e.status === 404)) {
        features = new Set();
        features.legacy = true; /* server older than v3 */
      } else {
        const offline = new Set(); /* network down: probe again next time */
        offline.offline = true;
        return offline;
      }
    }
    return features;
  }
  const has = (f) => !!(features && features.has(f));

  window.Net = { call, stream, cancel, canStream, normalize, newId, Run, probe, has, get features() { return features; } };
})();
`````

## فایل 15: `kaixi-tauri/dist/app.js` (جایگزینی کامل)

`````javascript
/* Kaixi v3 — app shell, UI kit, chat rendering, and the management screens.
 * Plain JS, no framework, no build step. Loaded after net.js, before agent.js / convo.js / fx.js.
 * Globals intentionally shared with the other files: g, call, toast, errMsg, fa, esc, icon,
 * messagesEl, renderMsg, UI, Chat, TOOL_LABEL, TOOL_ICON, beginRun, endRun, setBusy,
 * switchTab, syncThemeUI, chatInput, loadHistory, clearMessages, updateEmpty. */
const g = window.__TAURI__;

/* =====================================================================
 *  Core helpers
 * ===================================================================== */
/** Single API gateway: {BASE}/api/app?action=<action> through the Rust `api` command (adds X-App-Token).
 *  opts: {id} makes it cancellable (Stop), {query} adds URL parameters for GET actions. */
function call(action, method = 'GET', body = null, opts = {}) {
  return Net.call(action, method, body, opts);
}

function errMsg(e) {
  if (e && e.__net) return String(e.message || 'خطا').slice(0, 220);
  return String((e && e.message) || e || 'خطای ناشناخته').replace(/^.*?(".*?").*$/, '$1').slice(0, 180);
}
function fa(n) { return String(n).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]); }
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
/** Inline SVG icon from the sprite in index.html. */
function icon(name, size = 20, cls = '') {
  return `<svg class="ic ${cls}" width="${size}" height="${size}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}
const $ = (id) => document.getElementById(id);
const isWide = () => window.matchMedia && window.matchMedia('(min-width: 900px)').matches;
const reduceMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

let toastTimer = null;
/** Toast: type = '' | 'ok' | 'error' | 'info'. */
function toast(msg, type = '') {
  const t = $('toast');
  const ic = type === 'ok' ? 'check' : type === 'error' ? 'alert' : 'info';
  t.innerHTML = `<span class="tic">${icon(ic, 14)}</span><span>${esc(msg)}</span>`;
  t.className = type || 'info';
  void t.offsetWidth; /* restart the spring animation when toasts follow each other */
  t.className = 'show ' + (type || 'info');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = type || 'info'), 2800);
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch (_) { /* fall through */ }
  try { await g.core.invoke('device', { method: 'clipboardWrite', args: { text } }); return true; } catch (_) { /* fall through */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand('copy'); ta.remove(); return ok;
  } catch (_) { return false; }
}

/** Long-press helper (pointer based). Returns nothing; calls onLong after `ms`, onTap otherwise. */
function onPress(el, { onTap, onLong, ms = 600, pressClass = 'pressing' }) {
  let t = null, long = false, sx = 0, sy = 0;
  el.addEventListener('pointerdown', (e) => {
    if (e.button && e.button !== 0) return;
    long = false; sx = e.clientX; sy = e.clientY;
    if (onLong) {
      el.classList.add(pressClass);
      t = setTimeout(() => { long = true; el.classList.remove(pressClass); onLong(e); }, ms);
    }
  });
  const cancel = () => { clearTimeout(t); el.classList.remove(pressClass); };
  el.addEventListener('pointermove', (e) => { if (Math.abs(e.clientX - sx) > 10 || Math.abs(e.clientY - sy) > 10) cancel(); });
  el.addEventListener('pointerleave', cancel);
  el.addEventListener('pointercancel', cancel);
  el.addEventListener('pointerup', (e) => { cancel(); if (!long && onTap) onTap(e); });
  el.addEventListener('contextmenu', (e) => { if (onLong) e.preventDefault(); });
  el.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target === el) { e.preventDefault(); if (onTap) onTap(e); }
    if ((e.key === 'Delete' || (e.shiftKey && e.key === 'F10')) && onLong) { e.preventDefault(); onLong(e); }
  });
}

/* =====================================================================
 *  UI kit: bottom sheet / dialog, confirm, form
 * ===================================================================== */
const UI = (function () {
  const modal = $('modal');
  const card = $('modal-card');
  let onClose = null, lastFocus = null, closing = false;

  function close(value) {
    if (modal.hidden || closing) return;
    const fn = onClose; onClose = null;
    const done = () => {
      closing = false;
      modal.hidden = true; modal.classList.remove('closing');
      card.innerHTML = ''; card.removeAttribute('aria-label'); card.className = 'mcard';
      if (lastFocus && document.contains(lastFocus)) { try { lastFocus.focus({ preventScroll: true }); } catch (_) { /* ignore */ } }
    };
    if (reduceMotion()) done();
    else { closing = true; modal.classList.add('closing'); setTimeout(done, 190); }
    if (fn) fn(value);
  }

  /** Opens the sheet with HTML; returns the card element. */
  function open(html, opts = {}) {
    if (!modal.hidden) {
      const fn = onClose; onClose = null;
      if (fn) fn(false);
    }
    closing = false;
    modal.classList.remove('closing');
    lastFocus = document.activeElement;
    card.className = 'mcard' + (opts.cls ? ' ' + opts.cls : '');
    card.innerHTML = html;
    if (opts.label) card.setAttribute('aria-label', opts.label);
    modal.hidden = false;
    onClose = opts.onClose || null;
    card.querySelectorAll('[data-x]').forEach((b) => b.addEventListener('click', () => close(false)));
    requestAnimationFrame(() => {
      /* phones: do not pop the keyboard unless the field asks for it */
      const f = card.querySelector('[autofocus]') || (isWide() ? card.querySelector('input, textarea') : null) || card.querySelector('[data-ok], button');
      if (f) try { f.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
    });
    return card;
  }

  modal.addEventListener('click', (e) => { if (e.target === modal) close(false); });
  document.addEventListener('keydown', (e) => {
    if (modal.hidden) return;
    if (e.key === 'Escape') { e.preventDefault(); close(false); }
    if (e.key === 'Tab') {
      /* simple focus trap */
      const f = [...card.querySelectorAll('button, [href], input, textarea, select, iframe, [tabindex]:not([tabindex="-1"])')].filter((x) => !x.disabled && x.offsetParent !== null);
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  });

  const head = (title, ic) => `<div class="mh"><h2>${ic ? icon(ic, 20) : ''}<span>${esc(title)}</span></h2><button type="button" class="ib" data-x aria-label="بستن">${icon('x', 18)}</button></div>`;

  /** Explicit confirmation (delete / SMS / location). Resolves true/false. */
  function confirm(title, bodyHtml, okLabel, danger, ic) {
    return new Promise((resolve) => {
      const c = open(`
        <div class="mic" style="--c:${danger ? 'var(--danger)' : 'var(--primary)'}">${icon(ic || (danger ? 'alert' : 'shield'), 26)}</div>
        <div class="mh"><h2>${esc(title)}</h2></div>
        <div class="mb">${bodyHtml}</div>
        <div class="btns">
          <button type="button" class="pbtn${danger ? ' danger' : ''}" data-ok>${esc(okLabel || 'تأیید')}</button>
          <button type="button" class="gbtn" data-no>لغو</button>
        </div>`, { cls: 'confirm', label: title, onClose: resolve });
      c.querySelector('[data-ok]').addEventListener('click', () => close(true));
      c.querySelector('[data-no]').addEventListener('click', () => close(false));
    });
  }

  /** Form sheet. fields: [{id,label,value,type:'text'|'textarea',dir,placeholder,required,help}] → values | null */
  function form(title, fields, okLabel, ic) {
    return new Promise((resolve) => {
      const body = fields.map((f) => `
        <div class="fin">
          <label for="ff-${f.id}">${esc(f.label)}</label>
          ${f.type === 'textarea'
            ? `<textarea id="ff-${f.id}" dir="${f.dir || 'auto'}" placeholder="${esc(f.placeholder || '')}" spellcheck="false">${esc(f.value || '')}</textarea>`
            : `<div><input id="ff-${f.id}" dir="${f.dir || 'auto'}" value="${esc(f.value || '')}" placeholder="${esc(f.placeholder || '')}"></div>`}
          ${f.help ? `<div class="help">${esc(f.help)}</div>` : ''}
        </div>`).join('');
      const c = open(`${head(title, ic)}<form class="stack" data-form>${body}
        <div class="btns"><button type="submit" class="pbtn">${esc(okLabel || 'ذخیره')}</button><button type="button" class="gbtn" data-x>لغو</button></div></form>`,
      { label: title, onClose: (v) => resolve(v || null) });
      c.querySelector('[data-form]').addEventListener('submit', (e) => {
        e.preventDefault();
        const out = {};
        for (const f of fields) {
          const el = c.querySelector('#ff-' + f.id);
          out[f.id] = el.value;
          if (f.required && !el.value.trim()) {
            el.closest('.fin').classList.add('nudge');
            setTimeout(() => el.closest('.fin').classList.remove('nudge'), 320);
            el.focus(); toast(`«${f.label}» لازم است`, 'error'); return;
          }
        }
        close(out);
      });
    });
  }

  /** Read-only result sheet. */
  function result(title, text, ic) {
    open(`${head(title, ic)}<pre class="viewer-pre" dir="auto">${esc(text)}</pre>`, { label: title });
  }

  return { open, close, confirm, form, result, head, get card() { return card; }, isOpen: () => !modal.hidden };
})();

/* =====================================================================
 *  Theme
 * ===================================================================== */
function syncThemeUI() {
  const p = window.KaixiTheme ? KaixiTheme.pref() : 'dark';
  const t = window.KaixiTheme ? KaixiTheme.resolved() : 'dark';
  document.querySelectorAll('[data-theme-pref]').forEach((b) => {
    const on = b.dataset.themePref === p;
    b.classList.toggle('on', on);
    b.setAttribute('aria-checked', on ? 'true' : 'false');
  });
  const nb = $('nav-theme');
  if (nb) nb.innerHTML = `${icon(t === 'dark' ? 'sun' : 'moon', 18)}<span>${t === 'dark' ? 'تم روشن' : 'تم تیره'}</span>`;
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-theme-pref]');
  if (b && window.KaixiTheme) { KaixiTheme.set(b.dataset.themePref); syncThemeUI(); }
});
$('nav-theme').addEventListener('click', () => {
  if (!window.KaixiTheme) return;
  KaixiTheme.set(KaixiTheme.resolved() === 'dark' ? 'light' : 'dark');
  syncThemeUI();
});
document.addEventListener('kaixi:theme', syncThemeUI);

/* =====================================================================
 *  Navigation
 * ===================================================================== */
const TAB_LOADERS = {
  tools: () => loadTools(),
  memory: () => loadMemory(),
  skills: () => loadSkills(),
  providers: () => loadProviders(),
  tasks: () => loadTasks(),
  workspace: () => window.KaixiWS && KaixiWS.load(),
  settings: () => syncSettings(),
};
const SECONDARY = ['memory', 'skills', 'providers', 'settings'];
let currentTab = 'chat';

const TAB_ORDER = ['chat', 'workspace', 'tasks', 'tools', 'memory', 'skills', 'providers', 'settings'];
function switchTab(tab) {
  if (!$('screen-' + tab)) return;
  const dir = TAB_ORDER.indexOf(tab) >= TAB_ORDER.indexOf(currentTab) ? 'fwd' : 'back';
  document.documentElement.dataset.tabDir = dir;
  currentTab = tab;
  document.querySelectorAll('.ni[data-tab]').forEach((x) => {
    const on = x.dataset.tab === tab;
    x.classList.toggle('on', on);
    x.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  $('nav-more').classList.toggle('on', SECONDARY.includes(tab));
  document.querySelectorAll('.screen').forEach((x) => x.classList.toggle('on', x.id === 'screen-' + tab));
  if (TAB_LOADERS[tab]) TAB_LOADERS[tab]();
  if (tab === 'chat') requestAnimationFrame(() => scrollToBottom(false));
}
document.querySelectorAll('.ni[data-tab]').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));

$('nav-more').addEventListener('click', () => {
  const items = [
    ['memory', 'memory', 'حافظه', 'MEMORY و دربارهٔ من'],
    ['skills', 'skills', 'مهارت‌ها', 'دستورالعمل‌های مرحله‌ای'],
    ['providers', 'providers', 'مدل‌ها', 'Providerها و زنجیرهٔ fallback'],
    ['settings', 'settings', 'تنظیمات', 'تم، گفتگو و درباره'],
  ];
  const c = UI.open(`${UI.head('بخش‌های بیشتر', 'grid')}<div class="menu">${items.map(([tab, ic, t, s]) => `
    <button type="button" data-go="${tab}" class="${currentTab === tab ? 'on' : ''}"><span class="ric" style="--c:var(--primary)">${icon(ic, 20)}</span><span class="rt"><b>${t}</b><span>${s}</span></span>${icon('chev-left', 18, 'chev')}</button>`).join('')}
    </div>`, { label: 'بخش‌های بیشتر' });
  c.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => { UI.close(true); switchTab(b.dataset.go); }));
});

/* =====================================================================
 *  Markdown (safe: everything is escaped first)
 * ===================================================================== */
function mdInline(raw) {
  const stash = [];
  const keep = (h) => '\u0000' + (stash.push(h) - 1) + '\u0000';
  let s = esc(raw);
  s = s.replace(/`([^`\n]+)`/g, (_, c) => keep(`<code>${c}</code>`));
  s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)&]+(?:&amp;[^\s)&]+)*)\)/g, (_, t, u) => keep(`<a href="${u}" target="_blank" rel="noopener noreferrer">${t}</a>`));
  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"،])/g, (_, p, u) => p + keep(`<a href="${u}" target="_blank" rel="noopener noreferrer" dir="ltr">${u}</a>`));
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>').replace(/__([^_\n]+)__/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<em>$2</em>');
  s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => stash[i]);
}
function codeBlock(lang, code) {
  return `<div class="codeblk"><div class="codeblk-hd"><span>${esc(lang || 'code')}</span><button type="button" class="copybtn" data-copy aria-label="کپی کد">${icon('copy', 14)}<span>کپی</span></button></div><pre><code>${esc(code.replace(/\n$/, ''))}</code></pre></div>`;
}
function md(src) {
  const text = String(src || '').replace(/\r\n/g, '\n');
  const parts = text.split('```');
  let html = '';
  parts.forEach((part, idx) => {
    if (idx % 2 === 1) {
      const m = part.match(/^([\w+#.-]*)\n?([\s\S]*)$/);
      html += codeBlock(m ? m[1] : '', m ? m[2] : part);
      return;
    }
    const lines = part.split('\n');
    let para = [], list = null, table = [];
    const flushPara = () => { if (para.length) { html += `<p>${para.map(mdInline).join('<br>')}</p>`; para = []; } };
    const flushList = () => { if (list) { html += `<${list.t}>${list.items.map((x) => `<li>${mdInline(x)}</li>`).join('')}</${list.t}>`; list = null; } };
    const flushTable = () => {
      if (!table.length) return;
      const rows = table.filter((r) => !/^\|?\s*:?-{2,}/.test(r)).map((r) => r.replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
      html += `<div class="tbl"><table>${rows.map((r, i) => `<tr>${r.map((c) => i === 0 ? `<th>${mdInline(c)}</th>` : `<td>${mdInline(c)}</td>`).join('')}</tr>`).join('')}</table></div>`;
      table = [];
    };
    const flushAll = () => { flushPara(); flushList(); flushTable(); };
    for (const line of lines) {
      let m;
      if (!line.trim()) { flushAll(); continue; }
      if (/^\s*\|.*\|\s*$/.test(line)) { flushPara(); flushList(); table.push(line.trim()); continue; } else flushTable();
      if ((m = line.match(/^\s{0,3}#{1,6}\s+(.*)$/))) { flushAll(); html += `<h4>${mdInline(m[1])}</h4>`; continue; }
      if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { flushAll(); html += '<hr>'; continue; }
      if ((m = line.match(/^\s*>\s?(.*)$/))) { flushAll(); html += `<blockquote>${mdInline(m[1])}</blockquote>`; continue; }
      if ((m = line.match(/^\s*[-*•+]\s+(.*)$/))) { flushPara(); if (!list || list.t !== 'ul') { flushList(); list = { t: 'ul', items: [] }; } list.items.push(m[1]); continue; }
      if ((m = line.match(/^\s*(?:\d+|[۰-۹]+)[.)]\s+(.*)$/))) { flushPara(); if (!list || list.t !== 'ol') { flushList(); list = { t: 'ol', items: [] }; } list.items.push(m[1]); continue; }
      flushList();
      para.push(line);
    }
    flushAll();
  });
  return html;
}

/* =====================================================================
 *  Chat
 * ===================================================================== */
const messagesEl = $('messages');
const chatInput = $('chat-input');
const btnSend = $('btn-send');
const chatSub = $('chat-sub');
const chatDot = $('chat-dot');
const emptyEl = $('chat-empty');
const scrollFab = $('scroll-fab');
let busy = false;
let imageMode = false;
let currentRun = null;

const TOOL_LABEL = {
  time: 'ساعت', search: 'جستجوی وب', fetch: 'خواندن صفحه', memory_read: 'خواندن حافظه',
  memory_write: 'نوشتن حافظه', skill_read: 'مهارت', task_run: 'اجرای تسک', file_save: 'ذخیرهٔ فایل',
  workspace_list: 'فهرست ورک‌اسپیس', workspace_read: 'خواندن فایل', workspace_write: 'نوشتن فایل',
  workspace_delete: 'حذف فایل', device_contacts: 'مخاطبین', device_info: 'اطلاعات گوشی',
  device_location: 'موقعیت', device_sms_read: 'خواندن پیامک', device_sms_send: 'ارسال پیامک',
  device_clipboard_read: 'خواندن کلیپ‌بورد', device_clipboard_write: 'نوشتن کلیپ‌بورد',
  device_scan: 'اسکنر', file_pick: 'انتخاب فایل', result: 'نتیجه',
};
const TOOL_ICON = {
  time: 'clock', search: 'search', fetch: 'globe', memory_read: 'memory', memory_write: 'memory',
  skill_read: 'skills', task_run: 'tasks', file_save: 'save', workspace_list: 'folder', workspace_read: 'file-text',
  workspace_write: 'edit', workspace_delete: 'trash', device_contacts: 'users', device_info: 'device',
  device_location: 'pin', device_sms_read: 'sms', device_sms_send: 'sms', device_clipboard_read: 'clipboard',
  device_clipboard_write: 'clipboard', device_scan: 'scan', file_pick: 'clip',
};

function nowTime() {
  const d = new Date();
  return fa(String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'));
}
function nearBottom() { return messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 140; }
function scrollToBottom(smooth = true) {
  messagesEl.scrollTo({ top: messagesEl.scrollHeight, behavior: smooth && !reduceMotion() ? 'smooth' : 'auto' });
}
function autoScroll() { if (nearBottom()) scrollToBottom(false); else scrollFab.hidden = false; }
function updateEmpty() { emptyEl.hidden = !!messagesEl.querySelector('.msg'); }
function clearMessages() { [...messagesEl.querySelectorAll('.msg, .day')].forEach((x) => x.remove()); updateEmpty(); }
function ensureDay() {
  if (messagesEl.querySelector('.day')) return;
  const d = document.createElement('div');
  d.className = 'day'; d.innerHTML = '<span>امروز</span>';
  messagesEl.insertBefore(d, emptyEl.nextSibling);
}

messagesEl.addEventListener('scroll', () => { scrollFab.hidden = nearBottom(); }, { passive: true });
scrollFab.addEventListener('click', () => { scrollToBottom(); scrollFab.hidden = true; });

/* copy buttons (code blocks + message actions) */
messagesEl.addEventListener('click', async (e) => {
  const cb = e.target.closest('[data-copy]');
  if (cb) {
    const code = cb.closest('.codeblk').querySelector('code').textContent;
    if (await copyText(code)) { cb.classList.add('done'); cb.innerHTML = `${icon('check', 14)}<span>کپی شد</span>`; setTimeout(() => { cb.classList.remove('done'); cb.innerHTML = `${icon('copy', 14)}<span>کپی</span>`; }, 1600); }
    return;
  }
  const mc = e.target.closest('[data-copymsg]');
  if (mc) {
    const bub = mc.closest('.msg').querySelector('.bub');
    if (bub && await copyText(bub.dataset.raw || bub.innerText)) { mc.classList.add('done'); mc.innerHTML = icon('check', 15); setTimeout(() => { mc.classList.remove('done'); mc.innerHTML = icon('copy', 15); }, 1600); }
  }
});

/* «✅ نتیجهٔ ابزار X:» (legacy chat replies / history) → one-step timeline */
function parseToolResult(content) {
  const m = String(content).match(/^✅\s*نتیجهٔ ابزار\s*([^\s:]*)[:：]?\s*\n?([\s\S]*)$/);
  return { name: (m && m[1]) || 'result', summary: m ? m[2].trim() : content, ok: true };
}
function splitAttachTags(content) {
  const names = [];
  const text = String(content || '').replace(/\[پیوست:\s*([^\]]+)\]/g, (_, n) => { names.push(n.trim()); return ''; }).trim();
  return { text, names };
}
const isImageUrl = (s) => /^(https?:\/\/\S+\.(png|jpe?g|gif|webp)(\?\S*)?|data:image\/[\w+.-]+;base64,[\w+/=]+)$/i.test(String(s).trim());

/** Message action buttons. Buttons marked data-need-id only work for server-saved messages. */
function msgActions(role) {
  if (role === 'user') {
    return `<button type="button" class="mact" data-copymsg aria-label="کپی پیام">${icon('copy', 15)}</button>
      <button type="button" class="mact" data-act="edit" data-need-id aria-label="ویرایش و ارسال دوباره">${icon('edit', 15)}</button>
      <button type="button" class="mact" data-act="delete" data-need-id aria-label="حذف پیام">${icon('trash', 15)}</button>`;
  }
  return `<button type="button" class="mact" data-copymsg aria-label="کپی پیام">${icon('copy', 15)}</button>
    <button type="button" class="mact regen" data-act="regenerate" data-need-id aria-label="تولید دوبارهٔ پاسخ">${icon('refresh', 15)}</button>
    <button type="button" class="mact fb" data-act="like" data-need-id aria-label="پاسخ خوب بود" aria-pressed="false">${icon('thumb-up', 15)}</button>
    <button type="button" class="mact fb" data-act="dislike" data-need-id aria-label="پاسخ خوب نبود" aria-pressed="false">${icon('thumb-down', 15)}</button>
    <button type="button" class="mact" data-act="delete" data-need-id aria-label="حذف پیام">${icon('trash', 15)}</button>`;
}
function fmtTime(iso) {
  const d = iso ? new Date(iso) : new Date();
  if (isNaN(d)) return nowTime();
  return fa(String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'));
}
/** Attaches server identity (id, feedback, meta flags) to a rendered message. */
function bindMsg(el, m) {
  if (!el || !m) return el;
  if (m.id != null) el.dataset.id = String(m.id);
  const fb = Number(m.feedback || 0);
  el.querySelectorAll('.mact.fb').forEach((b) => {
    const on = (b.dataset.act === 'like' && fb === 1) || (b.dataset.act === 'dislike' && fb === -1);
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  if (m.meta && m.meta.edited) el.classList.add('edited');
  if (m.created_at) { const ts = el.querySelector('.ts'); if (ts) ts.textContent = fmtTime(m.created_at); }
  return el;
}
function markLastBot() {
  const all = messagesEl.querySelectorAll('.msg.in');
  all.forEach((x, i) => x.classList.toggle('last-bot', i === all.length - 1));
}

/** Render a message. role: 'user' | 'bot'. Returns the .msg element (its .bub is the content node).
 *  opts: {typing, instant, scroll, id, meta, feedback, created_at, stagger} */
function renderMsg(role, content, opts = {}) {
  ensureDay();
  let attNames = [];
  content = content == null ? '' : String(content);
  if (role === 'user') { const sp = splitAttachTags(content); content = sp.text; attNames = sp.names; }
  const d = document.createElement('div');
  d.className = 'msg ' + (role === 'user' ? 'out' : 'in');
  const bub = document.createElement('div');
  bub.className = 'bub';
  d.appendChild(bub);

  const meta0 = opts.meta || {};
  if (role === 'user') { bub.textContent = content || '📎'; bub.dataset.raw = content || ''; }
  else if (opts.typing) setTyping(d);
  else if (meta0.image_file_id || meta0.image_url) setImageRef(d, meta0, content);
  else if (/^✅\s*نتیجهٔ ابزار/.test(content)) { bub.remove(); addStep(d, parseToolResult(content)); finishSteps(d, false); }
  else if (isImageUrl(content)) setImage(d, content.trim(), '');
  else setReply(d, content, { instant: true });
  if (role !== 'user' && Array.isArray(meta0.trace) && meta0.trace.length) {
    meta0.trace.forEach((t) => addStep(d, t));
    finishSteps(d, true);
  }
  if (meta0.stopped) d.classList.add('was-stopped');

  const meta = document.createElement('div');
  meta.className = 'meta';
  meta.innerHTML = role === 'user'
    ? `<span class="ts">${fmtTime(opts.created_at)}</span><span class="tick">${icon('check', 13)}</span><span class="edited-tag">ویرایش‌شده</span><span class="macts">${msgActions('user')}</span>`
    : `<span class="ts">${fmtTime(opts.created_at)}</span>${meta0.stopped ? `<span class="stop-tag">${icon('stop', 11)} متوقف شد</span>` : ''}<span class="macts">${msgActions('bot')}</span>`;
  d.appendChild(meta);
  if (opts.stagger != null) d.style.setProperty('--i', Math.min(opts.stagger, 12));
  messagesEl.appendChild(d);
  bindMsg(d, { id: opts.id, feedback: opts.feedback, meta: meta0 });
  updateEmpty();
  if (role === 'user' && Array.isArray(meta0.attachments) && meta0.attachments.length) attNames = meta0.attachments.map((a) => ({ name: a.name, id: a.id }));
  if (role !== 'user' && Array.isArray(meta0.files) && meta0.files.length) attNames = meta0.files;
  if (attNames.length) {
    if (window.KaixiAgent) KaixiAgent.decorate(d, attNames);
    else d.dataset.att = JSON.stringify(attNames); /* agent.js decorates on load */
  }
  if (role !== 'user') markLastBot();
  if (opts.scroll !== false) scrollToBottom(!opts.instant);
  return d;
}
function bubOf(holder) {
  let b = holder.querySelector('.bub');
  if (!b) { b = document.createElement('div'); b.className = 'bub'; holder.insertBefore(b, holder.querySelector('.meta')); }
  return b;
}
function setTyping(holder) {
  const b = bubOf(holder);
  b.className = 'bub'; b.removeAttribute('data-raw');
  b.innerHTML = '<span class="typing" role="img" aria-label="در حال نوشتن"><i></i><i></i><i></i></span><span class="think-wave" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span>';
}
function setStatus(holder, text) {
  const b = bubOf(holder);
  b.className = 'bub';
  b.innerHTML = `<span class="status"><span class="spin" aria-hidden="true"></span><span>${esc(text)}</span></span>`;
  autoScroll();
}
function setError(holder, text) {
  const b = bubOf(holder);
  b.className = 'bub err';
  b.innerHTML = `${icon('alert', 18)}<span>${esc(text)}</span>`;
}
/** Final assistant reply with markdown + progressive "streaming" reveal. */
function setReply(holder, text, opts = {}) {
  const b = bubOf(holder);
  text = String(text == null ? '' : text);
  b.className = 'bub md';
  b.dataset.raw = text;
  if (opts.instant || reduceMotion() || text.length > 2400 || text.length < 24) {
    b.innerHTML = md(text); autoScroll(); return Promise.resolve();
  }
  return new Promise((resolve) => {
    const steps = Math.min(48, Math.max(10, Math.round(text.length / 18)));
    let i = 0;
    b.classList.add('caret');
    const tick = () => {
      i++;
      const cut = Math.round((text.length * i) / steps);
      let part = text.slice(0, cut);
      if ((part.match(/```/g) || []).length % 2) part += '\n```';
      b.innerHTML = md(part);
      autoScroll();
      if (i < steps) setTimeout(tick, 22);
      else { b.classList.remove('caret'); b.innerHTML = md(text); autoScroll(); resolve(); }
    };
    tick();
  });
}
function setImage(holder, url, prompt) {
  const b = bubOf(holder);
  b.className = 'bub img-bub';
  b.innerHTML = `<figure class="imgcard"><img src="${esc(url)}" alt="${esc(prompt || 'تصویر ساخته‌شده')}" loading="lazy">
    <figcaption class="img-acts">
      <button type="button" class="test" data-img-view>${icon('eye', 14)} مشاهده</button>
      ${/^data:image/.test(url) ? `<button type="button" class="test" data-img-save>${icon('save', 14)} ذخیره در ورک‌اسپیس</button>` : ''}
    </figcaption></figure>`;
  const open = () => window.KaixiAgent && KaixiAgent.openViewer({ name: 'kaixi-image.png', mime: 'image/png', dataUrl: url });
  b.querySelector('img').addEventListener('click', open);
  b.querySelector('[data-img-view]').addEventListener('click', open);
  const sv = b.querySelector('[data-img-save]');
  if (sv) sv.addEventListener('click', async () => {
    try {
      const name = 'images/kaixi-' + Date.now().toString(36) + '.png';
      await g.core.invoke('ws_write', { path: name, content: url.split(',')[1], b64: true });
      toast('در ورک‌اسپیس ذخیره شد', 'ok');
    } catch (e) { toast(errMsg(e), 'error'); }
  });
  b.querySelector('img').addEventListener('load', autoScroll);
}

/** Image stored on the server (ai_files) — skeleton first, then the real image. */
const imageCache = new Map();
function setImageRef(holder, meta, content) {
  const b = bubOf(holder);
  if (meta.image_url && !meta.image_file_id) { setImage(holder, meta.image_url, ''); return; }
  const id = meta.image_file_id;
  if (imageCache.has(id)) { setImage(holder, imageCache.get(id), content || ''); return; }
  b.className = 'bub img-bub';
  b.innerHTML = `<div class="imgsk sk"><div>${icon('photo', 28)}<span>در حال بارگذاری تصویر…</span></div></div>`;
  call('file_get', 'POST', { id }).then((r) => {
    const url = r && r.file && r.file.content;
    if (!url) throw new Error('تصویر پیدا نشد');
    imageCache.set(id, url);
    setImage(holder, url, content || '');
  }).catch((e) => setError(holder, errMsg(e)));
}

/* ---- live streaming of the assistant reply ---- */
function streamState(holder) {
  if (!holder._stream) holder._stream = { text: '', raf: 0, last: 0 };
  return holder._stream;
}
function streamPaint(holder) {
  const st = holder._stream;
  if (!st) return; /* streaming already ended (final text rendered) */
  st.raf = 0;
  st.last = performance.now();
  const b = bubOf(holder);
  let part = st.text;
  if ((part.match(/```/g) || []).length % 2) part += '\n```';
  b.innerHTML = md(part);
  autoScroll();
}
function streamDelta(holder, text) {
  if (!text) return;
  const st = streamState(holder);
  const b = bubOf(holder);
  if (!b.classList.contains('streaming')) {
    b.className = 'bub md streaming caret';
    holder.classList.add('is-streaming');
    document.documentElement.classList.add('streaming');
  }
  st.text += text;
  b.dataset.raw = st.text;
  /* paint at most every ~45ms to stay smooth on long answers */
  if (!st.raf) {
    const wait = Math.max(0, 45 - (performance.now() - st.last));
    st.raf = setTimeout(() => requestAnimationFrame(() => streamPaint(holder)), wait);
  }
}
function streamReset(holder) {
  const st = streamState(holder);
  clearTimeout(st.raf); st.raf = 0;
  st.text = '';
  const b = bubOf(holder);
  b.dataset.raw = '';
  if (b.classList.contains('streaming')) { b.className = 'bub'; setTyping(holder); }
}
function streamedText(holder) { return holder && holder._stream ? holder._stream.text : ''; }
/** Ends streaming: renders the authoritative final text (no typewriter when already streamed). */
function streamEnd(holder, finalText) {
  const st = streamState(holder);
  clearTimeout(st.raf); st.raf = 0;
  holder.classList.remove('is-streaming');
  document.documentElement.classList.remove('streaming');
  const had = !!st.text;
  holder._stream = null;
  if (finalText == null) finalText = st.text;
  if (had) { setReply(holder, finalText, { instant: true }); return Promise.resolve(); }
  return setReply(holder, finalText);
}

/* ---- agent steps timeline ---- */
function stepsOf(holder) {
  let s = holder.querySelector('.steps');
  if (!s) {
    s = document.createElement('details');
    s.className = 'steps';
    s.open = true;
    s.innerHTML = `<summary><span class="steps-ic"><span class="spin" aria-hidden="true"></span></span><span class="steps-t">در حال کار…</span>${icon('chev-down', 16, 'chev')}</summary><ol class="tl"></ol>`;
    holder.insertBefore(s, holder.firstChild);
  }
  return s;
}
function stepSummary(s) {
  const all = s.querySelectorAll('.st:not(.run)').length;
  const bad = s.querySelectorAll('.st.bad').length;
  const running = s.querySelector('.st.run');
  s.classList.toggle('has-bad', bad > 0);
  const t = s.querySelector('.steps-t');
  if (running) t.innerHTML = `<b>${esc(running.querySelector('.st-h b').textContent)}</b> · در حال اجرا`;
  else if (s.classList.contains('done')) t.innerHTML = `<b>${fa(all)} مرحله</b> اجرا شد${bad ? ` · ${fa(bad)} خطا` : ''}`;
  else t.innerHTML = `<b>${fa(all)} مرحله</b> تا اینجا`;
}
/** t = {name, ok, summary, step, running} → <li> */
function addStep(holder, t) {
  const s = stepsOf(holder);
  const li = document.createElement('li');
  li.className = 'st ' + (t.running ? 'run' : t.ok ? 'ok' : 'bad');
  const ic = t.running ? '<span class="spin" aria-hidden="true"></span>' : icon(TOOL_ICON[t.name] || (t.ok ? 'check' : 'alert'), 16);
  li.innerHTML = `<span class="st-dot">${ic}</span><div class="st-b">
    <div class="st-h"><b>${esc(TOOL_LABEL[t.name] || t.name)}</b><code>${esc(t.name)}</code>${t.ok === false && !t.running ? `<span class="chip r">خطا</span>` : ''}${t.step ? `<span class="st-n">مرحلهٔ ${fa(t.step)}</span>` : ''}</div>
    ${t.summary ? `<div class="st-s">${esc(t.summary)}</div>` : ''}</div>`;
  const sm = li.querySelector('.st-s');
  if (sm) sm.addEventListener('click', () => sm.classList.toggle('full'));
  s.querySelector('.tl').appendChild(li);
  stepSummary(s);
  autoScroll();
  return li;
}
function removeStep(li) { const s = li.closest('.steps'); li.remove(); if (s) stepSummary(s); }
function finishSteps(holder, collapse = true) {
  const s = holder.querySelector('.steps');
  if (!s) return;
  s.classList.add('done');
  s.querySelector('.steps-ic').innerHTML = icon(s.querySelector('.st.bad') ? 'alert' : 'check', 14);
  stepSummary(s);
  if (collapse) s.open = false;
}

const Chat = {
  setTyping, setStatus, setReply, setError, setImage, setImageRef, addStep, removeStep, finishSteps, autoScroll, scrollToBottom, md,
  streamDelta, streamReset, streamEnd, streamedText, bindMsg, markLastBot, imageCache,
};

function setBusy(v, label) {
  busy = v;
  btnSend.classList.toggle('stop', v);
  btnSend.setAttribute('aria-label', v ? 'توقف' : 'ارسال');
  btnSend.title = v ? 'توقف' : 'ارسال';
  document.documentElement.classList.toggle('busy', v);
  if (!v) document.documentElement.classList.remove('streaming');
  chatDot.className = 'dot ' + (v ? 'busy' : 'g');
  chatSub.textContent = v ? (label || 'در حال فکر کردن…') : chatSub.dataset.base || 'آنلاین · kaixi';
  updateSendState();
}
/** Starts a chat turn (Net.Run) — the Stop button cancels it. */
function beginRun(holder, label) {
  const run = new Net.Run();
  run.holder = holder;
  currentRun = run;
  setBusy(true, label);
  return run;
}
function endRun(run) {
  if (currentRun === run) { currentRun = null; setBusy(false); }
}
function isCurrentRun(run) { return currentRun === run && !run.cancelled; }
function currentRunActive() { return !!currentRun; }
function updateSendState() {
  const has = chatInput.value.trim() || (window.KaixiAgent && KaixiAgent.hasPending());
  btnSend.disabled = !busy && !has;
}
function autoGrow() {
  chatInput.style.height = 'auto';
  chatInput.style.height = Math.min(chatInput.scrollHeight, 160) + 'px';
  updateSendState();
}
chatInput.addEventListener('input', autoGrow);
document.addEventListener('kaixi:attachments', updateSendState);

function setImageMode(v) {
  imageMode = v;
  const b = $('btn-image');
  b.classList.toggle('on', v);
  b.setAttribute('aria-pressed', v ? 'true' : 'false');
  $('mode-pill').hidden = !v;
  chatInput.placeholder = v ? 'توضیح تصویر مورد نظر…' : 'پیام خود را بنویسید…';
}
$('btn-image').addEventListener('click', () => { setImageMode(!imageMode); chatInput.focus(); });

/** Real stop: cancels the in-flight HTTP/stream on the Rust side and the agent session on the server. */
function stopRun() {
  const run = currentRun;
  if (!run) return;
  currentRun = null;
  setBusy(false);
  const h = run.holder;
  if (h) {
    h.querySelectorAll('.st.run').forEach((li) => removeStep(li));
    const partial = streamedText(h);
    if (partial) {
      streamEnd(h, partial);
      h.classList.add('was-stopped');
      const ts = h.querySelector('.meta .ts');
      if (ts && !h.querySelector('.stop-tag')) ts.insertAdjacentHTML('afterend', `<span class="stop-tag">${icon('stop', 11)} متوقف شد</span>`);
    } else if (!h.querySelector('.imgcard')) {
      const b = bubOf(h); b.className = 'bub stopped'; b.innerHTML = `${icon('stop', 14)} متوقف شد`;
    }
    finishSteps(h);
  }
  toast('متوقف شد', 'info');
  run.cancel().finally(() => { if (window.Conv) Conv.afterStop(run); });
}

$('chat-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (busy) { stopRun(); return; }
  const text = chatInput.value.trim();
  const hasAtt = !!(window.KaixiAgent && KaixiAgent.hasPending());
  if (!text && !hasAtt) return;
  chatInput.value = '';
  autoGrow();
  Conv.submit(text, { image: imageMode && !!text });
});

chatInput.addEventListener('keydown', (e) => {
  const sendOnEnter = !window.Prefs || Prefs.get().send_on_enter !== false;
  if (sendOnEnter && e.key === 'Enter' && !e.shiftKey && !e.isComposing && window.matchMedia('(min-width: 600px)').matches) {
    e.preventDefault(); $('chat-form').requestSubmit();
  }
});

/* suggestions */
document.querySelectorAll('#sugg .sg').forEach((s) => {
  s.addEventListener('click', () => {
    if (s.dataset.image) setImageMode(true);
    chatInput.value = s.dataset.q;
    autoGrow();
    chatInput.focus();
  });
});

/* history / clear — conversation-aware (convo.js); legacy servers keep the single history */
function loadHistory(silent) { return Conv.reload(silent); }
function clearChat() { return Conv.clearCurrent(); }
$('btn-history').addEventListener('click', () => Conv.openMenu());
$('btn-newchat').addEventListener('click', () => Conv.newChat());
$('btn-convs').addEventListener('click', () => Conv.openList());

/* =====================================================================
 *  Skeletons
 * ===================================================================== */
function skeletonRows(n) {
  return `<div aria-busy="true" aria-label="در حال بارگذاری">${Array.from({ length: n }, () => `<div class="sk-row"><div class="sk sk-av"></div><div class="sk-lines"><div class="sk sk-l w60"></div><div class="sk sk-l w80"></div></div></div>`).join('')}</div>`;
}
function skeletonCards(n) {
  return Array.from({ length: n }, () => `<div class="sk-card" aria-busy="true">${skeletonRows(1)}</div>`).join('');
}
function emptyBox(ic, title, sub) {
  return `<div class="emptybox"><span class="eic">${icon(ic, 24)}</span><b>${esc(title)}</b><span>${esc(sub)}</span></div>`;
}

/* =====================================================================
 *  Tools
 * ===================================================================== */
const TOOLS = [
  { k: 'search', name: 'جستجوی وب', desc: 'جستجو در اینترنت برای پاسخ‌های به‌روز', c: 'var(--info)', ic: 'search' },
  { k: 'time', name: 'ساعت', desc: 'زمان و تاریخ دقیق در هر منطقهٔ زمانی', c: 'var(--mint)', ic: 'clock' },
  { k: 'fetch', name: 'خواندن صفحه', desc: 'خواندن محتوای لینک و صفحهٔ وب', c: 'var(--primary)', ic: 'cloud' },
];
let toolsState = {}, toolsLoaded = false;
function renderTools() {
  const list = $('tools-list');
  list.innerHTML = '';
  let on = 0;
  TOOLS.forEach((t) => {
    const v = !!toolsState[t.k];
    if (v) on++;
    const row = document.createElement('div');
    row.className = 'row' + (v ? '' : ' off');
    row.innerHTML = `
      <span class="ric" style="--c:${t.c}">${icon(t.ic, 21)}</span>
      <div class="rt"><b id="tl-${t.k}">${t.name}</b><span>${t.desc}</span></div>
      <button type="button" class="tg${v ? ' on' : ''}" role="switch" aria-checked="${v}" aria-labelledby="tl-${t.k}"><i></i></button>`;
    row.querySelector('.tg').addEventListener('click', () => { toolsState[t.k] = !toolsState[t.k]; saveTools(); });
    list.appendChild(row);
  });
  $('tools-count').textContent = `${fa(on)} از ${fa(TOOLS.length)} ابزار فعال است`;
  $('tools-bar').style.width = Math.round((on / TOOLS.length) * 100) + '%';
  $('tools-dot').className = 'dot ' + (on ? 'g' : 'r');
  const all = on === TOOLS.length;
  $('tools-master').classList.toggle('on', all);
  $('tools-master').setAttribute('aria-checked', all ? 'true' : 'false');
}
async function loadTools() {
  if (!toolsLoaded) $('tools-list').innerHTML = skeletonRows(3);
  try {
    const r = await call('tools');
    toolsState = r.tools || { time: r.time, search: r.search, fetch: r.fetch };
    toolsLoaded = true;
    renderTools();
  } catch (e) { toast(errMsg(e), 'error'); $('tools-list').innerHTML = emptyBox('alert', 'بارگذاری نشد', errMsg(e)); }
}
async function saveTools() {
  renderTools();
  try { await call('tools', 'POST', { ...toolsState }); toast('ابزارها ذخیره شد', 'ok'); }
  catch (e) { toast(errMsg(e), 'error'); loadTools(); }
}
$('tools-master').addEventListener('click', () => {
  const allOn = TOOLS.every((t) => toolsState[t.k]);
  TOOLS.forEach((t) => { toolsState[t.k] = !allOn; });
  saveTools();
});
$('tools-refresh').addEventListener('click', loadTools);

/* =====================================================================
 *  Memory
 * ===================================================================== */
function memCount(taId, nId, barId, cap) {
  const n = $(taId).value.length;
  $(nId).textContent = fa(n);
  const bar = $(barId);
  bar.style.width = Math.min(100, Math.round((n / cap) * 100)) + '%';
  bar.classList.toggle('over', n > cap);
}
async function loadMemory() {
  try {
    const r = await call('memory');
    $('mem-memory').value = r.memory || '';
    $('mem-user').value = r.user_profile || '';
    memCount('mem-memory', 'mem-memory-n', 'mem-memory-bar', 2200);
    memCount('mem-user', 'mem-user-n', 'mem-user-bar', 1375);
    const when = r.updated_at ? new Date(r.updated_at) : null;
    const label = when && !isNaN(when) ? 'آخرین ویرایش: ' + when.toLocaleDateString('fa-IR', { month: 'short', day: 'numeric' }) + '، ' + fmtTime(r.updated_at) : 'آخرین ویرایش: —';
    $('mem-memory-edit').textContent = label;
    $('mem-user-edit').textContent = label;
  } catch (e) { toast(errMsg(e), 'error'); }
}
['mem-memory', 'mem-user'].forEach((id, i) => {
  $(id).addEventListener('input', () => memCount(id, id + '-n', id + '-bar', i === 0 ? 2200 : 1375));
});
$('mem-save').addEventListener('click', async () => {
  try {
    await call('memory', 'POST', { memory: $('mem-memory').value, user_profile: $('mem-user').value });
    $('mem-memory-edit').textContent = 'آخرین ویرایش: همین حالا';
    $('mem-user-edit').textContent = 'آخرین ویرایش: همین حالا';
    toast('حافظه ذخیره شد', 'ok');
  } catch (e) { toast(errMsg(e), 'error'); }
});
$('mem-reset').addEventListener('click', loadMemory);
$('memory-reload').addEventListener('click', loadMemory);

/* =====================================================================
 *  Skills
 * ===================================================================== */
/* Card glyphs: inline SVG icon + tint (no emoji fonts needed). */
const GLYPHS = [['file-text', 'var(--info)'], ['globe', 'var(--mint)'], ['code', 'var(--warn)'], ['tasks', 'var(--pink)'], ['memory', 'var(--primary)'], ['wand', 'var(--mint)'], ['sms', 'var(--info)'], ['skills', 'var(--warn)'], ['bolt', 'var(--primary)'], ['battery', 'var(--success)']];
function glyph(i, override) {
  const [ic, c] = override || GLYPHS[Math.abs(Number(i) || 0) % GLYPHS.length];
  return `<div class="emo" aria-hidden="true" style="--c:${c}">${icon(ic, 21)}</div>`;
}
let skillsAll = [], skillsFilter = 'all', skillsQuery = '', skillsLoaded = false;
function skillCard(s, i) {
  const on = !!s.enabled;
  const d = document.createElement('article');
  d.className = 'card' + (on ? '' : ' off');
  d.style.animationDelay = Math.min(i, 8) * 30 + 'ms';
  const steps = (String(s.content || '').match(/##\s*مرحله/g) || []).length;
  d.innerHTML = `
    <div class="ch">
      ${glyph(s.id)}
      <div class="cht"><b id="sk-${esc(s.id)}">${esc(s.name)}</b>
        <span class="chip ${on ? 'g' : 'r'}"><span class="dot ${on ? 'g' : 'r'}"></span>${on ? 'فعال' : 'غیرفعال'}${steps ? ` · ${fa(steps)} مرحله` : ''}</span></div>
      <button type="button" class="tg sm${on ? ' on' : ''}" role="switch" aria-checked="${on}" aria-labelledby="sk-${esc(s.id)}"><i></i></button>
    </div>
    <p class="card-p">${esc(s.description || String(s.content || '').slice(0, 160))}</p>
    <div class="cf"><span>${s.last_used ? 'استفاده: ' + esc(String(s.last_used).slice(0, 10)) : 'استفاده: —'}</span>
      <div class="acts">
        <button type="button" class="ia" data-edit aria-label="ویرایش ${esc(s.name)}">${icon('edit', 17)}</button>
        <button type="button" class="ia del" data-del aria-label="حذف ${esc(s.name)}">${icon('trash', 17)}</button>
      </div></div>`;
  d.querySelector('.tg').addEventListener('click', async () => {
    try { await call('skills', 'POST', { op: 'update', id: s.id, enabled: !s.enabled }); loadSkills(); }
    catch (e) { toast(errMsg(e), 'error'); }
  });
  d.querySelector('[data-edit]').addEventListener('click', () => editSkill(s));
  d.querySelector('[data-del]').addEventListener('click', async () => {
    if (!(await UI.confirm('حذف مهارت', `مهارت «<b>${esc(s.name)}</b>» حذف شود؟`, 'حذف کن', true, 'trash'))) return;
    try { await call('skills', 'POST', { op: 'delete', id: s.id }); loadSkills(); toast('حذف شد', 'ok'); }
    catch (e) { toast(errMsg(e), 'error'); }
  });
  return d;
}
function renderSkills() {
  const list = $('skills-list');
  list.innerHTML = '';
  const onN = skillsAll.filter((s) => s.enabled).length;
  const seg = $('skills-seg');
  seg.children[0].textContent = `همه (${fa(skillsAll.length)})`;
  seg.children[1].textContent = `فعال (${fa(onN)})`;
  seg.children[2].textContent = `غیرفعال (${fa(skillsAll.length - onN)})`;
  let rows = skillsAll;
  if (skillsFilter === 'on') rows = rows.filter((s) => s.enabled);
  if (skillsFilter === 'off') rows = rows.filter((s) => !s.enabled);
  if (skillsQuery) rows = rows.filter((s) => (s.name + ' ' + (s.description || '')).includes(skillsQuery));
  rows.forEach((s, i) => list.appendChild(skillCard(s, i)));
  if (!rows.length) list.innerHTML = skillsAll.length ? emptyBox('search', 'مهارتی پیدا نشد', 'فیلتر یا عبارت جستجو را تغییر بده.') : emptyBox('skills', 'هنوز مهارتی نساخته‌ای', 'با دکمهٔ «مهارت جدید» یک دستورالعمل مرحله‌ای بساز.');
}
async function loadSkills() {
  if (!skillsLoaded) $('skills-list').innerHTML = skeletonCards(3);
  try {
    const r = await call('skills');
    skillsAll = r.skills || [];
    skillsLoaded = true;
    renderSkills();
  } catch (e) { toast(errMsg(e), 'error'); }
}
$('skills-seg').addEventListener('click', (e) => {
  const sp = e.target.closest('button'); if (!sp) return;
  [...$('skills-seg').children].forEach((x) => { x.classList.toggle('on', x === sp); x.setAttribute('aria-selected', x === sp ? 'true' : 'false'); });
  skillsFilter = sp.dataset.f;
  renderSkills();
});
$('skills-search').addEventListener('click', () => {
  const bar = $('skills-searchbar');
  bar.hidden = !bar.hidden;
  $('skills-search').setAttribute('aria-expanded', bar.hidden ? 'false' : 'true');
  if (!bar.hidden) $('skills-q').focus();
  else { $('skills-q').value = ''; skillsQuery = ''; renderSkills(); }
});
$('skills-q').addEventListener('input', () => { skillsQuery = $('skills-q').value.trim(); renderSkills(); });
const SKILL_HELP = 'برای مهارت مرحله‌ای از سربرگ‌های «## مرحله ۱»، «## مرحله ۲» … استفاده کن.';
async function editSkill(s) {
  const v = await UI.form('ویرایش مهارت', [
    { id: 'name', label: 'نام مهارت', value: s.name, required: true },
    { id: 'description', label: 'توضیح', value: s.description || '' },
    { id: 'content', label: 'متن مهارت (SKILL.md)', value: s.content || '', type: 'textarea', required: true, help: SKILL_HELP },
  ], 'ذخیره', 'skills');
  if (!v) return;
  try {
    await call('skills', 'POST', { op: 'update', id: s.id, name: v.name.trim(), description: v.description.trim(), content: v.content });
    toast('ذخیره شد', 'ok'); loadSkills();
  } catch (e) { toast(errMsg(e), 'error'); }
}
$('skills-add').addEventListener('click', async () => {
  const v = await UI.form('مهارت جدید', [
    { id: 'name', label: 'نام مهارت', placeholder: 'مثلاً: خلاصهٔ مقاله', required: true },
    { id: 'description', label: 'توضیح (اختیاری)', placeholder: 'یک خط دربارهٔ کاربرد' },
    { id: 'content', label: 'متن مهارت (SKILL.md)', type: 'textarea', placeholder: '## مرحله ۱\n…', required: true, help: SKILL_HELP },
  ], 'ساخت مهارت', 'skills');
  if (!v) return;
  try {
    await call('skills', 'POST', { op: 'create', name: v.name.trim(), description: v.description.trim(), content: v.content });
    toast('مهارت ساخته شد', 'ok'); loadSkills();
  } catch (e) { toast(errMsg(e), 'error'); }
});

/* =====================================================================
 *  Providers
 * ===================================================================== */
let provs = [], provTest = { ms: null, ok: 0, total: 0 }, provLoaded = false;
function applyActiveProvider() {
  const act = provs.find((p) => p.enabled) || null;
  if (act) { chatSub.dataset.base = 'آنلاین · ' + (act.model || act.name); if (!busy) chatSub.textContent = chatSub.dataset.base; }
  syncSettings();
  return act;
}
function renderProviders() {
  const list = $('prov-list');
  list.innerHTML = '';
  provs.forEach((p, i) => {
    const on = !!p.enabled;
    const row = document.createElement('div');
    row.className = 'prow' + (on ? '' : ' off');
    row.dataset.id = p.id;
    row.innerHTML = `
      <span class="drag" aria-label="جابجایی" title="برای تغییر ترتیب بکشید">${icon('grip', 18)}</span>
      <span class="prio${i === 0 && on ? ' first' : ''}" aria-label="اولویت ${fa(i + 1)}">${fa(i + 1)}</span>
      <button type="button" class="pt" aria-label="ویرایش ${esc(p.name)}"><b><span class="dot ${on ? 'g' : 'r'}"></span><span class="nm" dir="auto">${esc(p.name)}</span>${p.vision ? `<span class="vis" title="vision">${icon('eye', 12)}</span>` : ''}</b><span class="mchip">${esc(p.model || '—')}</span></button>
      <button type="button" class="test">${icon('play', 12)} تست</button>
      <button type="button" class="tg sm${on ? ' on' : ''}" role="switch" aria-checked="${on}" aria-label="فعال بودن ${esc(p.name)}"><i></i></button>`;
    row.querySelector('.test').addEventListener('click', (e) => { e.stopPropagation(); testProv(row.querySelector('.test'), p); });
    row.querySelector('.pt').addEventListener('click', () => fillProv(p));
    row.querySelector('.tg').addEventListener('click', async () => {
      try { await call('providers', 'POST', { op: 'update', id: p.id, enabled: !p.enabled }); loadProviders(); }
      catch (err) { toast(errMsg(err), 'error'); }
    });
    list.appendChild(row);
  });
  const act = applyActiveProvider();
  $('active-name').textContent = act ? act.name : 'legacy (Apinex)';
  $('active-model').textContent = act ? (act.model || '—') : 'پیش‌فرض';
  $('st-lat').innerHTML = provTest.ms != null ? fa(provTest.ms) + '<small>ms</small>' : '—';
  $('st-ok').textContent = provTest.total ? fa(Math.round((provTest.ok / provTest.total) * 100)) + '٪' : '—';
  $('st-backup').textContent = fa(provs.filter((p) => p.enabled).length);
  if (!provs.length) list.innerHTML = `<div class="sk-row">${emptyBox('providers', 'جدول خالی است', 'پیش‌فرض legacy (Apinex) استفاده می‌شود.')}</div>`;
}
async function loadProviders() {
  if (!provLoaded) $('prov-list').innerHTML = skeletonRows(3);
  try {
    const r = await call('providers');
    provs = r.providers || [];
    provLoaded = true;
    renderProviders();
  } catch (e) { toast(errMsg(e), 'error'); }
}
async function testProv(btn, p) {
  const old = btn.innerHTML;
  btn.innerHTML = '<span class="spin"></span> تست';
  btn.disabled = true;
  try {
    const r = await call('providers', 'POST', { op: 'test', id: p.id });
    provTest.total++;
    if (r.result && r.result.ok) {
      provTest.ok++; provTest.ms = r.result.ms;
      toast(`سالم (${fa(r.result.ms)}ms): ${(r.result.sample || '').slice(0, 40)}`, 'ok');
    } else toast((r.result && r.result.error) || 'ناموفق', 'error');
  } catch (e) { provTest.total++; toast(errMsg(e), 'error'); }
  btn.innerHTML = old;
  btn.disabled = false;
  loadProviders();
}
/* drag to reorder */
let dragRow = null;
$('prov-list').addEventListener('pointerdown', (e) => {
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
  const ids = [...$('prov-list').querySelectorAll('.prow')].map((r) => Number(r.dataset.id));
  try { await call('providers', 'POST', { op: 'reorder', ids }); toast('ترتیب ذخیره شد', 'ok'); loadProviders(); }
  catch (e) { toast(errMsg(e), 'error'); }
});
/* form */
const provForm = $('prov-form');
const provVision = $('prov-vision');
provVision.addEventListener('click', () => { provVision.classList.toggle('on'); provVision.setAttribute('aria-checked', provVision.classList.contains('on')); });
function fillProv(p) {
  if (!$('prov-id-holder')) { const h = document.createElement('input'); h.type = 'hidden'; h.id = 'prov-id-holder'; provForm.appendChild(h); }
  $('prov-id-holder').value = p.id;
  $('prov-name').value = p.name || '';
  $('prov-base').value = p.base_url || '';
  $('prov-key').value = p.api_key || '';
  $('prov-model').value = p.model || '';
  provVision.classList.toggle('on', !!p.vision);
  provVision.setAttribute('aria-checked', !!p.vision);
  $('prov-submit-t').textContent = 'ذخیرهٔ تغییرات';
  $('prov-form-title').textContent = 'ویرایش «' + (p.name || '') + '»';
  $('prov-editrow').hidden = false;
  provForm.classList.add('editing');
  provForm.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'center' });
}
function provResetForm() {
  provForm.reset();
  provVision.classList.remove('on');
  provVision.setAttribute('aria-checked', 'false');
  const h = $('prov-id-holder');
  if (h) h.value = '';
  $('prov-submit-t').textContent = 'افزودن provider';
  $('prov-form-title').textContent = 'افزودن provider';
  $('prov-editrow').hidden = true;
  provForm.classList.remove('editing');
}
$('prov-cancel').addEventListener('click', provResetForm);
$('prov-del').addEventListener('click', async () => {
  const h = $('prov-id-holder');
  if (!h || !h.value) return;
  if (!(await UI.confirm('حذف provider', `«<b>${esc($('prov-name').value)}</b>» از زنجیره حذف شود؟`, 'حذف کن', true, 'trash'))) return;
  try { await call('providers', 'POST', { op: 'delete', id: Number(h.value) }); provResetForm(); loadProviders(); toast('حذف شد', 'ok'); }
  catch (e) { toast(errMsg(e), 'error'); }
});
provForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const h = $('prov-id-holder');
  const id = h ? h.value : '';
  const body = {
    name: $('prov-name').value.trim(),
    base_url: $('prov-base').value.trim(),
    api_key: $('prov-key').value.trim(),
    model: $('prov-model').value.trim(),
    vision: provVision.classList.contains('on'),
  };
  if (!body.name || !body.base_url || !body.model) { toast('نام، base_url و مدل لازم است', 'error'); provForm.classList.add('nudge'); setTimeout(() => provForm.classList.remove('nudge'), 320); return; }
  try {
    if (id) await call('providers', 'POST', { op: 'update', id: Number(id), ...body });
    else await call('providers', 'POST', { op: 'create', ...body });
    provResetForm();
    toast('ذخیره شد', 'ok');
    loadProviders();
  } catch (e2) { toast(errMsg(e2), 'error'); }
});
$('prov-refresh').addEventListener('click', loadProviders);

/* =====================================================================
 *  Tasks
 * ===================================================================== */
let tasksAll = [], tasksLoaded = false;
const taskBad = (t) => !!t.last_run && /❌|خطا|error/i.test(String(t.last_output || ''));
function taskStatus(t) {
  if (!t.last_run) return { cls: 'n', ic: 'clock', text: 'هنوز اجرا نشده' };
  const d = new Date(t.last_run);
  const when = isNaN(d) ? fa(String(t.last_run).slice(5, 16).replace('T', ' '))
    : d.toLocaleDateString('fa-IR', { month: 'short', day: 'numeric' }) + '، ' + fa(String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'));
  return taskBad(t) ? { cls: 'r', ic: 'x', text: 'خطا · ' + when } : { cls: 'g', ic: 'check', text: 'موفق · ' + when };
}
function renderTasks() {
  const list = $('tasks-list');
  list.innerHTML = '';
  const today = new Date().toISOString().slice(0, 10);
  $('tk-on').textContent = fa(tasksAll.filter((t) => t.enabled).length);
  $('tk-today').textContent = fa(tasksAll.filter((t) => String(t.last_run || '').startsWith(today)).length);
  $('tk-err').textContent = fa(tasksAll.filter(taskBad).length);
  tasksAll.forEach((t, i) => {
    const on = !!t.enabled;
    const st = taskStatus(t);
    const d = document.createElement('article');
    d.className = 'card task' + (on ? '' : ' off');
    d.style.animationDelay = Math.min(i, 8) * 30 + 'ms';
    d.innerHTML = `
      <div class="ch">
        ${glyph(i + 3, /باتری|battery/i.test(t.name) ? ['battery', 'var(--success)'] : /خبر|اخبار|news/i.test(t.name) ? ['globe', 'var(--info)'] : null)}
        <div class="cht"><b id="tk-${esc(t.id)}">${esc(t.name)}</b>
          <span class="schip">${icon('clock', 12)} ${esc(t.schedule)}</span></div>
        <button type="button" class="tg${on ? ' on' : ''}" role="switch" aria-checked="${on}" aria-labelledby="tk-${esc(t.id)}"><i></i></button>
      </div>
      ${t.last_output ? `<div class="task-out" dir="auto">${esc(String(t.last_output).slice(0, 240))}</div>` : ''}
      <div class="cf">
        <span class="run ${st.cls}">${icon(st.ic, 13)} ${st.text}</span>
        <div class="acts">
          <button type="button" class="runbtn" data-run aria-label="اجرای الان ${esc(t.name)}">${icon('play', 12)} اجرا</button>
          <button type="button" class="ia" data-edit aria-label="ویرایش ${esc(t.name)}">${icon('edit', 17)}</button>
          <button type="button" class="ia del" data-del aria-label="حذف ${esc(t.name)}">${icon('trash', 17)}</button>
        </div>
      </div>`;
    d.querySelector('.tg').addEventListener('click', async () => {
      try { await call('tasks', 'POST', { op: 'update', id: t.id, enabled: !t.enabled }); loadTasks(); }
      catch (e) { toast(errMsg(e), 'error'); }
    });
    const runBtn = d.querySelector('[data-run]');
    runBtn.addEventListener('click', async () => {
      runBtn.disabled = true; runBtn.innerHTML = '<span class="spin"></span> اجرا';
      try {
        const r = await call('tasks', 'POST', { op: 'run', id: t.id });
        toast('اجرا شد', 'ok');
        if (window.KaixiAgent) KaixiAgent.notify('⏰ ' + t.name, String(r.output || '').slice(0, 160));
        loadTasks();
      } catch (e) { toast(errMsg(e), 'error'); runBtn.disabled = false; runBtn.innerHTML = `${icon('play', 12)} اجرا`; }
    });
    d.querySelector('[data-edit]').addEventListener('click', () => editTask(t));
    d.querySelector('[data-del]').addEventListener('click', async () => {
      if (!(await UI.confirm('حذف تسک', `تسک «<b>${esc(t.name)}</b>» حذف شود؟`, 'حذف کن', true, 'trash'))) return;
      try { await call('tasks', 'POST', { op: 'delete', id: t.id }); loadTasks(); toast('حذف شد', 'ok'); }
      catch (e) { toast(errMsg(e), 'error'); }
    });
    list.appendChild(d);
  });
  if (!tasksAll.length) list.innerHTML = emptyBox('tasks', 'وظیفه‌ای ثبت نشده', 'با «تسک جدید» یک کار زمان‌بندی‌شده بساز.');
}
async function loadTasks() {
  if (!tasksLoaded) $('tasks-list').innerHTML = skeletonCards(3);
  try {
    const r = await call('tasks');
    tasksAll = r.tasks || [];
    tasksLoaded = true;
    renderTasks();
  } catch (e) { toast(errMsg(e), 'error'); }
}
const TASK_FIELDS = (t = {}) => [
  { id: 'name', label: 'نام تسک', value: t.name || '', placeholder: 'مثلاً: گزارش باتری', required: true },
  { id: 'schedule', label: 'زمان‌بندی', value: t.schedule || '', placeholder: 'هر ۵ دقیقه / هر روز ۹:۰۰', required: true },
  { id: 'instruction', label: 'دستور اجرا', value: t.instruction || '', type: 'textarea', placeholder: 'سطح باتری را گزارش کن', required: true },
];
async function editTask(t) {
  const v = await UI.form('ویرایش تسک', TASK_FIELDS(t), 'ذخیره', 'tasks');
  if (!v) return;
  try {
    await call('tasks', 'POST', { op: 'update', id: t.id, name: v.name.trim(), schedule: v.schedule.trim(), instruction: v.instruction.trim() });
    toast('ذخیره شد', 'ok'); loadTasks();
  } catch (e) { toast(errMsg(e), 'error'); }
}
$('tasks-add').addEventListener('click', async () => {
  const v = await UI.form('تسک جدید', TASK_FIELDS(), 'ساخت تسک', 'tasks');
  if (!v) return;
  try {
    await call('tasks', 'POST', { op: 'create', name: v.name.trim(), schedule: v.schedule.trim(), instruction: v.instruction.trim() });
    toast('تسک ساخته شد', 'ok'); loadTasks();
  } catch (e) { toast(errMsg(e), 'error'); }
});
$('tasks-refresh').addEventListener('click', loadTasks);

/* =====================================================================
 *  Settings
 * ===================================================================== */
function syncSettings() {
  syncThemeUI();
  const act = provs.find((p) => p.enabled);
  $('set-prov-name').textContent = act ? act.name : 'legacy (Apinex)';
  $('set-prov-model').textContent = act ? (act.model || '—') + (act.vision ? ' · vision' : '') : 'پیش‌فرض سرور';
}
$('set-provider').addEventListener('click', () => switchTab('providers'));
$('set-history').addEventListener('click', () => Conv.openList());
$('set-clear').addEventListener('click', clearChat);
$('set-export').addEventListener('click', () => Conv.exportChat());
$('set-delete-all').addEventListener('click', () => Conv.deleteAll());
$('set-onboarding').addEventListener('click', () => Onboarding.show());

/* =====================================================================
 *  Onboarding (first run)
 * ===================================================================== */
const Onboarding = (function () {
  const el = $('onboarding');
  const track = $('onb-track');
  const dots = [...$('onb-dots').children];
  const next = $('onb-next');
  let i = 0;
  const N = dots.length;
  function go(n) {
    i = Math.max(0, Math.min(N - 1, n));
    track.style.transform = `translateX(${i * 100}%)`; /* RTL: slides flow right→left */
    dots.forEach((d, k) => d.classList.toggle('on', k === i));
    next.textContent = i === N - 1 ? 'شروع کنیم' : 'بعدی';
    track.querySelectorAll('.onb-slide').forEach((s, k) => s.setAttribute('aria-hidden', k === i ? 'false' : 'true'));
  }
  function done() {
    try { localStorage.setItem('kaixi.onboarded', '1'); } catch (_) { /* ignore */ }
    const nm = $('onb-name-in') ? $('onb-name-in').value.trim() : '';
    if (nm && window.Prefs) Prefs.set({ name: nm });
    if (reduceMotion()) el.hidden = true;
    else { el.classList.add('closing'); setTimeout(() => { el.hidden = true; el.classList.remove('closing'); }, 300); }
    if (isWide()) setTimeout(() => chatInput.focus({ preventScroll: true }), 320);
  }
  function show() {
    syncThemeUI(); go(0); el.hidden = false; el.focus({ preventScroll: true });
    if ($('onb-name-in') && window.Prefs) $('onb-name-in').value = Prefs.get().name || '';
  }
  next.addEventListener('click', () => (i === N - 1 ? done() : go(i + 1)));
  $('onb-skip').addEventListener('click', done);
  /* swipe */
  let sx = null;
  el.addEventListener('pointerdown', (e) => { sx = e.target.closest('input, .seg') ? null : e.clientX; });
  el.addEventListener('pointerup', (e) => {
    if (sx == null) return;
    const dx = e.clientX - sx; sx = null;
    if (Math.abs(dx) > 50) go(i + (dx > 0 ? 1 : -1)); /* RTL: swipe right = next */
  });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') go(i + 1);
    if (e.key === 'ArrowRight') go(i - 1);
    if (e.key === 'Escape') done();
  });
  return { show, done, go };
})();

/* =====================================================================
 *  Boot
 * ===================================================================== */
/* runs after every script (convo.js, fx.js) has loaded */
document.addEventListener('DOMContentLoaded', async function boot() {
  syncThemeUI();
  autoGrow();
  updateEmpty();
  let seen = null;
  try { seen = localStorage.getItem('kaixi.onboarded'); } catch (_) { /* ignore */ }
  if (!seen) Onboarding.show();
  try { await Conv.init(); } catch (e) { /* offline — empty state stays */ }
  try {
    const r = await call('providers');
    provs = r.providers || [];
    applyActiveProvider();
  } catch (e) { /* silent */ }
});
`````

## فایل 16: `kaixi-tauri/dist/agent.js` (جایگزینی کامل)

`````javascript
/* Kaixi v3 — agent client (streaming) · attachments · workspace · device access.
 * Loaded after app.js (uses: g, call, toast, errMsg, fa, esc, icon, onPress, UI, Chat, Net,
 * setBusy, TOOL_LABEL, messagesEl, renderMsg). Plain JS, no framework. */
(function () {
  'use strict';

  const invoke = (cmd, args) => g.core.invoke(cmd, args || {});
  const MAX_FILES = 3;
  const MAX_BYTES = 5 * 1024 * 1024;
  const VALUE_CAP = 8000; // chars of a local tool result sent back to the server

  /* ================================================================
   *  File helpers + viewer
   * ================================================================ */
  function b64ToText(b64) {
    try {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new TextDecoder('utf-8').decode(bytes);
    } catch (_) { return ''; }
  }
  function fmtSize(n) {
    n = Number(n) || 0;
    if (n < 1024) return fa(n) + ' بایت';
    if (n < 1024 * 1024) return fa((n / 1024).toFixed(1)) + ' ک.ب';
    return fa((n / 1024 / 1024).toFixed(1)) + ' م.ب';
  }
  const isHtml = (f) => /html/i.test(f.mime || '') || /\.html?$/i.test(f.name || '');
  const isImage = (f) => /^image\//i.test(f.mime || '') || /\.(png|jpe?g|gif|webp)$/i.test(f.name || '');
  const isPdf = (f) => /pdf/i.test(f.mime || '') || /\.pdf$/i.test(f.name || '');
  const isTextLike = (f) => /^text\/|json|xml|csv|markdown/i.test(f.mime || '') || /\.(txt|md|csv|json|xml|log|html?|js|css)$/i.test(f.name || '');
  const ext = (name) => { const m = String(name || '').match(/\.([a-z0-9]{1,5})$/i); return m ? m[1].toLowerCase() : ''; };

  /** Icon + tint for a file type (used by chips and workspace rows). */
  function fileKind(f) {
    if (f.is_dir) return { ic: 'folder', c: 'var(--primary)' };
    if (isImage(f)) return { ic: 'photo', c: 'var(--pink)' };
    if (isPdf(f)) return { ic: 'file-text', c: 'var(--danger)' };
    if (isHtml(f) || /\.(js|css|json|xml|py|rs|kt|ts)$/i.test(f.name || '')) return { ic: 'code', c: 'var(--warn)' };
    if (isTextLike(f)) return { ic: 'file-text', c: 'var(--info)' };
    return { ic: 'file', c: 'var(--text-2)' };
  }

  /** Viewer: HTML in a sandboxed iframe, image as data URL, text/CSV in <pre>. */
  function openViewer(f) {
    let body;
    let text = f.text != null ? f.text : (f.content_b64 && isTextLike(f) ? b64ToText(f.content_b64) : null);
    if (text == null && typeof f.content === 'string' && !String(f.content).startsWith('data:')) text = f.content;
    const dataUrl = f.dataUrl || (typeof f.content === 'string' && f.content.startsWith('data:') ? f.content : null) ||
      (f.content_b64 && isImage(f) ? `data:${f.mime || 'image/jpeg'};base64,${f.content_b64}` : null);

    if (isHtml(f) && text != null) body = '<iframe class="viewer" sandbox="allow-scripts" title="پیش‌نمایش HTML"></iframe>';
    else if (isImage(f) && dataUrl) body = `<img class="viewer-img" src="${esc(dataUrl)}" alt="${esc(f.name)}">`;
    else if (text != null) body = `<pre class="viewer-pre">${esc(text)}</pre>`;
    else body = `<div class="emptybox"><span class="eic">${icon(fileKind(f).ic, 24)}</span><b>پیش‌نمایش ممکن نیست</b><span>این نوع فایل (${esc(f.mime || ext(f.name) || '?')}) در اپ نمایش داده نمی‌شود.</span></div>`;

    const c = UI.open(`${UI.head(f.name || 'فایل', fileKind(f).ic)}
      <div class="mb">${body}</div>
      <div class="mfoot"><span dir="ltr">${esc(f.mime || '')}</span><span>${f.size != null ? fmtSize(f.size) : ''}</span></div>`, { label: f.name || 'فایل' });
    const fr = c.querySelector('iframe.viewer');
    if (fr) fr.srcdoc = text;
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
   *  Attachments (📎 tap = pick files · long-press = camera)
   * ================================================================ */
  const chipsEl = document.getElementById('att-chips');
  const fileCache = new Map(); // name -> {name,mime,size,content_b64|text|content}
  let pending = [];

  function thumbHtml(f) {
    if (isImage(f) && f.content_b64) return `<span class="thumb"><img src="data:${esc(f.mime || 'image/jpeg')};base64,${f.content_b64}" alt=""></span>`;
    const k = fileKind(f);
    return `<span class="thumb" style="color:${k.c};background:color-mix(in srgb,${k.c} 14%,transparent)">${ext(f.name) || icon(k.ic, 16)}</span>`;
  }

  function renderChips() {
    chipsEl.innerHTML = '';
    chipsEl.hidden = !pending.length;
    pending.forEach((f, i) => {
      const c = document.createElement('div');
      c.className = 'achip';
      c.setAttribute('role', 'button');
      c.tabIndex = 0;
      c.setAttribute('aria-label', 'پیش‌نمایش ' + f.name);
      c.innerHTML = `${thumbHtml(f)}<span class="ainfo"><span class="an">${esc(f.name)}</span><small>${fmtSize(f.size)}</small></span><button type="button" class="ax" aria-label="حذف پیوست ${esc(f.name)}">${icon('x', 14)}</button>`;
      c.addEventListener('click', (e) => { if (!e.target.closest('.ax')) openViewer(f); });
      c.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === c) openViewer(f); });
      c.querySelector('.ax').addEventListener('click', () => { pending.splice(i, 1); renderChips(); });
      chipsEl.appendChild(c);
    });
    document.dispatchEvent(new CustomEvent('kaixi:attachments', { detail: { count: pending.length } }));
  }

  function addFiles(list) {
    for (const f of list || []) {
      if (!f) continue;
      if (pending.length >= MAX_FILES) { toast(`حداکثر ${fa(MAX_FILES)} پیوست`, 'error'); break; }
      if (Number(f.size) > MAX_BYTES) { toast(`«${f.name}» بیشتر از ۵ مگابایت است`, 'error'); continue; }
      pending.push({ name: f.name, mime: f.mime || 'application/octet-stream', size: Number(f.size) || 0, content_b64: f.content_b64 });
    }
    renderChips();
  }

  async function pickAttachments() {
    try { const r = await invoke('device', { method: 'pickFiles', args: { multiple: true } }); addFiles(r.files); }
    catch (e) { toast(errMsg(e), 'error'); }
  }
  async function captureAttachment() {
    try { const r = await invoke('device', { method: 'cameraCapture', args: {} }); addFiles([r]); }
    catch (e) { toast(errMsg(e), 'error'); }
  }
  onPress(document.getElementById('btn-attach'), { onTap: pickAttachments, onLong: captureAttachment, ms: 650 });

  /** Adds clickable attachment chips to a message element. names: [string | {name,id}] */
  function decorate(msgEl, names) {
    if (!names || !names.length) return;
    const old = msgEl.querySelector('.attchips.inmsg');
    if (old) old.remove();
    const wrap = document.createElement('div');
    wrap.className = 'attchips inmsg';
    names.forEach((n) => {
      const name = n.name || n;
      const cached = fileCache.get(name) || { name };
      const c = document.createElement('button');
      c.type = 'button';
      c.className = 'achip';
      c.setAttribute('aria-label', 'مشاهدهٔ پیوست ' + name);
      c.innerHTML = `${thumbHtml(cached)}<span class="ainfo"><span class="an">${esc(name)}</span>${cached.size ? `<small>${fmtSize(cached.size)}</small>` : ''}</span>`;
      c.addEventListener('click', async () => {
        if (fileCache.has(name)) return openViewer(fileCache.get(name));
        if (n.id) {
          try {
            const r = await call('file_get', 'POST', { id: n.id });
            fileCache.set(name, r.file);
            return openViewer(r.file);
          } catch (e) { return toast(errMsg(e), 'error'); }
        }
        toast('پیش‌نمایش فقط برای فایل‌های همین نشست در دسترس است', 'info');
      });
      wrap.appendChild(c);
    });
    msgEl.insertBefore(wrap, msgEl.querySelector('.meta'));
  }

  /** Splits "[پیوست: name]" tags out of a stored message. */
  function splitTags(content) {
    const names = [];
    const text = String(content || '').replace(/\[پیوست:\s*([^\]]+)\]/g, (_, n) => { names.push(n.trim()); return ''; }).trim();
    return { text, names };
  }

  /* ================================================================
   *  Agent / chat turn: streaming (agent_stream · chat_stream) with
   *  fallback to the classic JSON actions (agent · chat), local tools,
   *  conversations, regenerate / edit, and real cancellation.
   * ================================================================ */
  function newSessionId() {
    return 'app_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  }
  /* kept for API compatibility (v2 stored one session for every message) */
  function resetSession() { try { localStorage.removeItem('kaixi.session'); } catch (_) { /* ignore */ } }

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
        const ok = await UI.confirm('حذف فایل', `دستیار می‌خواهد <b dir="ltr">${esc(a.path || '')}</b> را از ورک‌اسپیس حذف کند.`, 'حذف کن', true, 'trash');
        if (!ok) throw new Error('کاربر حذف را رد کرد');
        const r = await invoke('ws_delete', { path: String(a.path || '') });
        if (window.KaixiWS) KaixiWS.refreshIfOpen();
        return r;
      }
      case 'device_contacts': return dev('contacts', { query: a.query || '', limit: a.limit || 50 });
      case 'device_info': return dev('deviceInfo');
      case 'device_location': {
        const ok = await UI.confirm('ارسال موقعیت', 'دستیار می‌خواهد موقعیت فعلی گوشی را بخواند و برای پاسخ به سرور بفرستد.', 'اجازه بده', false, 'pin');
        if (!ok) throw new Error('کاربر ارسال موقعیت را رد کرد');
        return dev('location');
      }
      case 'device_sms_read': return dev('smsRead', { limit: a.limit || 10 });
      case 'device_sms_send': {
        const ok = await UI.confirm('ارسال پیامک',
          `گیرنده: <b dir="ltr">${esc(a.to || '')}</b><pre class="viewer-pre" dir="auto">${esc(a.body || '')}</pre>`, 'ارسال پیامک', true, 'sms');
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

  const streamWanted = () => (!window.Prefs || Prefs.get().stream !== false) && Net.canStream();
  const cancelledError = () => Object.assign(new Error('متوقف شد'), { cancelled: true, __net: true });

  /**
   * Runs one streaming request and dispatches its SSE events.
   * Returns {done, pending, error, events}.
   */
  async function streamOnce(action, body, ctx) {
    const out = { done: null, pending: null, error: null, events: 0 };
    const id = ctx.run.id();
    try {
      await Net.stream(action, body, {
        id,
        onEvent: (ev) => {
          out.events++;
          if (ctx.run.cancelled) return;
          handleEvent(ev, ctx, out);
        },
      });
    } finally {
      ctx.run.release(id);
    }
    return out;
  }

  function handleEvent(ev, ctx, out) {
    const h = ctx.holder;
    switch (ev.type) {
      case 'conversation': if (ctx.onMeta) ctx.onMeta({ conversation: ev.conversation }); break;
      case 'user_message': if (ctx.onMeta) ctx.onMeta({ user_message: ev.message }); break;
      case 'status': {
        const li = Chat.addStep(h, { name: ev.tool, running: true, summary: 'در حال اجرا…' });
        (ctx.running[ev.tool] = ctx.running[ev.tool] || []).push(li);
        setBusy(true, `در حال اجرای «${TOOL_LABEL[ev.tool] || ev.tool}»…`);
        break;
      }
      case 'step': {
        const t = ev.step || {};
        const list = ctx.running[t.name];
        if (list && list.length) Chat.removeStep(list.shift());
        Chat.addStep(h, t);
        ctx.shown++;
        setBusy(true, 'در حال فکر کردن…');
        break;
      }
      case 'delta':
        if (!ctx.streamedOnce) { ctx.streamedOnce = true; setBusy(true, 'در حال نوشتن…'); }
        Chat.streamDelta(h, ev.text);
        break;
      case 'reset': Chat.streamReset(h); break;
      case 'pending': out.pending = ev; break;
      case 'done': out.done = ev; break;
      case 'title': if (ctx.onMeta) ctx.onMeta({ title: ev.title, conversation_id: ev.conversation_id }); break;
      case 'final': if (ctx.onMeta && ev.conversation) ctx.onMeta({ conversation: ev.conversation }); break;
      case 'error': out.error = ev; break;
      default: break;
    }
  }

  /** Runs the local tools of a pending agent response (with confirmations). */
  async function runPending(pend, ctx) {
    const results = [];
    for (const c of pend.local_calls || []) {
      if (ctx.run.cancelled) throw cancelledError();
      const li = Chat.addStep(ctx.holder, { name: c.name, running: true, summary: 'روی گوشی اجرا می‌شود…' });
      setBusy(true, `در حال اجرای «${TOOL_LABEL[c.name] || c.name}» روی گوشی…`);
      try {
        results.push({ id: c.id, ok: true, value: clip(await runLocal(c)) });
      } catch (e) {
        results.push({ id: c.id, ok: false, error: errMsg(e) });
      }
      Chat.removeStep(li); /* the server trace reports the real outcome */
    }
    if (ctx.run.cancelled) throw cancelledError();
    return results;
  }

  /**
   * One chat turn.
   * opts: {text, holder, run, conversationId, mode:'agent'|'chat', regenerate, editMessageId, onMeta}
   * Resolves with the final server result ({reply, trace, user_message, assistant_message, ...}).
   */
  async function send(opts) {
    if (typeof opts === 'string') opts = { text: opts, holder: arguments[1], run: arguments[2] }; /* v2 signature */
    const { holder, run } = opts;
    const text = opts.text || '';
    const atts = opts.regenerate || opts.editMessageId ? [] : pending.slice();
    if (!opts.regenerate && !opts.editMessageId) { pending = []; renderChips(); }
    atts.forEach((f) => fileCache.set(f.name, f));
    const sid = newSessionId();
    run.sessionId = sid;

    await Net.probe(); /* cached; re-probes when the boot probe ran offline */
    const convMode = Net.has('conversations');
    const mode = opts.mode === 'chat' && !atts.length ? 'chat' : 'agent';
    const body = { text, session_id: sid };
    if (atts.length) body.attachments = atts.map((f) => ({ name: f.name, mime: f.mime, size: f.size, content_b64: f.content_b64 }));
    if (convMode) {
      if (opts.conversationId) body.conversation_id = opts.conversationId;
      else body.new_conversation = true;
      if (opts.regenerate) body.regenerate = true;
      if (opts.editMessageId) body.edit_message_id = opts.editMessageId;
    }
    const ctx = { holder, run, onMeta: opts.onMeta, running: {}, shown: 0, streamedOnce: false };
    const showTrace = (trace) => {
      (trace || []).slice(ctx.shown).forEach((t) => Chat.addStep(holder, t));
      ctx.shown = Math.max(ctx.shown, (trace || []).length);
    };
    const meta = (r) => {
      if (!ctx.onMeta || !r) return;
      if (r.conversation) ctx.onMeta({ conversation: r.conversation });
      else if (r.conversation_id) ctx.onMeta({ conversation: { id: r.conversation_id } });
      if (r.user_message) ctx.onMeta({ user_message: r.user_message });
    };

    let useStream = streamWanted() && Net.has(mode === 'chat' ? 'stream' : 'agent_stream');
    let r = null;

    /* ---- first request ---- */
    if (useStream) {
      try {
        const out = await streamOnce(mode === 'chat' ? 'chat_stream' : 'agent_stream', body, ctx);
        if (run.cancelled) throw cancelledError();
        if (out.error) throw Object.assign(new Error(out.error.error || 'خطا'), { __net: true, status: out.error.status });
        r = out.done || out.pending;
        if (!r) throw Object.assign(new Error('پاسخ کامل از سرور نرسید'), { __net: true, incomplete: true, events: out.events });
      } catch (e) {
        if (run.cancelled || e.cancelled) throw cancelledError();
        /* Streaming unavailable (old server / no Channel) and nothing happened yet -> classic request. */
        if ((e.noStream || e.unknownAction || (e.status === 404 && !e.events)) && !e.events) useStream = false;
        else throw e;
      }
    }
    if (!useStream && !r) {
      const id = run.id();
      try {
        r = await call(mode === 'chat' ? 'chat' : 'agent', 'POST', body, { id });
      } finally { run.release(id); }
      if (run.cancelled) throw cancelledError();
      if (r.ok === false) throw new Error(r.error || 'خطا');
      meta(r);
      showTrace(r.trace);
    }

    /* ---- local tool round trips ---- */
    let guard = 0;
    while (r && r.pending && guard++ < 8) {
      meta(r);
      if (!useStream) showTrace(r.trace);
      const results = await runPending(r, ctx);
      Chat.setTyping(holder);
      setBusy(true, 'در حال فکر کردن…');
      const stepBody = { session_id: r.session_id || sid, results };
      if (useStream) {
        const out = await streamOnce('agent_step_stream', stepBody, ctx);
        if (run.cancelled) throw cancelledError();
        if (out.error) throw Object.assign(new Error(out.error.error || 'خطا'), { __net: true });
        r = out.done || out.pending;
        if (!r) throw Object.assign(new Error('پاسخ کامل از سرور نرسید'), { __net: true });
      } else {
        const id = run.id();
        try { r = await call('agent_step', 'POST', stepBody, { id }); } finally { run.release(id); }
        if (run.cancelled) throw cancelledError();
        if (r.ok === false) throw new Error(r.error || 'خطا');
        showTrace(r.trace);
      }
    }

    /* ---- final answer ---- */
    if (!useStream) showTrace(r.trace);
    meta(r);
    Chat.finishSteps(holder);
    if (r.stopped) holder.classList.add('was-stopped');
    await Chat.streamEnd(holder, r.reply || '…');
    if (r.files && r.files.length) {
      r.files.forEach((f) => { if (f && f.name && f.content_b64) fileCache.set(f.name, f); });
      decorate(holder, r.files);
    }
    (r.notify || []).forEach((n) => notify(n.title, n.body));
    Chat.autoScroll();
    return r;
  }

  /* ================================================================
   *  Workspace tab
   * ================================================================ */
  const wsList = document.getElementById('ws-list');
  const wsCrumbs = document.getElementById('ws-crumbs');
  let cwd = '', wsLoaded = false;

  function crumbs() {
    wsCrumbs.innerHTML = '';
    const parts = cwd ? cwd.split('/') : [];
    const mk = (label, path, isHome) => {
      const s = document.createElement('button');
      s.type = 'button';
      s.innerHTML = isHome ? `<span style="display:inline-flex;gap:4px;align-items:center">${icon('folder', 14)} ${esc(label)}</span>` : esc(label);
      s.addEventListener('click', () => { cwd = path; load(); });
      wsCrumbs.appendChild(s);
    };
    mk('ورک‌اسپیس', '', true);
    parts.forEach((p, i) => {
      const sep = document.createElement('span');
      sep.className = 'sep';
      sep.innerHTML = icon('chev-left', 14);
      wsCrumbs.appendChild(sep);
      mk(p, parts.slice(0, i + 1).join('/'));
    });
    const last = wsCrumbs.lastElementChild;
    if (last) last.setAttribute('aria-current', 'page');
  }

  function fmtDate(ms) {
    if (!ms) return '—';
    const d = new Date(ms);
    return d.toLocaleDateString('fa-IR') + ' ' + fa(String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'));
  }

  async function deleteItem(it) {
    const ok = await UI.confirm(it.is_dir ? 'حذف پوشه' : 'حذف فایل',
      `«<b dir="auto">${esc(it.name)}</b>» ${it.is_dir ? 'و همهٔ محتوایش ' : ''}برای همیشه حذف شود؟`, 'حذف کن', true, 'trash');
    if (!ok) return;
    try { await invoke('ws_delete', { path: it.path }); toast('حذف شد', 'ok'); load(); }
    catch (err) { toast(errMsg(err), 'error'); }
  }

  function itemCard(it, i) {
    const k = fileKind(it);
    const d = document.createElement('div');
    d.className = 'card wsrow';
    d.tabIndex = 0;
    d.setAttribute('role', 'button');
    d.setAttribute('aria-label', (it.is_dir ? 'پوشهٔ ' : 'فایل ') + it.name + ' — نگه‌داشتن یا کلید Delete برای حذف');
    d.style.animationDelay = Math.min(i, 10) * 25 + 'ms';
    d.innerHTML = `
      <span class="fic" style="--c:${k.c}">${icon(k.ic, 20)}${!it.is_dir && ext(it.name) ? `<small>${esc(ext(it.name))}</small>` : ''}</span>
      <span class="rt"><b dir="auto">${esc(it.name)}</b><span>${it.is_dir ? 'پوشه' : fmtSize(it.size)} · ${fmtDate(it.modified)}</span></span>
      <button type="button" class="ia del" aria-label="حذف ${esc(it.name)}">${icon('trash', 16)}</button>`;
    const delBtn = d.querySelector('.ia.del');
    delBtn.addEventListener('pointerup', (e) => e.stopPropagation());
    delBtn.addEventListener('click', (e) => { e.stopPropagation(); deleteItem(it); });
    onPress(d, {
      onTap: (e) => { if (e && e.target && e.target.closest && e.target.closest('.ia')) return; if (it.is_dir) { cwd = it.path; load(); } else openFile(it.path); },
      onLong: () => deleteItem(it),
      ms: 650,
    });
    return d;
  }

  async function load() {
    crumbs();
    if (!wsLoaded) wsList.innerHTML = Array.from({ length: 4 }, () => `<div class="sk-card"><div class="sk-row"><div class="sk sk-av"></div><div class="sk-lines"><div class="sk sk-l w40"></div><div class="sk sk-l w60"></div></div></div></div>`).join('');
    try {
      const r = await invoke('ws_list', { path: cwd });
      wsLoaded = true;
      wsList.innerHTML = '';
      const items = (r.items || []).slice().sort((a, b) => (b.is_dir - a.is_dir) || String(a.name).localeCompare(String(b.name), 'fa'));
      items.forEach((it, i) => wsList.appendChild(itemCard(it, i)));
      if (!items.length) wsList.innerHTML = `<div class="emptybox"><span class="eic">${icon('folder', 24)}</span><b>این پوشه خالی است</b><span>با «جدید» فایل یا پوشه بساز؛ دستیار هم می‌تواند اینجا بنویسد.</span></div>`;
    } catch (e) {
      wsList.innerHTML = `<div class="emptybox"><span class="eic">${icon('alert', 24)}</span><b>خطا</b><span>${esc(errMsg(e))}</span></div>`;
    }
  }

  async function openFile(path) {
    let f;
    try { f = await invoke('ws_read', { path }); } catch (e) { toast(errMsg(e), 'error'); return; }
    if (f.b64 != null) {
      if (isImage(f)) return openViewer({ name: f.name, mime: f.mime, size: f.size, content_b64: f.b64 });
      const c = UI.open(`${UI.head(f.name, fileKind(f).ic)}
        <div class="emptybox"><span class="eic">${icon('file', 24)}</span><b>فایل باینری</b><span>${fmtSize(f.size)} — قابل ویرایش متنی نیست.</span></div>
        <div class="btns"><button type="button" class="pbtn" data-share>${icon('share', 18)} اشتراک‌گذاری</button></div>`, { label: f.name });
      c.querySelector('[data-share]').addEventListener('click', async () => {
        try { await dev('shareFile', { name: f.name, mime: f.mime, content_b64: f.b64 }); } catch (e) { toast(errMsg(e), 'error'); }
      });
      return;
    }
    const c = UI.open(`${UI.head(f.name, fileKind(f).ic)}
      <label class="sr-only" for="ws-editor">محتوای فایل</label>
      <textarea class="ta editor" id="ws-editor" spellcheck="false" dir="auto"></textarea>
      <div class="mfoot"><span dir="ltr">${esc(f.mime)}</span><span data-n></span></div>
      <div class="btns">
        <button type="button" class="pbtn" data-save>${icon('save', 18)} ذخیره</button>
        ${isHtml(f) ? `<button type="button" class="gbtn" data-prev>${icon('eye', 16)} پیش‌نمایش</button>` : ''}
        <button type="button" class="gbtn" data-share>${icon('share', 16)} اشتراک</button>
      </div>`, { label: f.name });
    const ta = c.querySelector('textarea');
    const n = c.querySelector('[data-n]');
    ta.value = f.text;
    const upd = () => { n.textContent = fa(ta.value.length) + ' نویسه'; };
    upd();
    ta.addEventListener('input', upd);
    c.querySelector('[data-save]').addEventListener('click', async () => {
      try { await invoke('ws_write', { path, content: ta.value, b64: false }); toast('ذخیره شد', 'ok'); load(); }
      catch (e) { toast(errMsg(e), 'error'); }
    });
    const prev = c.querySelector('[data-prev]');
    if (prev) prev.addEventListener('click', () => openViewer({ name: f.name, mime: f.mime, size: ta.value.length, text: ta.value }));
    c.querySelector('[data-share]').addEventListener('click', async () => {
      try { await dev('shareFile', { name: f.name, mime: f.mime, text: ta.value }); } catch (e) { toast(errMsg(e), 'error'); }
    });
  }

  document.getElementById('ws-add').addEventListener('click', () => {
    const c = UI.open(`${UI.head('مورد جدید', 'plus')}
      <div class="hint neutral">${icon('folder', 16)}<span>مسیر: <b dir="auto">${esc(cwd || 'ورک‌اسپیس')}</b></span></div>
      <div class="fin"><label for="ws-new-name">نام</label><div><input id="ws-new-name" dir="auto" placeholder="note.md" autofocus></div></div>
      <div class="btns">
        <button type="button" class="pbtn" data-file>${icon('file-plus', 18)} فایل جدید</button>
        <button type="button" class="gbtn" data-dir>${icon('folder-plus', 18)} پوشهٔ جدید</button>
      </div>`, { label: 'فایل یا پوشهٔ جدید' });
    const inp = c.querySelector('#ws-new-name');
    const full = () => {
      const nm = inp.value.trim();
      if (!nm) { toast('نام لازم است', 'error'); inp.focus(); return null; }
      return (cwd ? cwd + '/' : '') + nm;
    };
    c.querySelector('[data-file]').addEventListener('click', async () => {
      const p = full(); if (!p) return;
      try { await invoke('ws_write', { path: p, content: '', b64: false }); UI.close(true); load(); setTimeout(() => openFile(p), 230); }
      catch (e) { toast(errMsg(e), 'error'); }
    });
    c.querySelector('[data-dir]').addEventListener('click', async () => {
      const p = full(); if (!p) return;
      try { await invoke('ws_mkdir', { path: p }); UI.close(true); load(); }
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
  function kvSheet(title, ic, rows, extraHtml) {
    UI.open(`${UI.head(title, ic)}<div class="kv-list">${rows.map(([k, v]) => `<div><span>${esc(k)}</span><b dir="auto">${esc(v)}</b></div>`).join('')}</div>${extraHtml || ''}`, { label: title });
  }

  document.getElementById('dev-contacts').addEventListener('click', () => {
    const c = UI.open(`${UI.head('مخاطبین', 'users')}
      <form class="searchbar" data-q>${icon('search', 18)}<input type="search" placeholder="نام یا شماره (خالی = همه)" aria-label="جستجوی مخاطب" autofocus></form>
      <div data-res></div>`, { label: 'مخاطبین' });
    const res = c.querySelector('[data-res]');
    c.querySelector('[data-q]').addEventListener('submit', async (e) => {
      e.preventDefault();
      res.innerHTML = skeletonRows(3);
      try {
        const r = await dev('contacts', { query: c.querySelector('input').value.trim(), limit: 100 });
        const list = r.contacts || [];
        res.innerHTML = list.length
          ? `<div class="kv-list">${list.map((x) => `<div><span dir="auto">${esc(x.name)}</span><b dir="ltr">${esc((x.phones || []).join('، '))}</b></div>`).join('')}</div>`
          : `<div class="emptybox"><b>مخاطبی پیدا نشد</b></div>`;
      } catch (err) { res.innerHTML = ''; toast(errMsg(err), 'error'); }
    });
  });
  document.getElementById('dev-location').addEventListener('click', async () => {
    try {
      const r = await dev('location');
      const url = `https://www.openstreetmap.org/?mlat=${r.lat}&mlon=${r.lon}#map=16/${r.lat}/${r.lon}`;
      kvSheet('موقعیت فعلی', 'pin', [['عرض جغرافیایی', String(r.lat)], ['طول جغرافیایی', String(r.lon)], ['دقت', fa(Math.round(r.acc)) + ' متر']],
        `<a class="gbtn" href="${esc(url)}" target="_blank" rel="noopener">${icon('globe', 16)} نمایش در OpenStreetMap</a>`);
    } catch (e) { toast(errMsg(e), 'error'); }
  });
  document.getElementById('dev-scan').addEventListener('click', async () => {
    try {
      const r = await invoke('plugin:barcode-scanner|scan', { windowed: false, formats: [] });
      UI.result('نتیجهٔ اسکن', `${r.content}\n\n(${r.format})`, 'scan');
      try { await dev('clipboardWrite', { text: String(r.content || '') }); toast('در کلیپ‌بورد کپی شد', 'ok'); } catch (_) { /* optional */ }
    } catch (e) { toast(errMsg(e), 'error'); }
  });
  document.getElementById('dev-clipboard').addEventListener('click', async () => {
    try { const r = await dev('clipboardRead'); UI.result('کلیپ‌بورد', r.text || '(خالی)', 'clipboard'); }
    catch (e) { toast(errMsg(e), 'error'); }
  });
  document.getElementById('dev-info').addEventListener('click', async () => {
    try {
      const r = await dev('deviceInfo');
      kvSheet('اطلاعات گوشی', 'device', [
        ['برند', r.brand], ['مدل', r.model], ['اندروید', `${r.android} (SDK ${r.sdk})`],
        ['باتری', fa(r.battery) + '٪' + (r.plugged ? ' · در حال شارژ' : '')],
      ]);
    } catch (e) { toast(errMsg(e), 'error'); }
  });

  /* ================================================================
   *  Public API for app.js
   * ================================================================ */
  window.KaixiAgent = {
    send, decorate, splitTags, resetSession, notify, openViewer,
    confirmDialog: (t, b, ok, danger) => UI.confirm(t, b, ok, danger),
    hasPending: () => pending.length > 0,
    pendingFiles: () => pending.slice(),
    addFiles,
  };

  /* messages rendered before this file loaded */
  const decoratePending = () => document.querySelectorAll('.msg[data-att]').forEach((m) => {
    try { decorate(m, JSON.parse(m.dataset.att)); } catch (_) { /* ignore */ }
    delete m.dataset.att;
  });
  decoratePending();
  new MutationObserver(decoratePending).observe(messagesEl, { childList: true });

  checkTasksDone();
})();
`````

## فایل 17: `kaixi-tauri/dist/convo.js` (جدید)

`````javascript
/* Kaixi v3 — conversations, message actions, synced settings.
 * Loaded after app.js and agent.js. Exposes window.Conv and window.Prefs.
 *   Conv: multiple conversations (list · search · rename · pin · export · delete),
 *         send / image / regenerate / edit / delete / feedback, stop reconciliation.
 *   Prefs: app preferences kept in localStorage and synced to the server (action=settings).
 * Falls back to the single legacy history when the server predates v3 (no action=ping). */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const LS_CONV = 'kaixi.conv';
  const LS_PREFS = 'kaixi.prefs';
  const lsGet = (k) => { try { return localStorage.getItem(k); } catch (_) { return null; } };
  const lsSet = (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (_) { /* ignore */ } };

  /* ================================================================
   *  Prefs (local first, synced to action=settings)
   * ================================================================ */
  const PREF_DEFAULTS = { name: '', mode: 'agent', stream: true, send_on_enter: true, haptics: true, auto_title: true };
  const Prefs = (function () {
    let prefs = { ...PREF_DEFAULTS };
    try { Object.assign(prefs, JSON.parse(lsGet(LS_PREFS) || '{}')); } catch (_) { /* ignore */ }
    let server = { persona: 'default', temperature: 0.7, system_prompt: '', thinking: '' };
    let pushTimer = null;
    let pendingPush = {};

    function persist() { lsSet(LS_PREFS, JSON.stringify(prefs)); }
    function push(patch) {
      Object.assign(pendingPush, patch);
      clearTimeout(pushTimer);
      pushTimer = setTimeout(async () => {
        const p = pendingPush; pendingPush = {};
        if (!Net.has('settings')) return;
        try { await call('settings', 'POST', { prefs: p }); } catch (e) { toast(errMsg(e), 'error'); }
      }, 500);
    }
    function set(patch, { sync = true } = {}) {
      Object.assign(prefs, patch);
      persist();
      apply();
      if (sync) push(patch);
    }
    async function setServer(patch) {
      Object.assign(server, patch);
      applyServer();
      if (!Net.has('settings')) { toast('این تنظیم به سرور نسخهٔ ۳ نیاز دارد', 'info'); return; }
      try {
        const r = await call('settings', 'POST', patch);
        if (r && r.settings) { server = { ...server, ...pick(r.settings) }; applyServer(); }
        toast('ذخیره شد', 'ok');
      } catch (e) { toast(errMsg(e), 'error'); }
    }
    const pick = (s) => ({ persona: s.persona || 'default', temperature: s.temperature != null ? Number(s.temperature) : 0.7, system_prompt: s.system_prompt || '', thinking: s.thinking || '' });
    async function load() {
      if (!Net.has('settings')) { apply(); return; }
      try {
        const r = await call('settings');
        const s = r && r.settings;
        if (!s) return;
        server = pick(s);
        const sp = s.prefs || {};
        /* the server copy wins for synced keys, so a reinstall restores the user's choices */
        const next = {};
        Object.keys(PREF_DEFAULTS).forEach((k) => { if (sp[k] !== undefined) next[k] = sp[k]; });
        Object.assign(prefs, next);
        persist();
        apply();
        applyServer();
      } catch (_) { apply(); }
    }
    function greet() {
      const g = $('empty-greet');
      if (!g) return;
      g.innerHTML = prefs.name ? `سلام ${esc(prefs.name)} <span aria-hidden="true" class="wave-hand">👋</span>` : 'سلام <span aria-hidden="true" class="wave-hand">👋</span>';
    }
    function setSwitch(id, on) {
      const b = $(id);
      if (!b) return;
      b.classList.toggle('on', !!on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    }
    function setRadio(groupId, v) {
      const g = $(groupId);
      if (!g) return;
      [...g.querySelectorAll('[data-v]')].forEach((b) => {
        const on = b.dataset.v === v;
        b.classList.toggle('on', on);
        b.setAttribute('aria-checked', on ? 'true' : 'false');
      });
    }
    function apply() {
      greet();
      const n = $('set-name');
      if (n && document.activeElement !== n) n.value = prefs.name || '';
      setRadio('set-mode', prefs.mode === 'chat' ? 'chat' : 'agent');
      setSwitch('set-stream', prefs.stream !== false);
      setSwitch('set-enter', prefs.send_on_enter !== false);
      setSwitch('set-autotitle', prefs.auto_title !== false);
      setSwitch('set-haptics', prefs.haptics !== false);
      document.documentElement.dataset.mode = prefs.mode === 'chat' ? 'chat' : 'agent';
    }
    function applyServer() {
      setRadio('set-persona', server.persona || 'default');
      const t = $('set-temp');
      if (t && document.activeElement !== t) t.value = String(server.temperature);
      const tv = $('set-temp-v');
      if (tv) tv.textContent = fa(Number(server.temperature).toFixed(1)).replace('.', '٫');
      const ss = $('set-sysprompt-s');
      if (ss) ss.textContent = server.system_prompt ? server.system_prompt.replace(/\s+/g, ' ').slice(0, 70) + (server.system_prompt.length > 70 ? '…' : '') : 'تعریف نشده — از شخصیت انتخاب‌شده استفاده می‌شود';
    }
    return { get: () => prefs, server: () => server, set, setServer, load, apply, applyServer };
  })();
  window.Prefs = Prefs;

  /* ---- settings controls ---- */
  (function wireSettings() {
    let nameTimer = null;
    $('set-name').addEventListener('input', (e) => {
      clearTimeout(nameTimer);
      const v = e.target.value.trim().slice(0, 40);
      nameTimer = setTimeout(() => Prefs.set({ name: v }), 400);
    });
    $('set-persona').addEventListener('click', (e) => {
      const b = e.target.closest('[data-v]');
      if (b) Prefs.setServer({ persona: b.dataset.v });
    });
    const temp = $('set-temp');
    temp.addEventListener('input', () => { $('set-temp-v').textContent = fa(Number(temp.value).toFixed(1)).replace('.', '٫'); });
    temp.addEventListener('change', () => Prefs.setServer({ temperature: Number(temp.value) }));
    $('set-sysprompt').addEventListener('click', async () => {
      const v = await UI.form('دستور سفارشی سیستم', [
        { id: 'sp', label: 'متن دستور (خالی = استفاده از شخصیت)', type: 'textarea', value: Prefs.server().system_prompt || '', placeholder: 'مثلاً: همیشه کوتاه و با فهرست جواب بده.', help: 'در حالت ایجنت به‌عنوان «سبک پاسخ» و در چت ساده به‌جای پرامپت سیستم استفاده می‌شود.' },
      ], 'ذخیره', 'edit');
      if (v) Prefs.setServer({ system_prompt: v.sp.trim() });
    });
    $('set-mode').addEventListener('click', (e) => {
      const b = e.target.closest('[data-v]');
      if (b) { Prefs.set({ mode: b.dataset.v }); toast(b.dataset.v === 'chat' ? 'چت ساده: سریع، بدون ابزار' : 'حالت ایجنت: با ابزار و چند مرحله', 'info'); }
    });
    const tog = (id, key) => $(id).addEventListener('click', () => Prefs.set({ [key]: !(Prefs.get()[key] !== false) }));
    tog('set-stream', 'stream');
    tog('set-enter', 'send_on_enter');
    tog('set-autotitle', 'auto_title');
    tog('set-haptics', 'haptics');
    document.addEventListener('kaixi:theme', (e) => {
      if (e.detail && e.detail.pref && Net.has('settings')) call('settings', 'POST', { prefs: { theme: e.detail.pref } }).catch(() => {});
    });
  })();

  /* ================================================================
   *  Small helpers
   * ================================================================ */
  function ago(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return '';
    const s = (Date.now() - d.getTime()) / 1000;
    if (s < 60) return 'همین حالا';
    if (s < 3600) return fa(Math.floor(s / 60)) + ' دقیقه پیش';
    if (s < 86400 && new Date().getDate() === d.getDate()) return fa(Math.floor(s / 3600)) + ' ساعت پیش';
    const y = new Date(); y.setDate(y.getDate() - 1);
    if (y.toDateString() === d.toDateString()) return 'دیروز';
    return d.toLocaleDateString('fa-IR', { month: 'short', day: 'numeric' });
  }
  function dayKey(iso) { const d = iso ? new Date(iso) : new Date(); return isNaN(d) ? '' : d.toDateString(); }
  function dayLabel(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return 'امروز';
    const today = new Date();
    if (d.toDateString() === today.toDateString()) return 'امروز';
    const y = new Date(); y.setDate(y.getDate() - 1);
    if (d.toDateString() === y.toDateString()) return 'دیروز';
    return d.toLocaleDateString('fa-IR', { weekday: 'long', month: 'long', day: 'numeric' });
  }
  function addDay(iso) {
    const el = document.createElement('div');
    el.className = 'day';
    el.dataset.key = dayKey(iso);
    el.innerHTML = `<span>${esc(dayLabel(iso))}</span>`;
    messagesEl.appendChild(el);
  }
  function ensureToday() {
    const days = messagesEl.querySelectorAll('.day');
    const last = days[days.length - 1];
    if (!last) return; /* renderMsg adds the first «امروز» itself */
    if (last.dataset.key && last.dataset.key !== dayKey()) addDay(new Date().toISOString());
  }
  const msgEls = () => [...messagesEl.querySelectorAll('.msg')];
  function removeAfter(el) {
    let n = el.nextElementSibling;
    while (n) { const next = n.nextElementSibling; if (n.classList.contains('msg') || n.classList.contains('day')) n.remove(); n = next; }
  }
  function animateOut(el) {
    return new Promise((resolve) => {
      if (reduceMotion()) { el.remove(); resolve(); return; }
      el.classList.add('leaving');
      setTimeout(() => { el.remove(); resolve(); }, 230);
    });
  }

  /* ================================================================
   *  Conversations
   * ================================================================ */
  let current = null; /* {id, title, pinned} — null = new chat not saved yet */
  let list = [];
  let loadToken = 0;
  const legacy = () => !Net.has('conversations');

  function setTitle(t) {
    $('chat-title').textContent = t || 'دستیار کیکسی';
    $('chat-title').classList.remove('title-in');
    void $('chat-title').offsetWidth;
    $('chat-title').classList.add('title-in');
  }
  function setCurrent(c) {
    if (!c || !c.id) return;
    const known = list.find((x) => x.id === c.id);
    current = { ...(known || {}), ...(current && current.id === c.id ? current : {}), ...c };
    lsSet(LS_CONV, current.id);
    if (known) Object.assign(known, current); else list.unshift({ ...current });
    setTitle(current.title || 'گفتگوی جدید');
  }

  async function refreshList() {
    if (legacy()) return list;
    try {
      const r = await call('conversations');
      list = r.conversations || [];
    } catch (e) { /* offline: keep the old list */ }
    return list;
  }
  let listTimer = null;
  const refreshListSoon = () => { clearTimeout(listTimer); listTimer = setTimeout(refreshList, 900); };

  function skeletonChat() {
    const wrap = document.createElement('div');
    wrap.className = 'chat-sk';
    wrap.innerHTML = `<div class="sk sk-bub r"></div><div class="sk sk-bub"></div><div class="sk sk-bub r short"></div><div class="sk sk-bub"></div>`;
    messagesEl.appendChild(wrap);
    return wrap;
  }

  function renderAll(msgs) {
    clearMessages();
    let lastKey = null;
    const n = msgs.length;
    msgs.forEach((m, i) => {
      const k = dayKey(m.created_at);
      if (k && k !== lastKey) { addDay(m.created_at); lastKey = k; }
      renderMsg(m.role === 'user' ? 'user' : 'bot', m.content, {
        instant: true, scroll: false, id: m.id, meta: m.meta || {}, feedback: m.feedback, created_at: m.created_at,
        stagger: n - i <= 8 ? 8 - (n - i) : null,
      });
    });
    Chat.markLastBot();
    scrollToBottom(false);
  }

  async function open(id, { highlight, silent } = {}) {
    if (window.currentRunActive && currentRunActive()) return;
    const token = ++loadToken;
    const known = list.find((c) => c.id === id);
    current = known ? { ...known } : { id };
    lsSet(LS_CONV, id);
    setTitle(current.title || '…');
    clearMessages();
    const sk = skeletonChat();
    try {
      const r = await call('messages', 'GET', null, { query: { conversation_id: id } });
      if (token !== loadToken) return;
      sk.remove();
      setCurrent(r.conversation || { id });
      renderAll(r.messages || []);
      if (highlight) {
        const el = messagesEl.querySelector(`.msg[data-id="${CSS.escape(String(highlight))}"]`);
        if (el) {
          el.scrollIntoView({ block: 'center', behavior: reduceMotion() ? 'auto' : 'smooth' });
          el.classList.add('flash');
          setTimeout(() => el.classList.remove('flash'), 1800);
        }
      }
      if (!silent) switchTab('chat');
    } catch (e) {
      sk.remove();
      if (token !== loadToken) return;
      if (e && e.status === 404) { lsSet(LS_CONV, null); newChat({ silent: true }); toast('این گفتگو دیگر وجود ندارد', 'info'); refreshList(); return; }
      toast(errMsg(e), 'error');
    }
  }

  function newChat({ silent } = {}) {
    if (window.currentRunActive && currentRunActive()) { toast('اول پاسخ فعلی را متوقف کن', 'info'); return; }
    loadToken++;
    current = null;
    lsSet(LS_CONV, null);
    clearMessages();
    setTitle(legacy() ? 'دستیار کیکسی' : 'گفتگوی جدید');
    if (!silent) {
      switchTab('chat');
      if (isWide()) chatInput.focus({ preventScroll: true });
      if (!legacy()) toast('گفتگوی جدید', 'info');
    }
  }

  async function legacyHistory(silent) {
    try {
      const r = await call('history');
      const h = r.history || [];
      clearMessages();
      h.forEach((m) => renderMsg(m.role === 'user' ? 'user' : 'bot', m.content, { instant: true, scroll: false }));
      scrollToBottom(false);
      if (!silent) toast(h.length ? 'تاریخچه بارگذاری شد' : 'تاریخچه خالی است', h.length ? 'ok' : 'info');
    } catch (e) { if (!silent) toast(errMsg(e), 'error'); }
  }

  async function reload(silent) {
    if (legacy()) return legacyHistory(silent);
    if (current && current.id) return open(current.id, { silent: true });
    return null;
  }

  async function init() {
    const f = await Net.probe();
    Prefs.apply();
    const about = $('set-about-s');
    if (about && !f.offline) about.textContent = 'رایگان، شخصی، وزیرمتن (OFL) · ' + (f.legacy ? 'سرور نسخهٔ قدیمی (بدون استریم)' : 'سرور v' + (f.version || '3'));
    if (f.offline) return;
    if (legacy()) { setTitle('دستیار کیکسی'); await legacyHistory(true); return; }
    Prefs.load();
    await refreshList();
    if (!list.length) {
      try {
        const r = await call('conversations', 'POST', { op: 'import_legacy' });
        if (r && r.imported) await refreshList();
      } catch (_) { /* optional */ }
    }
    const saved = lsGet(LS_CONV);
    const pick = list.find((c) => c.id === saved);
    if (pick) await open(pick.id, { silent: true });
    else newChat({ silent: true });
  }

  /* ---- live meta from a running turn ---- */
  function metaHandler(userEl) {
    return (m) => {
      if (m.conversation && m.conversation.id) setCurrent(m.conversation);
      if (m.user_message && userEl) Chat.bindMsg(userEl, m.user_message);
      if (m.title) {
        if (current && (!m.conversation_id || m.conversation_id === current.id)) { current.title = m.title; setTitle(m.title); }
        const c = list.find((x) => x.id === m.conversation_id);
        if (c) c.title = m.title;
      }
    };
  }

  function failBubble(holder, e, retry) {
    Chat.setError(holder, errMsg(e));
    Chat.finishSteps(holder);
    const b = holder.querySelector('.bub.err');
    if (b && retry) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'retry';
      btn.innerHTML = `${icon('refresh', 14)} تلاش دوباره`;
      btn.addEventListener('click', retry);
      b.appendChild(btn);
    }
  }

  /** Sends a new message (or an image prompt). */
  async function submit(text, { image } = {}) {
    if (image) return makeImage(text);
    ensureToday();
    const userEl = renderMsg('user', text || '📎');
    const pendingFiles = window.KaixiAgent ? KaixiAgent.pendingFiles() : [];
    if (pendingFiles.length) KaixiAgent.decorate(userEl, pendingFiles.map((f) => f.name));
    return turn({ text, userEl });
  }

  /** Runs one assistant turn into a fresh bot bubble. */
  async function turn({ text, userEl, regenerate, editMessageId }) {
    const holder = renderMsg('bot', '', { typing: true });
    const run = beginRun(holder);
    try {
      const r = await KaixiAgent.send({
        text, holder, run,
        conversationId: current && current.id,
        mode: Prefs.get().mode,
        regenerate, editMessageId,
        onMeta: metaHandler(userEl),
      });
      if (r && r.user_message && userEl) Chat.bindMsg(userEl, r.user_message);
      if (r && r.assistant_message) Chat.bindMsg(holder, r.assistant_message);
      if (r && r.conversation) setCurrent(r.conversation);
    } catch (e) {
      if (!run.cancelled && !(e && e.cancelled)) {
        failBubble(holder, e, () => {
          holder.remove();
          if (userEl && userEl.dataset.id && current) turn({ userEl, regenerate: true });
          else if (userEl) { const t = userEl.querySelector('.bub').dataset.raw || ''; userEl.remove(); submit(t); }
        });
      }
    } finally {
      endRun(run);
      Chat.markLastBot();
      refreshListSoon();
      if (isWide()) chatInput.focus({ preventScroll: true });
    }
  }

  async function makeImage(prompt) {
    ensureToday();
    const userEl = renderMsg('user', '🖼 ' + prompt);
    const holder = renderMsg('bot', '', { typing: true });
    const b = holder.querySelector('.bub');
    b.className = 'bub img-bub';
    b.innerHTML = `<div class="imgsk sk"><div>${icon('photo', 28)}<span>در حال ساخت تصویر… (تا ۴۵ ثانیه)</span></div></div>`;
    const run = beginRun(holder, 'در حال ساخت تصویر…');
    const body = { prompt };
    if (!legacy()) { if (current && current.id) body.conversation_id = current.id; else body.new_conversation = true; }
    const id = run.id();
    try {
      const r = await call('image', 'POST', body, { id });
      if (run.cancelled) return;
      const url = r.image || r.imageUrl;
      if (!url) throw new Error(r.error || 'پاسخ تصویر خالی بود');
      Chat.setImage(holder, url, prompt);
      if (r.conversation_id) setCurrent({ id: r.conversation_id, title: (current && current.title) || prompt.slice(0, 46) });
      if (r.user_message) Chat.bindMsg(userEl, r.user_message);
      if (r.assistant_message) {
        Chat.bindMsg(holder, r.assistant_message);
        if (r.assistant_message.meta && r.assistant_message.meta.image_file_id && r.image) Chat.imageCache.set(r.assistant_message.meta.image_file_id, r.image);
      }
    } catch (e) {
      if (!run.cancelled && !(e && e.cancelled)) failBubble(holder, e, () => { holder.remove(); userEl.remove(); makeImage(prompt); });
    } finally {
      run.release(id);
      endRun(run);
      Chat.markLastBot();
      refreshListSoon();
    }
  }

  /** After Stop: the server saved the partial answer — pick up the real message ids. */
  async function afterStop(run) {
    if (legacy() || !current || !current.id) return;
    const convId = current.id;
    await new Promise((r) => setTimeout(r, 1400));
    if (!current || current.id !== convId || (window.currentRunActive && currentRunActive())) return;
    try {
      const r = await call('messages', 'GET', null, { query: { conversation_id: convId } });
      const server = r.messages || [];
      const els = msgEls();
      if (server.length > els.length) {
        renderAll(server); /* the server knows more (e.g. another device) */
      } else {
        /* bind ids in order; a partial answer the server did not keep stays as a local bubble */
        for (let i = 0; i < Math.min(server.length, els.length); i++) {
          const m = server[i];
          if ((m.role === 'user') !== els[i].classList.contains('out')) break;
          Chat.bindMsg(els[i], m);
        }
      }
      Chat.markLastBot();
      refreshListSoon();
    } catch (_) { /* offline */ }
  }

  /* ================================================================
   *  Message actions (delegated)
   * ================================================================ */
  async function regenerate(el) {
    if (window.currentRunActive && currentRunActive()) return;
    if (!current || !el.dataset.id) return;
    const prevUser = (() => { let p = el.previousElementSibling; while (p && !(p.classList.contains('msg') && p.classList.contains('out'))) p = p.previousElementSibling; return p; })();
    removeAfter(el);
    await animateOut(el);
    return turn({ userEl: prevUser, regenerate: true });
  }

  async function edit(el) {
    if (window.currentRunActive && currentRunActive()) return;
    if (!current || !el.dataset.id) return;
    const bub = el.querySelector('.bub');
    const old = bub.dataset.raw || bub.textContent || '';
    const v = await UI.form('ویرایش پیام', [
      { id: 'text', label: 'متن پیام', type: 'textarea', value: old, required: true, help: 'پیام‌های بعد از این پیام حذف می‌شوند و پاسخ دوباره ساخته می‌شود.' },
    ], 'ارسال دوباره', 'edit');
    if (!v || !v.text.trim() || v.text.trim() === old.trim()) return;
    const text = v.text.trim();
    bub.textContent = text;
    bub.dataset.raw = text;
    el.classList.add('edited');
    removeAfter(el);
    return turn({ text, userEl: el, editMessageId: el.dataset.id });
  }

  async function remove(el) {
    const id = el.dataset.id;
    if (!id) return;
    const ok = await UI.confirm('حذف پیام', 'این پیام از گفتگو حذف شود؟ این کار برگشت‌پذیر نیست.', 'حذف کن', true, 'trash');
    if (!ok) return;
    try {
      await call('messages', 'POST', { op: 'delete', id: Number(id) });
      await animateOut(el);
      Chat.markLastBot();
      updateEmpty();
      refreshListSoon();
      toast('پیام حذف شد', 'ok');
    } catch (e) { toast(errMsg(e), 'error'); }
  }

  async function feedback(el, val) {
    const id = el.dataset.id;
    if (!id) return;
    const cur = el.querySelector('.mact.fb.on');
    const curVal = cur ? (cur.dataset.act === 'like' ? 1 : -1) : 0;
    const next = curVal === val ? 0 : val;
    Chat.bindMsg(el, { feedback: next });
    try {
      await call('messages', 'POST', { op: 'feedback', id: Number(id), feedback: next });
      if (next) toast(next > 0 ? 'ممنون! بازخورد ثبت شد' : 'ثبت شد؛ می‌توانی پاسخ را دوباره بسازی', 'ok');
    } catch (e) { Chat.bindMsg(el, { feedback: curVal }); toast(errMsg(e), 'error'); }
  }

  messagesEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b || !messagesEl.contains(b)) return;
    const el = b.closest('.msg');
    if (!el) return;
    if (b.hasAttribute('data-need-id') && !el.dataset.id) { toast('این پیام هنوز روی سرور ذخیره نشده', 'info'); return; }
    const a = b.dataset.act;
    if (a === 'regenerate') regenerate(el);
    else if (a === 'edit') edit(el);
    else if (a === 'delete') remove(el);
    else if (a === 'like') feedback(el, 1);
    else if (a === 'dislike') feedback(el, -1);
  });

  /* ================================================================
   *  Conversation list sheet (search · open · rename · pin · export · delete)
   * ================================================================ */
  function convRow(c, i) {
    const on = current && current.id === c.id;
    return `<div class="conv${on ? ' on' : ''}" data-id="${esc(c.id)}" style="--i:${Math.min(i, 12)}">
      <button type="button" class="conv-main" data-open="${esc(c.id)}">
        <span class="conv-ic">${icon(c.pinned ? 'bookmark' : 'chat', 18)}</span>
        <span class="rt"><b dir="auto">${esc(c.title || 'گفتگوی جدید')}</b><span dir="auto">${esc(c.last_preview || 'بدون پیام')}</span></span>
        <span class="conv-t">${esc(ago(c.updated_at))}</span>
      </button>
      <button type="button" class="ia conv-more" data-more="${esc(c.id)}" aria-label="گزینه‌های ${esc(c.title || '')}">${icon('dots', 17)}</button>
    </div>`;
  }

  function openList() {
    if (legacy()) {
      UI.open(`${UI.head('گفتگوها', 'list')}<div class="emptybox"><span class="eic">${icon('info', 24)}</span><b>سرور هنوز نسخهٔ ۳ نیست</b><span>برای چند گفتگو، سرور را به‌روز کن و فایل supabase/v3.sql را اجرا کن. فعلاً تاریخچهٔ تکی در دسترس است.</span></div>
        <div class="btns"><button type="button" class="pbtn" data-h>${icon('history', 18)} بارگذاری تاریخچه</button></div>`, { label: 'گفتگوها' })
        .querySelector('[data-h]').addEventListener('click', () => { UI.close(true); legacyHistory(false); });
      return;
    }
    const c = UI.open(`${UI.head('گفتگوها', 'list')}
      <div class="conv-tools">
        <div class="searchbar">${icon('search', 18)}<input type="search" data-q placeholder="جستجو در عنوان‌ها و پیام‌ها…" aria-label="جستجوی گفتگو"></div>
        <button type="button" class="pbtn sm" data-new>${icon('new-chat', 18)} گفتگوی جدید</button>
      </div>
      <div class="conv-list" data-list aria-live="polite">${skeletonRows(4)}</div>`, { label: 'گفتگوها', cls: 'tall' });
    const listEl = c.querySelector('[data-list]');
    const q = c.querySelector('[data-q]');
    let hits = null;
    let st = null;

    const paint = () => {
      const term = q.value.trim();
      const rows = term ? list.filter((x) => (x.title + ' ' + (x.last_preview || '')).toLowerCase().includes(term.toLowerCase())) : list;
      let html = '';
      const pinned = rows.filter((x) => x.pinned);
      const rest = rows.filter((x) => !x.pinned);
      let i = 0;
      if (pinned.length) html += `<h3 class="conv-sect">سنجاق‌شده</h3>` + pinned.map((x) => convRow(x, i++)).join('');
      if (rest.length) html += (pinned.length ? `<h3 class="conv-sect">همه</h3>` : '') + rest.map((x) => convRow(x, i++)).join('');
      if (hits && hits.messages && hits.messages.length) {
        html += `<h3 class="conv-sect">در پیام‌ها</h3>` + hits.messages.map((m, k) => `
          <button type="button" class="hit" data-open="${esc(m.conversation_id)}" data-hl="${esc(m.id)}" style="--i:${Math.min(i + k, 12)}">
            <span class="conv-ic">${icon(m.role === 'user' ? 'user' : 'logo', 16)}</span>
            <span class="rt"><b dir="auto">${esc(m.title || '')}</b><span dir="auto">${esc(m.snippet)}</span></span></button>`).join('');
      }
      if (!html) html = term ? emptyBox('search', 'چیزی پیدا نشد', 'عبارت دیگری را امتحان کن.') : emptyBox('chat', 'هنوز گفتگویی نیست', 'اولین پیامت یک گفتگوی تازه می‌سازد.');
      listEl.innerHTML = html;
    };

    listEl.addEventListener('click', (e) => {
      const more = e.target.closest('[data-more]');
      if (more) { rowMenu(list.find((x) => x.id === more.dataset.more)); return; }
      const o = e.target.closest('[data-open]');
      if (o) { UI.close(true); open(o.dataset.open, { highlight: o.dataset.hl }); }
    });
    q.addEventListener('input', () => {
      paint();
      clearTimeout(st);
      const term = q.value.trim();
      if (term.length < 2) { hits = null; paint(); return; }
      st = setTimeout(async () => {
        try {
          const r = await call('search', 'GET', null, { query: { q: term } });
          if (q.value.trim() !== term) return;
          hits = r;
          paint();
        } catch (_) { /* local filter still works */ }
      }, 280);
    });
    c.querySelector('[data-new]').addEventListener('click', () => { UI.close(true); newChat(); });
    refreshList().then(paint);
    if (list.length) paint();
  }

  function rowMenu(c) {
    if (!c) return;
    const m = UI.open(`${UI.head(c.title || 'گفتگو', 'chat')}<div class="menu">
      <button type="button" data-a="open"><span class="ric" style="--c:var(--primary)">${icon('chat', 20)}</span><span class="rt"><b>باز کردن</b><span>${esc(ago(c.updated_at))} · ${fa(c.message_count || 0)} پیام</span></span></button>
      <button type="button" data-a="rename"><span class="ric" style="--c:var(--info)">${icon('edit', 20)}</span><span class="rt"><b>تغییر نام</b><span>یا عنوان خودکار با هوش مصنوعی</span></span></button>
      <button type="button" data-a="pin"><span class="ric" style="--c:var(--warn)">${icon('bookmark', 20)}</span><span class="rt"><b>${c.pinned ? 'برداشتن سنجاق' : 'سنجاق کردن'}</b><span>نمایش در بالای فهرست</span></span></button>
      <button type="button" data-a="export"><span class="ric" style="--c:var(--mint)">${icon('download', 20)}</span><span class="rt"><b>خروجی Markdown</b><span>ذخیره، اشتراک یا کپی</span></span></button>
      <button type="button" data-a="delete" class="danger"><span class="ric" style="--c:var(--danger)">${icon('trash', 20)}</span><span class="rt"><b>حذف گفتگو</b><span>با تأیید</span></span></button>
    </div>`, { label: 'گزینه‌های گفتگو' });
    m.querySelectorAll('[data-a]').forEach((b) => b.addEventListener('click', () => {
      const a = b.dataset.a;
      UI.close(true);
      setTimeout(() => {
        if (a === 'open') open(c.id);
        if (a === 'rename') rename(c);
        if (a === 'pin') togglePin(c);
        if (a === 'export') exportChat(c.id);
        if (a === 'delete') deleteConv(c);
      }, 200);
    }));
  }

  async function rename(c) {
    c = c || current;
    if (!c || !c.id) { toast('این گفتگو هنوز ذخیره نشده', 'info'); return; }
    const card = UI.open(`${UI.head('تغییر نام گفتگو', 'edit')}
      <form class="stack" data-f>
        <div class="fin"><label for="cv-title">عنوان</label><div><input id="cv-title" dir="auto" maxlength="80" value="${esc(c.title || '')}" autofocus></div></div>
        <div class="btns"><button type="submit" class="pbtn">ذخیره</button><button type="button" class="gbtn" data-auto>${icon('wand', 16)} عنوان خودکار</button></div>
      </form>`, { label: 'تغییر نام گفتگو' });
    const apply = (row) => {
      if (!row) return;
      const l = list.find((x) => x.id === row.id);
      if (l) Object.assign(l, row);
      if (current && current.id === row.id) { current.title = row.title; setTitle(row.title); }
    };
    card.querySelector('[data-f]').addEventListener('submit', async (e) => {
      e.preventDefault();
      const t = card.querySelector('#cv-title').value.trim();
      if (!t) { toast('عنوان لازم است', 'error'); return; }
      try { const r = await call('conversations', 'POST', { op: 'rename', id: c.id, title: t }); apply(r.conversation); UI.close(true); toast('نام گفتگو عوض شد', 'ok'); }
      catch (err) { toast(errMsg(err), 'error'); }
    });
    card.querySelector('[data-auto]').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true; btn.innerHTML = '<span class="spin"></span> در حال ساخت…';
      try { const r = await call('conversations', 'POST', { op: 'autotitle', id: c.id }); apply(r.conversation); UI.close(true); toast('عنوان ساخته شد', 'ok'); }
      catch (err) { toast(errMsg(err), 'error'); btn.disabled = false; btn.innerHTML = `${icon('wand', 16)} عنوان خودکار`; }
    });
  }

  async function togglePin(c) {
    c = c || current;
    if (!c || !c.id) return;
    try {
      const r = await call('conversations', 'POST', { op: 'pin', id: c.id, pinned: !c.pinned });
      const row = r.conversation || { ...c, pinned: !c.pinned };
      const l = list.find((x) => x.id === c.id);
      if (l) Object.assign(l, row);
      if (current && current.id === c.id) current.pinned = row.pinned;
      toast(row.pinned ? 'سنجاق شد' : 'سنجاق برداشته شد', 'ok');
    } catch (e) { toast(errMsg(e), 'error'); }
  }

  async function deleteConv(c) {
    c = c || current;
    if (!c || !c.id) return;
    const ok = await UI.confirm('حذف گفتگو', `گفتگوی «<b dir="auto">${esc(c.title || '')}</b>» و همهٔ پیام‌هایش حذف شود؟`, 'حذف کن', true, 'trash');
    if (!ok) return;
    try {
      await call('conversations', 'POST', { op: 'delete', id: c.id });
      list = list.filter((x) => x.id !== c.id);
      if (current && current.id === c.id) newChat({ silent: true });
      toast('گفتگو حذف شد', 'ok');
    } catch (e) { toast(errMsg(e), 'error'); }
  }

  async function clearCurrent() {
    if (legacy()) {
      const ok = await UI.confirm('پاک کردن گفتگو؟', 'همهٔ پیام‌های این گفتگو و نشست ایجنت حذف می‌شود. این کار برگشت‌پذیر نیست.', 'پاک کن', true, 'trash');
      if (!ok) return;
      try { await call('reset', 'POST', {}); KaixiAgent.resetSession(); clearMessages(); toast('گفتگو پاک شد', 'ok'); }
      catch (e) { toast(errMsg(e), 'error'); }
      return;
    }
    if (!current || !current.id) { clearMessages(); return; }
    const ok = await UI.confirm('پاک کردن پیام‌ها؟', 'همهٔ پیام‌های این گفتگو حذف می‌شود ولی خود گفتگو می‌ماند. این کار برگشت‌پذیر نیست.', 'پاک کن', true, 'trash');
    if (!ok) return;
    try { await call('conversations', 'POST', { op: 'clear', id: current.id }); clearMessages(); refreshListSoon(); toast('گفتگو پاک شد', 'ok'); }
    catch (e) { toast(errMsg(e), 'error'); }
  }

  async function deleteAll() {
    if (legacy()) return clearCurrent();
    const ok = await UI.confirm('حذف همهٔ گفتگوها', `<b>${fa(list.length)}</b> گفتگو و تاریخچهٔ قدیمی سرور برای همیشه حذف می‌شود.`, 'همه را حذف کن', true, 'alert');
    if (!ok) return;
    try {
      await call('conversations', 'POST', { op: 'delete_all', confirm: true });
      list = [];
      newChat({ silent: true });
      toast('همهٔ گفتگوها حذف شد', 'ok');
    } catch (e) { toast(errMsg(e), 'error'); }
  }

  /** Markdown of the visible chat (used with legacy servers). */
  function domMarkdown() {
    const out = ['# ' + ($('chat-title').textContent || 'گفتگو'), ''];
    msgEls().forEach((el) => {
      const b = el.querySelector('.bub');
      out.push(el.classList.contains('out') ? '## 🧑 کاربر' : '## ✨ کیکسی', '', (b && (b.dataset.raw || b.innerText)) || '', '');
    });
    return out.join('\n');
  }

  async function exportChat(id) {
    id = id || (current && current.id);
    let filename, markdown;
    try {
      if (id && !legacy()) {
        const r = await call('conversations', 'POST', { op: 'export', id });
        filename = r.filename; markdown = r.markdown;
      } else {
        if (!msgEls().length) { toast('گفتگو خالی است', 'info'); return; }
        filename = 'kaixi-chat-' + new Date().toISOString().slice(0, 10) + '.md';
        markdown = domMarkdown();
      }
    } catch (e) { toast(errMsg(e), 'error'); return; }
    const c = UI.open(`${UI.head('خروجی گفتگو', 'download')}
      <div class="hint neutral">${icon('file-text', 16)}<span dir="ltr">${esc(filename)}</span><span class="muted sm">${fa(markdown.length)} نویسه</span></div>
      <pre class="viewer-pre export-pre" dir="auto">${esc(markdown.slice(0, 3000))}${markdown.length > 3000 ? '\n…' : ''}</pre>
      <div class="btns three">
        <button type="button" class="pbtn" data-save>${icon('save', 18)} ورک‌اسپیس</button>
        <button type="button" class="gbtn" data-share>${icon('share', 16)} اشتراک</button>
        <button type="button" class="gbtn" data-copy>${icon('copy', 16)} کپی</button>
      </div>`, { label: 'خروجی گفتگو' });
    c.querySelector('[data-save]').addEventListener('click', async () => {
      try {
        const path = 'exports/' + filename;
        await g.core.invoke('ws_write', { path, content: markdown, b64: false });
        if (window.KaixiWS) KaixiWS.refreshIfOpen();
        UI.close(true);
        toast('در ورک‌اسپیس ذخیره شد: ' + path, 'ok');
      } catch (e) { toast(errMsg(e), 'error'); }
    });
    c.querySelector('[data-share]').addEventListener('click', async () => {
      try { await g.core.invoke('device', { method: 'shareFile', args: { name: filename, mime: 'text/markdown', text: markdown } }); }
      catch (e) { toast(errMsg(e), 'error'); }
    });
    c.querySelector('[data-copy]').addEventListener('click', async () => {
      if (await copyText(markdown)) toast('کپی شد', 'ok'); else toast('کپی ناموفق بود', 'error');
    });
  }

  /* ---- chat ⋯ menu ---- */
  function openMenu() {
    const has = !!(current && current.id) && !legacy();
    const item = (a, ic, c, t, s, cls = '') => `<button type="button" data-a="${a}" class="${cls}"><span class="ric" style="--c:${c}">${icon(ic, 20)}</span><span class="rt"><b>${t}</b><span>${s}</span></span></button>`;
    const html = `${UI.head(has ? current.title || 'گفتگو' : 'گفتگو', 'chat')}<div class="menu">
      ${legacy() ? item('history', 'history', 'var(--info)', 'بارگذاری تاریخچه', 'پیام‌های ذخیره‌شده روی سرور') : item('list', 'list', 'var(--info)', 'همهٔ گفتگوها', 'جستجو و جابه‌جایی بین گفتگوها')}
      ${has ? item('rename', 'edit', 'var(--primary)', 'تغییر نام', 'عنوان دستی یا خودکار') : ''}
      ${has ? item('pin', 'bookmark', 'var(--warn)', current.pinned ? 'برداشتن سنجاق' : 'سنجاق کردن', 'نمایش در بالای فهرست') : ''}
      ${item('export', 'download', 'var(--mint)', 'خروجی Markdown', 'ذخیره، اشتراک یا کپی')}
      ${item('theme', 'moon', 'var(--primary)', 'تغییر تم', 'تیره / روشن')}
      ${item('settings', 'settings', 'var(--text-2)', 'تنظیمات', 'شخصیت، حالت پاسخ، استریم')}
      ${item('clear', 'trash', 'var(--danger)', 'پاک کردن پیام‌ها', 'با تأیید', 'danger')}
      ${has ? item('delete', 'alert', 'var(--danger)', 'حذف گفتگو', 'با تأیید', 'danger') : ''}
    </div>`;
    const c = UI.open(html, { label: 'گزینه‌های گفتگو' });
    c.querySelectorAll('[data-a]').forEach((b) => b.addEventListener('click', () => {
      const a = b.dataset.a;
      UI.close(true);
      setTimeout(() => {
        if (a === 'list') openList();
        if (a === 'history') legacyHistory(false);
        if (a === 'rename') rename();
        if (a === 'pin') togglePin();
        if (a === 'export') exportChat();
        if (a === 'clear') clearCurrent();
        if (a === 'delete') deleteConv();
        if (a === 'settings') switchTab('settings');
        if (a === 'theme' && window.KaixiTheme) { KaixiTheme.set(KaixiTheme.resolved() === 'dark' ? 'light' : 'dark'); syncThemeUI(); }
      }, 210);
    }));
  }

  window.Conv = {
    init, open, newChat, reload, submit, afterStop, openList, openMenu, rename, togglePin,
    exportChat, clearCurrent, deleteAll, deleteConv, refreshList,
    get current() { return current; },
    get list() { return list; },
  };
})();
`````

## فایل 18: `kaixi-tauri/dist/fx.js` (جدید)

`````javascript
/* Kaixi v3 — motion layer (loaded last).
 *  - Material-style ripple waves on every tappable element (origin = pointer position,
 *    centred for keyboard activation), transform/opacity only.
 *  - Haptic tick on press (navigator.vibrate, respects the «لرزش لمسی» setting).
 *  - Drag-to-dismiss for bottom sheets.
 *  - Everything is skipped under prefers-reduced-motion. */
(function () {
  'use strict';

  const RIPPLE_SEL = [
    'button', '[role="button"]', '.sg', '.row-btn', '.devc', '.wsrow', '.achip', '.set-link',
    '.ni', '.conv-main', '.hit', '.crumbs button', 'a.gbtn', 'a.pbtn',
  ].join(',');
  const NO_RIPPLE = '[data-noripple], .tg, input, textarea, select, .drag, summary';
  const mqReduce = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  const reduced = () => !!(mqReduce && mqReduce.matches);

  /* Elements whose ripple should be light (on coloured backgrounds). */
  const LIGHT_ON = '.pbtn, .sendb, .fab, .out .achip, .pbtn.danger';

  function host(el) {
    let h = el.querySelector(':scope > .rpl-host');
    if (!h) {
      if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
      h = document.createElement('span');
      h.className = 'rpl-host';
      h.setAttribute('aria-hidden', 'true');
      el.appendChild(h);
    }
    return h;
  }

  /** Spawns a ripple in `el` at client point (x, y). Returns a release() function. */
  function ripple(el, x, y, centered) {
    if (reduced()) return () => {};
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return () => {};
    const h = host(el);
    const cx = centered ? r.width / 2 : x - r.left;
    const cy = centered ? r.height / 2 : y - r.top;
    const radius = Math.hypot(Math.max(cx, r.width - cx), Math.max(cy, r.height - cy));
    const w = document.createElement('span');
    w.className = 'rpl' + (el.matches(LIGHT_ON) ? ' light' : '');
    const d = radius * 2;
    w.style.width = w.style.height = d + 'px';
    w.style.left = cx - radius + 'px';
    w.style.top = cy - radius + 'px';
    /* slower, softer wave on big surfaces */
    w.style.setProperty('--rpl-dur', Math.min(720, 380 + radius * 1.2) + 'ms');
    h.appendChild(w);
    const born = performance.now();
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      const minShow = 220; /* let the wave grow a little even on quick taps */
      const wait = Math.max(0, minShow - (performance.now() - born));
      setTimeout(() => {
        w.classList.add('out');
        setTimeout(() => w.remove(), 420);
      }, wait);
    };
    setTimeout(release, 2600); /* safety: never leave a wave behind */
    return release;
  }

  function haptic(ms) {
    try {
      if (window.Prefs && Prefs.get().haptics === false) return;
      if (navigator.vibrate) navigator.vibrate(ms || 8);
    } catch (_) { /* unsupported */ }
  }

  let active = null;
  document.addEventListener('pointerdown', (e) => {
    if (e.button && e.button !== 0) return;
    const el = e.target.closest && e.target.closest(RIPPLE_SEL);
    if (!el || el.closest(NO_RIPPLE) === el || el.disabled || el.getAttribute('aria-disabled') === 'true') return;
    if (e.target.closest('.tg') && el.contains(e.target.closest('.tg')) && el !== e.target.closest('.tg')) return;
    el.classList.add('is-pressed');
    const release = ripple(el, e.clientX, e.clientY, false);
    active = { el, release, x: e.clientX, y: e.clientY };
    if (e.pointerType === 'touch') haptic(6);
  }, { passive: true });
  const end = () => {
    if (!active) return;
    active.el.classList.remove('is-pressed');
    active.release();
    active = null;
  };
  document.addEventListener('pointerup', end, { passive: true });
  document.addEventListener('pointercancel', end, { passive: true });
  document.addEventListener('pointermove', (e) => {
    if (active && (Math.abs(e.clientX - active.x) > 14 || Math.abs(e.clientY - active.y) > 14)) end(); /* scrolling, not tapping */
  }, { passive: true });
  document.addEventListener('keydown', (e) => {
    if (e.repeat || (e.key !== 'Enter' && e.key !== ' ')) return;
    const el = document.activeElement;
    if (!el || !el.matches || !el.matches(RIPPLE_SEL) || el.matches(NO_RIPPLE)) return;
    const release = ripple(el, 0, 0, true);
    setTimeout(release, 120);
  });

  /* Toggle switches: a short haptic + spring is enough (no ripple). */
  document.addEventListener('click', (e) => {
    if (e.target.closest && e.target.closest('.tg')) haptic(10);
  });

  /* ---------------- drag-to-dismiss bottom sheets ---------------- */
  const modal = document.getElementById('modal');
  const card = document.getElementById('modal-card');
  let drag = null;
  card.addEventListener('pointerdown', (e) => {
    if (window.matchMedia('(min-width: 600px)').matches) return; /* dialogs on wide screens */
    const r = card.getBoundingClientRect();
    if (e.clientY - r.top > 40 || card.scrollTop > 0) return; /* only the handle zone */
    drag = { y: e.clientY, dy: 0, id: e.pointerId, t: performance.now() };
    card.setPointerCapture(e.pointerId);
    card.classList.add('dragging');
  });
  card.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag.dy = Math.max(0, e.clientY - drag.y);
    card.style.transform = `translateY(${drag.dy}px)`;
    modal.style.setProperty('--scrim-o', String(Math.max(0, 1 - drag.dy / 400)));
  });
  const dragEnd = (e) => {
    if (!drag || (e && e.pointerId !== drag.id)) return;
    const v = drag.dy / Math.max(1, performance.now() - drag.t);
    const close = drag.dy > 110 || v > 0.9;
    card.classList.remove('dragging');
    card.style.transform = '';
    modal.style.removeProperty('--scrim-o');
    drag = null;
    if (close && window.UI) UI.close(false);
  };
  card.addEventListener('pointerup', dragEnd);
  card.addEventListener('pointercancel', dragEnd);

  /* ---------------- composer: animate send <-> stop morph + haptic ---------------- */
  const send = document.getElementById('btn-send');
  new MutationObserver(() => {
    if (reduced()) return;
    send.classList.remove('morph');
    void send.offsetWidth;
    send.classList.add('morph');
  }).observe(send, { attributes: true, attributeFilter: ['aria-label'] });
  send.addEventListener('click', () => haptic(send.classList.contains('stop') ? 18 : 10));

  window.KaixiFx = { ripple, haptic };
})();
`````

## نکات بیلد و استقرار
1. در Supabase SQL editor فایل `kaixi-bot/supabase/v3.sql` را اجرا کن (بعد از `agent.sql`).
2. سرور را روی Vercel دیپلوی کن؛ `api/app.js` همچنان `maxDuration` ۳۰۰ ثانیه لازم دارد. پاسخ‌های استریم با `res.write` در runtime Node ارسال می‌شوند.
3. در `AndroidManifest.xml` خط `VIBRATE` را از `AndroidManifest.additions.xml` اضافه کن.
4. اپ را مثل قبل بیلد کن؛ وابستگی جدیدی به Cargo/npm اضافه نشده است.

## آنچه تست شد
- `node --check` روی همهٔ فایل‌های JS سرور و فرانت.
- `node --test kaixi-bot/test/v3-api.test.js` — ۱۷/۱۷ (استریم chat/agent، ابزار سرور و گوشی، توقف با قطع اتصال، agent_cancel، fallback وسط استریم با reset، regenerate/edit، پیام‌ها، گفتگوها، جستجو، خروجی، تنظیمات، انتقال تاریخچه، سازگاری chat قدیمی، توکن).
- `cargo test --lib` روی لینوکس دسکتاپ — ۵/۵ (شامل سرهم‌کردن UTF-8، پاک‌سازی URL و لغو تسک).
- Playwright با `__TAURI__` ساختگی در ۳۹۰×۸۴۴ و ۱۲۸۰×۸۰۰، تم تیره و روشن، و حالت سرور قدیمی — همهٔ بررسی‌ها موفق، صفر خطای کنسول.

