/**
 * smc.js — Smart Money Concepts structure engine
 *
 * Pure functions. Input: array of candles (oldest -> newest):
 *   { open, high, low, close, volume, timestamp }
 *
 * Output: a structured JSON object describing swings, order blocks,
 * fair value gaps, BOS/CHoCH events, premium/discount zone and
 * liquidity pools. This JSON is what gets handed to Claude for the
 * narrative — the engine itself makes no "buy/sell" calls, it just
 * describes structure.
 */

/** Fractal swing high/low detection. `left`/`right` = candles required on each side. */
function findSwings(candles, left = 2, right = 2) {
  const swings = [];
  for (let i = left; i < candles.length - right; i++) {
    const c = candles[i];
    let isHigh = true, isLow = true;
    for (let j = i - left; j <= i + right; j++) {
      if (j === i) continue;
      if (candles[j].high >= c.high) isHigh = false;
      if (candles[j].low <= c.low) isLow = false;
    }
    if (isHigh) swings.push({ index: i, type: 'high', price: c.high, timestamp: c.timestamp });
    if (isLow) swings.push({ index: i, type: 'low', price: c.low, timestamp: c.timestamp });
  }
  return swings;
}

/**
 * Walk swings in order and classify structure breaks.
 * BOS = break of structure in the direction of the prevailing trend.
 * CHoCH = change of character, i.e. trend flips.
 */
function findStructureEvents(swings, candles) {
  const events = [];
  let trend = null; // 'up' | 'down'
  let lastHigh = null, lastLow = null;

  for (const s of swings) {
    if (s.type === 'high') {
      if (lastHigh && s.price > lastHigh.price) {
        if (trend === 'down') {
          events.push({ type: 'CHoCH', direction: 'bullish', price: s.price, index: s.index, timestamp: s.timestamp });
          trend = 'up';
        } else if (trend === 'up') {
          events.push({ type: 'BOS', direction: 'bullish', price: s.price, index: s.index, timestamp: s.timestamp });
        } else {
          trend = 'up';
        }
      }
      lastHigh = s;
    } else {
      if (lastLow && s.price < lastLow.price) {
        if (trend === 'up') {
          events.push({ type: 'CHoCH', direction: 'bearish', price: s.price, index: s.index, timestamp: s.timestamp });
          trend = 'down';
        } else if (trend === 'down') {
          events.push({ type: 'BOS', direction: 'bearish', price: s.price, index: s.index, timestamp: s.timestamp });
        } else {
          trend = 'down';
        }
      }
      lastLow = s;
    }
  }
  return { events, trend, lastHigh, lastLow };
}

/**
 * Order blocks: the last opposite-colour candle immediately before an
 * impulsive move that produced a BOS/CHoCH. Returns most recent bullish
 * and bearish OB (if any) near the current price.
 */
function findOrderBlocks(candles, structureEvents) {
  const obs = [];
  for (const ev of structureEvents) {
    const i = ev.index;
    // walk backwards from the breakout candle to find the last opposite candle
    for (let k = i; k >= Math.max(0, i - 6); k--) {
      const c = candles[k];
      const isBull = c.close > c.open;
      const isBear = c.close < c.open;
      if (ev.direction === 'bullish' && isBear) {
        obs.push({ type: 'bullish', top: c.high, bottom: c.low, index: k, timestamp: c.timestamp, causedBy: ev.type });
        break;
      }
      if (ev.direction === 'bearish' && isBull) {
        obs.push({ type: 'bearish', top: c.high, bottom: c.low, index: k, timestamp: c.timestamp, causedBy: ev.type });
        break;
      }
    }
  }
  // de-dupe, keep most recent of each type
  const bullish = obs.filter(o => o.type === 'bullish').sort((a, b) => b.index - a.index)[0] || null;
  const bearish = obs.filter(o => o.type === 'bearish').sort((a, b) => b.index - a.index)[0] || null;
  return { bullish, bearish, all: obs };
}

/** Fair Value Gaps: 3-candle imbalance. */
function findFVGs(candles, lookback = 60) {
  const fvgs = [];
  const start = Math.max(1, candles.length - lookback);
  for (let i = start; i < candles.length - 1; i++) {
    const a = candles[i - 1], c = candles[i + 1];
    if (a.high < c.low) {
      fvgs.push({ type: 'bullish', top: c.low, bottom: a.high, index: i, timestamp: candles[i].timestamp });
    }
    if (a.low > c.high) {
      fvgs.push({ type: 'bearish', top: a.low, bottom: c.high, index: i, timestamp: candles[i].timestamp });
    }
  }
  return fvgs.slice(-6); // most recent handful
}

/** Premium / discount zone based on the most recent significant swing range. */
function findPremiumDiscount(swings, currentPrice) {
  const highs = swings.filter(s => s.type === 'high').map(s => s.price);
  const lows = swings.filter(s => s.type === 'low').map(s => s.price);
  if (!highs.length || !lows.length) return null;
  const rangeHigh = Math.max(...highs);
  const rangeLow = Math.min(...lows);
  const eq = (rangeHigh + rangeLow) / 2;
  return {
    rangeHigh, rangeLow, equilibrium: eq,
    zone: currentPrice > eq ? 'premium' : 'discount',
    pctIntoRange: ((currentPrice - rangeLow) / (rangeHigh - rangeLow)) * 100,
  };
}

