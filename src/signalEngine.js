/**
 * src/signalEngine.js — composite 7-dimension signal scoring engine.
 *
 * Replaces the single EQH/EQL sweep-reversal primary signal with a
 * full multi-indicator scoring system. Only fires on high-probability
 * setups (score ≥ 7/10 AND candle body ≥ 65%).
 *
 * SCORING (max 10 pts):
 *   EMA trend  0–2  (9/21/50 stack alignment with direction)
 *   MACD       0–2  (line/signal + histogram direction)
 *   RSI        0–2  (zone relative to trade direction)
 *   VWAP       0–1  (price on correct side of VWAP)
 *   Volume     0–1  (current volume > 1.3× 20-period avg)
 *   MTF        0–2  (daily + 1h + 15m alignment count)
 *
 * HARD GATE (not scored — must pass or signal cannot fire):
 *   Candle body ratio ≥ 0.65 (65%)
 *
 * RETEST TYPES (checked in priority order):
 *   1. VWAP retest — price dips to VWAP and closes back away
 *   2. EMA9 retest — price dips to EMA9 and bounces with strong candle
 *   3. S/R zone retest — price returns to daily OB / swing level
 *   4. ORB level retest — price returns to 9:15–9:30 opening range level
 *
 * OUTPUT:
 *   direction, score (n/10), confidence%, retest type, entry zone,
 *   T1, T2, SL, R:R ratio, all scoring dimension details
 */

const { ema, atr, macd, rsi, vwap, volumeTrend, candleBodyRatio, orbLevel } = require('./indicators');

const FIRE_THRESHOLD    = 0.70;   // 70% of max score
const MIN_BODY_RATIO    = 0.65;   // strong candle required
const RETEST_PROXIMITY  = 0.002;  // within 0.2% of level = "at the level"
const MIN_RR            = 1.5;    // only fire if R:R ≥ 1.5

// ── Scoring functions ─────────────────────────────────────────────────────────

function scoreEMA(candles, direction) {
  const closes = candles.map(c => c.close);
  const e9  = ema(closes, 9);
  const e21 = ema(closes, 21);
  const e50 = ema(closes, 50);
  const i   = candles.length - 1;
  if (!e9[i] || !e21[i]) return { score: 0, max: 2, note: 'EMA not seeded', values: {} };
  const v = { e9: e9[i], e21: e21[i], e50: e50[i] };

  if (direction === 'long') {
    if (e50[i] && e9[i] > e21[i] && e21[i] > e50[i]) return { score: 2, max: 2, note: 'EMA9>EMA21>EMA50 ✓', values: v };
    if (e9[i] > e21[i]) return { score: 1, max: 2, note: 'EMA9>EMA21 ✓', values: v };
  } else {
    if (e50[i] && e9[i] < e21[i] && e21[i] < e50[i]) return { score: 2, max: 2, note: 'EMA9<EMA21<EMA50 ✓', values: v };
    if (e9[i] < e21[i]) return { score: 1, max: 2, note: 'EMA9<EMA21 ✓', values: v };
  }
  return { score: 0, max: 2, note: 'EMAs against direction', values: v };
}

function scoreMACD(candles, direction) {
  const { macdLine, signalLine, histogram } = macd(candles);
  const i = candles.length - 1;
  const m = macdLine[i], s = signalLine[i], h = histogram[i], hPrev = histogram[i - 1];
  if (m == null || s == null || h == null) return { score: 0, max: 2, note: 'MACD not seeded' };

  const v = { macdLine: m, signalLine: s, histogram: h };
  if (direction === 'long') {
    if (m > s && h > 0 && hPrev != null && h > hPrev) return { score: 2, max: 2, note: 'MACD bullish + histogram expanding ✓', values: v };
    if (m > s && h > 0) return { score: 1, max: 2, note: 'MACD bullish ✓', values: v };
  } else {
    if (m < s && h < 0 && hPrev != null && h < hPrev) return { score: 2, max: 2, note: 'MACD bearish + histogram expanding ✓', values: v };
    if (m < s && h < 0) return { score: 1, max: 2, note: 'MACD bearish ✓', values: v };
  }
  return { score: 0, max: 2, note: 'MACD against direction', values: v };
}

