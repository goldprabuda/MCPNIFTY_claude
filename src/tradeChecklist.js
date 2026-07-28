/**
 * tradeChecklist.js — the pre-trade confluence gate.
 *
 * This does NOT replace the SMC engine — it sits on top of it and asks the
 * eight questions that separate "structure looks bullish" from "this is
 * actually a trade worth taking":
 *
 *   1. Direction   — SMC structure and 5-min change-in-OI agree?
 *   2. HTF align   — 15m/1h/daily structure not against you?
 *   3. Levels      — entry from a valid value zone (OB/FVG/EQH/EQL), not mid-range?
 *   4. Volatility  — IV not at an extreme high (unless a spike is expected)?
 *   5. Theta       — enough time left, not too close to expiry for the plan?
 *   6. Liquidity   — tight bid-ask, decent volume/OI at the strike?
 *   7. Momentum    — RSI/VWAP/volume confirming the move?
 *   8. Risk        — stop, target, and size predefined?
 *
 * Every item resolves to 'pass' | 'fail' | 'unknown'. 'unknown' means the
 * input data wasn't available (e.g. option chain not wired in yet) — it is
 * NOT treated as a pass. The overall confluence score only counts items
 * that could actually be evaluated, and always reports how many were
 * unknown so nobody mistakes "not checked" for "checked and fine".
 */

function directionCheck({ smcTrend, coi5mDirection, primarySignal }) {
  // The primary signal (src/primarySignal.js) is the specific, backtested
  // trigger — if it fired, or a sweep happened but got filtered by the
  // trend check, that's more informative than the generic SMC trend below.
  if (primarySignal?.fired) {
    return { status: 'pass', note: primarySignal.reason };
  }
  if (primarySignal?.sweep) {
    return { status: 'fail', note: primarySignal.reason };
  }
  if (!smcTrend || !coi5mDirection) return { status: 'unknown', note: 'no fresh EQH/EQL sweep, and missing SMC trend or 5-min change-in-OI data' };
  const smcDir = smcTrend === 'up' ? 'bullish' : smcTrend === 'down' ? 'bearish' : null;
  if (!smcDir) return { status: 'unknown', note: 'SMC trend not yet established' };
  const agree = smcDir === coi5mDirection;
  return { status: agree ? 'pass' : 'fail', note: `SMC=${smcDir}, 5m COI=${coi5mDirection}` };
}

function htfAlignmentCheck({ primaryDirection, htfTrends }) {
  // htfTrends: [{ timeframe: '15m', trend: 'up'|'down'|null }, ...]
  if (!primaryDirection || !htfTrends?.length) return { status: 'unknown', note: 'HTF candles not fetched' };
  const dirWord = primaryDirection === 'up' ? 'bullish' : 'bearish';
  const opposing = htfTrends.filter(h => h.trend && (h.trend === 'up' ? 'bullish' : 'bearish') !== dirWord);
  return {
    status: opposing.length === 0 ? 'pass' : 'fail',
    note: opposing.length
      ? `against you on ${opposing.map(o => o.timeframe).join(', ')}`
      : `aligned on ${htfTrends.map(h => h.timeframe).join(', ')}`,
  };
}

function levelsCheck({ currentPrice, orderBlocks, premiumDiscount }) {
  if (!premiumDiscount) return { status: 'unknown', note: 'premium/discount zone not available' };
  const inOB = ['bullish', 'bearish']
    .map(t => orderBlocks?.[t])
    .filter(Boolean)
    .some(ob => currentPrice <= ob.top && currentPrice >= ob.bottom);
  // "mid-range" = within the middle third of the swing range
  const pct = premiumDiscount.pctIntoRange;
  const midRange = pct > 33 && pct < 67;
  const status = inOB || !midRange ? 'pass' : 'fail';
  return { status, note: inOB ? 'price sitting inside an order block' : midRange ? 'price is mid-range, not at a level' : `${pct.toFixed(0)}% into range — near an extreme` };
}

