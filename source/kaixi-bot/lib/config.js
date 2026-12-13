'use strict';

const trimSlash = (s) => (s || '').replace(/\/+$/, '');

module.exports = {
  TOKEN: process.env.TELEGRAM_BOT_TOKEN || '',
  WEBHOOK_SECRET: process.env.TELEGRAM_WEBHOOK_SECRET || '',
  BOT_USERNAME: process.env.TELEGRAM_BOT_USERNAME || 'Kaixidiiebot',

  AI_BASE: trimSlash(process.env.AI_BASE_URL || 'https://api.runcomputer.id/v1'),
  AI_KEY: process.env.AI_API_KEY || '',
  DEFAULT_MODEL: process.env.AI_MODEL || 'deepseek-v4.1-flash-1017',
  IMAGE_MODEL: process.env.AI_IMAGE_MODEL || 'gpt-image-2.5-flare',

  APINEX_BASE: trimSlash(process.env.APINEX_BASE_URL || 'https://api.apinex.bond/v1'),
  APINEX_KEY: process.env.APINEX_API_KEY || '',

  SB_URL: trimSlash(process.env.SUPABASE_URL || ''),
  SB_KEY: process.env.SUPABASE_SERVICE_KEY || '',

  ALLOWED: (process.env.ALLOWED_USERS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),

  SYSTEM_PROMPT:
    process.env.SYSTEM_PROMPT ||
    'You are a helpful and friendly AI assistant. Answer in the same language the user writes in (Persian -> reply in Persian). Be accurate, concise and natural.',
};
