/**
 * src/analyze.js — main orchestrator.
 * Run: node src/analyze.js <premarket|opening|intraday> [symbol]
 */
require('dotenv').config();

const { getActiveWatchlist }   = require('./supabase');
const { getDailyHistorical, getIntraday } = require('./dhan');
const { analyzeSMC, findSwings, findPremiumDiscount } = require('./smc');
const { generateNarrative }    = require('./claude');
const { sendTradeAlert, sendStructureDigest, sendHealthAlert } = require('./notify');
const { runSignalEngine }      = require('./signalEngine');
const { logSignal, checkOpenTrades } = require('./tradeLog');
const { runTradeChecklist }    = require('./tradeChecklist');
const { isTradingDay, checkCircuitBreaker } = require('./marketGuard');
const { applyCorrelationFilter } = require('./correlationGuard');
const { rsi, vwap, volumeTrend, atr } = require('./indicators');
const { saveToCache }          = require('./cache');
const { getOptionChainData }   = require('./optionChain');
const { computeBothLadders, computeScalpBothSides } = require('./optionAdvisor');

const INTER_SCRIP_DELAY_MS = 3500;

function todayISO()    { return new Date().toISOString().slice(0, 10); }
function daysAgoISO(n) {
  const d = new Date(); d.setDate(d.getDate() - n);
  return d.toISOString().slice(0, 10);
}

async function fetchCandles(scrip, mode) {
  const daily = await getDailyHistorical({
    securityId: scrip.security_id, exchangeSegment: scrip.exchange_segment,
    instrument:  scrip.instrument,  fromDate: daysAgoISO(120), toDate: todayISO(),
  });
  if (mode === 'premarket') return { daily, intraday: null, htf1h: null };

  const interval = mode === 'opening' ? 5 : 15;
  const intraday = await getIntraday({
    securityId: scrip.security_id, exchangeSegment: scrip.exchange_segment,
    instrument:  scrip.instrument,  interval, fromDate: daysAgoISO(3), toDate: todayISO(),
  });
  const htf1h = await getIntraday({
    securityId: scrip.security_id, exchangeSegment: scrip.exchange_segment,
    instrument:  scrip.instrument,  interval: 60, fromDate: daysAgoISO(10), toDate: todayISO(),
  });
  return { daily, intraday, htf1h };
}

