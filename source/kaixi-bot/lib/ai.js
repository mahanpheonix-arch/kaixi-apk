'use strict';

const cfg = require('./config');
const db = require('./db');
const hermes = require('./hermes');

let modelsCache = {};

function authHeaders(provider) {
  const key = provider === 'apinex' ? cfg.APINEX_KEY : cfg.AI_KEY;
  return { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
}

function baseFor(provider) {
  return provider === 'apinex' ? cfg.APINEX_BASE : cfg.AI_BASE;
}

function humanize(e) {
  const msg = (e && e.message) ? e.message : String(e);
  if (/insufficient|quota|top up|balance/i.test(msg)) {
    return '⚠️ اعتبار حساب هوش مصنوعی کافی نیست. لطفاً حساب خود را شارژ کنید یا با /model مدل دیگری (مثلاً مدل رایگان) انتخاب کنید.';
  }
  if (/rate.?limit|429|too many/i.test(msg)) {
    return '⏳ درخواست‌ها زیاد شده؛ چند لحظه بعد دوباره تلاش کنید.';
  }
  if (/model.*not.*found|unknown model|invalid.*model|does not exist/i.test(msg)) {
    return '❌ مدل پیدا نشد؛ با /models لیست مدل‌ها را ببینید.';
  }
  if (/timed? ?out|abort|ETIMEDOUT/i.test(msg)) {
    return '⏱ پاسخ مدل بیش از حد طول کشید؛ دوباره تلاش کنید.';
  }
  if (/Free limit reached/i.test(msg)) {
    return '⏳ محدودیت رایگان سرویس (هر ۴۵ ثانیه یک درخواست)؛ چند لحظه صبر کنید و دوباره تلاش کنید.';
  }
  if (/temporarily unavailable|unavailable/i.test(msg)) {
    return '⏳ مدل موقتاً در دسترس نیست؛ چند لحظه بعد دوباره تلاش کنید یا مدل دیگری انتخاب کنید.';
  }
  return '❌ خطا: ' + msg.slice(0, 300);
}

async function withTimeout(promise, ms) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await promise(ctrl.signal);
  } finally {
    clearTimeout(t);
  }
}

function throwAiError(data) {
  if (data.error) {
    const e = new Error(data.error.message || JSON.stringify(data.error));
    e.type = data.error.type;
    throw e;
  }
}

// Generic OpenAI-compatible call — used for db-configured provider rows and
// for the provider "test" action. kind='pollinations' routes to the free tier.
async function callCompatible({
  base,
  key,
  model,
  kind,
  messages,
  temperature = 0.7,
  maxTokens = 4096,
  thinking,
  allowWait,
  timeoutMs = 130000,
}) {
  if (kind === 'pollinations') {
    return pollinationsChat({ messages, temperature, maxTokens, allowWait });
  }
  const root = String(base || '').replace(/\/+$/, '');
  const url = /\/chat\/completions$/.test(root) ? root : `${root}/chat/completions`;
  const headers = { 'Content-Type': 'application/json' };
  if (key) headers.Authorization = `Bearer ${key}`;

  const call = (tok) =>
    withTimeout(async (signal) => {
      const body = { model: model || cfg.DEFAULT_MODEL, messages, temperature, max_tokens: tok };
      if (thinking) body.reasoning_effort = thinking;
      const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
      return res.json();
    }, timeoutMs);

  let data = await call(maxTokens);
  throwAiError(data);
  let choice = data.choices && data.choices[0];
  let content = choice && choice.message ? choice.message.content : null;

  if ((!content || !String(content).trim()) && choice && choice.finish_reason === 'length') {
    data = await call(Math.min(maxTokens * 4, 16384));
    throwAiError(data);
    choice = data.choices && data.choices[0];
    content = choice && choice.message ? choice.message.content : null;
  }
  if (!content || !String(content).trim()) {
    throw new Error('پاسخ خالی از مدل؛ دوباره تلاش کنید یا مدل دیگری انتخاب کنید.');
  }
  return content;
}

