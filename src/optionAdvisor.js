/**
 * src/optionAdvisor.js — option strike selection and realistic P&L estimation.
 *
 * FIX (previous bug): P&L only used delta+gamma with NO time decay, which
 * overstated gains — an option doesn't reach its full delta-implied value
 * instantly; it takes days, and theta eats premium every one of those days.
 * Now estimates days-to-target from ATR (how fast the underlying typically
 * moves) and subtracts theta × those days from the raw delta-gamma estimate.
 *
 * Targets (T1/T2/SL) now come from ATR-based distances when no signal has
 * fired — matching the same ATR logic the signal engine itself uses — so
 * option targets and chart/AI-narrative targets are structurally consistent
 * instead of arbitrary fixed percentages.
 */

const DEFAULT_LOT_SIZES = {
  // NIFTY/BANKNIFTY updated per Jan 2026 SEBI lot-size revision (was 75/15 before)
  NIFTY: 65, BANKNIFTY: 30, FINNIFTY: 25, MIDCPNIFTY: 75, SENSEX: 20, BANKEX: 30,
  RELIANCE: 250, HDFCBANK: 550, TCS: 175, INFY: 300, ICICIBANK: 700, KALYANKJIL: 3700,
};

function getVal(obj, ...keys) { for (const k of keys) if (obj?.[k] != null) return obj[k]; return null; }
function round2(n) { return Math.round(n * 100) / 100; }

// ── Strike extraction ────────────────────────────────────────────────────────

function getStrikeCandidates(oc, currentPrice, optionType) {
  if (!oc || typeof oc !== 'object') return [];
  const arr = Object.entries(oc)
    .map(([k, v]) => ({ strike: parseFloat(k), ce: v.ce || v.CE || {}, pe: v.pe || v.PE || {} }))
    .filter(s => !isNaN(s.strike) && s.strike > 0)
    .sort((a, b) => a.strike - b.strike);
  if (!arr.length) return [];

  let atmIdx = 0, minDiff = Infinity;
  arr.forEach((s, i) => { const d = Math.abs(s.strike - currentPrice); if (d < minDiff) { minDiff = d; atmIdx = i; } });

  return optionType === 'CE'
    ? [arr[atmIdx], arr[atmIdx + 1], arr[atmIdx + 2]].filter(Boolean)
    : [arr[atmIdx], arr[atmIdx - 1], arr[atmIdx - 2]].filter(Boolean);
}

// ── Days-to-target estimation ────────────────────────────────────────────────
// How many trading days will the underlying likely take to travel the
// distance to a target, given its typical daily range (ATR)?
// Capped between 1 day (fast/SL-hit case) and daysToExpiry (can't exceed expiry).

// Returns { days, natural, beyondExpiry } — `days` is capped to daysToExpiry
// for the decay calc, `natural` is the uncapped realistic estimate, and
// `beyondExpiry` flags when the target would need more time than the option has left.
function estimateDaysToTarget(distancePoints, dailyATR, daysToExpiry) {
  if (!dailyATR || dailyATR <= 0) return { days: 1, natural: 1, beyondExpiry: false };
  const natural = Math.max(1, Math.round(Math.abs(distancePoints) / dailyATR));
  const dte = daysToExpiry || natural;
  const beyondExpiry = natural > dte;
  return { days: Math.min(natural, dte), natural, beyondExpiry };
}

// ── Realistic P&L with theta decay ────────────────────────────────────────────
// value_change ≈ delta×ΔS + 0.5×gamma×ΔS²  (option's intrinsic/gamma response)
//              + theta × daysHeld           (time decay cost — theta is negative)
// If the move requires more days than are left before expiry, the FULL move
// is not realistically reachable — cap the move itself to what the underlying's
// own typical pace (ATR) could cover in the days actually remaining, rather
// than crediting the full nominal target while under-charging for decay.
function estimatePnL(absDelta, gamma, theta, premiumPaid, favorableMove, dayInfo, dailyATR) {
  let effectiveMove = favorableMove;
  if (dayInfo.beyondExpiry && dailyATR) {
    const reachable = dailyATR * dayInfo.days;
    effectiveMove = Math.sign(favorableMove) * Math.min(Math.abs(favorableMove), reachable);
  }
  const deltaGammaMove = absDelta * effectiveMove + 0.5 * (gamma || 0) * effectiveMove * effectiveMove;
  const decayCost      = (theta || 0) * dayInfo.days;
  const raw = deltaGammaMove + decayCost;
  return Math.max(-premiumPaid, raw);
}

