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
