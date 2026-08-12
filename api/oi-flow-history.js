/**
 * api/oi-flow-history.js — whole-chain OI change-flow table.
 * GET /api/oi-flow-history?symbol=NIFTY&key=SECRET
 *
 * Replicates a common OI-flow table style: for each captured snapshot,
 * shows how much total call OI and put OI have grown since market open,
 * the difference between them, a change-based PCR, spot price, and a
 * simple heuristic BUY/SELL read.
 *
 * IMPORTANT — this signal is a simple heuristic (which side is building
 * OI faster), NOT the same as the SMC signal engine's backtested scoring.
 * It's a market-flow reading, not a validated trading signal — labeled
 * as such in the response so it's never confused with the real signal.
 */
const { createClient } = require('@supabase/supabase-js');

function sbClient() { return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY); }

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
    const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
    const todayIST = new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 10);
    const dayStartUTC = new Date(todayIST + 'T00:00:00Z').getTime() - IST_OFFSET_MS;

    const { data, error } = await sbClient()
      .from('oi_snapshots')
      .select('pcr, total_ce_oi, total_pe_oi, spot_price, created_at')
      .eq('symbol', symbol)
      .gte('created_at', new Date(dayStartUTC).toISOString())
      .order('created_at', { ascending: true })
      .limit(500);

    if (error) throw error;
    if (!data || data.length < 1) {
      return res.status(200).json({ symbol, count: 0, rows: [], note: 'No snapshots captured yet today.' });
    }

    // Baseline = first snapshot of the day (market-open reference point)
    const baseline = data[0];

    const rows = data.map(snap => {
      const callsChng = (snap.total_ce_oi != null && baseline.total_ce_oi != null) ? snap.total_ce_oi - baseline.total_ce_oi : null;
      const putsChng  = (snap.total_pe_oi != null && baseline.total_pe_oi != null) ? snap.total_pe_oi - baseline.total_pe_oi : null;
      const diffInOI  = (callsChng != null && putsChng != null) ? putsChng - callsChng : null;
      const coiPCR    = (callsChng != null && callsChng !== 0 && putsChng != null) ? Math.round((putsChng / callsChng) * 100) / 100 : null;

      // Simple heuristic: which side is building OI faster relative to the other.
      // NOT the SMC signal engine — a basic market-flow read only.
      let signal = 'NEUTRAL';
      if (coiPCR != null) {
        if (coiPCR < 0.9) signal = 'SELL';
        else if (coiPCR > 1.1) signal = 'BUY';
      }

      return {
        time: snap.created_at,
        timeIST: new Date(snap.created_at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false, hour: '2-digit', minute: '2-digit' }),
        callsChngOI: callsChng, putsChngOI: putsChng, diffInOI, coiPCR,
        signal, spotPrice: snap.spot_price, pcr: snap.pcr,
      };
    });

    // Newest first, matching the reference table's display order
    rows.reverse();

    return res.status(200).json({
      symbol, count: rows.length, rows,
      _note: 'OPTION SIGNAL is a simple heuristic (which side is building OI faster since market open) — not the same as the SMC signal engine. Use as a market-flow read, not a standalone trading signal.',
    });

  } catch (err) {
    console.error('[oi-flow-history]', err.message);
    return res.status(500).json({ error: err.message });
  }
};
