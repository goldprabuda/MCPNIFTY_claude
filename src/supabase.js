/**
 * supabase.js — watchlist storage
 *
 * Requires env vars:
 *   SUPABASE_URL
 *   SUPABASE_SERVICE_ROLE_KEY   (server-side only — never expose to a client)
 *
 * Table schema is in supabase-schema.sql
 */
const { createClient } = require('@supabase/supabase-js');

function client() {
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
}

async function getActiveWatchlist() {
  const { data, error } = await client()
    .from('watchlist')
    .select('*')
    .eq('active', true);
  if (error) throw error;
  return data;
}

async function upsertScrip({ symbol, securityId, exchangeSegment, instrument, eqTolerancePct, addedBy }) {
  const { data, error } = await client()
    .from('watchlist')
    .upsert(
      {
        symbol, security_id: securityId, exchange_segment: exchangeSegment, instrument,
        eq_tolerance_pct: eqTolerancePct ?? 0.15, active: true, added_by: addedBy,
      },
      { onConflict: 'symbol' }
    )
    .select();
  if (error) throw error;
  return data;
}

async function deactivateScrip(symbol) {
  const { data, error } = await client()
    .from('watchlist')
    .update({ active: false })
    .eq('symbol', symbol)
    .select();
  if (error) throw error;
  return data;
}

module.exports = { getActiveWatchlist, upsertScrip, deactivateScrip };
