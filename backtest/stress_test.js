/**
 * backtest/stress_test.js — four stress tests on the trend-filtered SMC
 * sweep-reversal strategy before trusting the 5-year comparison result.
 *
 *   1. Multi-fold walk-forward: does it hold up across different regimes
 *      (5 contiguous ~1-year folds), not just one lucky 70/30 split?
 *   2. Permutation test: is the edge distinguishable from a random entry
 *      strategy with the same trade count and same stop/target mechanics?
 *   3. Cost sensitivity: does the edge survive realistic option-level costs
 *      (not just the 10bps index-level assumption used so far)?
 *   4. Parameter robustness: does a nearby EMA pair / SMC tolerance still
 *      show a positive edge, or does it only work at exactly 10/30 & 0.15%
 *      (a classic overfitting tell)?
 */
const path = require('path');
const { ema } = require('./ta');
const { analyzeSMC } = require('../src/smc');
const { simulateTrades, summarizeTrades } = require('./pnl');

function makeFilteredStrategy(candles, { emaFast = 10, emaSlow = 30, swing = 2, tol = 0.15 } = {}) {
  const closes = candles.map(c => c.close);
  const fast = ema(closes, emaFast);
  const slow = ema(closes, emaSlow);
  const seenEqh = new Set(), seenEql = new Set();
  return {
    name: `SMC+trend (EMA${emaFast}/${emaSlow}, swing${swing}, tol${tol}%)`,
    signalAt(i) {
      if (i < 15 || fast[i] == null || slow[i] == null) return null;
      let structure;
      try { structure = analyzeSMC(candles.slice(0, i + 1), { swingLeft: swing, swingRight: swing, eqTolerancePct: tol }); }
      catch { return null; }
      const uptrend = fast[i] > slow[i];
      const today = candles[i];
      for (const eqh of structure.liquidity.eqh) {
        const key = Math.round(eqh.price);
        if (seenEqh.has(key)) continue;
        if (today.high > eqh.price && today.close < eqh.price) {
          seenEqh.add(key);
          if (uptrend) continue; // filtered out
          return { direction: 'short', reason: `swept EQH ${eqh.price}` };
        }
      }
      for (const eql of structure.liquidity.eql) {
        const key = Math.round(eql.price);
        if (seenEql.has(key)) continue;
        if (today.low < eql.price && today.close > eql.price) {
          seenEql.add(key);
          if (!uptrend) continue;
          return { direction: 'long', reason: `swept EQL ${eql.price}` };
        }
      }
      return null;
    },
  };
}

// ---------- 1. Multi-fold walk-forward ----------
function multiFoldTest(candles, folds = 5) {
  console.log(`\n=== 1. MULTI-FOLD WALK-FORWARD (${folds} contiguous periods) ===`);
  const foldSize = Math.floor(candles.length / folds);
  for (let f = 0; f < folds; f++) {
    const start = f * foldSize;
    const end = f === folds - 1 ? candles.length : (f + 1) * foldSize;
    const contextStart = Math.max(0, start - 110); // indicator lookback
    const slice = candles.slice(contextStart, end);
    const offset = start - contextStart;
    const strat = makeFilteredStrategy(slice, {});
    const trades = simulateTrades(slice, strat).filter(t => t.signalDay >= offset);
    const s = summarizeTrades(trades);
    const dateRange = `${candles[start].date || start} -> ${candles[end - 1].date || end - 1}`;
    console.log(`Fold ${f + 1} (${dateRange}): n=${s.count} win%=${s.winRatePct} expectancy=${s.expectancyPct}%/trade PF=${s.profitFactor}`);
  }
}

