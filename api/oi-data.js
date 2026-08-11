/**
 * api/oi-data.js — live option chain snapshot, wider strike depth + PCR trend.
 * GET /api/oi-data?symbol=NIFTY&key=SECRET
 *
 * Fetches Dhan LIVE on every call. Returns ±5 strikes around ATM (was ±2)
 * with OI, change % (vs previous session close — Dhan doesn't expose
 * intraday snapshots), delta, plus overall PCR/max-OI summary.
 *
 * PCR history: since we can't store 5-min snapshots without a new table,
 * this endpoint also writes each fetch's PCR to a lightweight in-memory-safe
 * Supabase table (oi_snapshots) so the frontend can show a real trend line
 * instead of a single point. See oi_snapshots table in supabase-schema.sql.
 */
const { getActiveWatchlist } = require('../src/supabase');
const { getOptionChainData } = require('../src/optionChain');
const { getDailyHistorical }  = require('../src/dhan');
const { createClient } = require('@supabase/supabase-js');

// Defensive import: if src/oiSnapshotStore.js wasn't deployed (or the
// oi_strike_snapshots table doesn't exist yet), the OI box should still
// work fully — it just won't record history until that piece is added.
// A missing require() at module-load time would otherwise crash this
// ENTIRE endpoint before any of our own error handling can run.
let recordStrikeSnapshots = async () => {};
try {
  ({ recordStrikeSnapshots } = require('../src/oiSnapshotStore'));
} catch (e) {
  console.warn('[oi-data] oiSnapshotStore module not available — history recording disabled:', e.message);
}

function getVal(obj, ...keys) { for (const k of keys) if (obj?.[k] != null) return obj[k]; return null; }
function daysAgoISO(n) { const IST = 5.5*60*60*1000; return new Date(Date.now()+IST-n*864e5).toISOString().slice(0,10); }
function todayISO() { const IST = 5.5*60*60*1000; return new Date(Date.now()+IST).toISOString().slice(0,10); }

function sbClient() {
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
}

async function recordSnapshot(symbol, pcr, totalCE, totalPE) {
  if (pcr == null) return;
  try {
    await sbClient().from('oi_snapshots').insert([{ symbol, pcr, total_ce_oi: totalCE, total_pe_oi: totalPE }]);
  } catch (e) { console.warn('[oi-data] snapshot write failed (non-fatal):', e.message); }
}

async function getRecentSnapshots(symbol, limit = 8) {
  try {
    const { data, error } = await sbClient()
      .from('oi_snapshots')
      .select('pcr, total_ce_oi, total_pe_oi, created_at')
      .eq('symbol', symbol)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) throw error;
    return (data || []).reverse();  // oldest → newest for a left-to-right trend line
  } catch (e) {
    console.warn('[oi-data] snapshot read failed (non-fatal):', e.message);
    return [];
  }
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(200).end();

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
    // CRITICAL: use the option chain's own live underlying price for ATM
    // detection, not the daily candle close computed above — that can lag
    // the real market by minutes, causing the highlighted ATM strike and
    // "Max Call/Put OI" to stay stuck on an old price after a fast move.
    const atmPrice = optData.underlyingLTP || currentPrice;
    if (!optData.rawChain) {
      return res.status(500).json({
        error: 'No option chain available',
        _diagnostic: { expiry: optData.expiry, daysToExpiry: optData.daysToExpiry, currentPrice },
      });
    }

    const oc = optData.rawChain;
    const strikes = Object.entries(oc)
      .map(([k, v]) => ({ strike: parseFloat(k), ce: v.ce || {}, pe: v.pe || {} }))
      .filter(s => !isNaN(s.strike))
      .sort((a, b) => a.strike - b.strike);

    let atmIdx = 0, minDiff = Infinity;
    strikes.forEach((s, i) => { const d = Math.abs(s.strike - atmPrice); if (d < minDiff) { minDiff = d; atmIdx = i; } });

    // Wider depth — ±5 strikes now instead of ±2
    const nearby = strikes.slice(Math.max(0, atmIdx - 5), atmIdx + 6);

    let maxCEOI = 0, maxCEStrike = null, maxPEOI = 0, maxPEStrike = null;

    const rows = nearby.map(s => {
      const ceOI = getVal(s.ce, 'oi', 'open_interest') || 0;
      const cePrevOI = getVal(s.ce, 'previous_oi') || 0;
      const peOI = getVal(s.pe, 'oi', 'open_interest') || 0;
      const pePrevOI = getVal(s.pe, 'previous_oi') || 0;
      const ceChangePct = cePrevOI > 0 ? Math.round(((ceOI - cePrevOI) / cePrevOI) * 1000) / 10 : null;
      const peChangePct = pePrevOI > 0 ? Math.round(((peOI - pePrevOI) / pePrevOI) * 1000) / 10 : null;
      const ceDelta = getVal(s.ce.greeks || {}, 'delta');
      const peDelta = getVal(s.pe.greeks || {}, 'delta');

      if (ceOI > maxCEOI) { maxCEOI = ceOI; maxCEStrike = s.strike; }
      if (peOI > maxPEOI) { maxPEOI = peOI; maxPEStrike = s.strike; }

      return {
        strike: s.strike, isATM: s.strike === strikes[atmIdx].strike,
        ceOI, ceChangePct, ceDelta: ceDelta != null ? Math.round(ceDelta*100)/100 : null,
        peOI, peChangePct, peDelta: peDelta != null ? Math.round(peDelta*100)/100 : null,
      };
    });

    // Record this fetch as a PCR snapshot (fire-and-forget) + read recent trend
    recordSnapshot(symbol, optData.pcr, optData.totalCE, optData.totalPE).catch(()=>{});
    recordStrikeSnapshots(symbol, nearby.map(s => ({ strike: s.strike, ce: s.ce, pe: s.pe }))).catch(()=>{});
    const snapshots = await getRecentSnapshots(symbol, 8);

    return res.status(200).json({
      symbol, currentPrice: atmPrice, expiry: optData.expiry, daysToExpiry: optData.daysToExpiry,
      pcr: optData.pcr != null ? Math.round(optData.pcr*1000)/1000 : null,
      pcrRising: optData.pcrRising,
      totalCE: optData.totalCE, totalPE: optData.totalPE,
      maxCEStrike, maxCEOI, maxPEStrike, maxPEOI,
      strikes: rows,
      pcrHistory: snapshots,
      fetchedAt: new Date().toISOString(),
      _note: 'Live snapshot. OI change % vs previous session close (Dhan does not expose intraday snapshots). PCR history is our own recorded trend across refreshes.',
    });

  } catch (err) {
    console.error('[oi-data] error:', err.message);
    return res.status(500).json({ error: err.message });
  }
};
