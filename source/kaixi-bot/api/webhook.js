'use strict';

const cfg = require('../lib/config');
const tg = require('../lib/telegram');
const ai = require('../lib/ai');
const db = require('../lib/db');
const fmt = require('../lib/format');
const kb = require('../lib/keyboards');
const texts = require('../lib/texts');
const { PERSONAS, getSystem, label: personaLabel } = require('../lib/personas');

const BOT_USERNAME = cfg.BOT_USERNAME;

/* ---------- helpers ---------- */

function allowed(userId) {
  if (!cfg.ALLOWED.length) return true;
  return cfg.ALLOWED.includes(String(userId));
}

function stripCommand(text) {
  const m = /^\/([a-zA-Z0-9_]+)(?:@(\w+))?(?:\s+([\s\S]*))?$/.exec(text || '');
  if (!m) return null;
  if (m[2] && m[2].toLowerCase() !== BOT_USERNAME.toLowerCase()) return null;
  return { cmd: m[1].toLowerCase(), args: (m[3] || '').trim() };
}

async function sendLong(chatId, html, opts = {}) {
  const chunks = fmt.render(html);
  for (const c of chunks) {
    await tg.sendMessage(chatId, c, opts);
  }
}

// Pull complete HTML documents (```html fences or a raw full page) out of an
// AI answer so they can be attached as real .files instead of dumped as text.
function extractHtmlDocs(answer) {
  const files = [];
  const text = String(answer).replace(/```([A-Za-z0-9_-]*)\n?([\s\S]*?)```/g, (m, _lang, code) => {
    const looksDoc =
      /<!doctype\s+html/i.test(code) ||
      (/<html[\s>]/i.test(code) && /<\/html>/i.test(code));
    if (looksDoc && code.length > 40) {
      files.push(code.replace(/\s+$/, '') + '\n');
      return '\n';
    }
    return m;
  });
  if (
    !files.length &&
    /^\s*(<!doctype\s+html|<html[\s>])/i.test(answer) &&
    /<\/html>\s*$/i.test(answer)
  ) {
    return { text: '', files: [String(answer).trim() + '\n'] };
  }
  return { text, files };
}

function isCommand(msg, cmd) {
  const c = stripCommand(msg.text || '');
  return c && c.cmd === cmd;
}

async function getSettings(chatId) {
  try {
    return (await db.getSettings(chatId)) || {};
  } catch (e) {
    console.error('getSettings', e.message);
    return {};
  }
}

async function upsertSettings(chatId, userId, patch) {
  const cur = await getSettings(chatId);
  const next = { ...cur, ...patch, chat_id: chatId, user_id: userId };
  try {
    await db.saveSettings(next);
  } catch (e) {
    console.error('saveSettings', e.message);
  }
  return next;
}

function currentModel(s) {
  return s.model || cfg.DEFAULT_MODEL;
}

/* ---------- chat ---------- */

async function handleChat(msg, userText) {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const s = await getSettings(chatId);
  const model = currentModel(s);
  const temp = s.temperature != null ? Number(s.temperature) : 0.7;
  const system = getSystem(s);
  const provider = s.provider || 'apinex';
  const thinking = s.thinking || null;

  tg.sendChatAction(chatId, 'typing');
  const beat = setInterval(() => tg.sendChatAction(chatId, 'typing'), 5000);

  try {
  let history = [];
  try {
    history = await db.getHistory(chatId, 30);
  } catch (e) {
    console.error('getHistory', e.message);
  }

  const messages = [{ role: 'system', content: system }];
  for (const h of history) {
    if (h.role === 'user' || h.role === 'assistant') {
      messages.push({ role: h.role, content: h.content });
    }
  }
  messages.push({ role: 'user', content: userText });

  let answer;
  try {
    answer = await ai.chat({ messages, model, temperature: temp, provider, thinking, tools: s.tools || {} });
  } catch (e) {
    console.error('ai.chat', e.message);
    return sendLong(chatId, ai.humanize(e));
  }

  try {
    await db.addMessages(chatId, userId, [
      { role: 'user', content: userText },
      { role: 'assistant', content: answer },
    ], model);
    await db.trimHistory(chatId, 40);
  } catch (e) {
    console.error('save history', e.message);
  }

  const { text: replyText, files } = extractHtmlDocs(answer);
  if (files.length) {
    const body = replyText.replace(/\n{3,}/g, '\n\n').trim();
    if (body) await sendLong(chatId, body);
    for (let i = 0; i < files.length; i++) {
      const name = files.length === 1 ? 'site.html' : `site-${i + 1}.html`;
      await tg
        .sendDocument(chatId, name, Buffer.from(files[i], 'utf8'), {
          caption: body ? `📄 ${name}` : '📄 فایل سایت شما آماده است',
        })
        .catch((e) => console.error('sendDocument', e.message));
    }
  } else {
    await sendLong(chatId, answer);
  }
  } finally {
    clearInterval(beat);
  }
}