/**
 * EQH / EQL — equal highs / equal lows.
 * These are the classic SMC liquidity markers: 2+ swing highs (or lows)
 * sitting within `tolerancePct` of each other, which stacks resting stops
 * right above/below them. Each pool is also checked against the candle
 * series to see whether price has already traded through it ("swept") or
 * whether it's still resting, untapped liquidity (a likely draw target).
 *
 * `tolerancePct` is a control, not a fixed constant — pass a tighter value
 * (e.g. 0.05) for index/high-liquidity instruments where "equal" levels sit
 * very close together, or a looser one (e.g. 0.25-0.4) for volatile single
 * stocks where near-equal highs/lows are more spread out.
 */
function findEqualLevels(swings, candles, type, tolerancePct) {
  const points = swings.filter(s => s.type === type);
  const pools = [];
  const sorted = [...points].sort((a, b) => a.price - b.price);
  for (const s of sorted) {
    const near = pools.find(p => Math.abs(p.price - s.price) / s.price * 100 < tolerancePct);
    if (near) {
      near.count++;
      near.touches.push(s.index);
      near.price = (near.price * (near.count - 1) + s.price) / near.count; // running average level
    } else {
      pools.push({ price: s.price, count: 1, touches: [s.index] });
    }
  }
  const equalOnly = pools.filter(p => p.count >= 2);

  // sweep check: has any candle AFTER the last touch traded through this level?
  for (const p of equalOnly) {
    const lastTouchIndex = Math.max(...p.touches);
    let swept = false, sweptIndex = null;
    for (let i = lastTouchIndex + 1; i < candles.length; i++) {
      const c = candles[i];
      if (type === 'high' && c.high > p.price) { swept = true; sweptIndex = i; break; }
      if (type === 'low' && c.low < p.price) { swept = true; sweptIndex = i; break; }
    }
    p.price = Math.round(p.price * 100) / 100;
    p.swept = swept;
    p.sweptAtIndex = sweptIndex;
  }
  return equalOnly;
}

/** Liquidity pools: EQH/EQL clusters plus the raw swing extremes. */
function findLiquidityPools(swings, candles, { tolerancePct = 0.15 } = {}) {
  const highs = swings.filter(s => s.type === 'high');
  const lows = swings.filter(s => s.type === 'low');

  const eqh = findEqualLevels(swings, candles, 'high', tolerancePct).sort((a, b) => b.price - a.price);
  const eql = findEqualLevels(swings, candles, 'low', tolerancePct).sort((a, b) => a.price - b.price);

  return {
    tolerancePct,
    eqh,                                    // equal highs: buy-side liquidity, resting stops above
    eql,                                    // equal lows: sell-side liquidity, resting stops below
    eqhUnswept: eqh.filter(p => !p.swept),  // still-live draw-on-liquidity targets, highest priority
    eqlUnswept: eql.filter(p => !p.swept),
    // kept for backward compatibility with earlier alert templates
    buySide: eqh,
    sellSide: eql,
    swingHighExtreme: highs.length ? Math.max(...highs.map(h => h.price)) : null,
    swingLowExtreme: lows.length ? Math.min(...lows.map(l => l.price)) : null,
  };
}

/**
 * detectFreshSweep — is TODAY (the most recent candle) the day an EQH/EQL
 * got swept? This is the exact, backtested trigger: price trades through a
 * resting liquidity level and closes back on the origin side (reversal) vs
 * closing through it (breakout, not the pattern we want).
 *
 * Combined with an EMA-trend filter at the call site, this is the primary
 * live signal — backtested on 5 years of Nifty daily data: unfiltered this
 * mechanism was ~breakeven out-of-sample, but filtered to only fire when it
 * agrees with the EMA10/30 trend direction, it showed a real (if thin, and
 * cost-sensitive above ~50-75bps round-trip) edge. See /backtest/ in this
 * repo for the full methodology — treat this as promising, not proven.
 */
function detectFreshSweep(candles, liquidity) {
  const todayIdx = candles.length - 1;
  const today = candles[todayIdx];

  const freshEqh = liquidity.eqh.find(e => e.sweptAtIndex === todayIdx);
  if (freshEqh) {
    const reversal = today.close < freshEqh.price;
    return { type: 'EQH', direction: 'short', level: freshEqh.price, reversal };
  }
  const freshEql = liquidity.eql.find(e => e.sweptAtIndex === todayIdx);
  if (freshEql) {
    const reversal = today.close > freshEql.price;
    return { type: 'EQL', direction: 'long', level: freshEql.price, reversal };
  }
  return null;
}

/**
 * Main entry point. Pass in a candle array (any timeframe) and get back
 * the full structural read.
 */
function analyzeSMC(candles, { swingLeft = 2, swingRight = 2, eqTolerancePct = 0.15 } = {}) {
  if (!candles || candles.length < swingLeft + swingRight + 3) {
    throw new Error('Not enough candles for SMC analysis');
  }
  const current = candles[candles.length - 1];
  const swings = findSwings(candles, swingLeft, swingRight);
  const { events, trend } = findStructureEvents(swings, candles);
  const orderBlocks = findOrderBlocks(candles, events);
  const fvgs = findFVGs(candles);
  const premiumDiscount = findPremiumDiscount(swings, current.close);
  const liquidity = findLiquidityPools(swings, candles, { tolerancePct: eqTolerancePct });
  const freshSweep = detectFreshSweep(candles, liquidity);

  return {
    currentPrice: current.close,
    lastCandle: current,
    trend,
    recentEvents: events.slice(-5),
    orderBlocks,
    fvgs,
    premiumDiscount,
    liquidity,
    freshSweep,
  };
}

module.exports = { analyzeSMC, findSwings, findStructureEvents, findOrderBlocks, findFVGs, findPremiumDiscount, findLiquidityPools, findEqualLevels, detectFreshSweep };
