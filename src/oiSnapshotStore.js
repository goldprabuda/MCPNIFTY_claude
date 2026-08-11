/**
 * src/oiSnapshotStore.js — shared per-strike OI snapshot recorder.
 * Used by both api/oi-data.js (opportunistic, whenever the dashboard is
 * open and refreshing) and api/oi-snapshot-capture.js (scheduled cron,
 * guarantees baseline coverage even when nobody's watching).
 */
const { createClient } = require('@supabase/supabase-js');

function sbClient() {
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
}

function getVal(obj, ...keys) { for (const k of keys) if (obj?.[k] != null) return obj[k]; return null; }

/**
 * Records one snapshot row per strike per leg (CE + PE) for the given
 * nearby-strikes array. Fire-and-forget safe — never throws to the caller.
 * @param symbol
 * @param nearbyStrikes — [{ strike, ce: {...}, pe: {...} }] (raw Dhan leg objects)
 */
async function recordStrikeSnapshots(symbol, nearbyStrikes) {
  if (!nearbyStrikes || !nearbyStrikes.length) return;
  const rows = [];
  for (const s of nearbyStrikes) {
    const ceOI    = getVal(s.ce, 'oi', 'open_interest');
    const ceLtp   = getVal(s.ce, 'last_price', 'ltp', 'lastPrice', 'lastTradedPrice');
    const ceDelta = getVal(s.ce.greeks || {}, 'delta', 'Delta');
    const peOI    = getVal(s.pe, 'oi', 'open_interest');
    const peLtp   = getVal(s.pe, 'last_price', 'ltp', 'lastPrice', 'lastTradedPrice');
    const peDelta = getVal(s.pe.greeks || {}, 'delta', 'Delta');
    if (ceOI != null) rows.push({ symbol, strike: s.strike, option_type: 'CE', oi: ceOI, ltp: ceLtp, delta: ceDelta });
    if (peOI != null) rows.push({ symbol, strike: s.strike, option_type: 'PE', oi: peOI, ltp: peLtp, delta: peDelta });
  }
  if (!rows.length) return;
  try {
    await sbClient().from('oi_strike_snapshots').insert(rows);
  } catch (e) {
    console.warn('[oiSnapshotStore] write failed (non-fatal):', e.message);
  }
}

/**
 * Reads today's (IST calendar day) snapshot history for one specific strike+leg.
 */
async function getStrikeHistory(symbol, strike, optionType) {
  const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
  const todayIST = new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 10);
  const dayStartUTC = new Date(todayIST + 'T00:00:00Z').getTime() - IST_OFFSET_MS;

  try {
    const { data, error } = await sbClient()
      .from('oi_strike_snapshots')
      .select('oi, ltp, delta, created_at')
      .eq('symbol', symbol)
      .eq('strike', strike)
      .eq('option_type', optionType)
      .gte('created_at', new Date(dayStartUTC).toISOString())
      .order('created_at', { ascending: true })
      .limit(500);
    if (error) throw error;
    return data || [];
  } catch (e) {
    console.warn('[oiSnapshotStore] read failed:', e.message);
    return [];
  }
}

/**
 * Reads today's history for a strike, BOTH legs (CE + PE) combined into one
 * timeline, matched by timestamp (CE and PE snapshots recorded in the same
 * capture round share the same created_at, since they come from one insert).
 * Also computes local PCR (PE OI / CE OI) at that strike per snapshot.
 */
async function getCombinedStrikeHistory(symbol, strike) {
  const [ceRows, peRows] = await Promise.all([
    getStrikeHistory(symbol, strike, 'CE'),
    getStrikeHistory(symbol, strike, 'PE'),
  ]);

  // Index PE rows by exact timestamp for fast lookup while merging
  const peByTime = {};
  peRows.forEach(r => { peByTime[r.created_at] = r; });

  const merged = ceRows.map(ce => {
    const pe = peByTime[ce.created_at] || null;
    const localPCR = (pe?.oi != null && ce.oi > 0) ? Math.round((pe.oi / ce.oi) * 1000) / 1000 : null;
    return {
      time: ce.created_at,
      ce: { oi: ce.oi, ltp: ce.ltp, delta: ce.delta },
      pe: pe ? { oi: pe.oi, ltp: pe.ltp, delta: pe.delta } : { oi: null, ltp: null, delta: null },
      localPCR,
    };
  });

  return merged;
}

module.exports = { recordStrikeSnapshots, getStrikeHistory, getCombinedStrikeHistory };
