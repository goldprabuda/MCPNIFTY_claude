/**
 * primarySignal.js — the ONE signal that survived stress-testing
 * (backtest/stress_test.js): an EQH/EQL sweep-reversal, taken only when
 * it agrees with the EMA10/30 trend direction.
 *
 * Backtest summary (5yr Nifty daily, 44 combos tested, see backtest/):
 *   - Permutation test: beat 99.3% of random-entry runs at the same trade count
 *   - Positive expectancy across all 16 nearby parameter combos tested
 *   - Survives up to ~50bps round-trip cost, breaks even around ~75-100bps
 *   - CAVEAT: most recent 12-month fold showed expectancy near zero (0.01%/trade)
 *     vs ~1.2-2.0%/trade in earlier folds — treat as "promising, still proving
 *     itself" not "proven". This is why every fired signal gets logged
 *     (see tradeLog.js) rather than just alerted and forgotten.
 *
 * Sweep detection itself lives in src/smc.js (`freshSweep` on the analyzeSMC
 * result) — this module only adds the EMA-trend filter on top of it, so
 * there's one place, not two, that defines "what counts as a sweep."
 *
 * This does NOT replace the generic SMC structure read (src/smc.js) — it's
 * a specific, narrower trigger layered on top of it for entries.
 */
const { ema } = require('./indicators');

/**
 * @param candles - full candle series (oldest -> newest), same one passed to analyzeSMC
 * @param structure - the output of analyzeSMC(candles, ...) for this same series (needs .freshSweep)
 * @param options - { emaFast, emaSlow } - defaults match the stress-tested combo
 * @returns { fired: bool, direction: 'long'|'short'|null, emaTrend: 'up'|'down'|null, sweep, reason: string, level? }
 */
function detectPrimarySignal(candles, structure, { emaFast = 10, emaSlow = 30 } = {}) {
  if (!candles || candles.length < Math.max(emaSlow, 15) + 1) {
    return { fired: false, emaTrend: null, sweep: null, reason: 'Not enough candles yet.' };
  }
  const closes = candles.map(c => c.close);
  const fast = ema(closes, emaFast);
  const slow = ema(closes, emaSlow);
  const i = candles.length - 1;
  if (fast[i] == null || slow[i] == null) {
    return { fired: false, emaTrend: null, sweep: null, reason: 'EMA not seeded yet (need more history).' };
  }
  const emaTrend = fast[i] > slow[i] ? 'up' : 'down';

  const sweep = structure.freshSweep;
  if (!sweep) {
    return { fired: false, emaTrend, sweep: null, reason: 'No fresh EQH/EQL sweep on this candle.' };
  }
  if (!sweep.reversal) {
    return { fired: false, emaTrend, sweep, reason: `Swept ${sweep.type} at ${sweep.level} but closed through it (breakout, not reversal) — not the backtested pattern.` };
  }

  const trendAligned = (sweep.direction === 'long' && emaTrend === 'up') || (sweep.direction === 'short' && emaTrend === 'down');
  return {
    fired: trendAligned,
    direction: sweep.direction,
    emaTrend,
    sweep,
    level: sweep.level,
    reason: trendAligned
      ? `Swept ${sweep.type} ${sweep.level} and closed back on-side, EMA${emaFast}/${emaSlow} confirms ${emaTrend}trend — backtested primary signal (out-of-sample: ~0.30%/trade, 57% win rate, thin — see /backtest/).`
      : `Swept ${sweep.type} ${sweep.level} and closed back on-side, but EMA${emaFast}/${emaSlow} shows ${emaTrend}trend — direction disagrees, filtered out. Backtest showed this disagreement case has ~zero edge net of costs.`,
  };
}

module.exports = { detectPrimarySignal };
