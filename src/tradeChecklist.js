/**
 * src/tradeChecklist.js — 8-point trade validity gate.
 *
 * Each check returns { status: 'pass'|'fail'|'warn'|'unknown', note: string }.
 * The direction gate now uses the signal engine's composite score
 * (signal.fired / signal.confidence) as its primary source.
 */

function directionCheck({ smcTrend, coi5mDirection, signal }) {
  // Signal engine result takes highest priority
  if (signal?.fired) {
    return { status: 'pass', note: `Signal engine fired: ${signal.scoreLabel} (${signal.confidence}%) — ${signal.confLabel}. ${signal.retest?.type !== 'none' ? signal.retest?.type + ' retest confirmed.' : ''}` };
  }
  if (signal && !signal.fired && signal.scoreLabel) {
    // Engine ran but didn't fire — show why
    const reason = signal.reason?.slice(0, 120) || `Score ${signal.scoreLabel} (${signal.confidence}%) below threshold`;
    return { status: 'fail', note: reason };
  }
  // Fallback: raw SMC trend + OI direction (when engine hasn't run yet)
  if (!smcTrend) return { status: 'unknown', note: 'No SMC trend established and no signal engine result.' };
  if (!coi5mDirection) return { status: 'unknown', note: `SMC reads ${smcTrend} — OI direction pending.` };
  const ALIGNED = { 'up': ['long_buildup'], 'down': ['short_buildup'] };
  const WEAK    = { 'up': ['short_covering'], 'down': ['long_unwinding'] };
  if (ALIGNED[smcTrend]?.includes(coi5mDirection)) return { status: 'pass', note: `SMC ${smcTrend} + OI ${coi5mDirection} agree.` };
  if (WEAK[smcTrend]?.includes(coi5mDirection)) return { status: 'warn', note: `SMC ${smcTrend} + OI ${coi5mDirection} — same direction, weak conviction.` };
  return { status: 'fail', note: `SMC ${smcTrend} but OI shows ${coi5mDirection} — direction contested.` };
}

function htfAlignmentCheck({ primaryDirection, htfTrends }) {
  const opposing = (htfTrends || []).filter(t =>
    t.trend && ((primaryDirection === 'up' && t.trend === 'down') || (primaryDirection === 'down' && t.trend === 'up'))
  );
  if (opposing.length) return { status: 'fail', note: `Against you on ${opposing.map(t => t.timeframe).join(', ')}.` };
  const anyTrend = (htfTrends || []).some(t => t.trend);
  if (!anyTrend) return { status: 'warn', note: 'No HTF trend read yet.' };
  return { status: 'pass', note: 'No HTF structurally against the trade.' };
}

function levelsCheck({ currentPrice, orderBlocks, premiumDiscount }) {
  const zones = [orderBlocks?.bullish, orderBlocks?.bearish].filter(Boolean);
  const inZone = zones.find(z =>
    currentPrice != null && currentPrice <= z.top * 1.001 && currentPrice >= z.bottom * 0.999
  );
  if (inZone) return { status: 'pass', note: `Inside ${inZone.type} OB (${inZone.bottom}–${inZone.top}).` };
  if (premiumDiscount?.pctIntoRange > 40 && premiumDiscount?.pctIntoRange < 60) {
    return { status: 'fail', note: `At ${premiumDiscount.pctIntoRange.toFixed(0)}% of range — equilibrium, not a value zone.` };
  }
  return { status: 'warn', note: 'Not inside a mapped OB — check proximity manually.' };
}

function volatilityCheck({ ivAtm, instrument }) {
  if (ivAtm == null) return { status: 'unknown', note: 'IV not available — option chain call pending.' };
  const iv = Math.round(ivAtm * 10) / 10;
  const isIndex = (instrument || '').toUpperCase() === 'INDEX';
  const extremeThreshold  = isIndex ? 25 : 42;
  const elevatedThreshold = isIndex ? 18 : 30;
  if (iv > extremeThreshold) return { status: 'fail', note: `IV ${iv}% is extreme — premium very expensive, expect fast decay.` };
  if (iv > elevatedThreshold) return { status: 'warn', note: `IV ${iv}% is elevated — size down and set wider targets.` };
  return { status: 'pass', note: `IV ${iv}% is within normal range.` };
}

