/**
 * api/oi.js — consolidated OI router.
 *
 * Vercel's Hobby plan caps deployments at 12 serverless functions. This
 * single function replaces FIVE separate endpoints, keeping us safely
 * under the limit:
 *   ?action=history        (was oi-history.js)
 *   ?action=strike-history (was oi-strike-history.js)
 *   ?action=flow           (was oi-flow-history.js)
 *   ?action=capture        (was oi-snapshot-capture.js)
 *   ?action=status         (was oi-snapshot-status.js)
 *
 * DELETE those five files after deploying this.
 */
const { createClient } = require('@supabase/supabase-js');

function sbClient() {
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
}
function getVal(obj, ...keys) { for (const k of keys) if (obj?.[k] != null) return obj[k]; return null; }
const IST = 5.5 * 60 * 60 * 1000;
function daysAgoISO(n) { return new Date(Date.now() + IST - n * 864e5).toISOString().slice(0, 10); }
function todayISO()    { return new Date(Date.now() + IST).toISOString().slice(0, 10); }
function dayStartUTC() {
  const todayIST = new Date(Date.now() + IST).toISOString().slice(0, 10);
  return new Date(new Date(todayIST + 'T00:00:00Z').getTime() - IST).toISOString();
}
const istTime = (t) => new Date(t).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false, hour: '2-digit', minute: '2-digit' });

// ── Shared: fetch chain + nearby strikes ────────────────────────────────────
async function fetchChain(symbol) {
  const { getActiveWatchlist } = require('../src/supabase');
  const { getOptionChainData } = require('../src/optionChain');
  const { getDailyHistorical } = require('../src/dhan');

  const watchlist = await getActiveWatchlist();
  const scrip = watchlist.find(s => s.symbol === symbol);
  if (!scrip) throw new Error(symbol + ' not in watchlist');

  const candles = await getDailyHistorical({
    securityId: scrip.security_id, exchangeSegment: scrip.exchange_segment,
    instrument: scrip.instrument, fromDate: daysAgoISO(5), toDate: todayISO(),
  });
  const fallbackPrice = candles[candles.length - 1]?.close;
  const optData = await getOptionChainData(scrip, fallbackPrice);
  const atmPrice = optData.underlyingLTP || fallbackPrice;
  if (!optData.rawChain) throw new Error('No option chain available');

  const strikes = Object.entries(optData.rawChain)
    .map(([k, v]) => ({ strike: parseFloat(k), ce: v.ce || {}, pe: v.pe || {} }))
    .filter(s => !isNaN(s.strike)).sort((a, b) => a.strike - b.strike);

  let atmIdx = 0, minDiff = Infinity;
  strikes.forEach((s, i) => { const d = Math.abs(s.strike - atmPrice); if (d < minDiff) { minDiff = d; atmIdx = i; } });

  return { optData, atmPrice, nearby: strikes.slice(Math.max(0, atmIdx - 5), atmIdx + 6) };
}

async function writeSnapshots(symbol, nearby) {
  const rows = [];
  for (const s of nearby) {
    const ceOI = getVal(s.ce, 'oi', 'open_interest');
    const peOI = getVal(s.pe, 'oi', 'open_interest');
    if (ceOI != null) rows.push({ symbol, strike: s.strike, option_type: 'CE', oi: ceOI,
      ltp: getVal(s.ce, 'last_price', 'ltp'), delta: getVal(s.ce.greeks || {}, 'delta') });
    if (peOI != null) rows.push({ symbol, strike: s.strike, option_type: 'PE', oi: peOI,
      ltp: getVal(s.pe, 'last_price', 'ltp'), delta: getVal(s.pe.greeks || {}, 'delta') });
  }
  if (!rows.length) return { ok: false, rowsWritten: 0 };
  const { error } = await sbClient().from('oi_strike_snapshots').insert(rows);
  if (error) return { ok: false, rowsWritten: 0, error: error.message };
  return { ok: true, rowsWritten: rows.length };
}

async function readStrikeLeg(symbol, strike, optionType) {
  const { data, error } = await sbClient().from('oi_strike_snapshots')
    .select('oi, ltp, delta, created_at')
    .eq('symbol', symbol).eq('strike', strike).eq('option_type', optionType)
    .gte('created_at', dayStartUTC()).order('created_at', { ascending: true }).limit(500);
  if (error) throw error;
  return data || [];
}

// ── Actions ─────────────────────────────────────────────────────────────────

async function actionStrikeHistory(q) {
  const symbol = (q.symbol || '').toUpperCase();
  const strike = parseFloat(q.strike);
  if (!symbol || isNaN(strike)) throw new Error('symbol and strike required');

  const [ce, pe] = await Promise.all([readStrikeLeg(symbol, strike, 'CE'), readStrikeLeg(symbol, strike, 'PE')]);
  const peByTime = {}; pe.forEach(r => { peByTime[r.created_at] = r; });

  const points = ce.map(c => {
    const p = peByTime[c.created_at] || {};
    return {
      time: c.created_at, timeIST: istTime(c.created_at),
      ceOI: c.oi, ceLtp: c.ltp, ceDelta: c.delta,
      peOI: p.oi ?? null, peLtp: p.ltp ?? null, peDelta: p.delta ?? null,
      localPCR: (p.oi != null && c.oi > 0) ? Math.round((p.oi / c.oi) * 1000) / 1000 : null,
    };
  });
  for (let i = 1; i < points.length; i++) {
    points[i].ceOIChangePct = points[i-1].ceOI ? Math.round(((points[i].ceOI - points[i-1].ceOI) / points[i-1].ceOI) * 1000) / 10 : null;
    points[i].peOIChangePct = points[i-1].peOI ? Math.round(((points[i].peOI - points[i-1].peOI) / points[i-1].peOI) * 1000) / 10 : null;
  }
  return { symbol, strike, count: points.length, points };
}

