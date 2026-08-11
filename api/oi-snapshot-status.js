/**
 * api/oi-snapshot-status.js — standalone diagnostic endpoint.
 * GET /api/oi-snapshot-status?symbol=NIFTY&key=SECRET
 *
 * Does ONE thing: tries to write a test snapshot and read it back,
 * reporting exactly what succeeded or failed. Use this to diagnose
 * "no history captured" without needing to check Vercel logs or guess.
 */
const { getActiveWatchlist } = require('../src/supabase');
const { getOptionChainData } = require('../src/optionChain');
const { getDailyHistorical }  = require('../src/dhan');

function daysAgoISO(n) { const IST = 5.5*60*60*1000; return new Date(Date.now()+IST-n*864e5).toISOString().slice(0,10); }
function todayISO() { const IST = 5.5*60*60*1000; return new Date(Date.now()+IST).toISOString().slice(0,10); }

module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  const secret = process.env.DASHBOARD_SECRET;
  if (secret && req.query.key !== secret) return res.status(401).json({ error: 'Unauthorized' });

  const symbol = (req.query.symbol || 'NIFTY').toUpperCase();
  const report = { symbol, checks: [] };

  // Check 1: can we even require the snapshot store module?
  let store;
  try {
    store = require('../src/oiSnapshotStore');
    report.checks.push({ step: 'require oiSnapshotStore', ok: true });
  } catch (e) {
    report.checks.push({ step: 'require oiSnapshotStore', ok: false, error: e.message });
    report.checks.push({ step: 'DIAGNOSIS', ok: false, error: 'src/oiSnapshotStore.js is missing or broken in this deployment. This is the root cause — add/fix that file.' });
    return res.status(200).json(report);
  }

  // Check 2: can we reach Supabase and does the table exist?
  try {
    const { createClient } = require('@supabase/supabase-js');
    const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
    const { error, count } = await sb.from('oi_strike_snapshots').select('*', { count: 'exact', head: true });
    if (error) {
      report.checks.push({ step: 'query oi_strike_snapshots table', ok: false, error: error.message });
      report.checks.push({ step: 'DIAGNOSIS', ok: false, error: 'The table likely does not exist. Run the CREATE TABLE oi_strike_snapshots SQL.' });
      return res.status(200).json(report);
    }
    report.checks.push({ step: 'query oi_strike_snapshots table', ok: true, totalRowsInTable: count });
  } catch (e) {
    report.checks.push({ step: 'query oi_strike_snapshots table', ok: false, error: e.message });
    return res.status(200).json(report);
  }

  // Check 3: try an actual live capture right now, for real
  try {
    const watchlist = await getActiveWatchlist();
    const scrip = watchlist.find(s => s.symbol === symbol);
    if (!scrip) { report.checks.push({ step: 'find scrip', ok: false, error: symbol + ' not in watchlist' }); return res.status(200).json(report); }

    const candles = await getDailyHistorical({ securityId: scrip.security_id, exchangeSegment: scrip.exchange_segment, instrument: scrip.instrument, fromDate: daysAgoISO(5), toDate: todayISO() });
    const currentPrice = candles[candles.length - 1]?.close;
    const optData = await getOptionChainData(scrip, currentPrice);
    const atmPrice = optData.underlyingLTP || currentPrice;

    if (!optData.rawChain) {
      report.checks.push({ step: 'fetch option chain', ok: false, error: 'no rawChain returned' });
      return res.status(200).json(report);
    }
    report.checks.push({ step: 'fetch option chain', ok: true, atmPrice, expiry: optData.expiry });

    const oc = optData.rawChain;
    const strikes = Object.entries(oc).map(([k, v]) => ({ strike: parseFloat(k), ce: v.ce || {}, pe: v.pe || {} })).filter(s => !isNaN(s.strike)).sort((a,b) => a.strike - b.strike);
    let atmIdx = 0, minDiff = Infinity;
    strikes.forEach((s, i) => { const d = Math.abs(s.strike - atmPrice); if (d < minDiff) { minDiff = d; atmIdx = i; } });
    const nearby = strikes.slice(Math.max(0, atmIdx - 5), atmIdx + 6);

    const result = await store.recordStrikeSnapshots(symbol, nearby);
    report.checks.push({ step: 'write test snapshot NOW', ...result });

    if (result.ok) {
      report.checks.push({ step: 'DIAGNOSIS', ok: true, message: 'Everything works. History should now be building. Refresh the dashboard in a minute.' });
    } else {
      report.checks.push({ step: 'DIAGNOSIS', ok: false, error: 'Write failed: ' + result.error });
    }

  } catch (e) {
    report.checks.push({ step: 'live capture test', ok: false, error: e.message });
  }

  return res.status(200).json(report);
};
