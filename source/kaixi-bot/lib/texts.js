'use strict';

module.exports = {
  ACCESS_DENIED: '⛔ دسترسی شما مجاز نیست. با مدیر ربات تماس بگیرید.',

  VOICE_HINT:
    '🎤 پیام صوتی فعلاً پشتیبانی نمی‌شود؛ لطفاً تایپ کنید ✍️',

  UNSUPPORTED:
    'این نوع پیام پشتیبانی نمی‌شود ❌\nمتن، عکس و دستورات را امتحان کنید.',

  GROUP_HINT:
    '💡 در گروه‌ها فقط با ریپلای به پیام ربات یا با نوشتن @Kaixidiiebot جواب می‌دهم.',

  HELP: [
    '🤖 <b>راهنمای ربات</b>',
    '',
    '💬 <b>چت:</b> هر پیام متنی بفرست؛ جواب می‌دهم (با حافظهٔ مکالمه)',
    '🌐 <b>سایت بساز:</b> بگو «یک سایت … بساز» → فایل <code>.html</code> پیوست می‌شود',
    '🔄 <code>/reset</code> — پاک کردن تاریخچهٔ چت',
    '🧠 <code>/model</code> — منوی انتخاب مدل | <code>/model نام‌مدل</code>',
    '📜 <code>/models</code> — فهرست مدل‌های فعال',
    '🔌 <code>/provider</code> — انتخاب ارائه‌دهنده (RunComputer / Apinex)',
    '💭 <code>/thinking</code> — موتور فکر کردن (low/medium/high/off)',
    '⚙️ <code>/settings</code> — همهٔ تنظیمات',
    '🎯 <code>/system متن</code> — دستور سیستمی سفارشی | <code>/system clear</code>',
    '🖼 <code>/image توضیح</code> — تولید تصویر',
    '🌐 <code>/translate متن</code> — ترجمه (یا ریپلای کن)',
    '📝 <code>/summarize</code> — خلاصهٔ متن ریپلای‌شده',
    '💻 <code>/code وظیفه</code> — حالت برنامه‌نویسی',
    '📊 <code>/stats</code> — وضعیت و آمار',
    '',
    '💡 در گروه‌ها: ریپلای به پیام ربات یا نوشتن @Kaixidiiebot',
  ].join('\n'),

  USAGE_TRANSLATE:
    '📝 استفاده:\n<code>/translate متن</code>\nیا روی یک پیام ریپلای کن و بزن <code>/translate</code>',

  USAGE_SUMMARIZE:
    '📝 استفاده: روی متن مورد نظر ریپلای کن و بزن <code>/summarize</code>\nیا <code>/summarize متن</code>',

  USAGE_IMAGE:
    '🖼 استفاده: <code>/image یک گربه فضانورد با کلاه فضایی</code>',

  USAGE_SYSTEM:
    '🎯 استفاده: <code>/system تو دستیار فارسی من هستی و کوتاه جواب میدی</code>\nپاک کردن: <code>/system clear</code>',

  USAGE_CODE: '💻 استفاده: <code>/code یک API ساده برای todo بنویس</code>',

  NO_INPUT: '⚠️ متنی وارد نشد.',

  welcome(name, model) {
    return [
      `سلام <b>${name}</b>! 👋`,
      '',
      'من ربات هوش مصنوعی تو هستم؛ هر سوالی داری بپرس 🎯',
      '',
      `🧠 مدل فعلی: <code>${model}</code>`,
      '🎭 برای تنظیم شخصیت و مدل: /settings',
      '',
      'همین‌طوری یه پیام بفرست تا شروع کنیم 🚀',
    ].join('\n');
  },

  imageUsage() {
    return this.USAGE_IMAGE;
  },

  resetDone: '✅ تاریخچهٔ چت پاک شد. از نو شروع کنیم! 🚀',

  modelSet(m) {
    return `🧠 مدل فعال شد: <code>${m}</code>`;
  },

  personaSet(label) {
    return `🎭 شخصیت فعال شد: ${label}`;
  },

  tempSet(t) {
    return `🌡 دما تنظیم شد: <code>${t}</code>`;
  },

  systemSet() {
    return '🎯 دستور سیستمی ذخیره شد. از همین حالا اعمال می‌شود ✅';
  },

  systemCleared() {
    return '🗑 دستور سیستمی پاک شد؛ شخصیت پیش‌فرض فعال است.';
  },

  thinking: '🤔 دارم فکر می‌کنم…',

  USAGE_THINKING:
    '💭 استفاده:\\n<code>/thinking low</code> — سریع\\n<code>/thinking medium</code> — متوسط\\n<code>/thinking high</code> — عمیق\\n<code>/thinking off</code> — خاموش',

  providerMenu(cur) {
    const rc = cur === 'apinex' ? '' : ' ✅';
    const ax = cur === 'apinex' ? ' ✅' : '';
    return [
      '🔌 <b>ارائه‌دهندهٔ AI</b>',
      '',
      `.RunComputer${rc} — مدل‌های رایگان پایه`,
      `Apinex${ax} — ۲۳+ مدل رایگان (Claude, GPT, Gemini, DeepSeek...)`,
      '',
      'مدل فعلی بعد از تغییر عوض می‌شه؛ با /model مدل جدید انتخاب کن.',
    ].join('\\n');
  },

  thinkingMenu(cur) {
    const state = cur ? `فعال: ${cur}` : 'خاموش';
    return [
      '💭 <b>موتور فکر کردن (Thinking)</b>',
      '',
      `وضعیت: ${state}`,
      '',
      '🟢 کم — سریع، جواب کوتاه',
      '🟡 متوسط — متعادل',
      '🔴 زیاد — فکر عمیق، جواب بهتر ولی کندتر',
      '⛔ خاموش — بدون فکر کردن اضافه',
    ].join('\\n');
  },

  thinkingSet(val) {
    if (!val) return '💭 موتور فکر کردن خاموش شد.';
    const labels = { low: '🟢 کم (سریع)', medium: '🟡 متوسط', high: '🔴 زیاد (عمیق)' };
    return `💭 موتور فکر کردن فعال شد: ${labels[val]}`;
  },
};
