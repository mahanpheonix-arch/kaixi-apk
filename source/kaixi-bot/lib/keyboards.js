'use strict';

const { PERSONAS } = require('./personas');

const mainMenu = () => [
  [
    { text: '📖 راهنما', callback_data: 'a:help' },
    { text: '⚙️ تنظیمات', callback_data: 'a:settings' },
  ],
  [
    { text: '🧠 انتخاب مدل', callback_data: 'a:models' },
    { text: '🔄 ریست چت', callback_data: 'a:reset' },
  ],
  [{ text: '📊 وضعیت', callback_data: 'a:stats' }],
];

const backToMenu = () => [[{ text: '🏠 منو', callback_data: 'a:menu' }]];

const settingsMenu = (s) => [
  [
    { text: '🔌 ارائه‌دهنده', callback_data: 'a:provider' },
    { text: '💭 فکر کردن', callback_data: 'a:thinking' },
  ],
  [
    { text: '🎭 شخصیت', callback_data: 'a:personas' },
    { text: `🌡 دما: ${s.temperature != null ? s.temperature : 0.7}`, callback_data: 'a:temps' },
  ],
  [
    { text: '🧠 مدل', callback_data: 'a:models' },
    { text: '🎯 سیستم‌پرامپت', callback_data: 'a:sysinfo' },
  ],
  [
    { text: '🔄 ریست چت', callback_data: 'a:reset' },
    { text: '🏠 منو', callback_data: 'a:menu' },
  ],
];

const providerMenu = (current) => [
  [
    { text: (current === 'runcomputer' ? '✅ ' : '') + '.RunComputer', callback_data: 'pr:runcomputer' },
    { text: (current === 'apinex' ? '✅ ' : '') + 'Apinex', callback_data: 'pr:apinex' },
  ],
  [{ text: '🔙 بازگشت', callback_data: 'a:settings' }],
];

const thinkingMenu = (current) => [
  [
    { text: (current === 'low' ? '✅ ' : '') + '🟢 کم (سریع)', callback_data: 'th:low' },
    { text: (current === 'medium' ? '✅ ' : '') + '🟡 متوسط', callback_data: 'th:medium' },
  ],
  [
    { text: (current === 'high' ? '✅ ' : '') + '🔴 زیاد (عمیق)', callback_data: 'th:high' },
    { text: (!current ? '✅ ' : '') + '⛔ خاموش', callback_data: 'th:' },
  ],
  [{ text: '🔙 بازگشت', callback_data: 'a:settings' }],
];

const personaMenu = (current) => {
  const rows = Object.values(PERSONAS).map((p) => [
    {
      text: (current === p.key ? '✅ ' : '') + p.label,
      callback_data: `p:${p.key}`,
    },
  ]);
  rows.push([{ text: '🔙 بازگشت', callback_data: 'a:settings' }]);
  return rows;
};

const tempMenu = (current) => {
  const temps = [0.3, 0.7, 1.0];
  return [
    temps.map((t) => ({
      text: (Number(current) === t ? '✅ ' : '') + String(t),
      callback_data: `t:${t}`,
    })),
    [{ text: '🔙 بازگشت', callback_data: 'a:settings' }],
  ];
};

const modelMenu = (ids, page, current, pageSize = 8) => {
  const total = Math.max(1, Math.ceil(ids.length / pageSize));
  const p = Math.min(Math.max(0, page), total - 1);
  const slice = ids.slice(p * pageSize, p * pageSize + pageSize);
  const rows = slice.map((id) => [
    {
      text: (id === current ? '✅ ' : '') + (id.includes('free') ? '🆓 ' : '') + id,
      callback_data: `m:${id}`,
    },
  ]);
  const nav = [];
  if (p > 0) nav.push({ text: '◀️', callback_data: `mp:${p - 1}` });
  nav.push({ text: `${p + 1}/${total}`, callback_data: 'noop' });
  if (p < total - 1) nav.push({ text: '▶️', callback_data: `mp:${p + 1}` });
  rows.push(nav);
  rows.push([{ text: '🔙 بازگشت', callback_data: 'a:settings' }]);
  return { rows, page: p, total };
};

module.exports = {
  mainMenu,
  backToMenu,
  settingsMenu,
  providerMenu,
  thinkingMenu,
  personaMenu,
  tempMenu,
  modelMenu,
};
