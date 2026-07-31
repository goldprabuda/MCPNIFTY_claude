
/**
 * src/analyze.js — main orchestrator.
 * Run via: node src/analyze.js <mode> [symbol]
 *   mode: premarket | opening | intraday
 *
 * KEY DESIGN DECISION:
 * SMC structure (swings, OB, FVG, EQH/EQL, BOS/CHoCH, primary signal) is
 * ALWAYS derived from daily candles (120 days). Daily gives 120 data points
 * with clear swings; 3 days of 15-min gives ~75 candles in a tight range
 * that often produces no meaningful structure at all.
 *
 * Intraday candles are used ONLY for the momentum layer: RSI, VWAP, volume.
 * This matches how a real SMC trader works — daily structure defines the
 * levels, intraday momentum confirms the entry.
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
  // Daily candles — always fetched for SMC structure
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

  // Intraday — only for momentum (RSI/VWAP/volume), NOT for SMC structure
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
  const eqTol = Number(scrip.eq_tolerance_pct) || 0.15;

  // --- SMC structure: always from daily candles ---
  // 120 days gives clear swings, order blocks, EQH/EQL, BOS/CHoCH.
  // Never use intraday candles for this — 3 days of 15-min is too short.
  const structure = analyzeSMC(daily, { eqTolerancePct: eqTol });

  // Macro premium/discount from the same daily range
  const macroSwings = findSwings(daily, 2, 2);
  structure.macroPremiumDiscount = findPremiumDiscount(macroSwings, structure.currentPrice);

  // HTF alignment for the checklist
  const htfTrends = [];
  if (htf1h && htf1h.length > 10) {
    try {
      const s1h = analyzeSMC(htf1h, { eqTolerancePct: eqTol });
      htfTrends.push({ timeframe: '1h', trend: s1h.trend });
    } catch (_) {}
  }
  htfTrends.push({ timeframe: 'daily', trend: structure.trend });

  // Primary signal — daily candles (matches exactly what was backtested)
  const primarySignal = detectPrimarySignal(daily, structure);
  structure.primarySignal = primarySignal;
  structure.mode = mode;

  // Close out any open logged trades
  checkOpenTrades(scrip.symbol, daily[daily.length - 1])
    .catch((err) => console.warn(`[${scrip.symbol}] checkOpenTrades:`, err.message));

  // Log primary signal only in premarket (daily close doesn't change during the day)
  if (mode === 'premarket' && primarySignal.fired) {
    logSignal({
      symbol: scrip.symbol,
      direction: primarySignal.direction,
      reason: primarySignal.reason,
      candles: daily,
    })
      .then((row) => {
        if (row) {
          console.log(
            `[${scrip.symbol}] PRIMARY SIGNAL logged: ${primarySignal.direction}` +
            ` @ ${row.entry_price}, stop ${row.stop_price}, target ${row.target_price}`
          );
        }
      })
      .catch((err) => console.warn(`[${scrip.symbol}] logSignal:`, err.message));
  }

  // --- Momentum: from intraday candles (RSI/VWAP/volume) ---
  // Only available in opening/intraday modes; null in premarket (no live session yet)
  let rsiValue = null;
  let vwapValue = null;
  let volTrend = null;

  if (intraday && intraday.length > 14) {
    rsiValue = rsi(intraday, 14);
    vwapValue = vwap(intraday);
    volTrend = volumeTrend(intraday);
  }

  // --- 8-point trade checklist ---
  const dir = structure.trend;
  const derivedStop =
    dir === 'up' ? structure.orderBlocks?.bullish?.bottom
    : dir === 'down' ? structure.orderBlocks?.bearish?.top
    : null;
  const derivedTarget =
    dir === 'up' ? structure.liquidity?.eqhUnswept?.[0]?.price
    : dir === 'down' ? structure.liquidity?.eqlUnswept?.[0]?.price
    : null;

  const checklist = runTradeChecklist({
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
// Main — only runs when executed directly, NOT when require()'d.
// This guard is CRITICAL: without it, require('./analyze') in the webhook
// triggers a full analysis run and crashes the Vercel function with 500.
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
          `[${scrip.symbol}] Dhan token expired. Renew at https://auth.dhan.co and update DHAN_ACCESS_TOKEN.`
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

  const { promoted } = applyCorrelationFilter(firedSignals);

  for (const result of results) {
    if (result.primarySignalFired && promoted.has(result.symbol)) {
      await sendTradeAlert({ symbol: result.symbol, mode, narrative: result.narrative })
        .catch((err) => console.error(`[${result.symbol}] sendTradeAlert:`, err.message));
    } else if (mode === 'premarket') {
      await sendStructureDigest({ symbol: result.symbol, mode, narrative: result.narrative })
        .catch((err) => console.error(`[${result.symbol}] sendStructureDigest:`, err.message));
    }
  }
}

if (require.main === module) {
  main().catch(async (err) => {
    console.error('[HEALTH] analyze.js crashed:', err.message);
    console.error(err.stack);
    try { await sendHealthAlert(`analyze.js crashed: ${err.message}`); } catch (_) {}
    process.exit(1);
  });
}

module.exports = { analyzeOne };
