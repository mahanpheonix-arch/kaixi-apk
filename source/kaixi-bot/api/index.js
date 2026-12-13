'use strict';

// Vercel serverless entry: POST /api/webhook
// Always answers 200 fast; work happens before the response (Telegram tolerates ~10s).
const { route } = require('./webhook');

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, error: 'method not allowed' });
    return;
  }

  // Verify Telegram secret token if configured
  const secret = req.headers['x-telegram-bot-api-secret-token'];
  const expected = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (expected && secret !== expected) {
    res.status(403).json({ ok: false, error: 'forbidden' });
    return;
  }

  let update = req.body;
  if (typeof update === 'string') {
    try {
      update = JSON.parse(update);
    } catch (_) {
      res.status(400).json({ ok: false, error: 'bad json' });
      return;
    }
  }

  // Process synchronously — Vercel freezes functions after the response is
  // sent, so background work would never run. With reasoning_effort=low the
  // AI responds in ~7s, well within Telegram's ~60s webhook timeout.
  try {
    await route(update || {});
  } catch (e) {
    console.error('route failed', e);
  }

  res.status(200).json({ ok: true });
};