// ── Per-leg scoring ───────────────────────────────────────────────────────────

function scoreLeg(leg, optionType, currentPrice, t1, t2, sl, dailyATR, daysToExpiry) {
  if (!leg || typeof leg !== 'object') return null;

  const premium = getVal(leg, 'last_price', 'ltp', 'lastPrice', 'lastTradedPrice', 'LTP');
  const bid     = getVal(leg, 'top_bid_price', 'bidPrice', 'bid', 'BID');
  const ask     = getVal(leg, 'top_ask_price', 'askPrice', 'ask', 'ASK');
  const oi      = getVal(leg, 'oi', 'open_interest', 'openInterest', 'OI');
  const iv      = getVal(leg, 'implied_volatility', 'iv', 'impliedVolatility', 'IV');
  const greeks  = leg.greeks || leg.Greeks || {};
  let delta     = getVal(greeks, 'delta', 'Delta');
  let theta     = getVal(greeks, 'theta', 'Theta');
  let gamma     = getVal(greeks, 'gamma', 'Gamma') || 0;

  if (delta == null) delta = optionType === 'CE' ? 0.5 : -0.5;
  if (theta == null) theta = 0;  // if Dhan doesn't supply theta, decay adjustment is skipped (not fabricated)

  const absDelta = Math.abs(delta);
  const entryPremium = ask || premium || 0;
  if (!entryPremium || entryPremium <= 0) return null;

  const direction = optionType === 'CE' ? 1 : -1;
  const moveToT1 = direction * (t1 - currentPrice);
  const moveToT2 = direction * (t2 - currentPrice);
  const moveToSL = direction * (sl - currentPrice);

  const t1Days = estimateDaysToTarget(t1 - currentPrice, dailyATR, daysToExpiry);
  const t2Days = estimateDaysToTarget(t2 - currentPrice, dailyATR, daysToExpiry);
  const slDays = { days: 1, natural: 1, beyondExpiry: false };  // stops typically hit fast

  const pnlAtT1 = estimatePnL(absDelta, gamma, theta, entryPremium, moveToT1, t1Days, dailyATR);
  const pnlAtT2 = estimatePnL(absDelta, gamma, theta, entryPremium, moveToT2, t2Days, dailyATR);
  const pnlAtSL = estimatePnL(absDelta, gamma, theta, entryPremium, moveToSL, slDays, dailyATR);

  const spreadPct = (bid && ask && entryPremium) ? ((ask - bid) / entryPremium * 100) : null;
  const payoffRatio = pnlAtT1 / entryPremium;

  return {
    premium: round2(entryPremium), bid: round2(bid), ask: round2(ask), oi,
    iv: iv != null ? round2(iv) : null,
    delta: round2(delta), absDelta: round2(absDelta),
    theta: theta ? round2(theta) : null,
    gamma: gamma ? round2(gamma) : null,
    pnlAtT1: round2(pnlAtT1), pnlAtT2: round2(pnlAtT2), pnlAtSL: round2(pnlAtSL),
    pnlAtT1Pct: round2(pnlAtT1 / entryPremium * 100),
    pnlAtT2Pct: round2(pnlAtT2 / entryPremium * 100),
    pnlAtSLPct: round2(pnlAtSL / entryPremium * 100),
    daysToT1: t1Days.days, daysToT2: t2Days.days,
    t1NaturalDays: t1Days.natural, t2NaturalDays: t2Days.natural,
    t1BeyondExpiry: t1Days.beyondExpiry, t2BeyondExpiry: t2Days.beyondExpiry,
    payoffRatio: round2(payoffRatio),
    spreadPct: spreadPct != null ? round2(spreadPct) : null,
  };
}

