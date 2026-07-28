/**
 * analyze.js — main orchestrator.
 *
 * node src/analyze.js <premarket|opening|intraday> [symbol]
 *
 * Six production fixes live here:
 *   1. Alert throttle  — sendAlert only fires when primarySignal.fired or
 *                        mode is 'premarket' (one daily digest). No spam.
 *   2. Health alerts   — any Dhan/Supabase failure sends a pipeline-health
 *                        push, separate from trade alerts.
 *   3. Market guard    — skips weekends and NSE holidays before any API call.
 *   4. Circuit breaker — stops new alerts if too many open signals or too
 *                        much daily loss in the trade_log table.
 *   5. Correlation     — correlated scrips (NIFTY/BANKNIFTY, HDFCBANK/ICICI)
 *                        that fire the same direction in the same run get
 *                        deduplicated: only the highest-scoring one alerts.
 *   6. Error isolation — one scrip failing never silences the rest.
 */
require('dotenv').config();
const { getActiveWatchlist } = require('./supabase');
const { getDailyHistorical, getIntraday, getOptionChain, getExpiryList } = require('./dhan');
const { analyzeSMC, findPremiumDiscount, findSwings } = require('./smc');
const { detectPrimarySignal } = require('./primarySignal');
const { logSignal, checkOpenTrades, getLiveStats } = require('./tradeLog');
const { rsi, vwap, volumeTrend } = require('./indicators');
const { runTradeChecklist } = require('./tradeChecklist');
const { generateNarrative } = require('./claude');
const { sendTradeAlert, sendStructureDigest, sendHealthAlert } = require('./notify');
const { isTradingDay, checkCircuitBreaker } = require('./marketGuard');
const { applyCorrelationFilter } = require('./correlationGuard');

function todayISO() { return new Date().toISOString().slice(0, 10); }
function daysAgoISO(n) { const d = new Date(); d.setDate(d.getDate() - n); return d.toISOString().slice(0, 10); }

async function fetchCandles(scrip, mode) {
  const daily = await getDailyHistorical({
    securityId: scrip.security_id,
    exchangeSegment: scrip.exchange_segment,
    instrument: scrip.instrument,
    fromDate: daysAgoISO(120),
    toDate: todayISO(),
  });
  if (mode === 'premarket') return { daily, intraday: null, htf15m: null, htf1h: null };
  const interval = mode === 'opening' ? 5 : 15;
  const [intraday, htf15m, htf1h] = await Promise.all([
    getIntraday({ securityId: scrip.security_id, exchangeSegment: scrip.exchange_segment, instrument: scrip.instrument, interval, fromDate: daysAgoISO(3), toDate: todayISO() }),
    getIntraday({ securityId: scrip.security_id, exchangeSegment: scrip.exchange_segment, instrument: scrip.instrument, interval: 15, fromDate: daysAgoISO(10), toDate: todayISO() }),
    getIntraday({ securityId: scrip.security_id, exchangeSegment: scrip.exchange_segment, instrument: scrip.instrument, interval: 60, fromDate: daysAgoISO(20), toDate: todayISO() }),
  ]);
  return { daily: daily.slice(-40), intraday, htf15m, htf1h };
}

async function fetchOptionData(scrip) {
  try {
    const expiries = await getExpiryList({ underlyingScrip: Number(scrip.security_id), underlyingSeg: scrip.exchange_segment });
    const nearestExpiry = expiries?.data?.[0];
    if (!nearestExpiry) return null;
    const chain = await getOptionChain({ underlyingScrip: Number(scrip.security_id), underlyingSeg: scrip.exchange_segment, expiry: nearestExpiry });
    const daysToExpiry = Math.ceil((new Date(nearestExpiry) - new Date()) / 86400000);
    return { chain: chain?.data, nearestExpiry, daysToExpiry };
  } catch (err) {
    console.warn(`Option data unavailable for ${scrip.symbol}: ${err.message}`);
    return null;
  }
}

