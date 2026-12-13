'use strict';

const cfg = require('./config');

const API = `https://api.telegram.org/bot${cfg.TOKEN}`;

async function api(method, payload) {
  const res = await fetch(`${API}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({ ok: false, description: 'bad json' }));
  if (!data.ok) {
    const err = new Error(data.description || `telegram ${method} failed`);
    err.telegram = true;
    throw err;
  }
  return data.result;
}

async function apiMultipart(method, form) {
  const res = await fetch(`${API}/${method}`, {
    method: 'POST',
    body: form,
  });
  const data = await res.json().catch(() => ({ ok: false, description: 'bad json' }));
  if (!data.ok) {
    const err = new Error(data.description || `telegram ${method} failed`);
    err.telegram = true;
    throw err;
  }
  return data.result;
}

function sendDocument(chatId, filename, buffer, opts = {}) {
  const form = new FormData();
  form.append('chat_id', String(chatId));
  form.append('document', new Blob([buffer]), filename);
  for (const [k, v] of Object.entries(opts)) {
    if (v != null) form.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
  }
  return apiMultipart('sendDocument', form);
}

function sendMessage(chatId, text, opts = {}) {
  return api('sendMessage', {
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    ...opts,
  });
}

function sendChatAction(chatId, action = 'typing') {
  return api('sendChatAction', { chat_id: chatId, action }).catch(() => {});
}

function answerCallbackQuery(id, text) {
  return api('answerCallbackQuery', {
    callback_query_id: id,
    text: text || undefined,
    show_alert: false,
  }).catch(() => {});
}

function editMessageText(chatId, messageId, text, opts = {}) {
  return api('editMessageText', {
    chat_id: chatId,
    message_id: messageId,
    text,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    ...opts,
  });
}

function sendPhoto(chatId, photo, opts = {}) {
  if (photo && typeof photo === 'object' && photo.source) {
    const form = new FormData();
    form.append('chat_id', String(chatId));
    form.append('photo', new Blob([photo.source], { type: 'image/jpeg' }), 'image.jpg');
    for (const [k, v] of Object.entries(opts)) {
      if (v != null) form.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
    }
    return apiMultipart('sendPhoto', form);
  }
  return api('sendPhoto', { chat_id: chatId, photo, ...opts });
}

async function getFile(fileId) {
  return api('getFile', { file_id: fileId });
}

async function downloadFile(filePath) {
  const res = await fetch(`https://api.telegram.org/file/bot${cfg.TOKEN}/${filePath}`);
  if (!res.ok) throw new Error(`download failed: ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

module.exports = {
  api,
  sendMessage,
  sendDocument,
  sendChatAction,
  answerCallbackQuery,
  editMessageText,
  sendPhoto,
  getFile,
  downloadFile,
};
