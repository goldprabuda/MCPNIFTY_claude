/**
 * indicators.js — plain technical indicators used by the trade checklist.
 * All pure functions over a candle array (oldest -> newest).
 */

function rsi(candles, period = 14) {
  if (!candles || candles.length < period + 1) return null;
  let gains = 0, losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = candles[i].close - candles[i - 1].close;
    if (diff >= 0) gains += diff; else losses -= diff;
  }
  let avgGain = gains / period, avgLoss = losses / period;
  for (let i = period + 1; i < candles.length; i++) {
    const diff = candles[i].close - candles[i - 1].close;
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

/** Session VWAP — pass in just today's intraday candles, not a multi-day set. */
function vwap(candles) {
  if (!candles || !candles.length) return null;
  let cumPV = 0, cumV = 0;
  for (const c of candles) {
    const typical = (c.high + c.low + c.close) / 3;
    const vol = c.volume || 0;
    cumPV += typical * vol;
    cumV += vol;
  }
  return cumV > 0 ? cumPV / cumV : null;
}

/** Is the most recent candle's volume expanding vs its recent average? */
function volumeTrend(candles, lookback = 10) {
  if (!candles || candles.length < lookback + 1) return null;
  const recent = candles.slice(-lookback - 1, -1);
  const avg = recent.reduce((s, c) => s + (c.volume || 0), 0) / recent.length;
  const last = candles[candles.length - 1].volume || 0;
  return { lastVolume: last, avgVolume: avg, expanding: avg > 0 && last > avg * 1.2 };
}

/** Standard EMA over a value array. Returns an array aligned to input (null until seeded). */
function ema(values, period) {
  const k = 2 / (period + 1);
  const out = new Array(values.length).fill(null);
  let prev = null;
  for (let i = 0; i < values.length; i++) {
    if (values[i] == null) continue;
    if (prev == null) {
      if (i >= period - 1) {
        const seed = values.slice(i - period + 1, i + 1).reduce((a, b) => a + b, 0) / period;
        prev = seed;
        out[i] = seed;
      }
    } else {
      prev = values[i] * k + prev * (1 - k);
      out[i] = prev;
    }
  }
  return out;
}

/** Average True Range - needed to size stop/target on a live signal. */
function atr(candles, period = 14) {
  const trs = candles.map((c, i) => {
    if (i === 0) return c.high - c.low;
    const prevClose = candles[i - 1].close;
    return Math.max(c.high - c.low, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose));
  });
  return ema(trs, period);
}

module.exports = { rsi, vwap, volumeTrend, ema, atr };
