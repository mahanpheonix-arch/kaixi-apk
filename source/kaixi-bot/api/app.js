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
// Auth: X-App-Token header (or ?token=) must equal env APP_TOKEN.

const cfg = require('../lib/config');
const ai = require('../lib/ai');
const db = require('../lib/db');
const providers = require('../lib/providers');
const tasksMod = require('../lib/tasks');
const { getSystem } = require('../lib/personas');
const agent = require('../lib/agent');
const store = require('../lib/store');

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
      res.status(200).json({ ok: true, memory: m.memory || '', user_profile: m.user_profile || '' });
      return;
    }
    if (action === 'memory' && req.method === 'POST') {
      const b = parseBody(req);
      const patch = {};
      if (b.memory !== undefined) patch.memory = String(b.memory).slice(0, 20000);
      if (b.user_profile !== undefined) patch.user_profile = String(b.user_profile).slice(0, 10000);
      const m = await db.saveMemory(patch);
      res.status(200).json({ ok: true, memory: m.memory || '', user_profile: m.user_profile || '' });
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