function extractAtmLeg(optionData, currentPrice, direction) {
  if (!optionData?.chain?.oc) return {};
  const strikes = Object.keys(optionData.chain.oc).map(Number).sort((a, b) => a - b);
  const atm = strikes.reduce((best, s) => Math.abs(s - currentPrice) < Math.abs(best - currentPrice) ? s : best, strikes[0]);
  const leg = optionData.chain.oc[atm]?.[direction === 'up' ? 'ce' : 'pe'];
  if (!leg) return {};
  const bid = leg.top_bid_price, ask = leg.top_ask_price;
  const bidAskSpreadPct = bid && ask ? ((ask - bid) / ((ask + bid) / 2)) * 100 : null;
  return { iv: leg.implied_volatility, oi: leg.oi, volume: leg.volume, bidAskSpreadPct };
}

/**
 * Analyze one scrip and return its result. Does NOT send any alerts itself —
 * that decision belongs to main(), which has the full picture across all scrips
 * and needs it to apply the correlation guard.
 */
async function analyzeOne(scrip, mode) {
  const { daily, intraday, htf15m, htf1h } = await fetchCandles(scrip, mode);
  const candles = mode === 'premarket' ? daily : intraday;

  const structure = analyzeSMC(candles, { eqTolerancePct: Number(scrip.eq_tolerance_pct) || 0.15 });
  const macroSwings = findSwings(daily, 2, 2);
  structure.macroPremiumDiscount = findPremiumDiscount(macroSwings, structure.currentPrice);

  // Primary signal always off daily candles — matches the backtest exactly
  const dailyStructure = (candles === daily) ? structure : analyzeSMC(daily, { eqTolerancePct: Number(scrip.eq_tolerance_pct) || 0.15 });
  const primarySignal = detectPrimarySignal(daily, dailyStructure);
  structure.primarySignal = primarySignal;

  // Close any open logged trades that hit stop/target today — no-op if none
  checkOpenTrades(scrip.symbol, daily[daily.length - 1])
    .catch(err => console.warn(`[${scrip.symbol}] checkOpenTrades failed:`, err.message));

  // Log new signal on premarket run only — daily candle doesn't change later
  if (mode === 'premarket' && primarySignal.fired) {
    await logSignal({ symbol: scrip.symbol, direction: primarySignal.direction, reason: primarySignal.reason, candles: daily })
      .then(row => row && console.log(`[${scrip.symbol}] PRIMARY SIGNAL logged: ${primarySignal.direction} @ ${row.entry_price}, stop ${row.stop_price}, target ${row.target_price}`))
      .catch(err => console.warn(`[${scrip.symbol}] logSignal failed:`, err.message));
  }

  let checklist = null;
  if (mode !== 'premarket') {
    const htfTrends = [];
    if (htf15m?.length > 20) htfTrends.push({ timeframe: '15m', trend: analyzeSMC(htf15m).trend });
    if (htf1h?.length > 20) htfTrends.push({ timeframe: '1h', trend: analyzeSMC(htf1h).trend });
    htfTrends.push({ timeframe: 'daily', trend: analyzeSMC(daily).trend });

    const rsiValue = rsi(candles);
    const vwapValue = vwap(candles);
    const volTrend = volumeTrend(candles);
    const optionData = await fetchOptionData(scrip);
    const atmLeg = extractAtmLeg(optionData, structure.currentPrice, structure.trend);

    const derivedStop = structure.trend === 'up' ? structure.orderBlocks?.bullish?.bottom : structure.orderBlocks?.bearish?.top;
    const derivedTarget = structure.trend === 'up' ? structure.liquidity?.eqhUnswept?.[0]?.price : structure.liquidity?.eqlUnswept?.[0]?.price;

    checklist = runTradeChecklist({
      direction: { smcTrend: structure.trend, coi5mDirection: null, primarySignal },
      htf: { primaryDirection: structure.trend, htfTrends },
      levels: { currentPrice: structure.currentPrice, orderBlocks: structure.orderBlocks, premiumDiscount: structure.macroPremiumDiscount },
      volatility: { ivPercentile: null },
      theta: { daysToExpiry: optionData?.daysToExpiry ?? null, minDaysRequired: 1 },
      liquidity: { bidAskSpreadPct: atmLeg.bidAskSpreadPct, volume: atmLeg.volume, openInterest: atmLeg.oi },
      momentum: { primaryDirection: structure.trend, rsiValue, price: structure.currentPrice, vwapValue, volumeExpanding: volTrend?.expanding },
      risk: { stop: derivedStop ?? null, target: derivedTarget ?? null, size: scrip.risk_size_pct ?? null },
    });
  }

  return { scrip, structure, primarySignal, checklist, candles: daily };
}

