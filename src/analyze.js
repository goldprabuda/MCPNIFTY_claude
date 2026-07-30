/**
 * src/analyze.js — main orchestrator.
 * Run via: node src/analyze.js <mode> [symbol]
 *   mode:   premarket | opening | intraday
 *   symbol: optional, analyze one scrip only
 *
 * Flow:
 *   1. Market guard (skip non-trading days / NSE holidays)
 *   2. Circuit breaker (skip if daily loss limit or max open trades hit)
 *   3. Load active watchlist from Supabase
 *   4. For each scrip (with 3s inter-scrip delay to stay inside Dhan rate limits):
 *      a. Fetch daily + intraday candles from Dhan
 *      b. Run SMC engine (swings, OB, FVG, EQH/EQL, BOS/CHoCH)
 *      c. Detect primary signal (EQH/EQL sweep-reversal + EMA trend filter)
 *      d. Run 8-point trade checklist
 *      e. Generate Claude narrative
 *   5. Apply correlation filter across all fired signals
 *   6. Send: trade alert (primary signal, promoted) | structure digest (premarket) | silence (intraday no-signal)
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

// Delay between scrips — keeps us well inside Dhan's per-user rate limit.
// 7 scrips × 3s = 21s overhead per run, well inside the 10-min job timeout.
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
  // Daily candles — always fetched, used for macro structure and the primary signal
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

  // Use intraday candles for opening/intraday SMC reads; daily for premarket
  const candles = mode === 'premarket' ? daily : intraday;
  const eqTol = Number(scrip.eq_tolerance_pct) || 0.15;

  // SMC structure on the active timeframe
  const structure = analyzeSMC(candles, { eqTolerancePct: eqTol });

  // Macro premium/discount always derived from daily range
  const macroSwings = findSwings(daily, 2, 2);
  structure.macroPremiumDiscount = findPremiumDiscount(macroSwings, structure.currentPrice);

  // HTF trends for the checklist's htfAlignment gate
  const htfTrends = [];
  if (htf1h && htf1h.length > 5) {
    try {
      const s1h = analyzeSMC(htf1h, { eqTolerancePct: eqTol });
      htfTrends.push({ timeframe: '1h', trend: s1h.trend });
    } catch (_) {}
  }
  const dailyStructure = analyzeSMC(daily, { eqTolerancePct: eqTol });
  htfTrends.push({ timeframe: 'daily', trend: dailyStructure.trend });

  // Primary signal — ALWAYS derived from daily candles only.
  // The backtest was on daily closes with next-day-open entries;
  // applying this to intraday bars would be a different, unvalidated signal.
  const primarySignal = detectPrimarySignal(daily, dailyStructure);
  structure.primarySignal = primarySignal;

  // Close out any open logged trades against today's latest candle
  checkOpenTrades(scrip.symbol, daily[daily.length - 1])
    .catch((err) => console.warn(`[${scrip.symbol}] checkOpenTrades failed:`, err.message));

  // Log the primary signal only in the premarket run
  // (the daily close that triggered it doesn't change across the day's later runs)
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
      .catch((err) => console.warn(`[${scrip.symbol}] logSignal failed:`, err.message));
  }

  // 8-point trade checklist (opening + intraday only — no live price in premarket)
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
// Main
// ---------------------------------------------------------------------------

async function main() {
  const mode = process.argv[2];
  const onlySymbol = process.argv[3] && process.argv[3].trim() !== '' ? process.argv[3].trim() : null;

  if (!['premarket', 'opening', 'intraday'].includes(mode)) {
    console.error('Usage: node src/analyze.js <premarket|opening|intraday> [symbol]');
    process.exit(1);
  }

  // Market guard — skip weekends and NSE holidays
  const marketCheck = isTradingDay(new Date());
  if (!marketCheck.trading) {
    console.log(`Market guard: not a trading day (${marketCheck.reason}). Skipping run.`);
    return;
  }

  // Circuit breaker — skip if too many open trades or daily loss exceeded
  try {
    const cb = await checkCircuitBreaker();
    if (cb.tripped) {
      const msg = `Circuit breaker tripped: ${cb.reason}`;
      console.warn(msg);
      await sendHealthAlert(msg);
      return;
    }
  } catch (err) {
    console.warn('Circuit breaker check failed (non-fatal):', err.message);
  }

  // Load watchlist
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
    console.log(onlySymbol ? `Symbol ${onlySymbol} not found in watchlist.` : 'Watchlist is empty.');
    return;
  }

  console.log(`[${mode}] Analyzing ${scrips.length} scrip(s): ${scrips.map((s) => s.symbol).join(', ')}`);

  // Analyze each scrip with a delay between requests to avoid Dhan rate limits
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
      // Alert on Dhan token expiry — the most common production failure
      if (err.message.includes('DH-901') || err.message.includes('Unauthorized')) {
        await sendHealthAlert(
          `[${scrip.symbol}] Dhan token expired (DH-901). Renew at https://auth.dhan.co and update GitHub secret DHAN_ACCESS_TOKEN.`
        ).catch(() => {});
      }
    }

    // Pause between scrips — not after the last one
    if (i < scrips.length - 1) {
      console.log(`[throttle] waiting ${INTER_SCRIP_DELAY_MS}ms before next scrip...`);
      await new Promise((r) => setTimeout(r, INTER_SCRIP_DELAY_MS));
    }
  }

  if (!results.length) {
    console.log('All scrips failed. No alerts to send.');
    return;
  }

  // Correlation filter — prevent sending separate alerts for correlated scrips
  // firing in the same direction (e.g. NIFTY + BANKNIFTY both long)
  const firedSignals = results
    .filter((r) => r.primarySignalFired)
    .map((r) => ({
      symbol: r.symbol,
      direction: r.direction || 'long',
      checklistPassCount: r.checklist?.passed || 0,
    }));

  const { promoted, downgraded } = applyCorrelationFilter(firedSignals);

  // Send alerts
  for (const result of results) {
    if (result.primarySignalFired && promoted.has(result.symbol)) {
      // High-priority push to Telegram + ntfy
      await sendTradeAlert({ symbol: result.symbol, mode, narrative: result.narrative })
        .catch((err) => console.error(`[${result.symbol}] sendTradeAlert failed:`, err.message));
    } else if (mode === 'premarket') {
      // Premarket structural digest — Telegram only, no push
      await sendStructureDigest({ symbol: result.symbol, mode, narrative: result.narrative })
        .catch((err) => console.error(`[${result.symbol}] sendStructureDigest failed:`, err.message));
    }
    // Opening / intraday with no signal fired: complete silence
  }
}

main().catch(async (err) => {
  console.error('[HEALTH] analyze.js crashed:', err.message);
  console.error(err.stack);
  try {
    await sendHealthAlert(`analyze.js crashed: ${err.message}`);
  } catch (_) {}
  process.exit(1);
});

module.exports = { analyzeOne };