function thetaCheck({ daysToExpiry, minDaysRequired = 1 }) {
  if (daysToExpiry == null) return { status: 'unknown', note: 'Expiry not available — option chain call pending.' };
  if (daysToExpiry < 0)   return { status: 'fail', note: 'Expiry already passed.' };
  if (daysToExpiry === 0) return { status: 'warn', note: 'Expiry today — theta dominates. Same-day scalps only.' };
  if (daysToExpiry < minDaysRequired) return { status: 'warn', note: `Only ${daysToExpiry}d to expiry — theta dominant.` };
  return { status: 'pass', note: `${daysToExpiry} day(s) to expiry — enough runway.` };
}

function liquidityCheck({ bidAskSpreadPct, openInterest, minOI = 500000 }) {
  if (bidAskSpreadPct == null && openInterest == null) {
    return { status: 'unknown', note: 'Bid-ask and OI not available — option chain call pending.' };
  }
  if (bidAskSpreadPct != null && bidAskSpreadPct > 2.0) return { status: 'fail', note: `Spread ${bidAskSpreadPct.toFixed(2)}% — wide, expect high slippage.` };
  if (openInterest != null && openInterest < minOI) return { status: 'warn', note: `OI ${openInterest?.toLocaleString('en-IN')} — thin, check depth before sizing.` };
  const parts = [];
  if (bidAskSpreadPct != null) parts.push(`spread ${bidAskSpreadPct.toFixed(2)}%`);
  if (openInterest    != null) parts.push(`OI ${openInterest.toLocaleString('en-IN')}`);
  return { status: 'pass', note: (parts.join(', ') || 'data available') + ' — tradeable.' };
}

function momentumCheck({ primaryDirection, rsiValue, price, vwapValue, volumeExpanding }) {
  if (rsiValue == null || vwapValue == null) return { status: 'warn', note: 'Not enough intraday candles yet for RSI/VWAP.' };
  const bullish = primaryDirection === 'up';
  const priceVsVwap  = bullish ? price > vwapValue : price < vwapValue;
  const rsiOK        = bullish ? (rsiValue > 45 && rsiValue < 75) : (rsiValue < 55 && rsiValue > 25);
  const passes = [priceVsVwap, rsiOK, !!volumeExpanding].filter(Boolean).length;
  const detail = `RSI ${rsiValue.toFixed(0)}, price ${priceVsVwap ? 'on' : 'off'}-side of VWAP, volume ${volumeExpanding ? 'expanding' : 'flat'}.`;
  if (passes === 3) return { status: 'pass', note: detail };
  if (passes === 0) return { status: 'fail', note: detail };
  return { status: 'warn', note: detail };
}

function riskCheck({ stop, target, size }) {
  if (stop == null || target == null) return { status: 'warn', note: 'No stop/target derived — do not size a trade off this alert alone.' };
  if (size == null) return { status: 'warn', note: `Stop ${stop} / target ${target} available. Set risk_size_pct in Supabase to unlock this gate.` };
  return { status: 'pass', note: `Stop ${stop}, target ${target}, size ${size}% — all three defined.` };
}

// ── Main ──────────────────────────────────────────────────────────────────────

function runTradeChecklist({ direction, htf, levels, volatility, theta, liquidity, momentum, risk }) {
  const items = {
    direction:    directionCheck(direction || {}),
    htfAlignment: htfAlignmentCheck(htf || {}),
    levels:       levelsCheck(levels || {}),
    volatility:   volatilityCheck(volatility || {}),
    theta:        thetaCheck(theta || {}),
    liquidity:    liquidityCheck(liquidity || {}),
    momentum:     momentumCheck(momentum || {}),
    risk:         riskCheck(risk || {}),
  };
  const values  = Object.values(items);
  const passed  = values.filter(c => c.status === 'pass').length;
  const failed  = values.filter(c => c.status === 'fail').length;
  const warned  = values.filter(c => c.status === 'warn').length;
  const unknown = values.filter(c => c.status === 'unknown').length;
  const clearToTrade = failed === 0 && unknown <= 2 && items.risk.status === 'pass';
  return { items, passed, failed, warned, unknown, clearToTrade };
}

module.exports = { runTradeChecklist };