async function analyzeOne(scrip, mode) {
  const { daily, intraday, htf1h } = await fetchCandles(scrip, mode);
  const eqTol = Number(scrip.eq_tolerance_pct) || 0.15;

  // SMC always from daily
  const structure = analyzeSMC(daily, { eqTolerancePct: eqTol });
  const macroSwings = findSwings(daily, 2, 2);
  structure.macroPremiumDiscount = findPremiumDiscount(macroSwings, structure.currentPrice);

  // HTF trends
  const htfTrends = [];
  if (htf1h && htf1h.length > 10) {
    try { const s1h = analyzeSMC(htf1h, { eqTolerancePct: eqTol }); htfTrends.push({ timeframe: '1h', trend: s1h.trend }); } catch (_) {}
  }
  if (intraday && intraday.length > 10) {
    try { const s15m = analyzeSMC(intraday.slice(-40), { eqTolerancePct: eqTol }); htfTrends.push({ timeframe: '15m', trend: s15m.trend }); } catch (_) {}
  }
  htfTrends.push({ timeframe: 'daily', trend: structure.trend });

  // Signal engine
  const engineCandles = intraday && intraday.length > 10 ? intraday : daily;
  const candlesPerDay = mode === 'opening' ? 75 : 25;
  const todayCandles  = intraday ? intraday.slice(-candlesPerDay) : null;
  const signal = runSignalEngine({ candles: engineCandles, todayCandles, direction: structure.trend || 'long', htfTrends, structure, mode });
  structure.signal = signal;

  checkOpenTrades(scrip.symbol, daily[daily.length - 1])
    .catch(err => console.warn('[' + scrip.symbol + '] checkOpenTrades:', err.message));

  if (mode === 'premarket' && signal.fired) {
    const entryMid = signal.entry ? (signal.entry.low + signal.entry.high) / 2 : structure.currentPrice;
    logSignal({ symbol: scrip.symbol, direction: signal.direction, reason: signal.reason, entryPrice: entryMid, stopPrice: signal.sl, targetPrice: signal.t1 })
      .then(row => row && console.log('[' + scrip.symbol + '] signal logged'))
      .catch(err => console.warn('[' + scrip.symbol + '] logSignal:', err.message));
  }

  // Option chain
  let optData = { daysToExpiry: null, ivAtm: null, bidAskSpreadPct: null, strikeOI: null, pcr: null, pcrRising: null, rawChain: null };
  try {
    optData = await getOptionChainData(scrip, structure.currentPrice);
    // Retry once if rawChain came back empty — this call runs after 3 other
    // sequential Dhan calls in this same function, so it's the most exposed
    // to colliding with a concurrent request from the frontend's separate
    // OI panel fetch hitting Dhan's rate limit at the same moment.
    if (!optData.rawChain) {
      console.warn('[' + scrip.symbol + '] option chain empty, retrying once...');
      await new Promise(r => setTimeout(r, 2000));
      optData = await getOptionChainData(scrip, structure.currentPrice);
    }
  } catch (err) { console.warn('[' + scrip.symbol + '] optionChain:', err.message); }

  // OI direction
  let oiDirection = null;
  if (optData.pcrRising != null && structure.trend) {
    const up = structure.trend === 'up';
    if ( up && !optData.pcrRising) oiDirection = 'long_buildup';
    if ( up &&  optData.pcrRising) oiDirection = 'short_covering';
    if (!up &&  optData.pcrRising) oiDirection = 'short_buildup';
    if (!up && !optData.pcrRising) oiDirection = 'long_unwinding';
  }

  // ── Option advisor ────────────────────────────────────────────────────────
  // Runs whenever we have option chain data AND a clear SMC direction.
  // Does NOT require the signal engine to have fired — users should always
  // see what option to consider, not only on rare 70%+ signal days.
  // `signalBased` flag distinguishes confirmed-signal vs direction-only.
  // Always compute daily ATR — used for fallback option targets AND
  // days-to-target estimation in the P&L calc (keeps option targets
  // structurally consistent with the same ATR logic the signal engine uses).
  const atrSeries = atr(daily, 14);
  const dailyATR  = atrSeries[atrSeries.length - 1] || (structure.currentPrice * 0.01);

  // CRITICAL: use the option chain's own live underlying price for ATM/strike
  // selection, NOT the daily candle's close. The daily close can lag the real
  // market by minutes during active trading — exactly the staleness that was
  // showing a wrong strike as "ATM" when the market had already moved on.
  const livePrice = optData.underlyingLTP || structure.currentPrice;

  signal.optionAdvice = null;
  signal.scalpAdvice  = null;
  if (optData.rawChain && structure.trend) {
    try {
      // Computes BOTH bullish (CE) and bearish (PE) ladders at once — this
      // is what makes the CE/PE toggle in the dashboard safe. Whichever
      // side the user picks, the numbers were already fully calculated,
      // never relabeled from the opposite direction.
      const ladders = computeBothLadders({
        signal, trend: structure.trend,
        rawChain: optData.rawChain, currentPrice: livePrice,
        expiry: optData.expiry, daysToExpiry: optData.daysToExpiry,
        symbol: scrip.symbol, lotSize: scrip.lot_size || null, dailyATR,
        orderBlocks: structure.orderBlocks, liquidity: structure.liquidity,
      });
      signal.optionAdvice = ladders;  // { bullish, bearish, autoSide }
    } catch (err) {
      console.warn('[' + scrip.symbol + '] optionAdvisor:', err.message);
    }

    try {
      // Scalp mode — exact 5/10-point premium targets, no approximation.
      const scalp = computeScalpBothSides({
        signal, trend: structure.trend,
        rawChain: optData.rawChain, currentPrice: livePrice,
        expiry: optData.expiry, daysToExpiry: optData.daysToExpiry,
        symbol: scrip.symbol, lotSize: scrip.lot_size || null,
      });
      signal.scalpAdvice = scalp;  // { bullish, bearish, autoSide }
    } catch (err) {
      console.warn('[' + scrip.symbol + '] scalpAdvisor:', err.message);
    }
  }

  // Momentum
  let rsiValue = null, vwapValue = null, volTrend = null;
  if (intraday && intraday.length > 14) {
    rsiValue  = rsi(intraday, 14);
    vwapValue = vwap(intraday);
    volTrend  = volumeTrend(intraday);
  }

  // Checklist
  const dir = structure.trend;
  const derivedStop   = dir === 'up'   ? structure.orderBlocks?.bullish?.bottom : dir === 'down' ? structure.orderBlocks?.bearish?.top   : null;
  const derivedTarget = dir === 'up'   ? structure.liquidity?.eqhUnswept?.[0]?.price             : dir === 'down' ? structure.liquidity?.eqlUnswept?.[0]?.price : null;
  const checklist = runTradeChecklist({
    direction:  { smcTrend: structure.trend, coi5mDirection: oiDirection, signal },
    htf:        { primaryDirection: structure.trend, htfTrends },
    levels:     { currentPrice: structure.currentPrice, orderBlocks: structure.orderBlocks, premiumDiscount: structure.macroPremiumDiscount },
    volatility: { ivAtm: optData.ivAtm, instrument: scrip.instrument },
    theta:      { daysToExpiry: optData.daysToExpiry, minDaysRequired: 1 },
    liquidity:  { bidAskSpreadPct: optData.bidAskSpreadPct, openInterest: optData.strikeOI },
    momentum:   { primaryDirection: structure.trend, rsiValue, price: structure.currentPrice, vwapValue, volumeExpanding: volTrend?.expanding },
    risk:       { stop: signal.fired ? signal.sl : derivedStop, target: signal.fired ? signal.t1 : derivedTarget, size: scrip.risk_size_pct ?? null },
  });
  structure.checklist = checklist;
  structure.mode = mode;

  const narrative = await generateNarrative({ symbol: scrip.symbol, mode, structure });
  saveToCache(scrip.symbol, mode, { structure, narrative }).catch(err => console.warn('[' + scrip.symbol + '] cache:', err.message));

  return {
    symbol: scrip.symbol, mode, narrative, signal, checklist,
    currentPrice:    structure.currentPrice,
    trend:           structure.trend,
    orderBlocks:     structure.orderBlocks,
    liquidity:       structure.liquidity,
    premiumDiscount: structure.macroPremiumDiscount || structure.premiumDiscount,
  };
}