function volatilityCheck({ ivPercentile, expectingSpike = false }, threshold = 80) {
  if (ivPercentile == null) return { status: 'unknown', note: 'IV percentile not available (needs option chain)' };
  if (ivPercentile >= threshold && !expectingSpike) return { status: 'fail', note: `IV percentile ${ivPercentile} is extreme high` };
  return { status: 'pass', note: `IV percentile ${ivPercentile}${expectingSpike ? ' (spike expected, override)' : ''}` };
}

function thetaCheck({ daysToExpiry, minDaysRequired = 1 }) {
  if (daysToExpiry == null) return { status: 'unknown', note: 'expiry date not available' };
  return { status: daysToExpiry >= minDaysRequired ? 'pass' : 'fail', note: `${daysToExpiry}d to expiry, need >= ${minDaysRequired}d` };
}

function liquidityCheck({ bidAskSpreadPct, volume, openInterest }, maxSpreadPct = 1.5, minVolume = 50000, minOI = 100000) {
  if (bidAskSpreadPct == null && volume == null && openInterest == null) {
    return { status: 'unknown', note: 'option chain quote not available' };
  }
  const spreadOk = bidAskSpreadPct == null || bidAskSpreadPct <= maxSpreadPct;
  const volOk = volume == null || volume >= minVolume;
  const oiOk = openInterest == null || openInterest >= minOI;
  const status = spreadOk && volOk && oiOk ? 'pass' : 'fail';
  return { status, note: `spread=${bidAskSpreadPct ?? '?'}%, vol=${volume ?? '?'}, OI=${openInterest ?? '?'}` };
}

function momentumCheck({ primaryDirection, rsiValue, price, vwapValue, volumeExpanding }) {
  if (rsiValue == null && vwapValue == null) return { status: 'unknown', note: 'RSI/VWAP not computed' };
  const dirWord = primaryDirection === 'up' ? 'bullish' : 'bearish';
  const rsiOk = rsiValue == null || (dirWord === 'bullish' ? rsiValue > 50 : rsiValue < 50);
  const vwapOk = vwapValue == null || price == null || (dirWord === 'bullish' ? price >= vwapValue : price <= vwapValue);
  const volOk = volumeExpanding !== false; // undefined/true both pass, explicit false fails
  const status = rsiOk && vwapOk && volOk ? 'pass' : 'fail';
  return { status, note: `RSI=${rsiValue?.toFixed?.(1) ?? '?'}, price vs VWAP=${vwapValue ? (price >= vwapValue ? 'above' : 'below') : '?'}, vol ${volumeExpanding ? 'expanding' : 'flat/unknown'}` };
}

function riskCheck({ stop, target, size }) {
  const allSet = stop != null && target != null && size != null;
  return { status: allSet ? 'pass' : 'fail', note: allSet ? `stop ${stop}, target ${target}, size ${size}` : 'stop/target/size not all defined — do not take this trade yet' };
}

/**
 * Run the full checklist. All inputs are optional except `direction`/`htf`/
 * `levels` basics — pass whatever you have; missing data resolves to
 * 'unknown' rather than silently passing.
 */
function runTradeChecklist(input) {
  const items = {
    direction: directionCheck(input.direction || {}),
    htfAlignment: htfAlignmentCheck(input.htf || {}),
    levels: levelsCheck(input.levels || {}),
    volatility: volatilityCheck(input.volatility || {}),
    theta: thetaCheck(input.theta || {}),
    liquidity: liquidityCheck(input.liquidity || {}),
    momentum: momentumCheck(input.momentum || {}),
    risk: riskCheck(input.risk || {}),
  };

  const evaluated = Object.values(items).filter(i => i.status !== 'unknown');
  const passed = evaluated.filter(i => i.status === 'pass').length;
  const failed = evaluated.filter(i => i.status === 'fail').length;
  const unknown = 8 - evaluated.length;

  return {
    items,
    passed,
    failed,
    unknown,
    // conservative: any failed check (not just a low score) should block a "take this trade" framing
    clearToTrade: failed === 0 && unknown <= 2,
  };
}

module.exports = { runTradeChecklist, directionCheck, htfAlignmentCheck, levelsCheck, volatilityCheck, thetaCheck, liquidityCheck, momentumCheck, riskCheck };
