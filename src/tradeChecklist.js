/**
 * src/tradeChecklist.js — 8-point trade validity gate.
 *
 * Each check returns { status: 'pass'|'fail'|'warn'|'unknown', note: string }.
 * 'unknown' = data source not wired yet — never treated as a pass.
 *
 * FIX LOG:
 *   v3 - checkVolatility: was using ivPercentile > 85 threshold which was
 *        designed for percentile rank (0-100), not raw IV% (Nifty typically
 *        12-20%). Fixed to use raw IV% thresholds appropriate for Indian
 *        markets, with separate bands for INDEX vs EQUITY instruments.
 *   v3 - checkLiquidity: now handles partial data (bid-ask without OI, etc.)
 *   v3 - checkDirection: primarySignal takes precedence over raw SMC trend
 */

const { rsi, vwap, volumeTrend } = require('./indicators');

// ── Gate functions ──────────────────────────────────────────────────────────

function directionCheck({ smcTrend, coi5mDirection, primarySignal }) {
  // Primary signal (backtested EQH/EQL sweep-reversal) takes precedence
  if (primarySignal?.fired) {
    return { status: 'pass', note: primarySignal.reason };
  }
  if (primarySignal?.sweep && !primarySignal.fired) {
    return { status: 'fail', note: primarySignal.reason };
  }
  if (!smcTrend) return { status: 'unknown', note: 'No SMC trend established yet and no sweep detected.' };

  // OI direction from option chain PCR (proxy for futures COI)
  // coi5mDirection: long_buildup | short_buildup | short_covering | long_unwinding
  if (!coi5mDirection) {
    return { status: 'unknown', note: `SMC reads ${smcTrend} — OI direction pending (option chain needed).` };
  }

  const ALIGNED = {
    'up':   ['long_buildup'],                        // strong bullish confirmation
    'down': ['short_buildup'],                       // strong bearish confirmation
  };
  const WEAK = {
    'up':   ['short_covering'],                      // price up but PCR rising = caution
    'down': ['long_unwinding'],                      // price down but PCR falling = weak
  };
  const aligned = ALIGNED[smcTrend] || [];
  const weak    = WEAK[smcTrend]    || [];

  if (aligned.includes(coi5mDirection)) {
    return { status: 'pass', note: `SMC ${smcTrend} + OI ${coi5mDirection} agree — strong directional signal.` };
  }
  if (weak.includes(coi5mDirection)) {
    return { status: 'warn', note: `SMC ${smcTrend} + OI ${coi5mDirection} — same direction but weak conviction. Size down.` };
  }
  return { status: 'fail', note: `SMC ${smcTrend} but OI shows ${coi5mDirection} — direction contested by option chain data.` };
}

function htfAlignmentCheck({ primaryDirection, htfTrends }) {
  const opposing = (htfTrends || []).filter(t =>
    t.trend && ((primaryDirection === 'up' && t.trend === 'down') || (primaryDirection === 'down' && t.trend === 'up'))
  );
  if (opposing.length) return { status: 'fail', note: `Against you on ${opposing.map(t => t.timeframe).join(', ')}.` };
  const anyTrend = (htfTrends || []).some(t => t.trend);
  if (!anyTrend) return { status: 'warn', note: 'No HTF trend read yet — structure unclear.' };
  return { status: 'pass', note: 'No higher timeframe is structurally against the trade.' };
}

function levelsCheck({ currentPrice, orderBlocks, premiumDiscount }) {
  const zones = [orderBlocks?.bullish, orderBlocks?.bearish].filter(Boolean);
  const inZone = zones.find(z =>
    currentPrice != null && z.top != null && z.bottom != null &&
    currentPrice <= z.top * 1.001 && currentPrice >= z.bottom * 0.999
  );
  if (inZone) return { status: 'pass', note: `Inside ${inZone.type} OB (${inZone.bottom}–${inZone.top}).` };
  if (premiumDiscount?.pctIntoRange > 40 && premiumDiscount?.pctIntoRange < 60) {
    return { status: 'fail', note: `At ${premiumDiscount.pctIntoRange.toFixed(0)}% of range — dead-centre equilibrium, not a value zone.` };
  }
  return { status: 'warn', note: 'Not inside a mapped OB — check proximity to nearest zone manually.' };
}