// Walk enabled provider rows (priority order); on total failure fall back to
// the free Pollinations tier. With an empty table, behave exactly like the
// original env-configured chain (Apinex -> Pollinations).
async function chainOrLegacy(opts) {
  let rows = [];
  try {
    rows = (await db.listProviders()).filter((p) => p.enabled);
  } catch (e) {
    console.error('providers list failed:', e.message);
  }

  if (!rows.length) {
    try {
      return await chatProvider(opts);
    } catch (e) {
      console.error('primary chat failed, using free fallback:', e.message);
      return pollinationsChat(opts);
    }
  }

  let lastErr = null;
  for (const p of rows) {
    try {
      const out = await callCompatible({
        base: p.base_url,
        key: p.api_key,
        model: p.model || opts.model,
        kind: p.kind,
        messages: opts.messages,
        temperature: opts.temperature,
        maxTokens: opts.maxTokens,
        thinking: opts.thinking,
        allowWait: opts.allowWait,
      });
      if (p.id) db.touchProvider(p.id, { ok: true }).catch(() => {});
      return out;
    } catch (e) {
      lastErr = e;
      if (p.id) db.touchProvider(p.id, { error: e.message }).catch(() => {});
      console.error(`provider "${p.name}" failed:`, e.message);
    }
  }
  console.error('all configured providers failed -> free fallback:', lastErr && lastErr.message);
  return pollinationsChat(opts);
}

async function chat(opts) {
  // Hermes layer: append memory + skills (+ tool instructions) to the system.
  if (opts.messages && opts.messages[0] && opts.messages[0].role === 'system') {
    try {
      const extra = await hermes.systemExtras(opts.tools);
      if (extra) opts.messages[0].content = String(opts.messages[0].content) + '\n\n' + extra;
    } catch (e) {
      console.error('hermes extras failed:', e.message);
    }
  }

  // Reminder glued to the user's question — improves marker compliance.
  const wantToolsNow = !!(opts.tools && Object.values(opts.tools).some(Boolean));
  if (wantToolsNow && opts.messages && opts.messages.length) {
    const lastUser = [...opts.messages].reverse().find((m) => m.role === 'user');
    const reminder = hermes.toolReminder(opts.tools);
    if (lastUser && reminder && !String(lastUser.content).includes('[یادآوری سیستم')) {
      lastUser.content = String(lastUser.content) + '\n\n' + reminder;
    }
  }

  let reply = await chainOrLegacy(opts);

  // Lightweight tool loop (max 2 rounds): model may emit [[tool:name:arg]].
  const wantTools = !!(opts.tools && Object.values(opts.tools).some(Boolean));
  if (wantTools) {
    let lastTool = null;
    let lastResult = null;
    for (let round = 0; round < 2; round++) {
      let call = hermes.extractTool(reply);
      if (!call && round === 0) {
        // Model refused the marker -> server-side deterministic assist.
        call = hermes.inferTool(opts.messages);
        if (call) console.error(`tool assist: inferred "${call.name}" from user intent`);
      }
      if (!call) break;
      let result;
      try {
        result = await hermes.runTool(call.name, call.arg);
      } catch (e) {
        result = 'ابزار خطا داد: ' + String(e.message || e).slice(0, 300);
      }
      lastTool = call;
      lastResult = result;
      opts.messages = [
        ...opts.messages,
        { role: 'assistant', content: reply },
        {
          role: 'system',
          content:
            `نتیجهٔ واقعی ابزار ${call.name} که همین حالا سیستم اجرا کرد:\n` +
            `${String(result).slice(0, 6000)}\n\n` +
            'اکنون فقط بر اساس این نتیجه، پاسخ نهایی کوتاه و طبیعی به پرسش کاربر بنویس. ' +
            'بگو ابزار در دسترس نیست ممنوع است.',
        },
      ];
      reply = await chainOrLegacy(opts);
    }
    // Last-resort determinism: if the model still refuses after seeing the
    // real result, hand the raw result to the user instead of the refusal.
    if (
      lastResult &&
      /(در دسترس نیست|دسترسی ندارم|ابزار.*نیست|نمی‌توانم.*بررسی)/.test(reply)
    ) {
      reply = `✅ نتیجهٔ ابزار ${lastTool.name}:\n${String(lastResult).slice(0, 4000)}`;
    }
    const cleaned = hermes.stripToolMarkers(reply);
    if (cleaned) reply = cleaned;
  }
  return reply;
}

