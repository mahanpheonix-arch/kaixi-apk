'use strict';

// Hermes-style scheduled tasks (natural instructions, cron-lite schedules).
// Schedule formats:
//   "every 30m"           -> every N minutes
//   "daily 08:30"         -> once a day at 08:30 Asia/Tehran
// Execution: runs ai.chat, stores last_output, notifies owner on Telegram.

const db = require('./db');
const ai = require('./ai');
const tg = require('./telegram');

// Owner's private Telegram chat — where task results are delivered.
const OWNER_CHAT = 7702010929;

function tehranParts(d = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Tehran',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const p = {};
  for (const part of fmt.formatToParts(d)) p[part.type] = part.value;
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    minutes: parseInt(p.hour, 10) * 60 + parseInt(p.minute, 10),
  };
}

function isDue(t, now = new Date()) {
  if (!t.enabled) return false;
  const sch = String(t.schedule || '').trim();

  const every = /^every\s+(\d+)\s*(m|min|mins|minutes?)$/i.exec(sch);
  if (every) {
    const mins = Math.max(1, parseInt(every[1], 10));
    if (!t.last_run) return true;
    return now - new Date(t.last_run) >= mins * 60000;
  }

  const daily = /^daily\s+(\d{1,2}):(\d{2})$/.exec(sch);
  if (daily) {
    const target = parseInt(daily[1], 10) * 60 + parseInt(daily[2], 10);
    const nowT = tehranParts(now);
    if (nowT.minutes < target) return false;
    if (!t.last_run) return true;
    const lastT = tehranParts(new Date(t.last_run));
    return lastT.date !== nowT.date;
  }

  return false;
}

async function runTask(t) {
  const reply = await ai.chat({
    messages: [
      {
        role: 'system',
        content:
          'تو یک دستیار زمان‌بندی‌شده‌ای. وظیفهٔ محول‌شده را انجام بده و خروجی را کوتاه، مفید و به فارسی بنویس.',
      },
      { role: 'user', content: t.instruction },
    ],
    allowWait: true,
    tools: { time: true },
  });
  const output = String(reply).slice(0, 4000);
  await db.updateTask(t.id, { last_run: new Date().toISOString(), last_output: output });
  try {
    await tg.sendMessage(OWNER_CHAT, `⏰ ${t.name}\n\n${output}`);
  } catch (e) {
    console.error('task notify failed:', e.message);
  }
  return output;
}

async function tick({ force = false } = {}) {
  const tasks = await db.listTasks();
  const ran = [];
  for (const t of tasks || []) {
    if (force || isDue(t)) {
      try {
        await runTask(t);
        ran.push(t.name);
      } catch (e) {
        console.error('task failed:', t.name, e.message);
        try {
          await db.updateTask(t.id, {
            last_run: new Date().toISOString(),
            last_output: '❌ ' + String(e.message || e).slice(0, 500),
          });
        } catch (_) { /* best effort */ }
      }
    }
  }
  return ran;
}

module.exports = { tick, runTask, isDue, tehranParts };
