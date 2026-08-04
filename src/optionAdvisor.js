/**
 * src/optionAdvisor.js — option strike selection and P&L estimation.
 *
 * When a signal fires LONG → recommends a CE (call) option.
 * When SHORT → recommends a PE (put) option.
 *
 * Selects from ATM, 1-OTM, 2-OTM using:
 *   - Delta 0.40–0.65 as the ideal target range
 *   - Payoff efficiency: expected P&L at T1 / premium paid
 *   - Bid-ask spread as a liquidity filter
 *
 * P&L estimates use delta-gamma approximation:
 *   pnl ≈ delta × ΔS + 0.5 × gamma × ΔS²
 * This is accurate for small moves (≤2% of underlying) but will deviate
 * for larger moves or when IV changes materially during the trade.
 *
 * All estimates are per unit of the underlying (not per lot).
 * Multiply by lot size for actual rupee exposure.
 */

// Common NSE/BSE F&O lot sizes (as of mid-2026).
// Add new symbols in Supabase watchlist with correct lot_size column.
const DEFAULT_LOT_SIZES = {
  NIFTY:       75,
  BANKNIFTY:   15,
  FINNIFTY:    25,
  MIDCPNIFTY:  75,
  RELIANCE:   250,
  HDFCBANK:   550,
  TCS:        175,
  INFY:       300,
  ICICIBANK:  700,
  KALYANKJIL: 3700,
};

// ── Helpers ───────────────────────────────────────────────────────────────────

function getVal(obj) {
  const keys = Array.prototype.slice.call(arguments, 1);
  for (let i = 0; i < keys.length; i++) {
    if (obj && obj[keys[i]] != null) return obj[keys[i]];
  }
  return null;
}

function round2(n) { return Math.round(n * 100) / 100; }
function round0(n) { return Math.round(n); }

// ── Strike extraction ────────────────────────────────────────────────────────

function getStrikeCandidates(oc, currentPrice, optionType) {
  if (!oc || typeof oc !== 'object') return [];

  const arr = Object.entries(oc)
    .map(function(entry) {
      var k = entry[0], v = entry[1];
      return { strike: parseFloat(k), ce: v.ce || v.CE || {}, pe: v.pe || v.PE || {} };
    })
    .filter(function(s) { return !isNaN(s.strike) && s.strike > 0; })
    .sort(function(a, b) { return a.strike - b.strike; });

  if (!arr.length) return [];

  // Find ATM index
  var atmIdx = 0, minDiff = Infinity;
  arr.forEach(function(s, i) {
    var diff = Math.abs(s.strike - currentPrice);
    if (diff < minDiff) { minDiff = diff; atmIdx = i; }
  });

  // CE: ATM + next 2 higher strikes (higher strike = more OTM for calls)
  // PE: ATM + next 2 lower strikes  (lower  strike = more OTM for puts)
  if (optionType === 'CE') {
    return [arr[atmIdx], arr[atmIdx + 1], arr[atmIdx + 2]].filter(Boolean);
  } else {
    return [arr[atmIdx], arr[atmIdx - 1], arr[atmIdx - 2]].filter(Boolean);
  }
}

// ── P&L estimation ────────────────────────────────────────────────────────────

function estimatePnL(absDelta, gamma, premiumPaid, favorableMove) {
  // favorableMove > 0 = good for position, < 0 = bad
  // gamma is always positive; it helps both ways (accelerates gains AND limits losses)
  var raw = absDelta * favorableMove + 0.5 * gamma * favorableMove * favorableMove;
  return Math.max(-premiumPaid, raw); // can never lose more than premium paid
}

// ── Per-leg scoring ───────────────────────────────────────────────────────────

function scoreLeg(leg, optionType, currentPrice, t1, t2, sl) {
  if (!leg || typeof leg !== 'object') return null;

  var premium = getVal(leg, 'last_price', 'ltp', 'lastPrice', 'lastTradedPrice', 'LTP');
  var bid     = getVal(leg, 'top_bid_price', 'bidPrice', 'bid', 'BID');
  var ask     = getVal(leg, 'top_ask_price', 'askPrice', 'ask', 'ASK');
  var oi      = getVal(leg, 'oi', 'open_interest', 'openInterest', 'OI');
  var iv      = getVal(leg, 'implied_volatility', 'iv', 'impliedVolatility', 'IV');
  var greeks  = leg.greeks || leg.Greeks || {};

  var delta   = getVal(greeks, 'delta', 'Delta');
  var theta   = getVal(greeks, 'theta', 'Theta');
  var gamma   = getVal(greeks, 'gamma', 'Gamma') || 0;
  var vega    = getVal(greeks, 'vega', 'Vega');

  // Default delta if missing
  if (delta == null) delta = optionType === 'CE' ? 0.5 : -0.5;

  var absDelta = Math.abs(delta);
  var entryPremium = ask || premium || 0;
  if (!entryPremium || entryPremium <= 0) return null;

  // Favorable move direction:
  // CE (long): underlying going UP to T1 is favorable
  // PE (short): underlying going DOWN to T1 is favorable
  var direction = optionType === 'CE' ? 1 : -1;
  var moveToT1 = direction * (t1 - currentPrice);
  var moveToT2 = direction * (t2 - currentPrice);
  var moveToSL = direction * (sl - currentPrice); // negative = unfavorable

  var pnlAtT1 = estimatePnL(absDelta, gamma, entryPremium, moveToT1);
  var pnlAtT2 = estimatePnL(absDelta, gamma, entryPremium, moveToT2);
  var pnlAtSL = estimatePnL(absDelta, gamma, entryPremium, moveToSL);

  var spreadPct = (bid && ask && entryPremium) ? ((ask - bid) / entryPremium * 100) : null;
  var payoffRatio = pnlAtT1 / entryPremium;

  return {
    premium:    round2(entryPremium),
    bid:        round2(bid),
    ask:        round2(ask),
    oi,
    iv:         iv != null ? round2(iv) : null,
    delta:      round2(delta),
    absDelta:   round2(absDelta),
    theta:      theta != null ? round2(theta) : null,
    gamma:      gamma !== 0 ? round2(gamma) : null,
    vega:       vega != null ? round2(vega) : null,
    pnlAtT1:   round2(pnlAtT1),
    pnlAtT2:   round2(pnlAtT2),
    pnlAtSL:   round2(pnlAtSL),
    pnlAtT1Pct: round2(pnlAtT1 / entryPremium * 100),
    pnlAtT2Pct: round2(pnlAtT2 / entryPremium * 100),
    pnlAtSLPct: round2(pnlAtSL / entryPremium * 100),
    payoffRatio: round2(payoffRatio),
    spreadPct:  spreadPct != null ? round2(spreadPct) : null,
  };
}

