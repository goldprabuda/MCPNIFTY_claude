/**
 * backtest/compare_strategies.js — runs every candidate strategy through
 * the P&L simulator on TRAIN, ranks by expectancy, then re-runs the ranking
 * on TEST (data untouched during selection) to check what's real vs noise.
 *
 * Usage: node backtest/compare_strategies.js <candles.json> [trainPct=0.7]
 */
const path = require('path');
const { allStrategies } = require('./strategies');
const { simulateTrades, summarizeTrades } = require('./pnl');

function run(candles, trainPct = 0.7) {
  const splitIdx = Math.floor(candles.length * trainPct);
  const contextPad = 110; // longest indicator lookback (EMA100) needs history before the split
  const train = candles.slice(0, splitIdx);
  const testWithContext = candles.slice(Math.max(0, splitIdx - contextPad));
  const testSplitOffset = splitIdx - Math.max(0, splitIdx - contextPad);

  console.log(`Train: ${train.length} candles | Test: ${candles.length - splitIdx} candles (from index ${splitIdx})\n`);

  const trainStrategies = allStrategies(train);
  const results = trainStrategies.map(s => {
    const trades = simulateTrades(train, s);
    return { name: s.name, summary: summarizeTrades(trades) };
  });

  console.log('=== TRAIN RESULTS (ranked by expectancy per trade) ===');
  const ranked = results.filter(r => r.summary.count >= 15).sort((a, b) => b.summary.expectancy - a.summary.expectancy || (parseFloat(b.summary.expectancyPct) - parseFloat(a.summary.expectancyPct)));
  ranked.sort((a, b) => parseFloat(b.summary.expectancyPct) - parseFloat(a.summary.expectancyPct));
  for (const r of ranked) {
    console.log(`${r.name}`);
    console.log(`  n=${r.summary.count} win%=${r.summary.winRatePct} avgWin=${r.summary.avgWinPct}% avgLoss=${r.summary.avgLossPct}% expectancy=${r.summary.expectancyPct}%/trade profitFactor=${r.summary.profitFactor} totalReturn=${r.summary.totalReturnPct}% maxDD=${r.summary.maxDrawdownPct}%`);
  }
  const tooFewTrades = results.filter(r => r.summary.count < 15);
  if (tooFewTrades.length) {
    console.log('\n(excluded from ranking — too few trades for a reliable read):');
    for (const r of tooFewTrades) console.log(`  ${r.name}: n=${r.summary.count}`);
  }

  console.log('\n=== SAME STRATEGIES ON TEST (unseen data) ===');
  const testStrategies = allStrategies(testWithContext);
  for (const s of testStrategies) {
    const trades = simulateTrades(testWithContext, s).filter(t => t.signalDay >= testSplitOffset);
    const summary = summarizeTrades(trades);
    console.log(`${s.name}`);
    console.log(`  n=${summary.count} win%=${summary.winRatePct} avgWin=${summary.avgWinPct}% avgLoss=${summary.avgLossPct}% expectancy=${summary.expectancyPct}%/trade profitFactor=${summary.profitFactor} totalReturn=${summary.totalReturnPct}% maxDD=${summary.maxDrawdownPct}%`);
  }
}

if (require.main === module) {
  const file = process.argv[2];
  const trainPct = Number(process.argv[3]) || 0.7;
  if (!file) { console.error('Usage: node backtest/compare_strategies.js <candles.json> [trainPct]'); process.exit(1); }
  const candles = require(path.resolve(file));
  run(candles, trainPct);
}

module.exports = { run };
