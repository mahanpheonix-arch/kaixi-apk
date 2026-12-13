'use strict';

const cfg = require('./config');

function base() {
  return {
    apikey: cfg.SB_KEY,
    Authorization: `Bearer ${cfg.SB_KEY}`,
    'Content-Type': 'application/json',
  };
}

async function rest(path, { method = 'GET', body, prefer } = {}) {
  const headers = base();
  if (prefer) headers.Prefer = prefer;
  const res = await fetch(`${cfg.SB_URL}/rest/v1${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text().catch(() => '');
  if (!res.ok) {
    throw new Error(`db ${res.status}: ${text.slice(0, 200)}`);
  }
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch (_) {
    return null;
  }
}

async function getSettings(chatId) {
  const rows = await rest(`/ai_bot_settings?chat_id=eq.${chatId}&select=*`);
  return rows && rows[0] ? rows[0] : null;
}

async function saveSettings(s) {
  return rest('/ai_bot_settings', {
    method: 'POST',
    prefer: 'resolution=merge-duplicates',
    body: {
      chat_id: s.chat_id,
      user_id: s.user_id || null,
      model: s.model || null,
      persona: s.persona || null,
      temperature: s.temperature != null ? s.temperature : null,
      system_prompt: s.system_prompt || null,
      provider: s.provider || 'apinex',
      thinking: s.thinking || null,
      updated_at: new Date().toISOString(),
    },
  });
}

async function getHistory(chatId, limit = 30) {
  const rows = await rest(
    `/ai_bot_history?chat_id=eq.${chatId}&select=role,content,id&order=id.desc&limit=${limit}`
  );
  return (rows || []).reverse();
}

async function addMessages(chatId, userId, items, model) {
  if (!items.length) return;
  return rest('/ai_bot_history', {
    method: 'POST',
    prefer: 'return=minimal',
    body: items.map((it) => ({
      chat_id: chatId,
      user_id: userId,
      role: it.role,
      content: it.content,
      model: model || null,
    })),
  });
}

async function trimHistory(chatId, keep = 40) {
  const rows = await rest(
    `/ai_bot_history?chat_id=eq.${chatId}&select=id&order=id.desc&limit=200`
  );
  const ids = (rows || []).map((r) => r.id);
  const drop = ids.slice(keep);
  if (!drop.length) return;
  await rest(`/ai_bot_history?id=in.(${drop.join(',')})`, { method: 'DELETE' });
}

async function clearHistory(chatId) {
  await rest(`/ai_bot_history?chat_id=eq.${chatId}`, { method: 'DELETE' });
}

async function countHistory(chatId) {
  const headers = base();
  headers.Prefer = 'count=exact';
  headers.Range = '0-0';
  const res = await fetch(
    `${cfg.SB_URL}/rest/v1/ai_bot_history?chat_id=eq.${chatId}&select=id`,
    { headers }
  );
  const cr = res.headers.get('content-range');
  if (!cr) return null;
  const total = cr.split('/')[1];
  return total === '*' ? null : parseInt(total, 10);
}

async function updateSettings(chatId, patch) {
  return rest(`/ai_bot_settings?chat_id=eq.${chatId}`, {
    method: 'PATCH',
    prefer: 'return=minimal',
    body: patch,
  });
}

/* ---- providers (AI chain) ---- */

async function listProviders() {
  return rest('/ai_providers?select=*&order=priority.asc,id.asc');
}

async function createProvider(p) {
  const rows = await rest('/ai_providers', {
    method: 'POST',
    prefer: 'return=representation',
    body: {
      name: p.name,
      kind: p.kind || 'openai',
      base_url: p.base_url,
      api_key: p.api_key || null,
      model: p.model,
      enabled: p.enabled !== false,
      priority: p.priority != null ? Number(p.priority) : 100,
    },
  });
  return rows && rows[0];
}

async function updateProvider(id, patch) {
  const rows = await rest(`/ai_providers?id=eq.${id}`, {
    method: 'PATCH',
    prefer: 'return=representation',
    body: patch,
  });
  return rows && rows[0];
}

async function deleteProvider(id) {
  return rest(`/ai_providers?id=eq.${id}`, { method: 'DELETE' });
}

async function touchProvider(id, { ok, error } = {}) {
  return rest(`/ai_providers?id=eq.${id}`, {
    method: 'PATCH',
    prefer: 'return=minimal',
    body: ok
      ? { last_ok: new Date().toISOString(), last_error: null }
      : { last_error: String(error || '').slice(0, 300) },
  });
}

/* ---- skills (Hermes-style procedural memory) ---- */

async function listSkills() {
  return rest('/ai_skills?select=*&order=name.asc');
}

async function createSkill(s) {
  const rows = await rest('/ai_skills', {
    method: 'POST',
    prefer: 'return=representation',
    body: {
      name: s.name,
      description: s.description || '',
      content: s.content,
      enabled: s.enabled !== false,
    },
  });
  return rows && rows[0];
}

async function updateSkill(id, patch) {
  const rows = await rest(`/ai_skills?id=eq.${id}`, {
    method: 'PATCH',
    prefer: 'return=representation',
    body: patch,
  });
  return rows && rows[0];
}

async function deleteSkill(id) {
  return rest(`/ai_skills?id=eq.${id}`, { method: 'DELETE' });
}

/* ---- memory (Hermes-style MEMORY.md / USER.md) ---- */

async function getMemory() {
  const rows = await rest('/ai_memory?id=eq.1&select=*');
  return (rows && rows[0]) || { memory: '', user_profile: '' };
}

async function saveMemory(patch) {
  const rows = await rest('/ai_memory?id=eq.1', {
    method: 'PATCH',
    prefer: 'return=representation',
    body: { ...patch, updated_at: new Date().toISOString() },
  });
  return rows && rows[0];
}

/* ---- scheduled tasks ---- */

async function listTasks() {
  return rest('/ai_tasks?select=*&order=id.asc');
}

async function createTask(t) {
  const rows = await rest('/ai_tasks', {
    method: 'POST',
    prefer: 'return=representation',
    body: {
      name: t.name,
      schedule: t.schedule,
      instruction: t.instruction,
      enabled: t.enabled !== false,
    },
  });
  return rows && rows[0];
}

async function updateTask(id, patch) {
  const rows = await rest(`/ai_tasks?id=eq.${id}`, {
    method: 'PATCH',
    prefer: 'return=representation',
    body: patch,
  });
  return rows && rows[0];
}

async function deleteTask(id) {
  return rest(`/ai_tasks?id=eq.${id}`, { method: 'DELETE' });
}

module.exports = {
  getSettings,
  saveSettings,
  updateSettings,
  getHistory,
  addMessages,
  trimHistory,
  clearHistory,
  countHistory,
  listProviders,
  createProvider,
  updateProvider,
  deleteProvider,
  touchProvider,
  listSkills,
  createSkill,
  updateSkill,
  deleteSkill,
  getMemory,
  saveMemory,
  listTasks,
  createTask,
  updateTask,
  deleteTask,
};
