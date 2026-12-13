'use strict';

// Hermes-agent-inspired layer (concepts, not the actual Hermes runtime):
//   - memory  -> MEMORY.md / USER.md equivalents (ai_memory)
//   - skills  -> SKILL.md equivalents (ai_skills), injected progressively
//   - tools   -> lightweight marker protocol: model writes [[tool:name:arg]],
//                server executes and feeds [[result:name]] back (max 2 rounds)

const db = require('./db');

const TOOLS = {
  time: { desc: 'زمان و تاریخ فعلی (به وقت تهران)', arg: 'بدون آرگومان' },
  search: { desc: 'جستجوی وب', arg: 'متن جستجو' },
  fetch: { desc: 'خواندن متن یک صفحهٔ وب', arg: 'آدرس http/https' },
};

async function systemExtras(toolsEnabled) {
  const parts = [];

  try {
    const m = await db.getMemory();
    if (m && m.memory && String(m.memory).trim()) {
      parts.push('## حافظه (درس‌ها و نکات مهم)\n' + String(m.memory).trim().slice(0, 4000));
    }
    if (m && m.user_profile && String(m.user_profile).trim()) {
      parts.push('## دربارهٔ کاربر\n' + String(m.user_profile).trim().slice(0, 2000));
    }
  } catch (e) {
    console.error('hermes memory', e.message);
  }

  try {
    const skills = (await db.listSkills()).filter((s) => s.enabled);
    if (skills.length) {
      const block = skills
        .map((s) => `### ${s.name}${s.description ? ' — ' + s.description : ''}\n${String(s.content).slice(0, 2500)}`)
        .join('\n\n');
      parts.push('## مهارت‌ها (وقتی مناسب بود از این‌ها استفاده کن)\n' + block.slice(0, 8000));
    }
  } catch (e) {
    console.error('hermes skills', e.message);
  }

  const enabled = Object.entries(toolsEnabled || {})
    .filter(([, v]) => v)
    .map(([k]) => k)
    .filter((k) => TOOLS[k]);
  if (enabled.length) {
    const list = enabled.map((k) => `- ${k}: ${TOOLS[k].desc} (آرگومان: ${TOOLS[k].arg})`).join('\n');
    parts.push(
      '## ابزارها (واقعاً فعال‌اند)\n' +
        'این‌ها ابزارهای متنی ساده‌اند — نه function-calling. برای استفاده فقط کافی است پاسخ را با دقیقاً یک خط زیر تمام کنی:\n' +
        '[[tool:NAME:ARG]]\n' +
        list +
        '\nمثال: اگر ساعت پرسیدند، پاسخ را با [[tool:time:x]] تمام کن. ' +
        'سیستم خودش اجرا می‌کند و نتیجه را برمی‌گرداند؛ بعد از دیدن نتیجه پاسخ نهایی را بنویس. ' +
        'حداکثر یک ابزار در هر نوبت؛ فقط وقتی واقعاً لازم است.'
    );
  }

  return parts.join('\n\n');
}

// Short reminder appended right before the user's question (models obey
// instructions closer to the query better than distant system text).
function toolReminder(toolsEnabled) {
  const enabled = Object.entries(toolsEnabled || {})
    .filter(([, v]) => v)
    .map(([k]) => k)
    .filter((k) => TOOLS[k]);
  if (!enabled.length) return '';
  return (
    `[یادآوری سیستم: ابزار ${enabled.join('، ')} همین حالا واقعاً فعال است. ` +
    'اگر به آن نیاز داری فقط پاسخ را با یک خط مانند [[tool:time:x]] تمام کن؛ سیستم اجرا می‌کند و نتیجه را می‌فرستد.]'
  );
}

