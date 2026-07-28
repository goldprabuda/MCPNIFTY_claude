/**
 * backtest/strategies.js — candidate signal generators.
 * Each strategy precomputes indicators over the FULL candle array once
 * (indicators only use data up to their own index, so this isn't lookahead),
 * then exposes signalAt(i) -> null | { direction: 'long'|'short', reason }.
 * Entry is always simulated at candles[i+1].open in pnl.js.
 */
const { rsi } = require('../src/indicators');
const { ema, atr, bollinger, donchian } = require('./ta');
const { analyzeSMC } = require('../src/smc');

function emaCrossStrategy(candles) {
  const closes = candles.map(c => c.close);
  const fast = ema(closes, 10);
  const slow = ema(closes, 30);
  return {
    name: 'EMA 10/30 crossover (trend)',
    signalAt(i) {
      if (i < 1 || fast[i] == null || slow[i] == null || fast[i - 1] == null || slow[i - 1] == null) return null;
      const crossUp = fast[i - 1] <= slow[i - 1] && fast[i] > slow[i];
      const crossDown = fast[i - 1] >= slow[i - 1] && fast[i] < slow[i];
      if (crossUp) return { direction: 'long', reason: 'EMA20 crossed above EMA50' };
      if (crossDown) return { direction: 'short', reason: 'EMA20 crossed below EMA50' };
      return null;
    },
  };
}

function rsiPullbackStrategy(candles) {
  const closes = candles.map(c => c.close);
  const trendFilter = ema(closes, 100);
  return {
    name: 'RSI(14) pullback-in-trend + EMA100 filter',
    signalAt(i) {
      if (i < 15 || trendFilter[i] == null) return null;
      const r = rsi(candles.slice(0, i + 1), 14);
      if (r == null) return null;
      const uptrend = candles[i].close > trendFilter[i];
      if (r < 40 && uptrend) return { direction: 'long', reason: `RSI ${r.toFixed(0)} pullback, above EMA100` };
      if (r > 60 && !uptrend) return { direction: 'short', reason: `RSI ${r.toFixed(0)} bounce, below EMA100` };
      return null;
    },
  };
}

function donchianBreakoutStrategy(candles) {
  const { upper, lower } = donchian(candles, 20);
  return {
    name: 'Donchian 20-day breakout',
    signalAt(i) {
      if (upper[i] == null || lower[i] == null) return null;
      if (candles[i].close > upper[i]) return { direction: 'long', reason: '20-day high breakout' };
      if (candles[i].close < lower[i]) return { direction: 'short', reason: '20-day low breakdown' };
      return null;
    },
  };
}

function bollingerReversionStrategy(candles) {
  const { upper, lower } = bollinger(candles, 20, 2);
  return {
    name: 'Bollinger Band(20,2) mean reversion',
    signalAt(i) {
      if (i < 15 || upper[i] == null || lower[i] == null) return null;
      const r = rsi(candles.slice(0, i + 1), 14);
      if (r == null) return null;
      if (candles[i].close < lower[i] && r < 40) return { direction: 'long', reason: 'below lower band, RSI confirms' };
      if (candles[i].close > upper[i] && r > 60) return { direction: 'short', reason: 'above upper band, RSI confirms' };
      return null;
    },
  };
}

function gapFadeStrategy(candles, gapPct = 0.5) {
  return {
    name: `Gap fade (>${gapPct}% open gap)`,
    signalAt(i) {
      if (i < 1) return null;
      const prevClose = candles[i - 1].close;
      const gap = ((candles[i].open - prevClose) / prevClose) * 100;
      if (gap > gapPct) return { direction: 'short', reason: `gapped up ${gap.toFixed(2)}%, fading` };
      if (gap < -gapPct) return { direction: 'long', reason: `gapped down ${gap.toFixed(2)}%, fading` };
      return null;
    },
  };
}

/** SMC EQH/EQL sweep-and-reversal, using the actual SMC engine — the one
 * mechanism that showed the most promise in the pattern-hold backtest. */
function smcSweepReversalStrategy(candles) {
  const seenEqh = new Set(), seenEql = new Set();
  return {
    name: 'SMC EQH/EQL sweep-reversal',
    signalAt(i) {
      if (i < 15) return null;
      let structure;
      try { structure = analyzeSMC(candles.slice(0, i + 1), { swingLeft: 2, swingRight: 2, eqTolerancePct: 0.15 }); }
      catch { return null; }
      const today = candles[i];
      for (const eqh of structure.liquidity.eqh) {
        const key = Math.round(eqh.price);
        if (seenEqh.has(key)) continue;
        if (today.high > eqh.price && today.close < eqh.price) {
          seenEqh.add(key);
          return { direction: 'short', reason: `swept EQH ${eqh.price} and closed back below` };
        }
      }
      for (const eql of structure.liquidity.eql) {
        const key = Math.round(eql.price);
        if (seenEql.has(key)) continue;
        if (today.low < eql.price && today.close > eql.price) {
          seenEql.add(key);
          return { direction: 'long', reason: `swept EQL ${eql.price} and closed back above` };
        }
      }
      return null;
    },
  };
}

/** SMC sweep-reversal, but only taken when it agrees with the EMA10/30 trend —
 * this operationalizes the "HTF alignment" checklist item as an empirical test. */
function smcSweepTrendFilteredStrategy(candles) {
  const base = smcSweepReversalStrategy(candles);
  const closes = candles.map(c => c.close);
  const fast = ema(closes, 10);
  const slow = ema(closes, 30);
  return {
    name: 'SMC EQH/EQL sweep-reversal, EMA-trend filtered',
    signalAt(i) {
      const signal = base.signalAt(i);
      if (!signal || fast[i] == null || slow[i] == null) return null;
      const uptrend = fast[i] > slow[i];
      if (signal.direction === 'long' && !uptrend) return null;
      if (signal.direction === 'short' && uptrend) return null;
      return signal;
    },
  };
}

function allStrategies(candles) {
  return [
    emaCrossStrategy(candles),
    rsiPullbackStrategy(candles),
    donchianBreakoutStrategy(candles),
    bollingerReversionStrategy(candles),
    gapFadeStrategy(candles),
    smcSweepReversalStrategy(candles),
    smcSweepTrendFilteredStrategy(candles),
  ];
}

module.exports = { allStrategies, emaCrossStrategy, rsiPullbackStrategy, donchianBreakoutStrategy, bollingerReversionStrategy, gapFadeStrategy, smcSweepReversalStrategy, smcSweepTrendFilteredStrategy };
