/**
 * api/live-analyze.js — on-demand, no-cache analysis for a single scrip.
 *
 * This is the fix for the dashboard's stale-data problem: instead of
 * reading from analysis_cache (only updated when the cron job completes —
 * which has been unreliable), this calls analyzeOne() directly, exactly
 * like the Telegram /analyze command does. Fresh Dhan data, fresh signal
 * score, fresh option advice, fresh narrative — computed right now.
 *
 * GET /api/live-analyze?symbol=NIFTY&key=SECRET
 *
 * Takes longer than a cached read (typically 8-18s — several sequential
 * Dhan API calls plus narrative generation) but is never stale and never
 * silently broken by a hung cron job.
 */
const { getActiveWatchlist } = require('../src/supabase');
const { analyzeOne } = require('../src/analyze');

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const secret = process.env.DASHBOARD_SECRET;
  if (secret && req.query.key !== secret) return res.status(401).json({ error: 'Unauthorized' });

  const symbol = (req.query.symbol || '').toUpperCase();
  if (!symbol) return res.status(400).json({ error: 'symbol param required' });

  try {
    const watchlist = await getActiveWatchlist();
    const scrip = watchlist.find(s => s.symbol === symbol);
    if (!scrip) return res.status(404).json({ error: symbol + ' not in watchlist' });

    console.log('[live-analyze] running full analysis for ' + symbol + '...');
    const t0 = Date.now();

    const result = await analyzeOne(scrip, 'intraday');

    console.log('[live-analyze] ' + symbol + ' completed in ' + (Date.now() - t0) + 'ms');

    return res.status(200).json({ ok: true, fetchedAt: new Date().toISOString(), ...result });

  } catch (err) {
    console.error('[live-analyze] ' + symbol + ' failed:', err.message);
    return res.status(500).json({ ok: false, error: err.message });
  }
};