async function handleVision(msg, prompt) {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const s = await getSettings(chatId);
  const model = currentModel(s);
  const temp = s.temperature != null ? Number(s.temperature) : 0.7;

  const photo = msg.photo[msg.photo.length - 1];
  if (photo.file_size && photo.file_size > 8 * 1024 * 1024) {
    return tg.sendMessage(chatId, '🖼 تصویر بزرگ‌تر از ۸ مگابایت است؛ تصویر کوچک‌تری بفرستید.');
  }

  tg.sendChatAction(chatId, 'typing');
  const vbeat = setInterval(() => tg.sendChatAction(chatId, 'typing'), 5000);

  try {
  let b64;
  try {
    const f = await tg.getFile(photo.file_id);
    const buf = await tg.downloadFile(f.file_path);
    b64 = buf.toString('base64');
  } catch (e) {
    console.error('download photo', e.message);
    return tg.sendMessage(chatId, '❌ دریافت تصویر ممکن نشد؛ دوباره تلاش کنید.');
  }

  let answer;
  try {
    answer = await ai.vision({ b64, prompt, model, temperature: temp });
  } catch (e) {
    console.error('ai.vision', e.message);
    return sendLong(chatId, ai.humanize(e));
  }

  try {
    await db.addMessages(chatId, userId, [
      { role: 'user', content: '[تصویر' + (prompt ? ': ' + prompt : '') + ']' },
      { role: 'assistant', content: answer },
    ], model);
    await db.trimHistory(chatId, 40);
  } catch (e) {
    console.error('save history', e.message);
  }

  await sendLong(chatId, answer);
  } finally {
    clearInterval(vbeat);
  }
}

/* ---------- one-shot commands ---------- */

async function oneShot(msg, systemPrompt, userText, label) {
  const chatId = msg.chat.id;
  const s = await getSettings(chatId);
  const model = currentModel(s);
  const temp = s.temperature != null ? Number(s.temperature) : 0.7;
  const provider = s.provider || 'apinex';
  const thinking = s.thinking || null;
  tg.sendChatAction(chatId, 'typing');
  let answer;
  try {
    answer = await ai.chat({
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userText },
      ],
      model,
      temperature: temp,
      provider,
      thinking,
    });
  } catch (e) {
    return sendLong(chatId, ai.humanize(e));
  }
  if (label) {
    await tg.sendMessage(chatId, label, { reply_to_message_id: msg.message_id }).catch(() => {});
  }
  await sendLong(chatId, answer);
}

function repliedText(msg) {
  const r = msg.reply_to_message;
  if (!r) return '';
  if (r.text) return r.text;
  if (r.caption) return r.caption;
  return '';
}

/* ---------- commands ---------- */

async function cmdStart(msg) {
  const name = msg.from.first_name || 'دوست عزیز';
  const s = await getSettings(msg.chat.id);
  await tg.sendMessage(
    msg.chat.id,
    texts.welcome(name, currentModel(s)),
    { reply_markup: { inline_keyboard: kb.mainMenu() } }
  );
}

async function cmdReset(msg) {
  try {
    await db.clearHistory(msg.chat.id);
  } catch (e) {
    console.error('clearHistory', e.message);
  }
  await tg.sendMessage(msg.chat.id, texts.resetDone);
}

async function cmdModel(msg, args) {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const s0 = await getSettings(chatId);
  const provider = s0.provider || 'apinex';
  if (args) {
    await upsertSettings(chatId, userId, { model: args });
    return tg.sendMessage(msg.chat.id, texts.modelSet(args));
  }
  const ids = await ai.listModels(provider);
  const s = await getSettings(chatId);
  if (!ids.length) {
    return tg.sendMessage(
      chatId,
      '❌ لیست مدل در دسترس نیست؛ مستقیم استفاده کنید:\n<code>/model نام‌مدل</code>',
      { parse_mode: 'HTML' }
    );
  }
  const { rows, page, total } = kb.modelMenu(ids, 0, currentModel(s));
  const provLabel = provider === 'apinex' ? 'Apinex' : 'RunComputer';
  await tg.sendMessage(
    chatId,
    `🧠 <b>انتخاب مدل</b> (${provLabel}) — صفحه ${page + 1} از ${total}\nمدل فعلی: <code>${currentModel(s)}</code>`,
    { parse_mode: 'HTML', reply_markup: { inline_keyboard: rows } }
  );
}

