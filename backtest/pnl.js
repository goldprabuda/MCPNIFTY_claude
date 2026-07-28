/**
 * backtest/pnl.js — turns strategy signals into simulated trades and P&L.
 *
 * Rules, kept identical across all strategies for a fair comparison:
 *   - Entry: next candle's OPEN after the signal day (no same-bar entry).
 *   - Stop: 1.5x ATR(14) from entry.
 *   - Target: 3x ATR(14) from entry (1:2 risk:reward).
 *   - Exit: whichever of stop/target is hit first using subsequent daily
 *     H/L; if neither hit within `maxHoldDays`, exit at that close.
 *   - Cost: `costBps` round-trip, subtracted from every trade's return.
 *
 * IMPORTANT CAVEAT: this simulates the INDEX price path, not an actual
 * option's P&L. Real option trades add theta decay and IV changes on top
 * of this — treat these numbers as "was the directional call right and by
 * how much", not as realistic option account returns.
 */
const { atr } = require('./ta');

function simulateTrades(candles, strategy, { maxHoldDays = 10, costBps = 10, atrStopMult = 1.5, atrTargetMult = 3 } = {}) {
  const atrSeries = atr(candles, 14);
  const trades = [];

  for (let i = 0; i < candles.length - 1; i++) {
    const signal = strategy.signalAt(i);
    if (!signal) continue;
    const a = atrSeries[i];
    if (a == null) continue;

    const entryIdx = i + 1;
    if (entryIdx >= candles.length) continue;
    const entry = candles[entryIdx].open;
    const stopDist = a * atrStopMult;
    const targetDist = a * atrTargetMult;
    const stopPrice = signal.direction === 'long' ? entry - stopDist : entry + stopDist;
    const targetPrice = signal.direction === 'long' ? entry + targetDist : entry - targetDist;

    let exitPrice = null, exitReason = 'max_hold', exitIdx = null;
    for (let j = entryIdx; j < Math.min(candles.length, entryIdx + maxHoldDays); j++) {
      const c = candles[j];
      const hitStop = signal.direction === 'long' ? c.low <= stopPrice : c.high >= stopPrice;
      const hitTarget = signal.direction === 'long' ? c.high >= targetPrice : c.low <= targetPrice;
      if (hitStop && hitTarget) {
        // both touched same day — conservative assumption: stop hit first
        exitPrice = stopPrice; exitReason = 'stop (ambiguous same-day)'; exitIdx = j; break;
      }
      if (hitStop) { exitPrice = stopPrice; exitReason = 'stop'; exitIdx = j; break; }
      if (hitTarget) { exitPrice = targetPrice; exitReason = 'target'; exitIdx = j; break; }
      exitIdx = j;
    }
    if (exitPrice == null) exitPrice = candles[exitIdx].close; // max hold reached

    const rawReturnPct = signal.direction === 'long'
      ? ((exitPrice - entry) / entry) * 100
      : ((entry - exitPrice) / entry) * 100;
    const returnPct = rawReturnPct - (costBps / 100); // round-trip cost

    trades.push({
      signalDay: i, entryDay: entryIdx, exitDay: exitIdx, direction: signal.direction,
      reason: signal.reason, entry, exitPrice, exitReason, returnPct,
    });
  }
  return trades;
}

function summarizeTrades(trades) {
  if (!trades.length) return { count: 0 };
  const wins = trades.filter(t => t.returnPct > 0);
  const losses = trades.filter(t => t.returnPct <= 0);
  const avgWin = wins.length ? wins.reduce((s, t) => s + t.returnPct, 0) / wins.length : 0;
  const avgLoss = losses.length ? losses.reduce((s, t) => s + t.returnPct, 0) / losses.length : 0;
  const totalReturn = trades.reduce((s, t) => s + t.returnPct, 0);
  const winRate = (wins.length / trades.length) * 100;
  const profitFactor = losses.length && avgLoss !== 0
    ? Math.abs((wins.length * avgWin) / (losses.length * avgLoss))
    : (wins.length ? Infinity : 0);
  const expectancyPct = totalReturn / trades.length;

  // simple running-sum drawdown on cumulative % return (not compounded, but fine for comparison)
  let cum = 0, peak = 0, maxDD = 0;
  for (const t of trades) {
    cum += t.returnPct;
    peak = Math.max(peak, cum);
    maxDD = Math.min(maxDD, cum - peak);
  }

  return {
    count: trades.length,
    winRatePct: winRate.toFixed(1),
    avgWinPct: avgWin.toFixed(2),
    avgLossPct: avgLoss.toFixed(2),
    expectancyPct: expectancyPct.toFixed(3),
    totalReturnPct: totalReturn.toFixed(1),
    profitFactor: isFinite(profitFactor) ? profitFactor.toFixed(2) : 'inf',
    maxDrawdownPct: maxDD.toFixed(1),
  };
}

module.exports = { simulateTrades, summarizeTrades };
