/**
 * tradeLog.js — forward paper-trading log for the primary signal.
 *
 * Every time detectPrimarySignal() fires live, log it with logSignal()
 * BEFORE the outcome is known. Each subsequent intraday run calls
 * checkOpenTrades() to see if price has since hit the stop or target on
 * any open-logged trade, and closes it out. This is how the "promising but
 * not proven" caveat from the stress test gets resolved with real forward
 * data instead of more historical backtesting.
 */
const { createClient } = require('@supabase/supabase-js');
const { atr } = require('./indicators');

function client() {
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
}

const ATR_STOP_MULT = 1.5;
const ATR_TARGET_MULT = 3; // matches backtest/pnl.js so live results are comparable to the backtest

async function logSignal({ symbol, direction, reason, candles }) {
  const atrSeries = atr(candles, 14);
  const a = atrSeries[atrSeries.length - 1];
  const entry = candles[candles.length - 1].close;
  if (a == null) return null; // not enough history to size a stop yet

  const stopPrice = direction === 'long' ? entry - a * ATR_STOP_MULT : entry + a * ATR_STOP_MULT;
  const targetPrice = direction === 'long' ? entry + a * ATR_TARGET_MULT : entry - a * ATR_TARGET_MULT;

  const { data, error } = await client()
    .from('trade_log')
    .insert({ symbol, direction, reason, entry_price: entry, stop_price: stopPrice, target_price: targetPrice })
    .select();
  if (error) throw error;
  return data[0];
}

/** Check every open trade for `symbol` against the latest candle's H/L and close it out if hit. */
async function checkOpenTrades(symbol, latestCandle) {
  const { data: open, error } = await client()
    .from('trade_log')
    .select('*')
    .eq('symbol', symbol)
    .eq('status', 'open');
  if (error) throw error;

  const closed = [];
  for (const trade of open || []) {
    const hitStop = trade.direction === 'long' ? latestCandle.low <= trade.stop_price : latestCandle.high >= trade.stop_price;
    const hitTarget = trade.direction === 'long' ? latestCandle.high >= trade.target_price : latestCandle.low <= trade.target_price;
    if (!hitStop && !hitTarget) continue;

    const exitPrice = hitStop ? trade.stop_price : trade.target_price; // conservative: stop wins if both touched same candle
    const exitReason = hitStop ? 'stop' : 'target';
    const rawReturn = trade.direction === 'long'
      ? ((exitPrice - trade.entry_price) / trade.entry_price) * 100
      : ((trade.entry_price - exitPrice) / trade.entry_price) * 100;
    const { error: updateErr } = await client()
      .from('trade_log')
      .update({ status: 'closed', exit_price: exitPrice, exit_reason: exitReason, return_pct: parseFloat(rawReturn.toFixed(3)), closed_at: new Date().toISOString() })
      .eq('id', trade.id);
    if (updateErr) throw updateErr;
    closed.push({ ...trade, exit_price: exitPrice, exit_reason: exitReason });
  }
  return closed;
}

/** Quick running stats for how the live-forward signal is actually doing. */
async function getLiveStats(symbol) {
  const { data, error } = await client()
    .from('trade_log')
    .select('*')
    .eq('symbol', symbol)
    .eq('status', 'closed');
  if (error) throw error;
  if (!data || !data.length) return { count: 0 };

  const returns = data.map(t => {
    const raw = t.direction === 'long' ? (t.exit_price - t.entry_price) / t.entry_price : (t.entry_price - t.exit_price) / t.entry_price;
    return raw * 100;
  });
  const wins = returns.filter(r => r > 0);
  return {
    count: data.length,
    winRatePct: ((wins.length / data.length) * 100).toFixed(1),
    expectancyPct: (returns.reduce((a, b) => a + b, 0) / data.length).toFixed(3),
  };
}

module.exports = { logSignal, checkOpenTrades, getLiveStats };