async function actionHistory(q) {
  const symbol = (q.symbol || '').toUpperCase();
  const strike = parseFloat(q.strike);
  const type   = (q.type || '').toUpperCase();
  if (!symbol || isNaN(strike) || !['CE','PE'].includes(type)) throw new Error('symbol, strike, type (CE/PE) required');

  const rows = await readStrikeLeg(symbol, strike, type);
  const points = rows.map(r => ({ time: r.created_at, timeIST: istTime(r.created_at), oi: r.oi, ltp: r.ltp, delta: r.delta }));
  for (let i = 1; i < points.length; i++) points[i].oiChange = points[i].oi - points[i-1].oi;
  return { symbol, strike, optionType: type, count: points.length, points };
}

async function actionFlow(q) {
  const symbol = (q.symbol || '').toUpperCase();
  if (!symbol) throw new Error('symbol required');

  const { data, error } = await sbClient().from('oi_snapshots')
    .select('pcr, total_ce_oi, total_pe_oi, spot_price, created_at')
    .eq('symbol', symbol).gte('created_at', dayStartUTC())
    .order('created_at', { ascending: true }).limit(500);
  if (error) throw error;
  if (!data?.length) return { symbol, count: 0, rows: [], note: 'No snapshots captured yet today.' };

  const base = data[0];
  const rows = data.map(s => {
    const callsChng = (s.total_ce_oi != null && base.total_ce_oi != null) ? s.total_ce_oi - base.total_ce_oi : null;
    const putsChng  = (s.total_pe_oi != null && base.total_pe_oi != null) ? s.total_pe_oi - base.total_pe_oi : null;
    const coiPCR = (callsChng && putsChng != null) ? Math.round((putsChng / callsChng) * 100) / 100 : null;
    let signal = 'NEUTRAL';
    if (coiPCR != null) { if (coiPCR < 0.9) signal = 'SELL'; else if (coiPCR > 1.1) signal = 'BUY'; }
    return {
      time: s.created_at, timeIST: istTime(s.created_at),
      callsChngOI: callsChng, putsChngOI: putsChng,
      diffInOI: (callsChng != null && putsChng != null) ? putsChng - callsChng : null,
      coiPCR, signal, spotPrice: s.spot_price, pcr: s.pcr,
    };
  }).reverse();

  return { symbol, count: rows.length, rows,
    _note: 'SIGNAL is a simple OI-flow heuristic (which side builds OI faster since open) — not the SMC signal engine.' };
}

async function actionCapture(q) {
  const symbol = (q.symbol || '').toUpperCase();
  if (!symbol) throw new Error('symbol required');
  const { nearby } = await fetchChain(symbol);
  const result = await writeSnapshots(symbol, nearby);
  return { ok: result.ok, symbol, strikesRecorded: nearby.length, rowsWritten: result.rowsWritten, at: new Date().toISOString() };
}

async function actionStatus(q) {
  const symbol = (q.symbol || 'NIFTY').toUpperCase();
  const report = { symbol, checks: [] };
  try {
    const { count, error } = await sbClient().from('oi_strike_snapshots').select('*', { count: 'exact', head: true });
    if (error) throw error;
    report.checks.push({ step: 'oi_strike_snapshots table', ok: true, totalRows: count });
  } catch (e) {
    report.checks.push({ step: 'oi_strike_snapshots table', ok: false, error: e.message });
    return report;
  }
  try {
    const { nearby, atmPrice, optData } = await fetchChain(symbol);
    report.checks.push({ step: 'fetch option chain', ok: true, atmPrice, expiry: optData.expiry });
    const w = await writeSnapshots(symbol, nearby);
    report.checks.push({ step: 'write test snapshot', ...w });
    report.checks.push({ step: 'DIAGNOSIS', ok: w.ok, message: w.ok ? 'Working — history is building.' : ('Write failed: ' + w.error) });
  } catch (e) {
    report.checks.push({ step: 'live capture test', ok: false, error: e.message });
  }
  return report;
}

// ── Router ──────────────────────────────────────────────────────────────────
module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const secret = process.env.DASHBOARD_SECRET;
  if (secret && req.query.key !== secret) return res.status(401).json({ error: 'Unauthorized' });

  const action = (req.query.action || '').toLowerCase();
  try {
    let result;
    switch (action) {
      case 'strike-history': result = await actionStrikeHistory(req.query); break;
      case 'history':        result = await actionHistory(req.query);       break;
      case 'flow':           result = await actionFlow(req.query);          break;
      case 'capture':        result = await actionCapture(req.query);       break;
      case 'status':         result = await actionStatus(req.query);        break;
      default:
        return res.status(400).json({ error: 'Unknown action. Use: strike-history | history | flow | capture | status' });
    }
    return res.status(200).json(result);
  } catch (err) {
    console.error('[oi:' + action + ']', err.message);
    return res.status(500).json({ error: err.message });
  }
};
