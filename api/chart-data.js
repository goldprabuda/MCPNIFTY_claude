/**
 * api/chart-data.js — OHLC + SMC annotations, interval-aware, IST-correct.
 *
 * FIX: Vercel functions run in UTC. Previous version used `new Date()` and
 * assumed server-local time = IST, causing fallback candle timestamps to be
 * shifted (sometimes showing "yesterday"). All date logic now explicitly
 * shifts by the IST offset (+5:30) before reading date/day-of-week parts.
 */
const { getActiveWatchlist } = require('../src/supabase');
const { getDailyHistorical, getIntraday } = require('../src/dhan');
const { analyzeSMC } = require('../src/smc');
const { readCache }  = require('../src/cache');

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

// A Date object shifted so its UTC getters/toISOString read as IST wall-clock time
function nowIST() { return new Date(Date.now() + IST_OFFSET_MS); }
function todayISO() { return nowIST().toISOString().slice(0, 10); }
function daysAgoISO(n) { return new Date(Date.now() + IST_OFFSET_MS - n * 864e5).toISOString().slice(0, 10); }

// Convert an IST calendar date (YYYY-MM-DD) + market close time (15:30 IST)
// into the correct UTC epoch seconds. 15:30 IST = 10:00 UTC same day.
function closeEpochForISTDate(isoDate) {
  return Math.floor(Date.parse(isoDate + 'T10:00:00Z') / 1000);
}

// Build fallback timestamps for candles missing a Dhan timestamp field —
// walks backward in IST calendar days, skipping weekends.
function buildTimestamps(count) {
  const dates = [];
  let d = nowIST();
  while (dates.length < count) {
    const day = d.getUTCDay();  // safe: d is IST-shifted, UTC getters = IST wall clock
    if (day !== 0 && day !== 6) dates.unshift(d.toISOString().slice(0, 10));
    d = new Date(d.getTime() - 864e5);
  }
  return dates.map(closeEpochForISTDate);
}

function toWeekly(daily) {
  const weeks = {};
  daily.forEach(c => {
    const d = new Date(c.time * 1000); const day = d.getUTCDay();
    const mon = new Date(d.getTime() - (day === 0 ? 6 : day - 1) * 864e5);
    const key = Math.floor(Date.UTC(mon.getUTCFullYear(), mon.getUTCMonth(), mon.getUTCDate()) / 1000);
    if (!weeks[key]) weeks[key] = { time: key, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume || 0 };
    else { weeks[key].high = Math.max(weeks[key].high, c.high); weeks[key].low = Math.min(weeks[key].low, c.low); weeks[key].close = c.close; weeks[key].volume += (c.volume || 0); }
  });
  return Object.values(weeks).sort((a, b) => a.time - b.time);
}

function normalise(candles) {
  const seen = new Set();
  return candles.filter(c => c.open && c.high && c.low && c.close)
    .sort((a, b) => a.time - b.time)
    .filter(c => { if (seen.has(c.time)) return false; seen.add(c.time); return true; });
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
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

    if (interval === 'D' || interval === 'W') {
      const lookback = interval === 'W' ? 365 : 90;
      raw = await getDailyHistorical({ ...base, fromDate: daysAgoISO(lookback), toDate: todayISO() });
      const times = buildTimestamps(raw.length);
      const daily = raw.map((c, i) => {
        let t = c.timestamp;
        if (t) { if (t > 1e12) t = Math.floor(t / 1000); } else { t = times[i]; }
        return { time: t, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume || 0 };
      });
      chartCandles = normalise(interval === 'W' ? toWeekly(daily) : daily);
    } else {
      const intv = parseInt(interval, 10) || 15;
      const lookbackDays = intv <= 5 ? 3 : intv <= 15 ? 5 : 20;
      raw = await getIntraday({ ...base, interval: intv, fromDate: daysAgoISO(lookbackDays), toDate: todayISO() });
      chartCandles = normalise(raw.map(c => {
        let t = c.timestamp;
        if (t) { if (t > 1e12) t = Math.floor(t / 1000); } else { t = Math.floor(Date.now() / 1000); }
        return { time: t, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume || 0 };
      }));
    }

    if (!chartCandles.length) return res.status(500).json({ error: 'No candles for interval ' + interval });

    let annotations = { orderBlocks: null, eqhUnswept: [], eqlUnswept: [], signal: null };
    try {
      const dailyForSMC = (interval === 'D' || interval === 'W') ? raw : await getDailyHistorical({ ...base, fromDate: daysAgoISO(90), toDate: todayISO() });
      const structure = analyzeSMC(dailyForSMC, { eqTolerancePct: Number(scrip.eq_tolerance_pct) || 0.15 });
      annotations.orderBlocks = structure.orderBlocks || null;
      annotations.eqhUnswept  = (structure.liquidity?.eqhUnswept || []).slice(0, 2);
      annotations.eqlUnswept  = (structure.liquidity?.eqlUnswept || []).slice(0, 2);
      const rows = await readCache();
      const row  = rows.find(r => r.symbol === symbol);
      const sig  = row?.primary_signal;
      if (sig?.fired) annotations.signal = { direction: sig.direction, entry: sig.entry, sl: sig.sl, t1: sig.t1, t2: sig.t2 };
    } catch (e) { console.warn('[chart-data] SMC annotation error:', e.message); }

    const last = chartCandles[chartCandles.length - 1];
    return res.status(200).json({
      symbol, interval, candles: chartCandles, currentPrice: last.close, annotations,
      _debug: { candleCount: chartCandles.length, lastCandleIST: new Date(last.time * 1000).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) },
    });

  } catch (err) {
    console.error('[chart-data] error:', err.message);
    return res.status(500).json({ error: err.message });
  }
};
