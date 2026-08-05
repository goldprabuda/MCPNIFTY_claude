/**
 * api/chart-data.js — OHLC candles + SMC annotations for the Options Terminal.
 * Add/replace in MCPNIFTY_claude repo (existing SMC bot).
 *
 * GET /api/chart-data?symbol=NIFTY&interval=D&key=SECRET
 *
 * Supported intervals:
 *   D   → daily   (getDailyHistorical, 90 days)
 *   W   → weekly  (getDailyHistorical 365d, aggregated to weekly OHLC)
 *   60  → 1 hour  (getIntraday interval=60, 20 days)
 *   15  → 15 min  (getIntraday interval=15, 5 days)
 *   5   → 5 min   (getIntraday interval=5,  3 days)
 */
const { getActiveWatchlist } = require('../src/supabase');
const { getDailyHistorical, getIntraday } = require('../src/dhan');
const { analyzeSMC, findSwings, findPremiumDiscount } = require('../src/smc');
const { readCache } = require('../src/cache');

function daysAgoISO(n) {
  const d = new Date(); d.setDate(d.getDate() - n);
  return d.toISOString().slice(0, 10);
}
const todayISO = () => new Date().toISOString().slice(0, 10);

// Build timestamps going back from today, skipping weekends
function buildTimestamps(count) {
  const times = []; const MS = 864e5;
  let d = new Date(); d.setHours(15,30,0,0);
  while (times.length < count) {
    const day = d.getDay();
    if (day !== 0 && day !== 6) times.unshift(Math.floor(d.getTime() / 1000));
    d = new Date(d.getTime() - MS);
  }
  return times;
}

// Aggregate daily candles into weekly OHLC
function toWeekly(dailyCandles) {
  const weeks = {};
  dailyCandles.forEach(c => {
    const d   = new Date(c.time * 1000);
    const day = d.getDay();
    const monday = new Date(d); monday.setDate(d.getDate() - (day === 0 ? 6 : day - 1));
    monday.setHours(0,0,0,0);
    const key = Math.floor(monday.getTime() / 1000);
    if (!weeks[key]) weeks[key] = { time: key, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume || 0 };
    else {
      weeks[key].high   = Math.max(weeks[key].high, c.high);
      weeks[key].low    = Math.min(weeks[key].low,  c.low);
      weeks[key].close  = c.close;
      weeks[key].volume += (c.volume || 0);
    }
  });
  return Object.values(weeks).sort((a,b) => a.time - b.time);
}

// Normalise candle array — deduplicate and ensure ascending times
function normalise(candles) {
  const seen = new Set();
  return candles
    .filter(c => c.open && c.high && c.low && c.close)
    .sort((a,b) => a.time - b.time)
    .filter(c => { if (seen.has(c.time)) return false; seen.add(c.time); return true; });
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Content-Type', 'application/json');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const secret = process.env.DASHBOARD_SECRET;
  if (secret && req.query.key !== secret) return res.status(401).json({ error: 'Unauthorized' });

  const symbol   = (req.query.symbol   || '').toUpperCase();
  const interval = (req.query.interval || 'D').toUpperCase();
  if (!symbol) return res.status(400).json({ error: 'symbol param required' });

  try {
    const watchlist = await getActiveWatchlist();
    const scrip = watchlist.find(s => s.symbol === symbol);
    if (!scrip) return res.status(404).json({ error: symbol + ' not in watchlist' });

    const base = { securityId: scrip.security_id, exchangeSegment: scrip.exchange_segment, instrument: scrip.instrument };
    let raw = [], chartCandles = [];

    // ── Fetch correct data for interval ───────────────────────────────────────
    if (interval === 'D' || interval === 'W') {
      const lookback = interval === 'W' ? 365 : 90;
      raw = await getDailyHistorical({ ...base, fromDate: daysAgoISO(lookback), toDate: todayISO() });
      const times = buildTimestamps(raw.length);
      const daily = raw.map((c,i) => {
        let t = c.timestamp;
        if (t) { if (t > 1e12) t = Math.floor(t/1000); }
        else    { t = times[i]; }
        return { time: t, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume||0 };
      });
      chartCandles = normalise(interval === 'W' ? toWeekly(daily) : daily);

    } else {
      // Intraday
      const intv = parseInt(interval, 10) || 15;
      const lookbackDays = intv <= 5 ? 3 : intv <= 15 ? 5 : 20;
      raw = await getIntraday({ ...base, interval: intv, fromDate: daysAgoISO(lookbackDays), toDate: todayISO() });
      chartCandles = normalise(raw.map(c => {
        let t = c.timestamp;
        if (t) { if (t > 1e12) t = Math.floor(t/1000); }
        else    { t = Math.floor(Date.now()/1000); } // fallback
        return { time: t, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume||0 };
      }));
    }

    if (!chartCandles.length) return res.status(500).json({ error: 'No candles returned from Dhan for interval ' + interval });

    // ── SMC annotations always from daily structure ────────────────────────
    let annotations = { orderBlocks: null, eqhUnswept: [], eqlUnswept: [], signal: null };
    try {
      const dailyForSMC = (interval === 'D' || interval === 'W')
        ? raw
        : await getDailyHistorical({ ...base, fromDate: daysAgoISO(90), toDate: todayISO() });
      const structure = analyzeSMC(dailyForSMC, { eqTolerancePct: Number(scrip.eq_tolerance_pct)||0.15 });
      annotations.orderBlocks = structure.orderBlocks || null;
      annotations.eqhUnswept  = (structure.liquidity?.eqhUnswept || []).slice(0,2);
      annotations.eqlUnswept  = (structure.liquidity?.eqlUnswept || []).slice(0,2);
      // Cached signal
      const rows = await readCache();
      const row  = rows.find(r => r.symbol === symbol);
      const sig  = row?.primary_signal;
      if (sig?.fired) annotations.signal = { direction: sig.direction, entry: sig.entry, sl: sig.sl, t1: sig.t1, t2: sig.t2 };
    } catch (e) { console.warn('[chart-data] SMC annotation error:', e.message); }

    const last = chartCandles[chartCandles.length - 1];
    return res.status(200).json({ symbol, interval, candles: chartCandles, currentPrice: last.close, annotations });

  } catch (err) {
    console.error('[chart-data] error:', err.message);
    return res.status(500).json({ error: err.message });
  }
};