async function cmdModels(msg) {
  const s = await getSettings(msg.chat.id);
  const provider = s.provider || 'apinex';
  const ids = await ai.listModels(provider);
  if (!ids.length) return tg.sendMessage(msg.chat.id, '❌ لیست مدل در دسترس نیست.');
  const provLabel = provider === 'apinex' ? 'Apinex' : 'RunComputer';
  await sendLong(msg.chat.id, `📜 <b>مدل‌های ${provLabel}:</b>\n<code>` + ids.join('\n') + '</code>');
}

async function cmdProvider(msg) {
  const chatId = msg.chat.id;
  const s = await getSettings(chatId);
  const cur = s.provider || 'apinex';
  await tg.sendMessage(chatId, texts.providerMenu(cur), {
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: kb.providerMenu(cur) },
  });
}

async function cmdThinking(msg, args) {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const s = await getSettings(chatId);
  const cur = s.thinking || null;

  if (args) {
    const val = args.toLowerCase();
    if (val === 'off' || val === '0') {
      await upsertSettings(chatId, userId, { thinking: null });
      return tg.sendMessage(chatId, texts.thinkingSet(null));
    }
    if (['low', 'medium', 'high'].includes(val)) {
      await upsertSettings(chatId, userId, { thinking: val });
      return tg.sendMessage(chatId, texts.thinkingSet(val));
    }
    return tg.sendMessage(chatId, texts.USAGE_THINKING);
  }

  await tg.sendMessage(chatId, texts.thinkingMenu(cur), {
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: kb.thinkingMenu(cur) },
  });
}

async function cmdSettings(msg) {
  const s = await getSettings(msg.chat.id);
  await tg.sendMessage(msg.chat.id, settingsText(s), {
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: kb.settingsMenu(s) },
  });
}

function settingsText(s) {
  const prov = s.provider === 'apinex' ? 'Apinex' : 'RunComputer';
  const think = s.thinking ? `🧠 ${s.thinking}` : 'خاموش';
  return [
    '⚙️ <b>تنظیمات</b>',
    '',
    `🔌 ارائه‌دهنده: ${prov}`,
    `🧠 مدل: <code>${currentModel(s)}</code>`,
    `💭 فکر کردن: ${think}`,
    `🎭 شخصیت: ${personaLabel(s.persona)}`,
    `🌡 دما: <code>${s.temperature != null ? s.temperature : 0.7}</code>`,
    `🎯 سیستم‌پرامپت: ${s.system_prompt ? 'سفارشی ✅' : 'پیش‌فرض'}`,
  ].join('\n');
}

async function cmdSystem(msg, args) {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  if (!args) {
    const s = await getSettings(chatId);
    return tg.sendMessage(
      chatId,
      s.system_prompt
        ? `🎯 سیستم‌پرامپت فعلی:\n<code>${fmt.escapeHtml(s.system_prompt)}</code>`
        : '🎯 سیستم‌پرامپت سفارشی ندارید (حالت پیش‌فرض فعال است).\n' + texts.USAGE_SYSTEM,
      { parse_mode: 'HTML' }
    );
  }
  if (args.toLowerCase() === 'clear' || args.toLowerCase() === 'off') {
    await upsertSettings(chatId, userId, { system_prompt: null });
    return tg.sendMessage(chatId, texts.systemCleared());
  }
  await upsertSettings(chatId, userId, { system_prompt: args });
  await tg.sendMessage(chatId, texts.systemSet());
}

async function cmdImage(msg, args) {
  if (!args) return tg.sendMessage(msg.chat.id, texts.USAGE_IMAGE);
  const chatId = msg.chat.id;
  tg.sendChatAction(chatId, 'upload_photo');
  try {
    const out = await ai.image(args);
    if (out.url) {
      await tg.sendPhoto(chatId, out.url, { caption: fmt.escapeHtml(args).slice(0, 1000) });
    } else if (out.b64 || out.buffer) {
      const src = out.buffer || Buffer.from(out.b64, 'base64');
      await tg.sendPhoto(chatId, { source: src }, {
        caption: fmt.escapeHtml(args).slice(0, 1000),
      });
    }
  } catch (e) {
    console.error('ai.image', e.message);
    await sendLong(chatId, ai.humanize(e));
  }
}

