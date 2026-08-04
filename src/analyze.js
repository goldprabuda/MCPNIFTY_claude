/**
 * src/analyze.js — main orchestrator.
 * Run: node src/analyze.js <premarket|opening|intraday> [symbol]
 *
 * Signal engine replaces the old single sweep-reversal primary signal.
 * Every setup now scored across EMA, MACD, RSI, VWAP, Volume, MTF.
 * Only fires at ≥70% score + 65% candle body. Outputs entry zone, T1/T2, SL, R:R.
 */
require('dotenv').config();

const { getActiveWatchlist }   = require('./supabase');
const { getDailyHistorical, getIntraday } = require('./dhan');
const { analyzeSMC, findSwings, findPremiumDiscount } = require('./smc');
const { generateNarrative }    = require('./claude');
const { sendTradeAlert, sendStructureDigest, sendHealthAlert } = require('./notify');
const { runSignalEngine }      = require('./signalEngine');   // NEW: replaces primarySignal
const { logSignal, checkOpenTrades } = require('./tradeLog');
const { runTradeChecklist }    = require('./tradeChecklist');
const { isTradingDay, checkCircuitBreaker } = require('./marketGuard');
const { applyCorrelationFilter } = require('./correlationGuard');
const { rsi, vwap, volumeTrend } = require('./indicators');
const { saveToCache }          = require('./cache');
const { getOptionChainData }   = require('./optionChain');

const INTER_SCRIP_DELAY_MS = 3500; // slightly longer — more API calls per scrip now