function rankScore(metrics) {
  if (!metrics) return -1;
  let score = 0;
  const d = metrics.absDelta, pr = metrics.payoffRatio, sp = metrics.spreadPct;
  if (d >= 0.40 && d <= 0.65) score += 4;
  else if (d >= 0.30 && d < 0.40) score += 2;
  else if (d > 0.65 && d <= 0.80) score += 2;
  if (pr >= 1.5) score += 3; else if (pr >= 0.7) score += 2; else if (pr >= 0.3) score += 1;
  if (sp != null) { if (sp < 1) score += 2; else if (sp < 2) score += 1; } else score += 1;
  return score;
}

// ── Main export ───────────────────────────────────────────────────────────────

/**
 * @param p.signal        — { fired, direction, t1, t2, sl, rr }
 * @param p.rawChain       — Dhan oc dictionary
 * @param p.currentPrice
 * @param p.expiry / p.daysToExpiry
 * @param p.symbol / p.lotSize
 * @param p.dailyATR       — from daily candles, used for days-to-target + fallback distances
 */
function getOptionAdvice(p) {
  const { signal, rawChain, currentPrice, expiry, daysToExpiry, symbol, dailyATR } = p;
  if (!signal || !signal.fired || !rawChain || !currentPrice) return null;
  if (!signal.t1 || !signal.sl) return null;

  const optionType = signal.direction === 'long' ? 'CE' : 'PE';
  const lotSize = p.lotSize || DEFAULT_LOT_SIZES[(symbol || '').toUpperCase()] || 1;
  const t1 = signal.t1, t2 = signal.t2 || signal.t1, sl = signal.sl;

  const strikes = getStrikeCandidates(rawChain, currentPrice, optionType);
  if (!strikes.length) return null;

  const candidates = strikes.map(c => {
    const leg = optionType === 'CE' ? c.ce : c.pe;
    const metrics = scoreLeg(leg, optionType, currentPrice, t1, t2, sl, dailyATR, daysToExpiry);
    if (!metrics) return null;
    return {
      strike: c.strike, optionType,
      breakEven: optionType === 'CE' ? Math.round((c.strike + metrics.premium) * 100) / 100 : Math.round((c.strike - metrics.premium) * 100) / 100,
      metrics, rank: rankScore(metrics),
    };
  }).filter(Boolean);

  if (!candidates.length) return null;
  candidates.sort((a, b) => b.rank - a.rank);

  const recommendation = candidates[0];
  const alternatives = candidates.slice(1);

  const iv = recommendation.metrics.iv;
  const isIndex = (symbol || '').toUpperCase().includes('NIFTY') || (symbol || '').toUpperCase().includes('SENSEX');
  const ivThreshold = isIndex ? 22 : 38;
  const ivStatus = iv == null ? 'unknown'
    : iv > ivThreshold ? 'ELEVATED — buying expensive premium (' + iv + '%)'
    : iv > ivThreshold * 0.75 ? 'moderate (' + iv + '%)'
    : 'normal (' + iv + '%)';

  const theta = recommendation.metrics.theta, premiumPaid = recommendation.metrics.premium;
  const thetaWarning = theta != null && premiumPaid > 0
    ? (Math.abs(theta) / premiumPaid * 100 > 3 ? 'HIGH — loses ' + Math.abs(theta) + '/day (' + round2(Math.abs(theta) / premiumPaid * 100) + '% of premium)' : null)
    : null;

  return {
    optionType, expiry, daysToExpiry, lotSize, recommendation, alternatives, ivStatus, thetaWarning,
    disclaimer: 'P&L estimates use delta-gamma-theta approximation with ATR-based days-to-target. Actual results depend on realized IV path.',
  };
}

// ── Scalp mode ─────────────────────────────────────────────────────────────
//
// For a 5-10 point scalp in the OPTION PREMIUM itself, delta-gamma-theta
// modeling is unnecessary complexity — over a few minutes, decay is
// negligible and the target IS the exact number, not an approximation of
// where the underlying might go. This is direct, exact arithmetic on the
// real ask price: no modeling, no assumptions, just the real numbers.