function scoreRSI(candles, direction) {
  const r = rsi(candles, 14);
  if (r == null) return { score: 0, max: 2, note: 'RSI not seeded' };
  const v = { rsi: r };
  if (direction === 'long') {
    if (r >= 50 && r <= 65) return { score: 2, max: 2, note: `RSI ${r.toFixed(0)} — momentum building ✓`, values: v };
    if (r >= 38 && r < 50)  return { score: 1, max: 2, note: `RSI ${r.toFixed(0)} — recovering from oversold ✓`, values: v };
    if (r > 70)              return { score: 0, max: 2, note: `RSI ${r.toFixed(0)} — overbought, risky`, values: v };
  } else {
    if (r >= 35 && r <= 50) return { score: 2, max: 2, note: `RSI ${r.toFixed(0)} — momentum falling ✓`, values: v };
    if (r > 50  && r <= 62) return { score: 1, max: 2, note: `RSI ${r.toFixed(0)} — pulling back from overbought ✓`, values: v };
    if (r < 30)              return { score: 0, max: 2, note: `RSI ${r.toFixed(0)} — oversold, risky for shorts`, values: v };
  }
  return { score: 0, max: 2, note: `RSI ${r.toFixed(0)} — neutral zone`, values: v };
}

function scoreVWAP(candles, direction) {
  const v = vwap(candles);
  const price = candles[candles.length - 1].close;
  if (!v) return { score: 0, max: 1, note: 'VWAP not available' };
  const above = price > v;
  const aligned = (direction === 'long' && above) || (direction === 'short' && !above);
  return {
    score: aligned ? 1 : 0, max: 1,
    note: aligned ? `Price ${above ? 'above' : 'below'} VWAP ✓` : `Price on wrong side of VWAP`,
    values: { vwap: v, price }
  };
}

function scoreVolume(candles) {
  const vol = volumeTrend(candles, 20);
  if (!vol) return { score: 0, max: 1, note: 'Volume not available' };
  return {
    score: vol.ratio >= 1.3 ? 1 : 0, max: 1,
    note: vol.ratio >= 1.3
      ? `Volume ${vol.ratio.toFixed(1)}× avg ✓`
      : `Volume ${vol.ratio.toFixed(1)}× avg — no expansion`,
    values: vol
  };
}

function scoreMTF(htfTrends, direction) {
  const aligned = (htfTrends || []).filter(t =>
    t.trend && ((direction === 'long' && t.trend === 'up') || (direction === 'short' && t.trend === 'down'))
  ).length;
  const total = (htfTrends || []).filter(t => t.trend).length;
  return {
    score: Math.min(2, aligned),
    max: 2,
    note: total ? `${aligned}/${total} HTFs aligned ✓` : 'HTF data not available',
    values: { aligned, total }
  };
}

// ── Retest detection ──────────────────────────────────────────────────────────

function detectVWAPRetest(candles, direction) {
  if (candles.length < 3) return null;
  const v = vwap(candles);
  if (!v) return null;
  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  const touchedVWAP = direction === 'long'
    ? (prev.low <= v * 1.001 && last.close > v)
    : (prev.high >= v * 0.999 && last.close < v);
  if (!touchedVWAP) return null;
  return { type: 'VWAP', level: v, strength: 4 };
}

function detectEMA9Retest(candles, direction) {
  if (candles.length < 12) return null;
  const closes = candles.map(c => c.close);
  const e9 = ema(closes, 9);
  const i  = candles.length - 1;
  const level = e9[i];
  if (!level) return null;
  const last = candles[i];
  const prev = candles[i - 1];
  const retested = direction === 'long'
    ? (prev.low  <= level * 1.002 && last.close > level)
    : (prev.high >= level * 0.998 && last.close < level);
  if (!retested) return null;
  return { type: 'EMA9', level, strength: 3 };
}

