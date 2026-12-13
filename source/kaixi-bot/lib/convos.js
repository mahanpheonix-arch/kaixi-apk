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
