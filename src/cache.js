/**
 * src/cache.js — read/write analysis results to Supabase analysis_cache.
 * Updated to store the new signal engine output in the primary_signal column.
 */
const { createClient } = require('@supabase/supabase-js');

function client() {
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
}

async function saveToCache(symbol, mode, { structure, narrative }) {
  const row = {
    symbol,
    mode,
    current_price:    structure.currentPrice ?? null,
    trend:            structure.trend ?? null,
    // Store new signal engine output (structure.signal) in primary_signal column.
    // Falls back to old primarySignal if signal engine hasn't run yet.
    primary_signal:   structure.signal ?? structure.primarySignal ?? null,
    order_blocks:     structure.orderBlocks ?? null,
    liquidity: structure.liquidity ? {
      eqh: structure.liquidity.eqh,
      eql: structure.liquidity.eql,
      eqhUnswept: structure.liquidity.eqhUnswept,
      eqlUnswept: structure.liquidity.eqlUnswept,
      swingHighExtreme: structure.liquidity.swingHighExtreme,
      swingLowExtreme:  structure.liquidity.swingLowExtreme,
    } : null,
    premium_discount: structure.macroPremiumDiscount ?? structure.premiumDiscount ?? null,
    checklist:        structure.checklist ?? null,
    recent_events:    (structure.recentEvents ?? []).slice(-3),
    narrative:        narrative ?? null,
    updated_at:       new Date().toISOString(),
  };

  const { error } = await client()
    .from('analysis_cache')
    .upsert(row, { onConflict: 'symbol,mode' });

  if (error) throw new Error(`Cache write failed for ${symbol}/${mode}: ${error.message}`);
}

async function readCache() {
  const { data, error } = await client()
    .from('analysis_cache')
    .select('*')
    .order('updated_at', { ascending: false });

  if (error) throw new Error(`Cache read failed: ${error.message}`);
  return data || [];
}

module.exports = { saveToCache, readCache };