async function cmdTranslate(msg, args) {
  const text = args || repliedText(msg);
  if (!text) return tg.sendMessage(msg.chat.id, texts.USAGE_TRANSLATE);
  return oneShot(
    msg,
    PERSONAS.translator.sys,
    text,
    '🌐 <b>ترجمه:</b>'
  );
}

async function cmdSummarize(msg, args) {
  const text = args || repliedText(msg);
  if (!text) return tg.sendMessage(msg.chat.id, texts.USAGE_SUMMARIZE);
  return oneShot(
    msg,
    'You are a summarizer. Summarize the user text concisely and accurately. Reply in Persian (the user\'s language). Use short paragraphs or bullets.',
    text,
    '📝 <b>خلاصه:</b>'
  );
}

async function cmdCode(msg, args) {
  const text = args || repliedText(msg);
  if (!text) return tg.sendMessage(msg.chat.id, texts.USAGE_CODE);
  return oneShot(msg, PERSONAS.coder.sys, text, '💻 <b>پاسخ کدنویسی:</b>');
}

async function cmdStats(msg) {
  const chatId = msg.chat.id;
  const s = await getSettings(chatId);
  let count = null;
  try {
    count = await db.countHistory(chatId);
  } catch (e) {
    console.error('count', e.message);
  }
  await tg.sendMessage(
    chatId,
    [
      '📊 <b>وضعیت</b>',
      '',
      `🧠 مدل: <code>${currentModel(s)}</code>`,
      `🎭 شخصیت: ${personaLabel(s.persona)}`,
      `🌡 دما: <code>${s.temperature != null ? s.temperature : 0.7}</code>`,
      `💬 پیام‌های ذخیره‌شده: <code>${count == null ? '؟' : count}</code>`,
      `🆔 شناسهٔ شما: <code>${msg.from.id}</code>`,
    ].join('\n'),
    { parse_mode: 'HTML' }
  );
}

/* ---------- callback queries ---------- */

