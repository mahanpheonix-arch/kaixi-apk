'use strict';

// AI provider chain management (db-backed, env fallback in ai.js).
// The app UI reads/edits rows; ai.chat() walks enabled rows by priority.

const db = require('./db');
const ai = require('./ai');

let cache = { at: 0, rows: null };
const TTL = 30000;

async function listProviders({ fresh = false } = {}) {
  if (!fresh && cache.rows && Date.now() - cache.at < TTL) return cache.rows;
  const rows = await db.listProviders();
  cache = { at: Date.now(), rows: rows || [] };
  return cache.rows;
}

function invalidate() {
  cache = { at: 0, rows: null };
}

async function test(p) {
  const t0 = Date.now();
  try {
    const out = await ai.callCompatible({
      base: p.base_url,
      key: p.api_key,
      model: p.model,
      kind: p.kind,
      messages: [{ role: 'user', content: 'ping' }],
      temperature: 0,
      maxTokens: 16,
      timeoutMs: 30000,
    });
    if (p.id) await db.touchProvider(p.id, { ok: true }).catch(() => {});
    invalidate();
    return { ok: true, ms: Date.now() - t0, sample: String(out).slice(0, 80) };
  } catch (e) {
    if (p.id) await db.touchProvider(p.id, { error: e.message }).catch(() => {});
    invalidate();
    return { ok: false, ms: Date.now() - t0, error: String(e.message || e).slice(0, 300) };
  }
}

module.exports = { listProviders, invalidate, test };