const SCALP_T1_POINTS = 5;
const SCALP_T2_POINTS = 10;
const SCALP_SL_POINTS = 5;   // symmetric with T1 — 1:1 R:R at T1, 2:1 at T2

/**
 * @param p.rawChain, p.currentPrice, p.expiry, p.daysToExpiry, p.symbol, p.lotSize
 * @param p.direction — 'long' (CE) | 'short' (PE)
 */
function computeScalpAdvice(p) {
  const { rawChain, currentPrice, expiry, daysToExpiry, symbol, lotSize, direction } = p;
  if (!rawChain || !currentPrice) return null;

  const optionType = direction === 'long' ? 'CE' : 'PE';
  const strikes = getStrikeCandidates(rawChain, currentPrice, optionType);
  if (!strikes.length) return null;

  // ATM is preferred for scalping — highest delta means fastest point-for-point
  // response to the underlying, which is what a tight scalp needs.
  const atmCandidate = strikes[0];
  const leg = optionType === 'CE' ? atmCandidate.ce : atmCandidate.pe;
  if (!leg) return null;

  const ask   = getVal(leg, 'top_ask_price', 'askPrice', 'ask', 'ASK');
  const bid   = getVal(leg, 'top_bid_price', 'bidPrice', 'bid', 'BID');
  const ltp   = getVal(leg, 'last_price', 'ltp', 'lastPrice', 'lastTradedPrice', 'LTP');
  const delta = getVal(leg.greeks || {}, 'delta', 'Delta');
  const entry = ask || ltp;
  if (!entry || entry <= 0) return null;

  const spreadPct = (bid && ask) ? round2(((ask - bid) / entry) * 100) : null;
  const lot = lotSize || 1;

  // Exact arithmetic — no approximation, this IS the target
  const t1 = round2(entry + SCALP_T1_POINTS);
  const t2 = round2(entry + SCALP_T2_POINTS);
  const sl = round2(Math.max(0.05, entry - SCALP_SL_POINTS));

  return {
    optionType,
    strike: atmCandidate.strike,
    expiry, daysToExpiry, lotSize: lot,
    entry: round2(entry), bid: round2(bid), ask: round2(ask),
    delta: delta != null ? round2(delta) : null,
    spreadPct,
    t1, t2, sl,
    gainAtT1Points: SCALP_T1_POINTS, gainAtT1Rs: round2(SCALP_T1_POINTS * lot), gainAtT1Pct: round2((SCALP_T1_POINTS / entry) * 100),
    gainAtT2Points: SCALP_T2_POINTS, gainAtT2Rs: round2(SCALP_T2_POINTS * lot), gainAtT2Pct: round2((SCALP_T2_POINTS / entry) * 100),
    lossAtSLPoints: -SCALP_SL_POINTS, lossAtSLRs: round2(-SCALP_SL_POINTS * lot), lossAtSLPct: round2((-SCALP_SL_POINTS / entry) * 100),
    liquidityWarning: spreadPct != null && spreadPct > 2
      ? 'Wide spread (' + spreadPct.toFixed(1) + '%) — scalping needs tight spreads, slippage risk is high here'
      : null,
  };
}

/**
 * Computes scalp ladders for BOTH directions at once, mirroring computeBothLadders.
 */
function computeScalpBothSides(p) {
  const { signal, trend } = p;
  const bullish = computeScalpAdvice({ ...p, direction: 'long' });
  const bearish = computeScalpAdvice({ ...p, direction: 'short' });
  if (!bullish && !bearish) return null;
  const autoSide = signal?.fired
    ? (signal.direction === 'long' ? 'bullish' : 'bearish')
    : (trend === 'up' ? 'bullish' : 'bearish');
  return { bullish, bearish, autoSide };
}

module.exports = { getOptionAdvice, computeBothLadders, computeScalpBothSides, DEFAULT_LOT_SIZES };