// Deterministic assist: when the model refuses to emit the marker, infer the
// tool from the user's intent so the loop still executes (acceptance: tools
// must be executable). Only used by ai.chat as a round-0 fallback.
function inferTool(messages) {
  if (!messages || !messages.length) return null;
  const users = messages.filter(
    (m) => m.role === 'user' && !String(m.content).startsWith('[[result:')
  );
  if (!users.length) return null;
  let text = String(users[users.length - 1].content);
  const cut = text.indexOf('[یادآوری سیستم');
  if (cut !== -1) text = text.slice(0, cut);
  text = text.trim();
  if (!text || /\[\[tool:/i.test(text)) return null;
  if (/(ساعت|زمان|امروز\s*چند|تاریخ\s*امروز|what\s*time|current\s*time)/i.test(text)) {
    return { name: 'time', arg: '' };
  }
  const urlM = /(https?:\/\/[^\s"'<>]+)/i.exec(text);
  if (urlM && /(بخوان|باز\s*کن|محتوا|متن\s*صفحه|fetch|read)/i.test(text)) {
    return { name: 'fetch', arg: urlM[1] };
  }
  if (/(جستجو|سرچ|گوگل|search|بگرد)/i.test(text)) {
    const q = text
      .replace(/(لطفاً|لطفا|یک|این|رو|را|بزن|کن|از)?\s*(جستجو|سرچ|گوگل|search|بگرد)/gi, ' ')
      .replace(/[:؟?،,.]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 200);
    return { name: 'search', arg: q || text.slice(0, 120) };
  }
  return null;
}

function extractTool(text) {
  const m = /\[\[tool:([a-z]+):([\s\S]*?)\]\]/i.exec(String(text || ''));
  if (!m) return null;
  const name = m[1].toLowerCase();
  if (!TOOLS[name]) return null;
  return { name, arg: String(m[2] || '').trim().slice(0, 500) };
}

function stripToolMarkers(text) {
  return String(text || '')
    .replace(/\[\[tool:[^\]]*\]\]/g, '')
    .replace(/\[\[result:[^\]]*\]\]/g, '')
    .trim();
}

async function runTool(name, arg) {
  if (name === 'time') {
    return new Date().toLocaleString('fa-IR', { timeZone: 'Asia/Tehran' }) + ' — به وقت تهران';
  }

  if (name === 'search') {
    const q = encodeURIComponent(String(arg || '').slice(0, 300));
    if (!q) return 'متن جستجو خالی بود.';
    const res = await fetch(`https://html.duckduckgo.com/html/?q=${q}`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; kaixi-assistant)' },
      signal: AbortSignal.timeout(15000),
    });
    const html = await res.text();
    const strip = (s) =>
      s
        .replace(/<[^>]+>/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#x27;/g, "'")
        .replace(/&#39;/g, "'")
        .replace(/\s+/g, ' ')
        .trim();
    const results = [];
    const re = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>([\s\S]*?)(?=<a[^>]*class="[^"]*result__a|$)/gi;
    let m;
    while ((m = re.exec(html)) && results.length < 5) {
      let url = m[1];
      try {
        if (url.includes('uddg=')) {
          url = decodeURIComponent(new URL(url, 'https://duckduckgo.com').searchParams.get('uddg') || url);
        }
      } catch (_) { /* keep as-is */ }
      const title = strip(m[2]);
      const snip = strip(m[3]).slice(0, 260);
      if (title) results.push(`- ${title}\n  ${url}${snip ? '\n  ' + snip : ''}`);
    }
    if (!results.length) {
      // Fallback: Bing RSS (structured XML, less often blocked than DDG).
      try {
        const res2 = await fetch(`https://www.bing.com/search?q=${q}&format=rss`, {
          headers: { 'User-Agent': 'Mozilla/5.0 (compatible; kaixi-assistant)' },
          signal: AbortSignal.timeout(12000),
        });
        const xml = await res2.text();
        const re2 = /<item>[\s\S]*?<title>([\s\S]*?)<\/title>[\s\S]*?<link>([\s\S]*?)<\/link>(?:[\s\S]*?<description>([\s\S]*?)<\/description>)?[\s\S]*?<\/item>/gi;
        let m2;
        while ((m2 = re2.exec(xml)) && results.length < 5) {
          const title = strip(m2[1]).replace(/<!\[CDATA\[|\]\]>/g, '').slice(0, 140);
          const url2 = (m2[2] || '').replace(/<!\[CDATA\[|\]\]>/g, '').trim();
          const snip = strip(m2[3] || '').replace(/<!\[CDATA\[|\]\]>/g, '').slice(0, 220);
          if (title && url2) results.push(`- ${title}\n  ${url2}${snip ? '\n  ' + snip : ''}`);
        }
      } catch (e) {
        console.error('bing rss fallback:', e.message);
      }
    }
    if (!results.length) return 'نتیجه‌ای پیدا نشد یا موتور جستجو در دسترس نیست.';
    return results.join('\n');
  }

  if (name === 'fetch') {
    const url = String(arg || '').trim();
    if (!/^https?:\/\//i.test(url)) return 'آدرس باید با http یا https شروع شود.';
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; kaixi-assistant)' },
      signal: AbortSignal.timeout(15000),
      redirect: 'follow',
    });
    let html = await res.text();
    html = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ');
    const text = html
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return text.slice(0, 4000) || 'صفحه متنی نداشت.';
  }

  return 'ابزار ناشناخته است.';
}

module.exports = { systemExtras, toolReminder, extractTool, inferTool, stripToolMarkers, runTool, TOOLS };
