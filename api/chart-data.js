/**
 * api/chart-data.js — OHLC candles + SMC annotations for the Options Terminal chart.
 * Add this file to the MCPNIFTY_claude repo (existing SMC bot).
 * GET /api/chart-data?symbol=NIFTY&key=SECRET
 */
const { getActiveWatchlist } = require('../src/supabase');
const { getDailyHistorical }  = require('../src/dhan');
const { analyzeSMC, findSwings, findPremiumDiscount } = require('../src/smc');
const { readCache }           = require('../src/cache');

function daysAgoISO(n) {
  const d = new Date(); d.setDate(d.getDate() - n);
  return d.toISOString().slice(0, 10);
}

// Build daily timestamps for candles (skip weekends, go backwards from today)
function buildTimestamps(count) {
  const times = [];
  const MS    = 864e5;
  let d = new Date(); d.setHours(15, 30, 0, 0); // 3:30 PM IST close
  while (times.length < count) {
    const day = d.getDay();
    if (day !== 0 && day !== 6) times.unshift(Math.floor(d.getTime() / 1000));
    d = new Date(d.getTime() - MS);
  }
  return times;
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Content-Type', 'application/json');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const secret = process.env.DASHBOARD_SECRET;
  if (secret && req.query.key !== secret) return res.status(401).json({ error: 'Unauthorized' });

  const symbol = (req.query.symbol || '').toUpperCase();
  if (!symbol) return res.status(400).json({ error: 'symbol param required' });

  try {
    const watchlist = await getActiveWatchlist();
    const scrip = watchlist.find(s => s.symbol === symbol);
    if (!scrip) return res.status(404).json({ error: symbol + ' not in watchlist' });

    // Fetch 90 days daily candles
    const candles = await getDailyHistorical({
      securityId:      scrip.security_id,
      exchangeSegment: scrip.exchange_segment,
      instrument:      scrip.instrument,
      fromDate:        daysAgoISO(120),
      toDate:          new Date().toISOString().slice(0, 10),
    });

    if (!candles || !candles.length) {
      return res.status(500).json({ error: 'No candle data returned from Dhan' });
    }

    // Build timestamps — use Dhan timestamp if available, else generate
    const times = buildTimestamps(candles.length);
    const chartCandles = candles.map((c, i) => {
      // Dhan returns timestamps in milliseconds or seconds — normalize to seconds
      let t = c.timestamp;
      if (t) { if (t > 1e12) t = Math.floor(t / 1000); }
      else    { t = times[i] || (Math.floor(Date.now() / 1000) - (candles.length - i) * 86400); }
      return { time: t, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume || 0 };
    }).filter(c => c.open && c.high && c.low && c.close);

    // Remove duplicate timestamps (lightweight-charts requires unique ascending times)
    const seen = new Set();
    const deduped = chartCandles.filter(c => {
      if (seen.has(c.time)) return false;
      seen.add(c.time); return true;
    }).sort((a, b) => a.time - b.time);

    // SMC annotations
    const structure = analyzeSMC(candles, { eqTolerancePct: Number(scrip.eq_tolerance_pct) || 0.15 });
    const swings    = findSwings(candles, 2, 2);
    const pd        = findPremiumDiscount(swings, structure.currentPrice);

    // Pull cached signal for entry/SL/T1 lines on chart
    let cachedSignal = null;
    try {
      const rows = await readCache();
      const row  = rows.find(r => r.symbol === symbol);
      const sig  = row?.primary_signal;
      if (sig?.fired) {
        cachedSignal = { direction: sig.direction, entry: sig.entry, sl: sig.sl, t1: sig.t1, t2: sig.t2, retest: sig.retest };
      }
    } catch (_) {}

    return res.status(200).json({
      symbol,
      candles:      deduped,
      currentPrice: structure.currentPrice,
      trend:        structure.trend,
      annotations: {
        orderBlocks:     structure.orderBlocks  || null,
        eqhUnswept:      (structure.liquidity?.eqhUnswept || []).slice(0, 3),
        eqlUnswept:      (structure.liquidity?.eqlUnswept || []).slice(0, 3),
        premiumDiscount: pd || null,
        signal:          cachedSignal,
      },
    });

  } catch (err) {
    console.error('[chart-data] error:', err.message);
    return res.status(500).json({ error: err.message, stack: err.stack?.split('\n')[1] });
  }
};
