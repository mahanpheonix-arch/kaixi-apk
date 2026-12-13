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