function detectSRRetest(candles, structure, direction) {
  if (!structure) return null;
  const last  = candles[candles.length - 1];
  const price = last.close;
  const levels = [];
  if (structure.orderBlocks?.bullish) levels.push({ level: structure.orderBlocks.bullish.top,    type: 'bullish OB' });
  if (structure.orderBlocks?.bearish) levels.push({ level: structure.orderBlocks.bearish.bottom, type: 'bearish OB' });
  (structure.liquidity?.eqhUnswept || []).forEach(l => levels.push({ level: l.price, type: 'EQH' }));
  (structure.liquidity?.eqlUnswept || []).forEach(l => levels.push({ level: l.price, type: 'EQL' }));

  for (const { level, type } of levels) {
    if (!level) continue;
    const pct = Math.abs(price - level) / level;
    if (pct <= RETEST_PROXIMITY) {
      return { type: `S/R (${type})`, level, strength: 2 };
    }
  }
  return null;
}

function detectORBRetest(candles, todayCandles, direction) {
  if (!todayCandles?.length) return null;
  const orb = orbLevel(todayCandles);
  if (!orb) return null;
  const last  = candles[candles.length - 1];
  const price = last.close;
  const level = direction === 'long' ? orb.high : orb.low;
  const pct   = Math.abs(price - level) / level;
  if (pct > RETEST_PROXIMITY) return null;
  return { type: 'ORB', level, strength: 1 };
}

// ── Entry / Target / SL ───────────────────────────────────────────────────────

function computeTradeParameters(retest, direction, candles, structure, atrValue) {
  const last  = candles[candles.length - 1];
  const price = last.close;
  const a     = atrValue && atrValue > 0 ? atrValue : price * 0.005;

  // Use the retest level as the primary anchor for all calculations.
  // This ensures entry zone, SL and R:R are always geometrically consistent.
  const anchor = retest?.level || price;

  // Entry zone: a quarter-ATR range at the retest level
  // Long:  buy between anchor and anchor + ATR/4 (don't buy below anchor = SL territory)
  // Short: buy between anchor - ATR/4 and anchor
  const entry = direction === 'long'
    ? { low:  Math.round(anchor * 100) / 100,
        high: Math.round((anchor + a * 0.25) * 100) / 100 }
    : { low:  Math.round((anchor - a * 0.25) * 100) / 100,
        high: Math.round(anchor * 100) / 100 };

  // SL: 1 ATR beyond the retest level (significant buffer below support / above resistance)
  const sl = direction === 'long'
    ? Math.round((anchor - a) * 100) / 100
    : Math.round((anchor + a) * 100) / 100;

  // Targets from EQH/EQL liquidity
  const liq = structure?.liquidity;
  const t1Candidates = direction === 'long'
    ? (liq?.eqhUnswept || []).map(l => l.price).filter(p => p > anchor).sort((a, b) => a - b)
    : (liq?.eqlUnswept || []).map(l => l.price).filter(p => p < anchor).sort((a, b) => b - a);

  const t1 = t1Candidates[0] || (direction === 'long' ? anchor + a * 2.5 : anchor - a * 2.5);
  const t2 = t1Candidates[1] || (direction === 'long' ? anchor + a * 5   : anchor - a * 5);

  // R:R from entry midpoint
  const entryMid  = (entry.low + entry.high) / 2;
  const riskPts   = Math.abs(entryMid - sl);
  const rewardPts = Math.abs(t1 - entryMid);
  const rr        = riskPts > 0 ? Math.round((rewardPts / riskPts) * 10) / 10 : 0;

  return {
    entry,
    sl: sl,
    t1: Math.round(t1 * 100) / 100,
    t2: Math.round(t2 * 100) / 100,
    rr,
    atr: Math.round(a * 100) / 100,
  };
}

// ── Main export ───────────────────────────────────────────────────────────────

/**
 * Run the signal engine on a set of candles.
 *
 * @param {object} p
 * @param {array}  p.candles        — intraday or daily candles (oldest→newest)
 * @param {array}  p.todayCandles   — today's intraday candles only (for ORB)
 * @param {string} p.direction      — 'long' | 'short' (from daily SMC trend)
 * @param {array}  p.htfTrends      — [{timeframe, trend}] for MTF scoring
 * @param {object} p.structure      — analyzeSMC result (for S/R retest, liquidity)
 * @param {string} p.mode           — 'premarket' | 'opening' | 'intraday'
 */