async function main() {
  const mode       = process.argv[2];
  const onlySymbol = process.argv[3]?.trim() || null;

  if (!['premarket', 'opening', 'intraday'].includes(mode)) {
    console.error('Usage: node src/analyze.js <premarket|opening|intraday> [symbol]');
    process.exit(1);
  }

  const marketCheck = isTradingDay(new Date());
  if (!marketCheck.trading) { console.log('Market guard: ' + marketCheck.reason); return; }

  try {
    const cb = await checkCircuitBreaker();
    if (cb.tripped) { const msg = 'Circuit breaker: ' + cb.reason; console.warn(msg); await sendHealthAlert(msg); return; }
  } catch (err) { console.warn('Circuit breaker (non-fatal):', err.message); }

  let watchlist;
  try { watchlist = await getActiveWatchlist(); }
  catch (err) {
    const msg = 'Failed to load watchlist: ' + err.message;
    console.error('[HEALTH]', msg);
    await sendHealthAlert(msg).catch(() => {});
    process.exit(1);
  }

  const scrips = onlySymbol ? watchlist.filter(s => s.symbol.toUpperCase() === onlySymbol.toUpperCase()) : watchlist;
  if (!scrips.length) { console.log(onlySymbol ? onlySymbol + ' not in watchlist.' : 'Watchlist empty.'); return; }
  console.log('[' + mode + '] ' + scrips.length + ' scrip(s): ' + scrips.map(s => s.symbol).join(', '));

  const results = [];
  for (let i = 0; i < scrips.length; i++) {
    const scrip = scrips[i];
    try {
      console.log('[' + scrip.symbol + '] starting...');
      // Hard 60s ceiling per scrip — if internal timeouts somehow don't
      // catch a hang, this guarantees the loop always moves on.
      const result = await Promise.race([
        analyzeOne(scrip, mode),
        new Promise((_, reject) => setTimeout(() => reject(new Error('analyzeOne timed out after 60s')), 60000)),
      ]);
      results.push(result);
      console.log('[' + scrip.symbol + '] done.');
    } catch (err) {
      console.error('[' + scrip.symbol + '] failed:', err.message);
      if (err.message.includes('DH-901') || err.message.includes('Unauthorized')) {
        await sendHealthAlert('[' + scrip.symbol + '] Dhan token expired. Renew at https://auth.dhan.co').catch(() => {});
      }
    }
    if (i < scrips.length - 1) {
      console.log('[throttle] ' + INTER_SCRIP_DELAY_MS + 'ms...');
      await new Promise(r => setTimeout(r, INTER_SCRIP_DELAY_MS));
    }
  }

  if (!results.length) { console.log('All failed. No alerts.'); return; }

  const fired = results.filter(r => r.signal?.fired)
    .map(r => ({ symbol: r.symbol, direction: r.signal.direction, checklistPassCount: r.checklist?.passed || 0 }));
  const { promoted } = applyCorrelationFilter(fired);

  for (const result of results) {
    if (result.signal?.fired && promoted.has(result.symbol)) {
      await sendTradeAlert({ symbol: result.symbol, mode, signal: result.signal, checklist: result.checklist, narrative: result.narrative })
        .catch(err => console.error('[' + result.symbol + '] sendTradeAlert:', err.message));
    } else if (mode === 'premarket') {
      await sendStructureDigest({ symbol: result.symbol, narrative: result.narrative, signal: result.signal })
        .catch(err => console.error('[' + result.symbol + '] sendStructureDigest:', err.message));
    }
  }
}

if (require.main === module) {
  main().catch(async err => {
    console.error('[HEALTH] analyze.js crashed:', err.message);
    try { await sendHealthAlert('analyze.js crashed: ' + err.message); } catch (_) {}
    process.exit(1);
  });
}

module.exports = { analyzeOne };