// Free, no-key fallback: Pollinations.ai OpenAI-compatible text API.
// Anonymous tier: 1 reply / 45s per IP. When allowWait is set (app API,
// 300s timeout), wait out the limit once instead of failing fast.
async function pollinationsChat({ messages, temperature = 0.7, maxTokens = 4096, allowWait }) {
  const body = {
    model: 'openai',
    messages,
    temperature,
    max_tokens: maxTokens,
  };
  const call = () =>
    withTimeout(async (signal) => {
      const res = await fetch('https://text.pollinations.ai/openai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      });
      return res.json();
    }, 90000);

  let data;
  try {
    data = await call();
    if (data.error) {
      throw new Error((data.error && data.error.message) || JSON.stringify(data.error));
    }
  } catch (e) {
    const m = /Retry after (\d+)s/i.exec(String(e.message || ''));
    if (allowWait && m && Number(m[1]) <= 50) {
      console.error(`pollinations rate limit, waiting ${m[1]}s`);
      await new Promise((r) => setTimeout(r, (Number(m[1]) + 3) * 1000));
      data = await call();
      if (data.error) {
        throw new Error((data.error && data.error.message) || JSON.stringify(data.error));
      }
    } else {
      throw e;
    }
  }

  const content = data.choices && data.choices[0] && data.choices[0].message
    ? data.choices[0].message.content
    : null;
  if (!content || !String(content).trim()) {
    throw new Error('پاسخ خالی از سرویس رایگان؛ دوباره تلاش کنید.');
  }
  return content;
}

async function chatProvider({ messages, model, temperature = 0.7, maxTokens = 4096, provider, thinking }) {
  const base = baseFor(provider);
  const call = async (tok) => {
    const body = {
      model: model || cfg.DEFAULT_MODEL,
      messages,
      temperature,
      max_tokens: tok,
    };
    if (thinking) {
      body.reasoning_effort = thinking; // 'low' | 'medium' | 'high'
    }
    return withTimeout(async (signal) => {
      const res = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: authHeaders(provider),
        body: JSON.stringify(body),
        signal,
      });
      return res.json();
    }, 130000);
  };

  let data = await call(maxTokens);
  throwAiError(data);

  let choice = data.choices && data.choices[0];
  let content = choice && choice.message ? choice.message.content : null;

  // Reasoning models (e.g. deepseek) may spend all tokens thinking ->
  // content comes back null with finish_reason=length. Retry with more room.
  if ((!content || !String(content).trim()) && choice && choice.finish_reason === 'length') {
    data = await call(Math.min(maxTokens * 4, 16384));
    throwAiError(data);
    choice = data.choices && data.choices[0];
    content = choice && choice.message ? choice.message.content : null;
  }

  if (!content || !String(content).trim()) {
    throw new Error('پاسخ خالی از مدل؛ دوباره تلاش کنید یا مدل دیگری انتخاب کنید.');
  }
  return content;
}

async function vision({ b64, mime = 'image/jpeg', prompt, model, temperature = 0.7, provider }) {
  const base = baseFor(provider);
  const body = {
    model: model || cfg.DEFAULT_MODEL,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: prompt || 'این تصویر را توصیف کن.' },
          { type: 'image_url', image_url: { url: `data:${mime};base64,${b64}` } },
        ],
      },
    ],
    temperature,
    max_tokens: 2048,
  };
  const data = await withTimeout(async (signal) => {
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: authHeaders(provider),
      body: JSON.stringify(body),
      signal,
    });
    return res.json();
  }, 130000);

  throwAiError(data);
  const content = data.choices && data.choices[0] && data.choices[0].message
    ? data.choices[0].message.content
    : null;
  if (!content || !String(content).trim()) {
    throw new Error('پاسخ خالی از مدل؛ آیا مدل انتخاب‌شده از تصویر پشتیبانی می‌کند؟');
  }
  return content;
}