async function onCallback(q) {
  const data = q.data || '';
  const chatId = q.message && q.message.chat.id;
  const msgId = q.message && q.message.message_id;
  const userId = q.from.id;
  const edit = (text, rows) =>
    chatId && msgId
      ? tg.editMessageText(chatId, msgId, text, {
          reply_markup: { inline_keyboard: rows },
        }).catch(() => {})
      : Promise.resolve();

  if (data === 'noop') return tg.answerCallbackQuery(q.id);

  if (data === 'a:menu') {
    await tg.answerCallbackQuery(q.id);
    const s = await getSettings(chatId);
    return edit(texts.welcome(q.from.first_name || 'دوست', currentModel(s)), kb.mainMenu());
  }

  if (data === 'a:help') {
    await tg.answerCallbackQuery(q.id);
    return edit(texts.HELP, kb.backToMenu());
  }

  if (data === 'a:settings') {
    await tg.answerCallbackQuery(q.id);
    const s = await getSettings(chatId);
    return edit(settingsText(s), kb.settingsMenu(s));
  }

  if (data === 'a:personas') {
    await tg.answerCallbackQuery(q.id);
    const s = await getSettings(chatId);
    return edit('🎭 <b>انتخاب شخصیت</b>', kb.personaMenu(s.persona));
  }

  if (data === 'a:temps') {
    await tg.answerCallbackQuery(q.id);
    const s = await getSettings(chatId);
    return edit('🌡 <b>دما (خلاقیت)</b>\nکم = دقیق‌تر، زیاد = خلاق‌تر', kb.tempMenu(s.temperature));
  }

  if (data === 'a:provider') {
    await tg.answerCallbackQuery(q.id);
    const s = await getSettings(chatId);
    const cur = s.provider || 'apinex';
    return edit(texts.providerMenu(cur), kb.providerMenu(cur));
  }

  if (data === 'a:thinking') {
    await tg.answerCallbackQuery(q.id);
    const s = await getSettings(chatId);
    const cur = s.thinking || null;
    return edit(texts.thinkingMenu(cur), kb.thinkingMenu(cur));
  }

  if (data === 'a:sysinfo') {
    await tg.answerCallbackQuery(q.id);
    const s = await getSettings(chatId);
    const text = s.system_prompt
      ? `🎯 <b>سیستم‌پرامپت فعلی:</b>\n<code>${fmt.escapeHtml(s.system_prompt)}</code>\n\nبرای تغییر:\n<code>/system متن جدید</code>\n<code>/system clear</code>`
      : `🎯 سیستم‌پرامپت سفارشی ندارید.\n\nبرای تنظیم:\n<code>/system متن دلخواه</code>\n<code>/system clear</code>`;
    return edit(text, kb.backToMenu());
  }

  if (data === 'a:reset') {
    try {
      await db.clearHistory(chatId);
      await tg.answerCallbackQuery(q.id, '✅ تاریخچه پاک شد');
    } catch (e) {
      await tg.answerCallbackQuery(q.id, '❌ خطا');
    }
    return;
  }

  if (data === 'a:stats') {
    await tg.answerCallbackQuery(q.id);
    const s = await getSettings(chatId);
    let count = null;
    try {
      count = await db.countHistory(chatId);
    } catch (_) { /* ignore */ }
    return edit(
      [
        '📊 <b>وضعیت</b>',
        '',
        `🧠 مدل: <code>${currentModel(s)}</code>`,
        `🎭 شخصیت: ${personaLabel(s.persona)}`,
        `🌡 دما: <code>${s.temperature != null ? s.temperature : 0.7}</code>`,
        `💬 پیام‌های ذخیره‌شده: <code>${count == null ? '؟' : count}</code>`,
      ].join('\n'),
      kb.backToMenu()
    );
  }

  if (data === 'a:models') {
    await tg.answerCallbackQuery(q.id);
    const s0 = await getSettings(chatId);
    const prov0 = s0.provider || 'apinex';
    const ids = await ai.listModels(prov0);
    const s = await getSettings(chatId);
    if (!ids.length) return edit('❌ لیست مدل در دسترس نیست.', kb.backToMenu());
    const { rows, page, total } = kb.modelMenu(ids, 0, currentModel(s));
    const provL = prov0 === 'apinex' ? 'Apinex' : 'RunComputer';
    return edit(
      `🧠 <b>انتخاب مدل</b> (${provL}) — صفحه ${page + 1} از ${total}\nمدل فعلی: <code>${currentModel(s)}</code>`,
      rows
    );
  }

  if (data.startsWith('mp:')) {
    await tg.answerCallbackQuery(q.id);
    const page = parseInt(data.slice(3), 10) || 0;
    const s0 = await getSettings(chatId);
    const prov0 = s0.provider || 'apinex';
    const ids = await ai.listModels(prov0);
    const s = await getSettings(chatId);
    const { rows, page: p, total } = kb.modelMenu(ids, page, currentModel(s));
    const provL = prov0 === 'apinex' ? 'Apinex' : 'RunComputer';
    return edit(
      `🧠 <b>انتخاب مدل</b> (${provL}) — صفحه ${p + 1} از ${total}\nمدل فعلی: <code>${currentModel(s)}</code>`,
      rows
    );
  }

  if (data.startsWith('m:')) {
    const model = data.slice(2);
    await upsertSettings(chatId, userId, { model });
    await tg.answerCallbackQuery(q.id, `✅ ${model}`);
    const s0 = await getSettings(chatId);
    const prov0 = s0.provider || 'apinex';
    const ids = await ai.listModels(prov0);
    const s = await getSettings(chatId);
    if (ids.length) {
      const { rows, page, total } = kb.modelMenu(ids, 0, model);
      const provL = prov0 === 'apinex' ? 'Apinex' : 'RunComputer';
      return edit(
        `🧠 <b>انتخاب مدل</b> (${provL}) — صفحه ${page + 1} از ${total}\nمدل فعلی: <code>${model}</code>`,
        rows
      );
    }
    return;
  }

  if (data.startsWith('pr:')) {
    const provider = data.slice(3);
    if (!['runcomputer', 'apinex'].includes(provider)) return tg.answerCallbackQuery(q.id, 'نامشخص');
    const defaultModel = provider === 'apinex' ? 'free/deepseek-v4.1-flash' : 'deepseek-v4.1-flash-1017';
    await upsertSettings(chatId, userId, { provider, model: defaultModel });
    await tg.answerCallbackQuery(q.id, `✅ ${provider === 'apinex' ? 'Apinex' : 'RunComputer'}`);
    const s = await getSettings(chatId);
    return edit(settingsText(s), kb.settingsMenu(s));
  }

  if (data.startsWith('th:')) {
    const thinking = data.slice(3) || null;
    if (thinking && !['low', 'medium', 'high'].includes(thinking)) return tg.answerCallbackQuery(q.id, 'نامشخص');
    await upsertSettings(chatId, userId, { thinking });
    await tg.answerCallbackQuery(q.id, `✅ ${thinking || 'خاموش'}`);
    const s = await getSettings(chatId);
    return edit(settingsText(s), kb.settingsMenu(s));
  }

  if (data.startsWith('p:')) {
    const persona = data.slice(2);
    if (!PERSONAS[persona]) return tg.answerCallbackQuery(q.id, 'نامشخص');
    await upsertSettings(chatId, userId, { persona, system_prompt: null });
    await tg.answerCallbackQuery(q.id, `✅ ${PERSONAS[persona].label}`);
    const s = await getSettings(chatId);
    return edit(settingsText(s), kb.settingsMenu(s));
  }

  if (data.startsWith('t:')) {
    const temperature = parseFloat(data.slice(2));
    if (Number.isNaN(temperature)) return tg.answerCallbackQuery(q.id, 'نامشخص');
    await upsertSettings(chatId, userId, { temperature });
    await tg.answerCallbackQuery(q.id, `✅ ${temperature}`);
    const s = await getSettings(chatId);
    return edit(settingsText(s), kb.settingsMenu(s));
  }

  await tg.answerCallbackQuery(q.id);
}

