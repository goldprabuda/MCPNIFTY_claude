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
const { detectPrimarySignal }  = require('./primarySignal');
const { logSignal, checkOpenTrades } = require('./tradeLog');
const { runTradeChecklist }    = require('./tradeChecklist');
const { isTradingDay, checkCircuitBreaker } = require('./marketGuard');
const { applyCorrelationFilter } = require('./correlationGuard');
const { rsi, vwap, volumeTrend } = require('./indicators');
const { saveToCache }          = require('./cache');         // P1: dashboard cache
const { getOptionChainData }   = require('./optionChain');  // P3: fills 3 checklist gates

const INTER_SCRIP_DELAY_MS = 3000;

function todayISO() { return new Date().toISOString().slice(0, 10); }
function daysAgoISO(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d.toISOString().slice(0, 10);
}

async function fetchCandles(scrip, mode) {
  const daily = await getDailyHistorical({
    securityId: scrip.security_id,
    exchangeSegment: scrip.exchange_segment,
    instrument: scrip.instrument,
    fromDate: daysAgoISO(120),
    toDate: todayISO(),
  });

  if (mode === 'premarket') return { daily, intraday: null, htf1h: null };

  const interval = mode === 'opening' ? 5 : 15;
  const intraday = await getIntraday({
    securityId: scrip.security_id,
    exchangeSegment: scrip.exchange_segment,
    instrument: scrip.instrument,
    interval,
    fromDate: daysAgoISO(3),
    toDate: todayISO(),
  });

  const htf1h = await getIntraday({
    securityId: scrip.security_id,
    exchangeSegment: scrip.exchange_segment,
    instrument: scrip.instrument,
    interval: 60,
    fromDate: daysAgoISO(10),
    toDate: todayISO(),
  });

  return { daily, intraday, htf1h };
}

