/**
 * backtest/run.js — walk-forward validation of the SMC engine.
 *
 * At each day i, run analyzeSMC on candles[0..i] only (no lookahead), note any
 * NEWLY formed order block / EQH-EQL / BOS event, then check what actually
 * happened over the following `lookforward` candles to score it:
 *
 *  - Order block hold rate: did price avoid closing through the OB's
 *    invalidation edge within the window?
 *  - EQH/EQL sweep-reversal rate: once a level was swept, did price reverse
 *    back within 2 candles (liquidity grab) or continue through (breakout)?
 *  - BOS continuation rate: after a bullish/bearish BOS, did price extend
 *    further in that direction within the window?
 *
 * Usage: node backtest/run.js <path-to-candles.json> [lookforward=5]
 */
const path = require('path');
const { analyzeSMC } = require('../src/smc');

function loadCandles(file) {
  return require(path.resolve(file));
}

function obInvalidated(ob, futureCandles) {
  return futureCandles.some(c => ob.type === 'bullish' ? c.close < ob.bottom : c.close > ob.top);
}
function obConfirmed(ob, futureCandles) {
  return futureCandles.some(c => ob.type === 'bullish' ? c.close > ob.top : c.close < ob.bottom);
}

function runBacktest(candles, lookforward = 5, smcOptions = {}) {
  const minStart = 10; // need enough history for swings to mean anything
  const results = { orderBlocks: [], eqLevels: [], bos: [] };
  const seen = { bullOB: null, bearOB: null, eqhPrices: new Set(), eqlPrices: new Set(), bosKeys: new Set() };

  for (let i = minStart; i < candles.length - lookforward; i++) {
    const slice = candles.slice(0, i + 1);
    let structure;
    try { structure = analyzeSMC(slice, smcOptions); } catch { continue; }
    const future = candles.slice(i + 1, i + 1 + lookforward);

    // --- order blocks: only score a given OB once, the day it first appears ---
    const bull = structure.orderBlocks.bullish;
    if (bull && seen.bullOB !== bull.top) {
      seen.bullOB = bull.top;
      const invalidated = obInvalidated(bull, future);
      const confirmed = obConfirmed(bull, future);
      results.orderBlocks.push({ day: i, type: 'bullish', zone: [bull.bottom, bull.top], invalidated, confirmed });
    }
    const bear = structure.orderBlocks.bearish;
    if (bear && seen.bearOB !== bear.top) {
      seen.bearOB = bear.top;
      const invalidated = obInvalidated(bear, future);
      const confirmed = obConfirmed(bear, future);
      results.orderBlocks.push({ day: i, type: 'bearish', zone: [bear.bottom, bear.top], invalidated, confirmed });
    }

    // --- EQH / EQL: score each unique level once, when first seen unswept ---
    for (const eqh of structure.liquidity.eqhUnswept) {
      const key = Math.round(eqh.price);
      if (seen.eqhPrices.has(key)) continue;
      seen.eqhPrices.add(key);
      const sweepIdx = future.findIndex(c => c.high > eqh.price);
      if (sweepIdx === -1) { results.eqLevels.push({ day: i, type: 'EQH', price: eqh.price, outcome: 'not tested (unswept in window)' }); continue; }
      const after = future.slice(sweepIdx + 1, sweepIdx + 3);
      const reversed = after.some(c => c.close < eqh.price);
      results.eqLevels.push({ day: i, type: 'EQH', price: eqh.price, outcome: reversed ? 'reversed' : 'breakout' });
    }
    for (const eql of structure.liquidity.eqlUnswept) {
      const key = Math.round(eql.price);
      if (seen.eqlPrices.has(key)) continue;
      seen.eqlPrices.add(key);
      const sweepIdx = future.findIndex(c => c.low < eql.price);
      if (sweepIdx === -1) { results.eqLevels.push({ day: i, type: 'EQL', price: eql.price, outcome: 'not tested (unswept in window)' }); continue; }
      const after = future.slice(sweepIdx + 1, sweepIdx + 3);
      const reversed = after.some(c => c.close > eql.price);
      results.eqLevels.push({ day: i, type: 'EQL', price: eql.price, outcome: reversed ? 'reversed' : 'breakout' });
    }

    // --- BOS continuation: score each event once, the first time it appears
    // in recentEvents (fractal confirmation means it surfaces ~2 candles
    // after its actual index — score forward from the event's own index) ---
    for (const ev of structure.recentEvents) {
      if (ev.type !== 'BOS') continue;
      const key = `${ev.direction}-${ev.price}-${ev.index}`;
      if (seen.bosKeys.has(key)) continue;
      seen.bosKeys.add(key);
      const evFuture = candles.slice(ev.index + 1, ev.index + 1 + lookforward);
      if (!evFuture.length) continue;
      const extended = ev.direction === 'bullish'
        ? evFuture.some(c => c.high > ev.price)
        : evFuture.some(c => c.low < ev.price);
      results.bos.push({ day: ev.index, direction: ev.direction, level: ev.price, extended });
    }
  }
  return results;
}

function summarize(results) {
  const obTotal = results.orderBlocks.length;
  const obHeld = results.orderBlocks.filter(o => !o.invalidated).length;
  const obConfirmedCount = results.orderBlocks.filter(o => o.confirmed && !o.invalidated).length;

  const eqTested = results.eqLevels.filter(e => e.outcome === 'reversed' || e.outcome === 'breakout');
  const eqReversed = eqTested.filter(e => e.outcome === 'reversed').length;

  const bosTotal = results.bos.length;
  const bosExtended = results.bos.filter(b => b.extended).length;

  return {
    orderBlocks: { total: obTotal, held: obHeld, heldAndConfirmed: obConfirmedCount, holdRatePct: obTotal ? (obHeld / obTotal * 100).toFixed(1) : 'n/a' },
    eqhEql: { totalSwept: eqTested.length, reversed: eqReversed, reversalRatePct: eqTested.length ? (eqReversed / eqTested.length * 100).toFixed(1) : 'n/a', untested: results.eqLevels.length - eqTested.length },
    bos: { total: bosTotal, extended: bosExtended, continuationRatePct: bosTotal ? (bosExtended / bosTotal * 100).toFixed(1) : 'n/a' },
  };
}

if (require.main === module) {
  const file = process.argv[2];
  const lookforward = Number(process.argv[3]) || 5;
  if (!file) { console.error('Usage: node backtest/run.js <candles.json> [lookforward]'); process.exit(1); }
  const candles = loadCandles(file);
  const results = runBacktest(candles, lookforward);
  console.log(`Sample: ${candles.length} candles, lookforward=${lookforward}\n`);
  console.log('--- Order blocks ---');
  console.log(JSON.stringify(results.orderBlocks, null, 2));
  console.log('\n--- EQH/EQL ---');
  console.log(JSON.stringify(results.eqLevels, null, 2));
  console.log('\n--- BOS ---');
  console.log(JSON.stringify(results.bos, null, 2));
  console.log('\n=== SUMMARY ===');
  console.log(JSON.stringify(summarize(results), null, 2));
}

module.exports = { runBacktest, summarize };
