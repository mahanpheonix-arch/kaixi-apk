'use strict';

// Chat attachments: decode, extract text (html/txt/csv/md/json/pdf), keep
// images as data URLs for vision-capable providers, and persist in ai_files.

const store = require('./store');

const MAX_FILES = 3;
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_TEXT = 12000; // chars of extracted text handed to the model per file

const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|xml|log|ini|ya?ml|js|ts|py|rs|kt|java|css|sql|sh)$/i;
const HTML_EXT = /\.(html?|xhtml)$/i;
const IMG_EXT = /\.(png|jpe?g|gif|webp|bmp|heic)$/i;

function guessMime(name, mime) {
  const m = String(mime || '').toLowerCase();
  if (m && m !== 'application/octet-stream') return m;
  const n = String(name || '').toLowerCase();
  if (HTML_EXT.test(n)) return 'text/html';
  if (/\.csv$/.test(n)) return 'text/csv';
  if (/\.md$|\.markdown$/.test(n)) return 'text/markdown';
  if (/\.json$/.test(n)) return 'application/json';
  if (/\.pdf$/.test(n)) return 'application/pdf';
  if (/\.png$/.test(n)) return 'image/png';
  if (/\.jpe?g$/.test(n)) return 'image/jpeg';
  if (/\.gif$/.test(n)) return 'image/gif';
  if (/\.webp$/.test(n)) return 'image/webp';
  if (TEXT_EXT.test(n)) return 'text/plain';
  return 'application/octet-stream';
}

function kindOf(name, mime) {
  if (/^image\//.test(mime) || IMG_EXT.test(name)) return 'image';
  if (mime === 'application/pdf' || /\.pdf$/i.test(name)) return 'pdf';
  if (mime === 'text/html' || HTML_EXT.test(name)) return 'html';
  if (/^text\//.test(mime) || mime === 'application/json' || TEXT_EXT.test(name)) return 'text';
  return 'other';
}

function decodeEntities(s) {
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)));
}

function htmlToText(html) {
  return decodeEntities(
    String(html)
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr)\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*/g, '\n')
    .trim();
}

async function pdfToText(buf) {
  // pdf-parse 1.1.1: require the lib entry directly (the package index runs a
  // debug self-test that reads a missing file on serverless).
  const pdfParse = require('pdf-parse/lib/pdf-parse.js');
  const out = await pdfParse(buf);
  return String(out.text || '').replace(/\n\s*\n\s*/g, '\n').trim();
}

// Validate + decode + extract + persist. Throws a Persian error on limits.
async function processAttachments(list, sessionId) {
  if (!Array.isArray(list) || !list.length) return [];
  if (list.length > MAX_FILES) throw new Error(`حداکثر ${MAX_FILES} پیوست مجاز است.`);
  const out = [];
  for (const a of list) {
    const name = String((a && a.name) || 'file').slice(0, 200);
    const b64 = String((a && a.content_b64) || '').replace(/^data:[^,]*,/, '');
    if (!b64) throw new Error(`پیوست «${name}» خالی است.`);
    const buf = Buffer.from(b64, 'base64');
    if (buf.length > MAX_BYTES) throw new Error(`پیوست «${name}» بیشتر از ۵ مگابایت است.`);
    const mime = guessMime(name, a.mime);
    const kind = kindOf(name, mime);

    let text = '';
    let dataUrl = null;
    try {
      if (kind === 'html') text = htmlToText(buf.toString('utf8'));
      else if (kind === 'text') text = buf.toString('utf8');
      else if (kind === 'pdf') text = await pdfToText(buf);
      else if (kind === 'image') dataUrl = `data:${mime};base64,${buf.toString('base64')}`;
    } catch (e) {
      text = `(استخراج متن ناموفق بود: ${String(e.message || e).slice(0, 160)})`;
    }

    // Stored content: text files keep their original text (HTML kept as-is so
    // the in-app viewer can render it); binaries keep a data URL.
    let stored;
    if (kind === 'html' || kind === 'text') stored = buf.toString('utf8');
    else stored = `data:${mime};base64,${buf.toString('base64')}`;

    let row = null;
    try {
      row = await store.saveFile({ session_id: sessionId, name, mime, size: buf.length, content: stored });
    } catch (e) {
      console.error('ai_files save failed:', e.message);
    }

    out.push({
      id: row ? row.id : null,
      name,
      mime,
      size: buf.length,
      kind,
      text: text ? text.slice(0, MAX_TEXT) : '',
      truncated: text.length > MAX_TEXT,
      dataUrl,
    });
  }
  return out;
}

// Text block appended to the user's message for the model.
function attachmentsPrompt(files) {
  if (!files || !files.length) return '';
  return files
    .map((f) => {
      if (f.kind === 'image') return `[پیوست: ${f.name}] (تصویر، ${f.mime})`;
      if (f.text) {
        return `[پیوست: ${f.name}] (${f.mime})\n<<<\n${f.text}${f.truncated ? '\n…(بریده شد)' : ''}\n>>>`;
      }
      return `[پیوست: ${f.name}] (${f.mime}، محتوای متنی قابل استخراج نیست)`;
    })
    .join('\n\n');
}

function historyTags(files) {
  if (!files || !files.length) return '';
  return files.map((f) => `[پیوست: ${f.name}]`).join(' ');
}

module.exports = {
  processAttachments,
  attachmentsPrompt,
  historyTags,
  htmlToText,
  guessMime,
  kindOf,
  MAX_FILES,
  MAX_BYTES,
};