async function analyzeOne(scrip, mode) {
  const { daily, intraday, htf1h } = await fetchCandles(scrip, mode);
  const eqTol = Number(scrip.eq_tolerance_pct) || 0.15;

  // SMC always from daily (120 days gives rich structure; 3-day intraday doesn't)
  const structure = analyzeSMC(daily, { eqTolerancePct: eqTol });
  const macroSwings = findSwings(daily, 2, 2);
  structure.macroPremiumDiscount = findPremiumDiscount(macroSwings, structure.currentPrice);

  // HTF trends
  const htfTrends = [];
  if (htf1h?.length > 10) {
    try {
      const s1h = analyzeSMC(htf1h, { eqTolerancePct: eqTol });
      htfTrends.push({ timeframe: '1h', trend: s1h.trend });
    } catch (_) {}
  }
  htfTrends.push({ timeframe: 'daily', trend: structure.trend });

  // Primary signal (daily-only, matches backtest)
  const primarySignal = detectPrimarySignal(daily, structure);
  structure.primarySignal = primarySignal;
  structure.mode = mode;

  checkOpenTrades(scrip.symbol, daily[daily.length - 1])
    .catch(err => console.warn(`[${scrip.symbol}] checkOpenTrades:`, err.message));

  if (mode === 'premarket' && primarySignal.fired) {
    logSignal({ symbol: scrip.symbol, direction: primarySignal.direction, reason: primarySignal.reason, candles: daily })
      .then(row => row && console.log(`[${scrip.symbol}] signal logged @ ${row.entry_price}`))
      .catch(err => console.warn(`[${scrip.symbol}] logSignal:`, err.message));
  }

  // Momentum: from intraday candles only
  let rsiValue = null, vwapValue = null, volTrend = null;
  if (intraday?.length > 14) {
    rsiValue  = rsi(intraday, 14);
    vwapValue = vwap(intraday);
    volTrend  = volumeTrend(intraday);
  }

  // P3: Option chain — fills volatility / theta / liquidity gates
  let optData = { daysToExpiry: null, ivAtm: null, bidAskSpreadPct: null, strikeOI: null };
  try {
    optData = await getOptionChainData(scrip, structure.currentPrice);
  } catch (err) {
    console.warn(`[${scrip.symbol}] optionChain failed (non-fatal):`, err.message);
  }

  const dir = structure.trend;
  const derivedStop   = dir === 'up'   ? structure.orderBlocks?.bullish?.bottom
                      : dir === 'down' ? structure.orderBlocks?.bearish?.top : null;
  const derivedTarget = dir === 'up'   ? structure.liquidity?.eqhUnswept?.[0]?.price
                      : dir === 'down' ? structure.liquidity?.eqlUnswept?.[0]?.price : null;

  // Derive OI direction from PCR movement + SMC trend
  // PCR rising + price down = short buildup (bearish confirmed)
  // PCR falling + price up  = long buildup  (bullish confirmed)
  // PCR rising + price up   = short covering (caution, not strong)
  // PCR falling + price down = long unwinding (weak bearish)
  let oiDirection = null;
  if (optData.pcrRising != null && structure.trend) {
    const up = structure.trend === 'up';
    if ( up && !optData.pcrRising) oiDirection = 'long_buildup';
    if ( up &&  optData.pcrRising) oiDirection = 'short_covering';
    if (!up &&  optData.pcrRising) oiDirection = 'short_buildup';
    if (!up && !optData.pcrRising) oiDirection = 'long_unwinding';
  }

  const checklist = runTradeChecklist({
    direction: { smcTrend: structure.trend, coi5mDirection: oiDirection, primarySignal },
    htf:       { primaryDirection: structure.trend, htfTrends },
    levels:    { currentPrice: structure.currentPrice, orderBlocks: structure.orderBlocks, premiumDiscount: structure.macroPremiumDiscount },
    volatility: { ivAtm: optData.ivAtm, instrument: scrip.instrument },  // raw IV% + type for correct thresholds
    theta:     { daysToExpiry: optData.daysToExpiry, minDaysRequired: 1 },  // real expiry now
    liquidity: { bidAskSpreadPct: optData.bidAskSpreadPct, volume: null, openInterest: optData.strikeOI },  // real data now
    momentum:  { primaryDirection: structure.trend, rsiValue, price: structure.currentPrice, vwapValue, volumeExpanding: volTrend?.expanding },
    risk:      { stop: derivedStop ?? null, target: derivedTarget ?? null, size: scrip.risk_size_pct ?? null },
  });
  structure.checklist = checklist;

  const narrative = await generateNarrative({ symbol: scrip.symbol, mode, structure });

  // P1: Write to cache so dashboard can read without re-running the engine
  saveToCache(scrip.symbol, mode, { structure, narrative })
    .catch(err => console.warn(`[${scrip.symbol}] cache write:`, err.message));

  return {
    symbol: scrip.symbol, mode, narrative,
    primarySignalFired: primarySignal.fired,
    direction: primarySignal.direction,
    checklist,
  };
}

// ── Main — only runs when executed directly ──
// CRITICAL: require('./analyze') from the webhook must NOT trigger main().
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

  const fired = results.filter(r => r.primarySignalFired)
    .map(r => ({ symbol: r.symbol, direction: r.direction || 'long', checklistPassCount: r.checklist?.passed || 0 }));
  const { promoted } = applyCorrelationFilter(fired);

  for (const result of results) {
    if (result.primarySignalFired && promoted.has(result.symbol)) {
      await sendTradeAlert({ symbol: result.symbol, mode, narrative: result.narrative })
        .catch(err => console.error(`[${result.symbol}] sendTradeAlert:`, err.message));
    } else if (mode === 'premarket') {
      await sendStructureDigest({ symbol: result.symbol, mode, narrative: result.narrative })
        .catch(err => console.error(`[${result.symbol}] sendStructureDigest:`, err.message));
    }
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