/**
 * computeBothLadders — computes BOTH a bullish (CE) and bearish (PE) ladder
 * simultaneously, each with its own correctly-computed T1/T2/SL. This is
 * what makes a CE/PE toggle in the UI safe: switching sides always shows
 * a fully-recalculated set of numbers, never a relabeled mismatch.
 *
 * When the signal engine has actually fired, the matching side uses the
 * exact fired T1/T2/SL (signalBased: true). The opposite side (and both
 * sides when nothing has fired) falls back to the same ATR-based distances
 * the signal engine itself uses, so every ladder is structurally consistent
 * even when it's not the system's chosen direction.
 *
 * @param p.signal        — { fired, direction, t1, t2, sl } from the signal engine
 * @param p.trend          — 'up' | 'down' — used to pick autoSide when signal hasn't fired
 * @param p.rawChain, p.currentPrice, p.expiry, p.daysToExpiry, p.symbol, p.lotSize, p.dailyATR
 * @param p.orderBlocks, p.liquidity — used for structural fallback targets (same as analyze.js)
 */
function computeBothLadders(p) {
  const { signal, trend, rawChain, currentPrice, expiry, daysToExpiry, symbol, lotSize, dailyATR, orderBlocks, liquidity } = p;
  if (!rawChain || !currentPrice || !dailyATR) return null;

  const atr = dailyATR;

  // Bullish (long/CE) ladder
  const bullSignalFired = signal?.fired && signal.direction === 'long';
  let bullT1 = bullSignalFired ? signal.t1 : (liquidity?.eqhUnswept?.[0]?.price || currentPrice + 2.5 * atr);
  let bullT2 = bullSignalFired ? signal.t2 : (liquidity?.eqhUnswept?.[1]?.price || currentPrice + 5 * atr);
  const bullSL = bullSignalFired ? signal.sl : (orderBlocks?.bullish?.bottom || currentPrice - 1 * atr);

  // Safety check: T2 must always be farther than T1 for a bullish target.
  // liquidity.eqhUnswept isn't guaranteed sorted nearest-first — if the
  // structural "second" level is actually closer than the "first", swap
  // them, or fall back to an ATR-extension past T1 if they're equal/invalid.
  if (!bullSignalFired) {
    if (bullT2 < bullT1) { const tmp = bullT1; bullT1 = bullT2; bullT2 = tmp; }
    if (bullT2 <= bullT1) bullT2 = bullT1 + 2.5 * atr;
  }

  const bullish = getOptionAdvice({
    signal: { fired: true, direction: 'long', t1: bullT1, t2: bullT2, sl: bullSL, rr: bullSignalFired ? signal.rr : null },
    rawChain, currentPrice, expiry, daysToExpiry, symbol, lotSize, dailyATR,
  });
  if (bullish) bullish.signalBased = bullSignalFired;

  // Bearish (short/PE) ladder
  const bearSignalFired = signal?.fired && signal.direction === 'short';
  let bearT1 = bearSignalFired ? signal.t1 : (liquidity?.eqlUnswept?.[0]?.price || currentPrice - 2.5 * atr);
  let bearT2 = bearSignalFired ? signal.t2 : (liquidity?.eqlUnswept?.[1]?.price || currentPrice - 5 * atr);
  const bearSL = bearSignalFired ? signal.sl : (orderBlocks?.bearish?.top || currentPrice + 1 * atr);

  // Same safety check, mirrored — T2 must be farther DOWN than T1 for a bearish target.
  if (!bearSignalFired) {
    if (bearT2 > bearT1) { const tmp = bearT1; bearT1 = bearT2; bearT2 = tmp; }
    if (bearT2 >= bearT1) bearT2 = bearT1 - 2.5 * atr;
  }

  const bearish = getOptionAdvice({
    signal: { fired: true, direction: 'short', t1: bearT1, t2: bearT2, sl: bearSL, rr: bearSignalFired ? signal.rr : null },
    rawChain, currentPrice, expiry, daysToExpiry, symbol, lotSize, dailyATR,
  });
  if (bearish) bearish.signalBased = bearSignalFired;

  if (!bullish && !bearish) return null;

  const autoSide = signal?.fired
    ? (signal.direction === 'long' ? 'bullish' : 'bearish')
    : (trend === 'up' ? 'bullish' : 'bearish');

  return { bullish, bearish, autoSide };
}
