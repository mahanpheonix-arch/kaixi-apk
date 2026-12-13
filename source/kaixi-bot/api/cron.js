'use strict';

// Vercel Cron endpoint: runs due scheduled tasks (Hermes-style scheduler).
// Invoked every 5 minutes per vercel.json "crons"; Vercel sends
// `Authorization: Bearer $CRON_SECRET` when that env var is set.

const tasks = require('../lib/tasks');

module.exports = async (req, res) => {
  const secret = process.env.CRON_SECRET;
  const auth = req.headers.authorization || '';
  if (secret && auth !== `Bearer ${secret}`) {
    res.status(403).json({ ok: false, error: 'forbidden' });
    return;
  }
  try {
    const ran = await tasks.tick();
    res.status(200).json({ ok: true, ran: ran || [] });
  } catch (e) {
    console.error('cron failed', e);
    res.status(500).json({ ok: false, error: String(e.message || e) });
  }
};
