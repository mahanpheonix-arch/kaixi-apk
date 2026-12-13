'use strict';

// v3: plain chat (no agent loop) with conversations and optional streaming.
// Used by action=chat when a conversation is involved, and by
// action=chat_stream. The legacy action=chat (no conversation fields) keeps
// its original code path in api/app.js.
//
// Same behaviour as ai.chat(): persona/system prompt from settings, Hermes
// memory + skills in the system message, and the lightweight
// [[tool:name:arg]] marker loop (max 2 rounds) when tools are enabled.

const cfg = require('./config');
const db = require('./db');
const ai = require('./ai');
const hermes = require('./hermes');
const convos = require('./convos');
const streamMod = require('./stream');
const { getSystem } = require('./personas');

const APP_CHAT = convos.APP_CHAT;

function emit(hooks, obj) {
  if (hooks && typeof hooks.onEvent === 'function') {
    try {
      hooks.onEvent(obj);
    } catch (e) {
      console.error('chat event:', e.message);
    }
  }
}

function httpError(msg, status) {
  const e = new Error(msg);
  e.status = status;
  return e;
}

function summarize(v, n = 140) {
  const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '…' : s;
}

/** Resolves the conversation + the user message (new / edited / regenerated). */
async function resolveTurn(body) {
  const text = String(body.text || '').trim();
  if (body.regenerate || body.edit_message_id) {
    if (!convos.isUuid(body.conversation_id)) throw httpError('conversation_id لازم است', 400);
    const conversation = await convos.getConversation(body.conversation_id);
    if (!conversation) throw httpError('گفتگو پیدا نشد', 404);
    let row;
    if (body.edit_message_id) {
      row = await convos.getMessage(body.edit_message_id);
      if (!row || row.conversation_id !== conversation.id || row.role !== 'user') throw httpError('پیام برای ویرایش پیدا نشد', 404);
      if (!text) throw httpError('متن خالی است', 400);
      row = await convos.updateMessage(row.id, { content: text, meta: { ...(row.meta || {}), edited: true } });
    } else {
      row = await convos.lastUserMessage(conversation.id);
      if (!row) throw httpError('پیامی برای تولید دوباره نیست', 409);
    }
    await convos.deleteAfter(conversation.id, row.id);
    const userText = String(row.content || '').trim();
    const extra = row.meta && row.meta.att_text ? '\n\n' + row.meta.att_text : '';
    return { conversation, userMessage: row, userText, modelText: userText + extra };
  }
  if (!text) throw httpError('empty text', 400);
  const conversation = await convos.ensureConversation(body.conversation_id, text);
  const rows = await convos.addMessages(conversation.id, [{ role: 'user', content: text, meta: { mode: 'chat' } }]);
  return { conversation, userMessage: rows[0] || null, userText: text, modelText: text };
}

/**
 * Runs one chat turn.
 * hooks: {onEvent, onDone, signal, stream, fetchImpl}
 */