// ---------- 2. Permutation / null-baseline test ----------
function permutationTest(candles, realTrades, iterations = 300) {
  console.log('\n=== 2. PERMUTATION TEST (is this distinguishable from random entries?) ===');
  const n = realTrades.length;
  const realExpectancy = realTrades.reduce((s, t) => s + t.returnPct, 0) / n;
  console.log(`Real strategy: n=${n}, expectancy=${realExpectancy.toFixed(3)}%/trade`);

  const nullExpectancies = [];
  for (let iter = 0; iter < iterations; iter++) {
    // random entries: same count, random day, random direction, same P&L mechanics
    const randomStrategy = {
      signalAt: (() => {
        const days = new Set();
        while (days.size < n) days.add(15 + Math.floor(Math.random() * (candles.length - 30)));
        const dayList = [...days];
        const dirMap = new Map(dayList.map(d => [d, Math.random() < 0.5 ? 'long' : 'short']));
        return (i) => dirMap.has(i) ? { direction: dirMap.get(i), reason: 'random' } : null;
      })(),
    };
    const trades = simulateTrades(candles, randomStrategy);
    if (!trades.length) continue;
    const exp = trades.reduce((s, t) => s + t.returnPct, 0) / trades.length;
    nullExpectancies.push(exp);
  }
  nullExpectancies.sort((a, b) => a - b);
  const beatCount = nullExpectancies.filter(e => e >= realExpectancy).length;
  const percentile = 100 - (beatCount / nullExpectancies.length * 100);
  const nullMean = nullExpectancies.reduce((a, b) => a + b, 0) / nullExpectancies.length;
  console.log(`Null (random-entry) distribution: mean=${nullMean.toFixed(3)}%/trade over ${nullExpectancies.length} runs`);
  console.log(`Real strategy beats ${percentile.toFixed(1)}% of random-entry runs with the same trade count.`);
  console.log(percentile > 90
    ? '-> Meaningfully better than random (top decile).'
    : percentile > 75
      ? '-> Somewhat better than random, not overwhelming.'
      : '-> NOT clearly distinguishable from random entries at this sample size.');
}

// ---------- 3. Cost sensitivity ----------
function costSensitivity(candles) {
  console.log('\n=== 3. COST SENSITIVITY (index-level 10bps vs realistic option-level costs) ===');
  for (const costBps of [0, 10, 25, 50, 100]) {
    const strat = makeFilteredStrategy(candles, {}); // fresh instance - avoids stale seen-levels state across runs
    const trades = simulateTrades(candles, strat, { costBps });
    const s = summarizeTrades(trades);
    console.log(`costBps=${costBps} (${(costBps / 100).toFixed(2)}% round-trip): n=${s.count} expectancy=${s.expectancyPct}%/trade PF=${s.profitFactor} totalReturn=${s.totalReturnPct}%`);
  }
  console.log('Note: option bid-ask spread + brokerage can easily exceed 50-100bps round-trip on index options, vs the 10bps used in the main comparison — this checks whether the edge survives that.');
}

// ---------- 4. Parameter robustness ----------
function parameterRobustness(candles) {
  console.log('\n=== 4. PARAMETER ROBUSTNESS (nearby settings, not just the exact winning combo) ===');
  const emaPairs = [[8, 21], [10, 30], [12, 26], [15, 40]];
  const swingTolCombos = [[1, 0.1], [2, 0.15], [2, 0.25], [3, 0.25]];
  for (const [f, sl] of emaPairs) {
    for (const [sw, tol] of swingTolCombos) {
      const strat = makeFilteredStrategy(candles, { emaFast: f, emaSlow: sl, swing: sw, tol });
      const trades = simulateTrades(candles, strat);
      const s = summarizeTrades(trades);
      if (s.count < 10) continue;
      console.log(`EMA${f}/${sl} swing${sw} tol${tol}%: n=${s.count} win%=${s.winRatePct} expectancy=${s.expectancyPct}%/trade PF=${s.profitFactor}`);
    }
  }
}

if (require.main === module) {
  const file = process.argv[2];
  if (!file) { console.error('Usage: node backtest/stress_test.js <candles.json>'); process.exit(1); }
  const candles = require(path.resolve(file));

  multiFoldTest(candles, 5);

  const mainStrat = makeFilteredStrategy(candles, {});
  const mainTrades = simulateTrades(candles, mainStrat);
  permutationTest(candles, mainTrades, 300);

  costSensitivity(candles);
  parameterRobustness(candles);
}

module.exports = { makeFilteredStrategy, multiFoldTest, permutationTest, costSensitivity, parameterRobustness };
