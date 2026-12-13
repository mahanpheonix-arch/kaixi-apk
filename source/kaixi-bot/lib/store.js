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