/**
 * Volatility gate — now uses RAW IV% (not percentile rank).
 *
 * Nifty INDEX: normal 12-18%, elevated 18-25%, extreme >25%
 * EQUITY stocks: normal 20-30%, elevated 30-40%, extreme >40%
 *
 * These bands are based on Indian VIX and historical Nifty option IV ranges.
 * If IV is extreme, premium is expensive and both winning AND losing trades
 * hurt more (wide bid-ask, fast decay, gap risk on reversals).
 */
function volatilityCheck({ ivAtm, instrument }) {
  if (ivAtm == null) return { status: 'unknown', note: 'IV not available — option chain call pending.' };

  const iv = Math.round(ivAtm * 10) / 10;
  const isIndex = (instrument || '').toUpperCase() === 'INDEX';

  // Thresholds per instrument type
  const extremeThreshold = isIndex ? 25 : 42;
  const elevatedThreshold = isIndex ? 18 : 30;

  if (iv > extremeThreshold) {
    return { status: 'fail', note: `IV ${iv}% is extreme — options very expensive, expected moves wide. Size down or wait.` };
  }
  if (iv > elevatedThreshold) {
    return { status: 'warn', note: `IV ${iv}% is elevated — premium decays faster, ensure target is worth the risk.` };
  }
  return { status: 'pass', note: `IV ${iv}% is within normal range for ${isIndex ? 'index' : 'equity'}.` };
}

function thetaCheck({ daysToExpiry, minDaysRequired = 1 }) {
  if (daysToExpiry == null) return { status: 'unknown', note: 'Expiry not available — option chain call pending.' };
  if (daysToExpiry < 0)  return { status: 'fail', note: 'Expiry already passed.' };
  if (daysToExpiry === 0) return { status: 'warn', note: 'Expiry today — theta dominates all session. Only same-day scalps apply.' };
  if (daysToExpiry < minDaysRequired) return { status: 'warn', note: `Only ${daysToExpiry}d to expiry — theta bleed dominant unless same-day scalp.` };
  return { status: 'pass', note: `${daysToExpiry} day(s) to nearest expiry — enough runway.` };
}

function liquidityCheck({ bidAskSpreadPct, openInterest, minOI = 500000 }) {
  // Both null → fully unknown
  if (bidAskSpreadPct == null && openInterest == null) {
    return { status: 'unknown', note: 'Bid-ask and OI not available — option chain call pending.' };
  }

  const spreadBad = bidAskSpreadPct != null && bidAskSpreadPct > 2.0;
  const oiThin    = openInterest    != null && openInterest < minOI;

  if (spreadBad) return { status: 'fail',  note: `Spread ${bidAskSpreadPct.toFixed(2)}% — very wide, expect high slippage.` };
  if (oiThin)    return { status: 'warn',  note: `OI ${openInterest?.toLocaleString('en-IN')} — thin. Check depth before sizing.` };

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
  if (stop == null || target == null) {
    return { status: 'warn', note: 'No stop/target derived from structure — do not size a trade off this alert.' };
  }
  if (size == null) {
    return { status: 'warn', note: `Stop ${stop} / target ${target} available. Position size not set — update risk_size_pct in Supabase.` };
  }
  return { status: 'pass', note: `Stop ${stop}, target ${target}, size ${size}% — all three defined.` };
}

// ── Main entry ───────────────────────────────────────────────────────────────

function runTradeChecklist({
  direction, htf, levels, volatility, theta, liquidity, momentum, risk,
}) {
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

  const values = Object.values(items);
  const passed  = values.filter(c => c.status === 'pass').length;
  const failed  = values.filter(c => c.status === 'fail').length;
  const warned  = values.filter(c => c.status === 'warn').length;
  const unknown = values.filter(c => c.status === 'unknown').length;

  // clearToTrade: no fails AND at least 5 non-unknown gates AND risk must pass
  const clearToTrade = failed === 0 && unknown <= 2 && items.risk.status === 'pass';

  return { items, passed, failed, warned, unknown, clearToTrade };
}

module.exports = { runTradeChecklist };