// ── Ranking ───────────────────────────────────────────────────────────────────

function rankScore(metrics) {
  if (!metrics) return -1;
  var score = 0;
  var d = metrics.absDelta, pr = metrics.payoffRatio, sp = metrics.spreadPct;

  // Delta: ideal range 0.40–0.65
  if (d >= 0.40 && d <= 0.65) score += 4;
  else if (d >= 0.30 && d < 0.40) score += 2;
  else if (d > 0.65 && d <= 0.80) score += 2;
  else if (d < 0.30) score += 0; // too far OTM
  else score += 1;

  // Payoff ratio
  if (pr >= 2.0) score += 3;
  else if (pr >= 1.0) score += 2;
  else if (pr >= 0.5) score += 1;

  // Spread (liquidity)
  if (sp != null) {
    if (sp < 1) score += 2;
    else if (sp < 2) score += 1;
  } else {
    score += 1; // unknown spread — don't penalise
  }

  return score;
}

// ── Main export ───────────────────────────────────────────────────────────────

/**
 * @param {object} p
 * @param {object} p.signal     — runSignalEngine output (must have fired: true)
 * @param {object} p.rawChain   — Dhan oc dictionary (all strikes)
 * @param {number} p.currentPrice
 * @param {string} p.expiry     — 'YYYY-MM-DD'
 * @param {number} p.daysToExpiry
 * @param {string} p.symbol     — e.g. 'NIFTY'
 * @param {number} [p.lotSize]  — override default lot size
 */
function getOptionAdvice(p) {
  var signal = p.signal, rawChain = p.rawChain, currentPrice = p.currentPrice;
  var expiry = p.expiry, daysToExpiry = p.daysToExpiry, symbol = p.symbol;

  if (!signal || !signal.fired || !rawChain || !currentPrice) return null;
  if (!signal.t1 || !signal.sl) return null;

  var optionType = signal.direction === 'long' ? 'CE' : 'PE';
  var lotSize    = p.lotSize || DEFAULT_LOT_SIZES[(symbol || '').toUpperCase()] || 1;
  var t1 = signal.t1, t2 = signal.t2 || signal.t1, sl = signal.sl;

  // Get 3 strike candidates
  var strikes = getStrikeCandidates(rawChain, currentPrice, optionType);
  if (!strikes.length) return null;

  // Score each
  var candidates = strikes.map(function(c) {
    var leg = optionType === 'CE' ? c.ce : c.pe;
    var metrics = scoreLeg(leg, optionType, currentPrice, t1, t2, sl);
    if (!metrics) return null;
    return {
      strike:     c.strike,
      optionType,
      breakEven:  optionType === 'CE'
        ? round2(c.strike + metrics.premium)
        : round2(c.strike - metrics.premium),
      metrics,
      rank: rankScore(metrics),
    };
  }).filter(Boolean);

  if (!candidates.length) return null;

  candidates.sort(function(a, b) { return b.rank - a.rank; });

  var recommendation = candidates[0];
  var alternatives   = candidates.slice(1);

  // IV assessment
  var iv = recommendation.metrics.iv;
  var isIndex = (symbol || '').toUpperCase().includes('NIFTY') ||
                (symbol || '').toUpperCase().includes('SENSEX');
  var ivThreshold = isIndex ? 22 : 38;
  var ivStatus = iv == null ? 'unknown'
    : iv > ivThreshold ? 'ELEVATED — buying expensive premium (' + iv + '%)'
    : iv > ivThreshold * 0.75 ? 'moderate (' + iv + '%)'
    : 'normal (' + iv + '%)';

  // Theta warning
  var theta = recommendation.metrics.theta;
  var premiumPaid = recommendation.metrics.premium;
  var thetaWarning = theta != null && premiumPaid > 0
    ? (Math.abs(theta) / premiumPaid * 100 > 3 ? 'HIGH — loses ' + Math.abs(theta) + '/day (' + round2(Math.abs(theta)/premiumPaid*100) + '% of premium)' : null)
    : null;

  return {
    optionType,
    expiry,
    daysToExpiry,
    lotSize,
    recommendation,
    alternatives,
    ivStatus,
    thetaWarning,
    disclaimer: 'P&L estimates use delta-gamma approximation. Actual results depend on IV changes and time to expiry.',
  };
}

module.exports = { getOptionAdvice, DEFAULT_LOT_SIZES };
