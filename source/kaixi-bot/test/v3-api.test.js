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
