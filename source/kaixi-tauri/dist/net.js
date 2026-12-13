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
