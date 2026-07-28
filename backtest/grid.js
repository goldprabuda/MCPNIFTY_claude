/**
 * backtest/grid.js — parameter grid search WITH a train/test split.
 *
 * The whole point of the split: optimizing swingLeft/Right and
 * eqTolerancePct on 100% of the data and reporting those numbers is
 * curve-fitting — it will always look good because it was chosen to look
 * good on exactly that data. Instead:
 *
 *   1. Split candles chronologically: first `trainPct` -> train, rest -> test.
 *   2. Run every parameter combo on TRAIN only, rank by combined score.
 *   3. Re-run the top N combos on TEST (data they never touched).
 *   4. Report both. If test results collapse relative to train, that
 *      combo was fit to noise, not to something real — say so.
 *
 * Usage: node backtest/grid.js <candles.json> [lookforward=5] [trainPct=0.7]
 */
const path = require('path');
const { runBacktest, summarize } = require('./run');

const SWING_GRID = [1, 2, 3];
const TOLERANCE_GRID = [0.05, 0.1, 0.15, 0.25, 0.4];

function combinedScore(summary) {
  // weight by sample size so a 1-for-1 fluke doesn't outrank a real 60% over 20 trials
  const obN = summary.orderBlocks.total, obRate = obN ? summary.orderBlocks.held / obN : 0;
  const eqN = summary.eqhEql.totalSwept, eqRate = eqN ? summary.eqhEql.reversed / eqN : 0;
  const bosN = summary.bos.total, bosRate = bosN ? summary.bos.extended / bosN : 0;
  const totalN = obN + eqN + bosN;
  if (totalN === 0) return { score: -1, totalN };
  const score = (obRate * obN + eqRate * eqN + bosRate * bosN) / totalN;
  return { score, totalN };
}

function gridSearch(candles, lookforward, trainPct) {
  const splitIdx = Math.floor(candles.length * trainPct);
  const train = candles.slice(0, splitIdx);
  const test = candles.slice(splitIdx); // note: test needs its own leading history to compute swings meaningfully

  console.log(`Train: ${train.length} candles | Test: ${test.length} candles (split at index ${splitIdx})\n`);

  const combos = [];
  for (const sw of SWING_GRID) {
    for (const tol of TOLERANCE_GRID) {
      const smcOptions = { swingLeft: sw, swingRight: sw, eqTolerancePct: tol };
      const trainSummary = summarize(runBacktest(train, lookforward, smcOptions));
      const { score, totalN } = combinedScore(trainSummary);
      combos.push({ swingLeft: sw, swingRight: sw, eqTolerancePct: tol, trainSummary, trainScore: score, trainN: totalN });
    }
  }

  // rank by score, but require a minimum sample size so a 1/1 = 100% fluke can't win
  const MIN_N = 8;
  const ranked = combos.filter(c => c.trainN >= MIN_N).sort((a, b) => b.trainScore - a.trainScore);
  const top5 = (ranked.length ? ranked : combos.sort((a, b) => b.trainScore - a.trainScore)).slice(0, 5);

  console.log('=== FULL TRAIN GRID (all combos, ranked) ===');
  const allRanked = [...combos].sort((a, b) => b.trainScore - a.trainScore);
  for (const c of allRanked) {
    console.log(`swing=${c.swingLeft}/${c.swingRight} tol=${c.eqTolerancePct}% | score=${(c.trainScore * 100).toFixed(1)}% N=${c.trainN} | OB ${c.trainSummary.orderBlocks.holdRatePct}%(n=${c.trainSummary.orderBlocks.total}) EQ ${c.trainSummary.eqhEql.reversalRatePct}%(n=${c.trainSummary.eqhEql.totalSwept}) BOS ${c.trainSummary.bos.continuationRatePct}%(n=${c.trainSummary.bos.total})`);
  }

  console.log('\n=== TOP 5 ON TRAIN (chosen with a minimum-sample-size filter) ===');
  for (const c of top5) {
    console.log(`swing=${c.swingLeft}/${c.swingRight} tol=${c.eqTolerancePct}% | train score=${(c.trainScore * 100).toFixed(1)}% over N=${c.trainN} | OB ${c.trainSummary.orderBlocks.holdRatePct}% (n=${c.trainSummary.orderBlocks.total}), EQ ${c.trainSummary.eqhEql.reversalRatePct}% (n=${c.trainSummary.eqhEql.totalSwept}), BOS ${c.trainSummary.bos.continuationRatePct}% (n=${c.trainSummary.bos.total})`);
  }

  console.log('\n=== SAME 5 COMBOS ON TEST (unseen data) ===');
  // need context candles before the split so swings near the start of `test` aren't starved of history
  const contextPad = 40;
  const testWithContext = candles.slice(Math.max(0, splitIdx - contextPad));
  for (const c of top5) {
    const smcOptions = { swingLeft: c.swingLeft, swingRight: c.swingRight, eqTolerancePct: c.eqTolerancePct };
    const testSummary = summarize(runBacktest(testWithContext, lookforward, smcOptions));
    const { score, totalN } = combinedScore(testSummary);
    const drift = c.trainScore > 0 ? (((score - c.trainScore) / c.trainScore) * 100).toFixed(0) : 'n/a';
    console.log(`swing=${c.swingLeft}/${c.swingRight} tol=${c.eqTolerancePct}% | test score=${(score * 100).toFixed(1)}% over N=${totalN} (train->test drift: ${drift}%) | OB ${testSummary.orderBlocks.holdRatePct}% (n=${testSummary.orderBlocks.total}), EQ ${testSummary.eqhEql.reversalRatePct}% (n=${testSummary.eqhEql.totalSwept}), BOS ${testSummary.bos.continuationRatePct}% (n=${testSummary.bos.total})`);
  }
}

if (require.main === module) {
  const file = process.argv[2];
  const lookforward = Number(process.argv[3]) || 5;
  const trainPct = Number(process.argv[4]) || 0.7;
  if (!file) { console.error('Usage: node backtest/grid.js <candles.json> [lookforward] [trainPct]'); process.exit(1); }
  const candles = require(path.resolve(file));
  gridSearch(candles, lookforward, trainPct);
}

module.exports = { gridSearch };