function todayISO()    { return new Date().toISOString().slice(0, 10); }
function daysAgoISO(n) {
  const d = new Date(); d.setDate(d.getDate() - n);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Data fetching
// ---------------------------------------------------------------------------

async function fetchCandles(scrip, mode) {
  const daily = await getDailyHistorical({
    securityId: scrip.security_id, exchangeSegment: scrip.exchange_segment,
    instrument: scrip.instrument, fromDate: daysAgoISO(120), toDate: todayISO(),
  });

  if (mode === 'premarket') return { daily, intraday: null, htf1h: null };

  const interval = mode === 'opening' ? 5 : 15;
  const intraday = await getIntraday({
    securityId: scrip.security_id, exchangeSegment: scrip.exchange_segment,
    instrument: scrip.instrument, interval, fromDate: daysAgoISO(3), toDate: todayISO(),
  });
  const htf1h = await getIntraday({
    securityId: scrip.security_id, exchangeSegment: scrip.exchange_segment,
    instrument: scrip.instrument, interval: 60, fromDate: daysAgoISO(10), toDate: todayISO(),
  });

  return { daily, intraday, htf1h };
}

// ---------------------------------------------------------------------------
// Per-scrip analysis
// ---------------------------------------------------------------------------

async function analyzeOne(scrip, mode) {
  const { daily, intraday, htf1h } = await fetchCandles(scrip, mode);
  const eqTol = Number(scrip.eq_tolerance_pct) || 0.15;

  // SMC structure always from daily (120 days — rich swing history)
  const structure = analyzeSMC(daily, { eqTolerancePct: eqTol });
  const macroSwings = findSwings(daily, 2, 2);
  structure.macroPremiumDiscount = findPremiumDiscount(macroSwings, structure.currentPrice);

  // HTF trends for MTF scoring and checklist
  const htfTrends = [];
  if (htf1h?.length > 10) {
    try { const s1h = analyzeSMC(htf1h, { eqTolerancePct: eqTol }); htfTrends.push({ timeframe: '1h', trend: s1h.trend }); }
    catch (_) {}
  }
  if (intraday?.length > 10) {
    try {
      const { analyzeSMC: smc15m } = require('./smc');
      const s15m = smc15m(intraday.slice(-40), { eqTolerancePct: eqTol });
      htfTrends.push({ timeframe: '15m', trend: s15m.trend });
    } catch (_) {}
  }
  htfTrends.push({ timeframe: 'daily', trend: structure.trend });

  // ── Run signal engine ──────────────────────────────────────────────────────
  // Use intraday for technical indicators (RSI, MACD, VWAP are intraday metrics).
  // Fall back to daily for premarket (no live session yet).
  // todayCandles: approximate "today" as the last ~25 candles of 15m session.
  const engineCandles  = intraday?.length > 10 ? intraday : daily;
  const candlesPerDay  = mode === 'opening' ? 75 : 25;
  const todayCandles   = intraday ? intraday.slice(-candlesPerDay) : null;

  const signal = runSignalEngine({
    candles:     engineCandles,
    todayCandles,
    direction:   structure.trend || 'long',
    htfTrends,
    structure,
    mode,
  });
  structure.signal = signal;

  // Close out any open logged trades against the latest candle
  checkOpenTrades(scrip.symbol, daily[daily.length - 1])
    .catch(err => console.warn(`[${scrip.symbol}] checkOpenTrades:`, err.message));

  // Log primary signal only in premarket (daily close doesn't change during the day)
  if (mode === 'premarket' && signal.fired) {
    const entryMid = signal.entry
      ? (signal.entry.low + signal.entry.high) / 2
      : structure.currentPrice;
    logSignal({
      symbol:    scrip.symbol,
      direction: signal.direction,
      reason:    signal.reason,
      entryPrice: entryMid,
      stopPrice:  signal.sl,
      targetPrice: signal.t1,
    })
      .then(row => row && console.log(`[${scrip.symbol}] signal logged @ entry ${entryMid}, SL ${signal.sl}, T1 ${signal.t1}`))
      .catch(err => console.warn(`[${scrip.symbol}] logSignal:`, err.message));
  }

  // ── Option chain (fills volatility / theta / liquidity checklist gates) ────
  let optData = { daysToExpiry: null, ivAtm: null, bidAskSpreadPct: null, strikeOI: null, pcr: null, pcrRising: null };
  try { optData = await getOptionChainData(scrip, structure.currentPrice); }
  catch (err) { console.warn(`[${scrip.symbol}] optionChain (non-fatal):`, err.message); }

  // OI direction from PCR + SMC trend
  let oiDirection = null;
  if (optData.pcrRising != null && structure.trend) {
    const up = structure.trend === 'up';
    if ( up && !optData.pcrRising) oiDirection = 'long_buildup';
    if ( up &&  optData.pcrRising) oiDirection = 'short_covering';
    if (!up &&  optData.pcrRising) oiDirection = 'short_buildup';
    if (!up && !optData.pcrRising) oiDirection = 'long_unwinding';
  }

  // ── Momentum from intraday ─────────────────────────────────────────────────
  let rsiValue = null, vwapValue = null, volTrend = null;
  if (intraday?.length > 14) {
    rsiValue  = rsi(intraday, 14);
    vwapValue = vwap(intraday);
    volTrend  = volumeTrend(intraday);
  }

  // ── Trade checklist ────────────────────────────────────────────────────────
  const dir = structure.trend;
  const derivedStop   = dir === 'up'   ? structure.orderBlocks?.bullish?.bottom
                      : dir === 'down' ? structure.orderBlocks?.bearish?.top : null;
  const derivedTarget = dir === 'up'   ? structure.liquidity?.eqhUnswept?.[0]?.price
                      : dir === 'down' ? structure.liquidity?.eqlUnswept?.[0]?.price : null;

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
  structure.optData   = optData;
  structure.mode      = mode;

  // ── Generate narrative ─────────────────────────────────────────────────────
  const narrative = await generateNarrative({ symbol: scrip.symbol, mode, structure });

  // ── Write to cache (dashboard reads from here) ─────────────────────────────
  saveToCache(scrip.symbol, mode, { structure, narrative })
    .catch(err => console.warn(`[${scrip.symbol}] cache:`, err.message));

  return {
    symbol: scrip.symbol, mode, narrative,
    signal,
    checklist,
  };
}

// ---------------------------------------------------------------------------
// Main — only runs when executed directly (not when require()'d by webhook)
// ---------------------------------------------------------------------------

async function main() {
  const mode       = process.argv[2];
  const onlySymbol = process.argv[3]?.trim() || null;

  if (!['premarket', 'opening', 'intraday'].includes(mode)) {
    console.error('Usage: node src/analyze.js <premarket|opening|intraday> [symbol]');
    process.exit(1);
  }

  const marketCheck = isTradingDay(new Date());
  if (!marketCheck.trading) { console.log(`Market guard: ${marketCheck.reason}. Skipping.`); return; }

  try {
    const cb = await checkCircuitBreaker();
    if (cb.tripped) { const msg = `Circuit breaker: ${cb.reason}`; console.warn(msg); await sendHealthAlert(msg); return; }
  } catch (err) { console.warn('Circuit breaker (non-fatal):', err.message); }

  let watchlist;
  try { watchlist = await getActiveWatchlist(); }
  catch (err) {
    const msg = `Failed to load watchlist: ${err.message}`;
    console.error('[HEALTH]', msg);
    await sendHealthAlert(msg).catch(() => {});
    process.exit(1);
  }

  const scrips = onlySymbol
    ? watchlist.filter(s => s.symbol.toUpperCase() === onlySymbol.toUpperCase())
    : watchlist;

  if (!scrips.length) { console.log(onlySymbol ? `${onlySymbol} not in watchlist.` : 'Watchlist empty.'); return; }
  console.log(`[${mode}] ${scrips.length} scrip(s): ${scrips.map(s => s.symbol).join(', ')}`);

  const results = [];
  for (let i = 0; i < scrips.length; i++) {
    const scrip = scrips[i];
    try {
      console.log(`[${scrip.symbol}] starting...`);
      results.push(await analyzeOne(scrip, mode));
      console.log(`[${scrip.symbol}] done.`);
    } catch (err) {
      console.error(`[${scrip.symbol}] failed:`, err.message);
      if (err.message.includes('DH-901') || err.message.includes('Unauthorized')) {
        await sendHealthAlert(`[${scrip.symbol}] Dhan token expired. Renew at https://auth.dhan.co and update DHAN_ACCESS_TOKEN.`).catch(() => {});
      }
    }
    if (i < scrips.length - 1) {
      console.log(`[throttle] ${INTER_SCRIP_DELAY_MS}ms...`);
      await new Promise(r => setTimeout(r, INTER_SCRIP_DELAY_MS));
    }
  }

  if (!results.length) { console.log('All failed. No alerts.'); return; }

  // Correlation filter — prevent duplicate alerts on correlated scrips
  const firedSignals = results
    .filter(r => r.signal?.fired)
    .map(r => ({ symbol: r.symbol, direction: r.signal.direction, checklistPassCount: r.checklist?.passed || 0 }));
  const { promoted } = applyCorrelationFilter(firedSignals);

  for (const result of results) {
    if (result.signal?.fired && promoted.has(result.symbol)) {
      await sendTradeAlert({ symbol: result.symbol, mode, signal: result.signal, checklist: result.checklist, narrative: result.narrative })
        .catch(err => console.error(`[${result.symbol}] sendTradeAlert:`, err.message));
    } else if (mode === 'premarket') {
      await sendStructureDigest({ symbol: result.symbol, narrative: result.narrative })
        .catch(err => console.error(`[${result.symbol}] sendStructureDigest:`, err.message));
    }
    // Intraday with no signal: silence
  }
}

if (require.main === module) {
  main().catch(async err => {
    console.error('[HEALTH] analyze.js crashed:', err.message, err.stack);
    try { await sendHealthAlert(`analyze.js crashed: ${err.message}`); } catch (_) {}
    process.exit(1);
  });
}

module.exports = { analyzeOne };
