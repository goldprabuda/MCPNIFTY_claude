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
    const ceOI  = getVal(s.ce, 'oi', 'open_interest');
    const ceLtp = getVal(s.ce, 'last_price', 'ltp', 'lastPrice', 'lastTradedPrice');
    const peOI  = getVal(s.pe, 'oi', 'open_interest');
    const peLtp = getVal(s.pe, 'last_price', 'ltp', 'lastPrice', 'lastTradedPrice');
    if (ceOI != null) rows.push({ symbol, strike: s.strike, option_type: 'CE', oi: ceOI, ltp: ceLtp });
    if (peOI != null) rows.push({ symbol, strike: s.strike, option_type: 'PE', oi: peOI, ltp: peLtp });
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
      .select('oi, ltp, created_at')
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

module.exports = { recordStrikeSnapshots, getStrikeHistory };
