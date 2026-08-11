/**
 * api/oi-snapshot-capture.js — lightweight endpoint for the 5-minute cron.
 * GET /api/oi-snapshot-capture?symbol=NIFTY&key=SECRET
 *
 * Does the minimum work needed to capture a strike-level OI snapshot:
 * fetch current price, fetch option chain, record ±5 strikes. No signal
 * engine, no narrative, no checklist — this is purely for background
 * history capture so the dashboard has baseline coverage even when
 * nobody has it open.
 */
const { getActiveWatchlist } = require('../src/supabase');
const { getOptionChainData } = require('../src/optionChain');
const { getDailyHistorical }  = require('../src/dhan');
let recordStrikeSnapshots = async () => {};
try {
  ({ recordStrikeSnapshots } = require('../src/oiSnapshotStore'));
} catch (e) {
  console.warn('[oi-snapshot-capture] oiSnapshotStore module not available:', e.message);
}

function daysAgoISO(n) { const IST = 5.5*60*60*1000; return new Date(Date.now()+IST-n*864e5).toISOString().slice(0,10); }
function todayISO() { const IST = 5.5*60*60*1000; return new Date(Date.now()+IST).toISOString().slice(0,10); }

module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  const secret = process.env.DASHBOARD_SECRET;
  if (secret && req.query.key !== secret) return res.status(401).json({ error: 'Unauthorized' });

  const symbol = (req.query.symbol || '').toUpperCase();
  if (!symbol) return res.status(400).json({ error: 'symbol param required' });

  try {
    const watchlist = await getActiveWatchlist();
    const scrip = watchlist.find(s => s.symbol === symbol);
    if (!scrip) return res.status(404).json({ error: symbol + ' not in watchlist' });

    const candles = await getDailyHistorical({
      securityId: scrip.security_id, exchangeSegment: scrip.exchange_segment,
      instrument: scrip.instrument, fromDate: daysAgoISO(5), toDate: todayISO(),
    });
    const currentPrice = candles[candles.length - 1]?.close;
    if (!currentPrice) return res.status(500).json({ error: 'Could not get current price' });

    const optData = await getOptionChainData(scrip, currentPrice);
    const atmPrice = optData.underlyingLTP || currentPrice;
    if (!optData.rawChain) return res.status(500).json({ error: 'No option chain available' });

    const oc = optData.rawChain;
    const strikes = Object.entries(oc)
      .map(([k, v]) => ({ strike: parseFloat(k), ce: v.ce || {}, pe: v.pe || {} }))
      .filter(s => !isNaN(s.strike))
      .sort((a, b) => a.strike - b.strike);

    let atmIdx = 0, minDiff = Infinity;
    strikes.forEach((s, i) => { const d = Math.abs(s.strike - atmPrice); if (d < minDiff) { minDiff = d; atmIdx = i; } });
    const nearby = strikes.slice(Math.max(0, atmIdx - 5), atmIdx + 6);

    await recordStrikeSnapshots(symbol, nearby);

    return res.status(200).json({ ok: true, symbol, strikesRecorded: nearby.length, at: new Date().toISOString() });

  } catch (err) {
    console.error('[oi-snapshot-capture]', symbol, err.message);
    return res.status(500).json({ error: err.message });
  }
};
