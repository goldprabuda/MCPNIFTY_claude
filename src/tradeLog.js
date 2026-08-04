/**
 * src/tradeLog.js — forward paper-trade logging for the signal engine.
 * Logs every fired signal before the outcome is known.
 * Auto-closes when price hits stop or target.
 * /stats in Telegram reads getLiveStats() to show the live track record.
 */
const { createClient } = require('@supabase/supabase-js');

function client() {
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
}

/**
 * Log a new open trade. Accepts explicit prices (from signal engine)
 * or derives them from candles (legacy).
 */
async function logSignal({ symbol, direction, reason, entryPrice, stopPrice, targetPrice, candles }) {
  let entry = entryPrice, stop = stopPrice, target = targetPrice;

  // Legacy fallback: compute from candles if explicit prices not provided
  if ((entry == null || stop == null || target == null) && candles && candles.length) {
    const last = candles[candles.length - 1];
    entry  = entry  ?? last.close;
    stop   = stop   ?? (direction === 'long' ? last.low  * 0.995 : last.high * 1.005);
    target = target ?? (direction === 'long' ? last.high * 1.01  : last.low  * 0.99);
  }

  if (!entry) return null;

  const { data, error } = await client()
    .from('trade_log')
    .insert([{ symbol, direction, reason, entry_price: entry, stop_price: stop, target_price: target }])
    .select()
    .single();

  if (error) { console.error('[tradeLog] logSignal failed:', error.message); return null; }
  return data;
}

/**
 * Check open trades and close any that have hit stop or target on the latest candle.
 */
async function checkOpenTrades(symbol, latestCandle) {
  if (!latestCandle) return;
  const { data: trades, error } = await client()
    .from('trade_log')
    .select('*')
    .eq('symbol', symbol)
    .eq('status', 'open');

  if (error || !trades || !trades.length) return;

  for (const trade of trades) {
    const hitStop   = trade.direction === 'long'  ? latestCandle.low  <= trade.stop_price   : latestCandle.high >= trade.stop_price;
    const hitTarget = trade.direction === 'long'  ? latestCandle.high >= trade.target_price : latestCandle.low  <= trade.target_price;
    if (!hitStop && !hitTarget) continue;

    const exitPrice  = hitStop ? trade.stop_price : trade.target_price;
    const exitReason = hitStop ? 'stop' : 'target';
    const rawReturn  = trade.direction === 'long'
      ? ((exitPrice - trade.entry_price) / trade.entry_price) * 100
      : ((trade.entry_price - exitPrice) / trade.entry_price) * 100;

    const { error: updateErr } = await client()
      .from('trade_log')
      .update({ status: 'closed', exit_price: exitPrice, exit_reason: exitReason,
                return_pct: parseFloat(rawReturn.toFixed(3)), closed_at: new Date().toISOString() })
      .eq('id', trade.id);

    if (updateErr) console.error('[tradeLog] close failed:', updateErr.message);
    else console.log('[tradeLog] ' + symbol + ' trade closed: ' + exitReason + ' @ ' + exitPrice + ' (' + rawReturn.toFixed(2) + '%)');
  }
}

/**
 * Return live forward-track stats for a symbol.
 * Used by /stats Telegram command.
 */
async function getLiveStats(symbol) {
  const { data, error } = await client()
    .from('trade_log')
    .select('*')
    .eq('symbol', symbol)
    .eq('status', 'closed');

  if (error || !data || !data.length) return { count: 0 };

  const count   = data.length;
  const wins    = data.filter(t => t.return_pct != null && t.return_pct > 0).length;
  const returns = data.filter(t => t.return_pct != null).map(t => t.return_pct);
  const avg     = returns.length ? returns.reduce((a, b) => a + b, 0) / returns.length : 0;

  return {
    count,
    winRatePct:    Math.round((wins / count) * 100),
    expectancyPct: Math.round(avg * 100) / 100,
  };
}

module.exports = { logSignal, checkOpenTrades, getLiveStats };