function runSignalEngine({ candles, todayCandles, direction, htfTrends, structure, mode }) {
  if (!candles?.length || !direction) {
    return { fired: false, reason: 'Insufficient data for signal engine.' };
  }

  const lastCandle = candles[candles.length - 1];

  // ── Score all dimensions ──
  const scores = {
    ema:    scoreEMA(candles, direction),
    macd:   scoreMACD(candles, direction),
    rsi:    scoreRSI(candles, direction),
    vwap:   scoreVWAP(candles, direction),
    volume: scoreVolume(candles),
    mtf:    scoreMTF(htfTrends, direction),
  };

  const totalScore = Object.values(scores).reduce((s, d) => s + d.score, 0);
  const maxScore   = Object.values(scores).reduce((s, d) => s + d.max, 0);
  const confidence = totalScore / maxScore;
  const scoreLabel = `${totalScore}/${maxScore}`;

  // ── Hard gate: candle body ratio ──
  const bodyRatio = candleBodyRatio(lastCandle);
  const strongCandle = bodyRatio >= MIN_BODY_RATIO;
  const candleDirection = lastCandle.close >= lastCandle.open ? 'long' : 'short';

  if (!strongCandle) {
    return {
      fired: false, direction, scoreLabel, confidence: Math.round(confidence * 100),
      reason: `Candle body ${(bodyRatio * 100).toFixed(0)}% — below 65% threshold. Weak candle, skipping.`,
      scores
    };
  }
  if (candleDirection !== direction) {
    return {
      fired: false, direction, scoreLabel, confidence: Math.round(confidence * 100),
      reason: `Strong candle but wrong direction (${candleDirection} candle for a ${direction} signal).`,
      scores
    };
  }

  if (confidence < FIRE_THRESHOLD) {
    const fails = Object.entries(scores)
      .filter(([, d]) => d.score === 0)
      .map(([k, d]) => `${k}: ${d.note}`)
      .join(', ');
    return {
      fired: false, direction, scoreLabel, confidence: Math.round(confidence * 100),
      reason: `Score ${scoreLabel} (${Math.round(confidence * 100)}%) below 70% threshold. Failing: ${fails}`,
      scores
    };
  }

  // ── Detect retest type ──
  const retests = [
    detectVWAPRetest(candles, direction),
    detectEMA9Retest(candles, direction),
    detectSRRetest(candles, structure, direction),
    mode !== 'premarket' ? detectORBRetest(candles, todayCandles, direction) : null,
  ].filter(Boolean).sort((a, b) => b.strength - a.strength);

  const retest = retests[0] || null;

  // ── Compute trade parameters ──
  const atrSeries = require('./indicators').atr(candles, 14);
  const atrValue  = atrSeries[atrSeries.length - 1];
  const tradeParams = computeTradeParameters(retest, direction, candles, structure, atrValue);

  // ── R:R gate ──
  if (tradeParams.rr < MIN_RR) {
    return {
      fired: false, direction, scoreLabel, confidence: Math.round(confidence * 100),
      reason: `Score passes (${scoreLabel}) but R:R ${tradeParams.rr}× below minimum ${MIN_RR}×. Waiting for better entry.`,
      retest, tradeParams, scores
    };
  }

  // ── All gates passed — signal fires ──
  const confLabel = confidence >= 0.9 ? 'VERY HIGH' : confidence >= 0.8 ? 'HIGH' : 'GOOD';

  return {
    fired:      true,
    direction,
    scoreLabel,
    confidence: Math.round(confidence * 100),
    confLabel,
    bodyRatio:  Math.round(bodyRatio * 100),
    retest:     retest || { type: 'none', level: null },
    allRetests: retests,
    ...tradeParams,
    scores,
    reason: `Signal fires — ${scoreLabel} (${Math.round(confidence * 100)}%) · ${retest?.type || 'no retest'} · R:R ${tradeParams.rr}× · candle body ${Math.round(bodyRatio * 100)}%`,
  };
}

module.exports = { runSignalEngine };