async function runChat(body, hooks = {}) {
  let settings = null;
  try {
    settings = await db.getSettings(APP_CHAT);
  } catch (e) {
    console.error('chat settings', e.message);
  }
  settings = settings || {};
  const prefs = settings.app_prefs && typeof settings.app_prefs === 'object' ? settings.app_prefs : {};
  const model = settings.model || cfg.DEFAULT_MODEL;
  const provider = settings.provider || 'apinex';
  const thinking = settings.thinking || null;
  const temp = settings.temperature != null ? Number(settings.temperature) : 0.7;
  const tools = settings.tools || {};

  const turn = await resolveTurn(body);
  emit(hooks, { type: 'conversation', conversation: turn.conversation });
  if (turn.userMessage) emit(hooks, { type: 'user_message', message: turn.userMessage });

  const history = await convos.historyFor(turn.conversation.id, {
    limit: 30,
    beforeId: turn.userMessage ? turn.userMessage.id : undefined,
  });
  const messages = [{ role: 'system', content: getSystem(settings) }, ...history, { role: 'user', content: turn.modelText }];

  const trace = [];
  let reply = '';
  let stoppedFlag = false;

  if (!hooks.stream) {
    reply = await ai.chat({ messages, model, temperature: temp, provider, thinking, allowWait: true, tools });
  } else {
    // Same system extras + tool reminder as ai.chat(), then a streamed turn.
    try {
      const extra = await hermes.systemExtras(tools);
      if (extra) messages[0].content = String(messages[0].content) + '\n\n' + extra;
    } catch (e) {
      console.error('chat extras:', e.message);
    }
    const wantTools = Object.values(tools).some(Boolean);
    if (wantTools) {
      const reminder = hermes.toolReminder(tools);
      if (reminder) messages[messages.length - 1].content += '\n\n' + reminder;
    }
    let partial = '';
    const streamTurn = async () => {
      partial = '';
      const out = await streamMod.streamChain({
        messages,
        model,
        temperature: temp,
        thinking,
        signal: hooks.signal,
        fetchImpl: hooks.fetchImpl,
        onDelta: (d) => {
          partial += d;
          emit(hooks, { type: 'delta', text: d });
        },
        onReset: () => {
          partial = '';
          emit(hooks, { type: 'reset' });
        },
      });
      return out.text;
    };
    try {
      reply = await streamTurn();
      if (wantTools) {
        for (let round = 0; round < 2; round++) {
          let call = hermes.extractTool(reply);
          if (!call && round === 0) call = hermes.inferTool(messages);
          if (!call) break;
          emit(hooks, { type: 'status', tool: call.name, step: round + 1 });
          let result;
          let ok = true;
          try {
            result = await hermes.runTool(call.name, call.arg);
          } catch (e) {
            ok = false;
            result = 'ابزار خطا داد: ' + String(e.message || e).slice(0, 300);
          }
          const step = { name: call.name, ok, summary: summarize(result), step: round + 1 };
          trace.push(step);
          emit(hooks, { type: 'step', step, index: trace.length - 1 });
          messages.push(
            { role: 'assistant', content: reply },
            {
              role: 'system',
              content:
                `نتیجهٔ واقعی ابزار ${call.name} که همین حالا سیستم اجرا کرد:\n${String(result).slice(0, 6000)}\n\n` +
                'اکنون فقط بر اساس این نتیجه، پاسخ نهایی کوتاه و طبیعی به پرسش کاربر بنویس.',
            }
          );
          emit(hooks, { type: 'reset' });
          reply = await streamTurn();
        }
      }
    } catch (e) {
      if ((e && e.aborted) || (hooks.signal && hooks.signal.aborted)) {
        stoppedFlag = true;
        reply = partial.trim() ? partial.trim() + '\n\n⏹ (متوقف شد)' : '⏹ متوقف شد';
      } else {
        throw e;
      }
    }
    if (!stoppedFlag) reply = hermes.stripToolMarkers(reply) || reply;
  }

  const meta = { mode: 'chat' };
  if (trace.length) meta.trace = trace;
  if (stoppedFlag) meta.stopped = true;
  let assistantMessage = null;
  try {
    const rows = await convos.addMessages(turn.conversation.id, [{ role: 'assistant', content: reply, meta }]);
    assistantMessage = rows[0] || null;
  } catch (e) {
    console.error('chat save:', e.message);
  }

  const out = {
    ok: true,
    reply,
    trace,
    conversation_id: turn.conversation.id,
    user_message: turn.userMessage,
    assistant_message: assistantMessage,
  };
  if (stoppedFlag) out.stopped = true;
  if (typeof hooks.onDone === 'function') {
    try {
      hooks.onDone(out);
    } catch (e) {
      console.error('chat onDone:', e.message);
    }
  }

  // Instant title -> nicer model title after the first exchange.
  if (!stoppedFlag && prefs.auto_title !== false) {
    try {
      const c = await convos.getConversation(turn.conversation.id);
      if (c && (c.message_count || 0) <= 2 && (c.title === convos.DEFAULT_TITLE || c.title === convos.titleFromText(turn.userText))) {
        const title = await titleFor(turn.userText, reply);
        if (title) {
          await convos.updateConversation(c.id, { title });
          out.title = title;
          emit(hooks, { type: 'title', conversation_id: c.id, title });
        }
      }
    } catch (e) {
      console.error('chat title:', e.message);
    }
  }
  try {
    out.conversation = await convos.getConversation(turn.conversation.id);
  } catch (_) { /* optional */ }
  return out;
}

/** Short model-generated title (15 s cap, null on failure). */
async function titleFor(userText, reply) {
  const work = streamMod
    .streamChain({
      messages: [
        { role: 'system', content: 'برای این گفتگو یک عنوان کوتاه فارسی (۲ تا ۶ کلمه) بنویس. فقط خود عنوان.' },
        { role: 'user', content: `کاربر: ${String(userText).slice(0, 800)}\n\nدستیار: ${String(reply).slice(0, 800)}` },
      ],
      temperature: 0.3,
      maxTokens: 40,
    })
    .then((o) => {
      const t = convos.cleanTitle(String(o.text || '').split('\n').find((l) => l.trim()) || '');
      return t && t !== convos.DEFAULT_TITLE ? t : null;
    })
    .catch(() => null);
  const timeout = new Promise((resolve) => setTimeout(() => resolve(null), 15000));
  return Promise.race([work, timeout]);
}

module.exports = { runChat, titleFor, resolveTurn };
