/**
 * src/analyze.js — main orchestrator.
 * Run via: node src/analyze.js <mode> [symbol]
 *   mode:   premarket | opening | intraday
 *   symbol: optional, analyze one scrip only
 */

require('dotenv').config();

const { getActiveWatchlist } = require('./supabase');
const { getDailyHistorical, getIntraday } = require('./dhan');
const { analyzeSMC, findSwings, findPremiumDiscount } = require('./smc');
const { generateNarrative } = require('./claude');
const { sendTradeAlert, sendStructureDigest, sendHealthAlert } = require('./notify');
const { detectPrimarySignal } = require('./primarySignal');
const { logSignal, checkOpenTrades } = require('./tradeLog');
const { runTradeChecklist } = require('./tradeChecklist');
const { isTradingDay, checkCircuitBreaker } = require('./marketGuard');
const { applyCorrelationFilter } = require('./correlationGuard');
const { rsi, vwap, volumeTrend } = require('./indicators');

// Delay between scrips to stay inside Dhan rate limits.
// 7 scrips x 3s = 21s overhead, well inside the 10-min job timeout.
const INTER_SCRIP_DELAY_MS = 3000;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

function daysAgoISO(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Data fetching
// ---------------------------------------------------------------------------

async function fetchCandles(scrip, mode) {
  const daily = await getDailyHistorical({
    securityId: scrip.security_id,
    exchangeSegment: scrip.exchange_segment,
    instrument: scrip.instrument,
    fromDate: daysAgoISO(120),
    toDate: todayISO(),
  });

  if (mode === 'premarket') {
    return { daily, intraday: null, htf1h: null };
  }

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

// ---------------------------------------------------------------------------
// Per-scrip analysis
// ---------------------------------------------------------------------------

async function analyzeOne(scrip, mode) {
  const { daily, intraday, htf1h } = await fetchCandles(scrip, mode);

  const candles = mode === 'premarket' ? daily : intraday;
  const eqTol = Number(scrip.eq_tolerance_pct) || 0.15;

  const structure = analyzeSMC(candles, { eqTolerancePct: eqTol });

  const macroSwings = findSwings(daily, 2, 2);
  structure.macroPremiumDiscount = findPremiumDiscount(macroSwings, structure.currentPrice);

  const htfTrends = [];
  if (htf1h && htf1h.length > 5) {
    try {
      const s1h = analyzeSMC(htf1h, { eqTolerancePct: eqTol });
      htfTrends.push({ timeframe: '1h', trend: s1h.trend });
    } catch (_) {}
  }
  const dailyStructure = analyzeSMC(daily, { eqTolerancePct: eqTol });
  htfTrends.push({ timeframe: 'daily', trend: dailyStructure.trend });

  // Primary signal always from daily candles only
  const primarySignal = detectPrimarySignal(daily, dailyStructure);
  structure.primarySignal = primarySignal;

  checkOpenTrades(scrip.symbol, daily[daily.length - 1])
    .catch((err) => console.warn(`[${scrip.symbol}] checkOpenTrades:`, err.message));

  if (mode === 'premarket' && primarySignal.fired) {
    logSignal({
      symbol: scrip.symbol,
      direction: primarySignal.direction,
      reason: primarySignal.reason,
      candles: daily,
    })
      .then((row) => {
        if (row) console.log(`[${scrip.symbol}] signal logged @ ${row.entry_price}`);
      })
      .catch((err) => console.warn(`[${scrip.symbol}] logSignal:`, err.message));
  }

  let checklist = null;
  if (mode !== 'premarket' && candles && candles.length > 0) {
    const rsiValue = rsi(candles, 14);
    const vwapValue = vwap(candles);
    const volTrend = volumeTrend(candles);
    const dir = structure.trend;

    const derivedStop =
      dir === 'up' ? structure.orderBlocks?.bullish?.bottom
      : dir === 'down' ? structure.orderBlocks?.bearish?.top
      : null;
    const derivedTarget =
      dir === 'up' ? structure.liquidity?.eqhUnswept?.[0]?.price
      : dir === 'down' ? structure.liquidity?.eqlUnswept?.[0]?.price
      : null;

    checklist = runTradeChecklist({
      direction: { smcTrend: structure.trend, coi5mDirection: null, primarySignal },
      htf: { primaryDirection: structure.trend, htfTrends },
      levels: {
        currentPrice: structure.currentPrice,
        orderBlocks: structure.orderBlocks,
        premiumDiscount: structure.macroPremiumDiscount,
      },
      volatility: { ivPercentile: null },
      theta: { daysToExpiry: null, minDaysRequired: 1 },
      liquidity: { bidAskSpreadPct: null, volume: null, openInterest: null },
      momentum: {
        primaryDirection: structure.trend,
        rsiValue,
        price: structure.currentPrice,
        vwapValue,
        volumeExpanding: volTrend?.expanding,
      },
      risk: {
        stop: derivedStop ?? null,
        target: derivedTarget ?? null,
        size: scrip.risk_size_pct ?? null,
      },
    });
    structure.checklist = checklist;
  }

  const narrative = await generateNarrative({ symbol: scrip.symbol, mode, structure });

  return {
    symbol: scrip.symbol,
    mode,
    narrative,
    primarySignalFired: primarySignal.fired,
    direction: primarySignal.direction,
    checklist,
  };
}

// ---------------------------------------------------------------------------
// Main — only runs when this file is executed directly (node src/analyze.js)
// NOT when it is require()'d by another module (e.g. telegram-webhook.js).
// This guard is critical — without it, require('./analyze') in the webhook
// immediately triggers a full analysis run and crashes the Vercel function.
// ---------------------------------------------------------------------------

async function main() {
  const mode = process.argv[2];
  const onlySymbol =
    process.argv[3] && process.argv[3].trim() !== '' ? process.argv[3].trim() : null;

  if (!['premarket', 'opening', 'intraday'].includes(mode)) {
    console.error('Usage: node src/analyze.js <premarket|opening|intraday> [symbol]');
    process.exit(1);
  }

  const marketCheck = isTradingDay(new Date());
  if (!marketCheck.trading) {
    console.log(`Market guard: ${marketCheck.reason}. Skipping.`);
    return;
  }

  try {
    const cb = await checkCircuitBreaker();
    if (cb.tripped) {
      const msg = `Circuit breaker: ${cb.reason}`;
      console.warn(msg);
      await sendHealthAlert(msg);
      return;
    }
  } catch (err) {
    console.warn('Circuit breaker check failed (non-fatal):', err.message);
  }

  let watchlist;
  try {
    watchlist = await getActiveWatchlist();
  } catch (err) {
    const msg = `Failed to load watchlist: ${err.message}`;
    console.error('[HEALTH]', msg);
    await sendHealthAlert(msg).catch(() => {});
    process.exit(1);
  }

  const scrips = onlySymbol
    ? watchlist.filter((s) => s.symbol.toUpperCase() === onlySymbol.toUpperCase())
    : watchlist;

  if (!scrips.length) {
    console.log(onlySymbol ? `${onlySymbol} not in watchlist.` : 'Watchlist empty.');
    return;
  }

  console.log(`[${mode}] ${scrips.length} scrip(s): ${scrips.map((s) => s.symbol).join(', ')}`);

  const results = [];
  for (let i = 0; i < scrips.length; i++) {
    const scrip = scrips[i];
    try {
      console.log(`[${scrip.symbol}] starting...`);
      const result = await analyzeOne(scrip, mode);
      results.push(result);
      console.log(`[${scrip.symbol}] done.`);
    } catch (err) {
      console.error(`[${scrip.symbol}] failed:`, err.message);
      if (err.message.includes('DH-901') || err.message.includes('Unauthorized')) {
        await sendHealthAlert(
          `[${scrip.symbol}] Dhan token expired. Renew at https://auth.dhan.co and update DHAN_ACCESS_TOKEN in GitHub secrets.`
        ).catch(() => {});
      }
    }

    if (i < scrips.length - 1) {
      console.log(`[throttle] ${INTER_SCRIP_DELAY_MS}ms...`);
      await new Promise((r) => setTimeout(r, INTER_SCRIP_DELAY_MS));
    }
  }

  if (!results.length) {
    console.log('All scrips failed. No alerts sent.');
    return;
  }

  const firedSignals = results
    .filter((r) => r.primarySignalFired)
    .map((r) => ({
      symbol: r.symbol,
      direction: r.direction || 'long',
      checklistPassCount: r.checklist?.passed || 0,
    }));

  const { promoted, downgraded } = applyCorrelationFilter(firedSignals);

  for (const result of results) {
    if (result.primarySignalFired && promoted.has(result.symbol)) {
      await sendTradeAlert({ symbol: result.symbol, mode, narrative: result.narrative })
        .catch((err) => console.error(`[${result.symbol}] sendTradeAlert:`, err.message));
    } else if (mode === 'premarket') {
      await sendStructureDigest({ symbol: result.symbol, mode, narrative: result.narrative })
        .catch((err) => console.error(`[${result.symbol}] sendStructureDigest:`, err.message));
    }
    // intraday with no signal: silence
  }
}

// ⚠️  CRITICAL: this guard must stay here.
// require('./analyze') from webhook must NOT trigger main().
if (require.main === module) {
  main().catch(async (err) => {
    console.error('[HEALTH] analyze.js crashed:', err.message);
    console.error(err.stack);
    try {
      await sendHealthAlert(`analyze.js crashed: ${err.message}`);
    } catch (_) {}
    process.exit(1);
  });
}

module.exports = { analyzeOne };