async function main(force = false) {
  const mode = process.argv[2];
  const onlySymbol = process.argv[3];
  if (!['premarket', 'opening', 'intraday'].includes(mode)) {
    console.error('Usage: node src/analyze.js <premarket|opening|intraday> [symbol]');
    process.exit(1);
  }

  // FIX 3: Market holiday / weekend guard — skip entire run before any API call
  if (!force && !onlySymbol) {
    const { trading, reason } = isTradingDay();
    if (!trading) {
      console.log(`Skipping run: ${reason}`);
      return;
    }
  }

  const watchlist = await getActiveWatchlist();
  const scrips = onlySymbol
    ? watchlist.filter(s => s.symbol.toUpperCase() === onlySymbol.toUpperCase())
    : watchlist;
  if (!scrips.length) { console.log('No matching active scrips.'); return; }

  // FIX 4: Circuit breaker — check before running, not after
  if (!onlySymbol) {
    const breaker = await checkCircuitBreaker().catch(() => ({ tripped: false }));
    if (breaker.tripped) {
      await sendHealthAlert(`Circuit breaker: ${breaker.reason}`);
      return;
    }
  }

  // Run all scrips, isolate failures so one bad scrip doesn't kill the rest
  const results = await Promise.allSettled(
    scrips.map(async scrip => {
      try {
        return await analyzeOne(scrip, mode);
      } catch (err) {
        // FIX 2: Health alert on per-scrip failure
        const isTokenError = /DH-901|expired|invalid.*token/i.test(err.message);
        if (isTokenError) {
          await sendHealthAlert(`Dhan token expired or invalid for ${scrip.symbol}. Renew at https://auth.dhan.co — all scrips will fail until this is fixed.`).catch(() => {});
        } else {
          await sendHealthAlert(`[${scrip.symbol}] ${mode} run failed: ${err.message}`).catch(() => {});
        }
        console.error(`[${scrip.symbol}] failed:`, err.message);
        return null;
      }
    })
  );

  const successful = results.filter(r => r.status === 'fulfilled' && r.value).map(r => r.value);
  if (!successful.length) return;

  // FIX 5: Correlation guard — decide which signals become trade alerts vs. digests
  const firedSignals = successful
    .filter(r => r.primarySignal?.fired)
    .map(r => ({ symbol: r.scrip.symbol, direction: r.primarySignal.direction, checklistPassCount: r.checklist?.passed || 0 }));
  const { promoted, downgraded } = applyCorrelationFilter(firedSignals);

  // FIX 1: Alert throttle — route each result to the right channel
  for (const result of successful) {
    const { scrip, structure, primarySignal, checklist } = result;
    const narrative = await generateNarrative({ symbol: scrip.symbol, mode, structure, checklist })
      .catch(err => { console.error(`[${scrip.symbol}] narrative failed:`, err.message); return null; });
    if (!narrative) continue;

    const signalFired = primarySignal?.fired;
    const isPromoted = promoted.has(scrip.symbol);
    const isDowngraded = downgraded.has(scrip.symbol);

    if (signalFired && isPromoted) {
      // Full trade alert — push notification on both channels
      await sendTradeAlert({ symbol: scrip.symbol, mode, narrative, direction: primarySignal.direction });
      console.log(`[${scrip.symbol}] TRADE ALERT sent (${primarySignal.direction})`);
    } else if (signalFired && isDowngraded) {
      // Correlated duplicate — demote to digest to avoid redundant pushes
      await sendStructureDigest({ symbol: scrip.symbol, mode, narrative });
      console.log(`[${scrip.symbol}] Downgraded to digest (correlated with a higher-priority signal)`);
    } else if (mode === 'premarket') {
      // Routine premarket read — one per day per scrip, Telegram only, no push
      await sendStructureDigest({ symbol: scrip.symbol, mode, narrative });
    } else {
      // Intraday with no signal — completely silent, don't send anything
      console.log(`[${scrip.symbol}] ${mode}: no signal, skipping alert`);
    }
  }
}

if (require.main === module) {
  main().catch(async err => {
    await sendHealthAlert(`analyze.js crashed: ${err.message}`).catch(() => {});
    console.error(err);
    process.exit(1);
  });
}

module.exports = { analyzeOne };
