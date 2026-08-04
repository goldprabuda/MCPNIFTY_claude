/**
 * src/indicators.js — all technical indicators used by the signal engine.
 * All pure functions over a candle array (oldest → newest).
 */

// ── EMA ──────────────────────────────────────────────────────────────────────

function ema(values, period) {
  const k = 2 / (period + 1);
  const out = new Array(values.length).fill(null);
  let prev = null;
  for (let i = 0; i < values.length; i++) {
    if (values[i] == null) continue;
    if (prev == null) {
      if (i >= period - 1) {
        const seed = values.slice(i - period + 1, i + 1).reduce((a, b) => a + b, 0) / period;
        prev = seed; out[i] = seed;
      }
    } else {
      prev = values[i] * k + prev * (1 - k);
      out[i] = prev;
    }
  }
  return out;
}

// ── ATR ──────────────────────────────────────────────────────────────────────

function atr(candles, period = 14) {
  const trs = candles.map((c, i) => {
    if (i === 0) return c.high - c.low;
    const p = candles[i - 1].close;
    return Math.max(c.high - c.low, Math.abs(c.high - p), Math.abs(c.low - p));
  });
  return ema(trs, period);
}

// ── MACD ─────────────────────────────────────────────────────────────────────
// Standard 12/26/9. Returns arrays aligned to candles.

function macd(candles, { fast = 12, slow = 26, signal = 9 } = {}) {
  const closes  = candles.map(c => c.close);
  const emaFast = ema(closes, fast);
  const emaSlow = ema(closes, slow);

  const macdLine = emaFast.map((f, i) =>
    f != null && emaSlow[i] != null ? f - emaSlow[i] : null
  );
  const signalLine = ema(macdLine.map(v => v ?? NaN).map((v, i) => (macdLine[i] != null ? v : null)), signal);
  const histogram  = macdLine.map((m, i) =>
    m != null && signalLine[i] != null ? m - signalLine[i] : null
  );

  return { macdLine, signalLine, histogram };
}

// ── RSI ───────────────────────────────────────────────────────────────────────

function rsi(candles, period = 14) {
  if (!candles || candles.length < period + 1) return null;
  const closes = candles.map(c => c.close);
  let gains = 0, losses = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gains += d; else losses -= d;
  }
  let avgG = gains / period, avgL = losses / period;
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    avgG = (avgG * (period - 1) + Math.max(0, d)) / period;
    avgL = (avgL * (period - 1) + Math.max(0, -d)) / period;
  }
  if (avgL === 0) return 100;
  return 100 - 100 / (1 + avgG / avgL);
}

// ── VWAP ─────────────────────────────────────────────────────────────────────

function vwap(candles) {
  let cumPV = 0, cumV = 0;
  for (const c of candles) {
    const typ = (c.high + c.low + c.close) / 3;
    cumPV += typ * (c.volume || 0);
    cumV  += (c.volume || 0);
  }
  return cumV > 0 ? cumPV / cumV : null;
}

// ── Volume trend ──────────────────────────────────────────────────────────────

function volumeTrend(candles, lookback = 20) {
  if (!candles || candles.length < lookback + 1) return null;
  const prev = candles.slice(-lookback - 1, -1);
  const avg  = prev.reduce((s, c) => s + (c.volume || 0), 0) / prev.length;
  const last = candles[candles.length - 1].volume || 0;
  return { lastVolume: last, avgVolume: avg, ratio: avg > 0 ? last / avg : 0, expanding: avg > 0 && last > avg * 1.3 };
}

// ── Candle body ratio ─────────────────────────────────────────────────────────
// 1.0 = entire range is body (marubozu), 0.0 = doji

function candleBodyRatio(candle) {
  if (!candle) return 0;
  const range = candle.high - candle.low;
  return range > 0 ? Math.abs(candle.close - candle.open) / range : 0;
}

// ── ORB (Opening Range Breakout) level ───────────────────────────────────────
// Takes today's intraday candles and returns the high/low of the first candle
// (9:15–9:30 IST, i.e. candle index 0 of the session).

function orbLevel(todayCandles) {
  if (!todayCandles || !todayCandles.length) return null;
  // Use the first two candles (9:15 and 9:30) to build a more stable ORB
  const orbCandles = todayCandles.slice(0, Math.min(2, todayCandles.length));
  return {
    high: Math.max(...orbCandles.map(c => c.high)),
    low:  Math.min(...orbCandles.map(c => c.low)),
  };
}

module.exports = { ema, atr, macd, rsi, vwap, volumeTrend, candleBodyRatio, orbLevel };