async function listModels(provider) {
  const cacheKey = provider || 'apinex';
  if (!modelsCache[cacheKey]) modelsCache[cacheKey] = { at: 0, ids: [] };
  const cache = modelsCache[cacheKey];
  const now = Date.now();
  if (cache.ids.length && now - cache.at < 10 * 60 * 1000) {
    return cache.ids;
  }
  try {
    const res = await fetch(`${baseFor(provider)}/models`, {
      headers: authHeaders(provider),
    });
    const data = await res.json();
    if (data.data && Array.isArray(data.data)) {
      const ids = data.data.map((m) => m.id).filter(Boolean).sort();
      cache.at = now;
      cache.ids = ids;
      return ids;
    }
  } catch (_) { /* fall through to cache/empty */ }
  return cache.ids;
}

async function image(prompt, { allowWait } = {}) {
  const body = { model: cfg.IMAGE_MODEL, prompt, n: 1, size: '1024x1024' };
  try {
    const data = await withTimeout(async (signal) => {
      const res = await fetch(`${cfg.AI_BASE}/images/generations`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify(body),
        signal,
      });
      return res.json();
    }, 120000);

    if (data.error) {
      const e = new Error(data.error.message || JSON.stringify(data.error));
      e.type = data.error.type;
      throw e;
    }
    const item = data.data && data.data[0];
    if (item && item.b64_json) return { b64: item.b64_json };
    if (item && item.url) return { url: item.url };
    if (!item) throw new Error('پاسخ خالی از سرویس تصویر');
  } catch (e) {
    // Paid provider failed (e.g. 402 no balance) -> fall back to free service below.
    console.error('image primary failed, using free fallback:', e.message);
  }

  // Free fallback: Pollinations.ai — no API key, no balance needed.
  // Anonymous tier: 1 image / 45s per IP (FREE_LIMIT 402 with Retry-after).
  let lastErr;
  let waits = 0;
  for (let attempt = 0; attempt < 3; attempt++) {
    const seed = Math.floor(Math.random() * 1e6);
    const url =
      'https://image.pollinations.ai/prompt/' +
      encodeURIComponent(String(prompt || 'a beautiful picture')) +
      `?width=1024&height=1024&nologo=true&seed=${seed}`;
    try {
      const buf = await withTimeout(async (signal) => {
        const res = await fetch(url, { signal });
        if (!res.ok) {
          let detail = '';
          try {
            detail = await res.text();
          } catch (_) { /* ignore */ }
          throw new Error(`سرویس تصویر رایگان: ${res.status} ${detail}`.slice(0, 400));
        }
        return Buffer.from(await res.arrayBuffer());
      }, 90000);
      if (buf.length < 2000) throw new Error('پاسخ نامعتبر از سرویس تصویر رایگان');
      return { buffer: buf, mime: 'image/jpeg' };
    } catch (e) {
      lastErr = e;
      console.error(`image free attempt ${attempt + 1} failed:`, e.message);
      const m = /Retry after (\d+)s/i.exec(String(e.message || ''));
      if (allowWait && m && Number(m[1]) <= 50 && waits < 2) {
        waits++;
        console.error(`image rate limit, waiting ${m[1]}s`);
        await new Promise((r) => setTimeout(r, (Number(m[1]) + 3) * 1000));
        attempt--; // retry the same slot after the wait
      }
    }
  }
  throw lastErr || new Error('تولید تصویر ناموفق بود؛ دوباره تلاش کنید.');
}

module.exports = { chat, vision, listModels, image, humanize, callCompatible };