/* ---------- message routing ---------- */

function inGroup(msg) {
  return msg.chat.type !== 'private';
}

function botMentioned(msg) {
  const entities = (msg.entities || []).concat(msg.caption_entities || []);
  return entities.some(
    (e) => e.type === 'mention' && (msg.text || msg.caption || '').substr(e.offset, e.length).toLowerCase() === '@' + BOT_USERNAME.toLowerCase()
  );
}

function shouldRespondInGroup(msg) {
  if (msg.reply_to_message && msg.reply_to_message.from && msg.reply_to_message.from.is_bot) return true;
  if (botMentioned(msg)) return true;
  if (isCommand(msg, 'start') || isCommand(msg, 'help')) return true;
  return false;
}

async function handleMessage(msg) {
  if (!msg.from) return;
  if (msg.from.is_bot) return;
  const chatId = msg.chat.id;

  if (!allowed(msg.from.id)) {
    return tg.sendMessage(chatId, texts.ACCESS_DENIED);
  }

  if (inGroup(msg) && !shouldRespondInGroup(msg)) return;

  const c = stripCommand(msg.text || '');

  if (c) {
    switch (c.cmd) {
      case 'start':
        return cmdStart(msg);
      case 'help':
        return tg.sendMessage(chatId, texts.HELP, {
          reply_markup: { inline_keyboard: kb.mainMenu() },
        });
      case 'reset':
      case 'new':
        return cmdReset(msg);
      case 'model':
        return cmdModel(msg, c.args);
      case 'models':
        return cmdModels(msg);
      case 'provider':
        return cmdProvider(msg);
      case 'thinking':
        return cmdThinking(msg, c.args);
      case 'settings':
        return cmdSettings(msg);
      case 'system':
        return cmdSystem(msg, c.args);
      case 'image':
        return cmdImage(msg, c.args);
      case 'translate':
        return cmdTranslate(msg, c.args);
      case 'summarize':
        return cmdSummarize(msg, c.args);
      case 'code':
        return cmdCode(msg, c.args);
      case 'stats':
        return cmdStats(msg);
      default:
        return; // unknown command: ignore silently
    }
  }

  if (msg.photo && msg.photo.length) {
    return handleVision(msg, msg.caption || '');
  }

  if (msg.voice || msg.audio) {
    return tg.sendMessage(chatId, texts.VOICE_HINT);
  }

  if (msg.text) {
    return handleChat(msg, msg.text);
  }

  if (msg.sticker || msg.document || msg.video || msg.animation || msg.contact || msg.location) {
    return tg.sendMessage(chatId, texts.UNSUPPORTED);
  }
}

/* ---------- entry ---------- */

async function route(update) {
  if (update.callback_query) {
    try {
      await onCallback(update.callback_query);
    } catch (e) {
      console.error('callback error', e);
      await tg.answerCallbackQuery(update.callback_query.id, '❌ خطا').catch(() => {});
    }
    return;
  }
  if (update.message) {
    try {
      await handleMessage(update.message);
    } catch (e) {
      console.error('message error', e);
      try {
        await tg.sendMessage(update.message.chat.id, ai.humanize(e));
      } catch (_) { /* ignore */ }
    }
  }
  // other update types (edited messages, joins, etc.) are ignored
}

module.exports = { route, stripCommand };
