/**
 * api/live-prices.js — fast, lightweight live price fetch for ALL active
 * scrips. Used by the tab bar so prices are never stuck on a stale cron
 * cache value — this bypasses the cache entirely and does the minimum
 * work needed: fetch option chain, extract the live underlying price.
 * No signal engine, no narrative, no checklist — just prices, fast.
 *
 * GET /api/live-prices?key=SECRET
 * Returns: { ok, prices: { NIFTY: 24275, BANKNIFTY: 57446, SENSEX: 78154 } }
 */
const { getActiveWatchlist } = require('../src/supabase');
const { getOptionChainData } = require('../src/optionChain');
const { getDailyHistorical }  = require('../src/dhan');

function daysAgoISO(n) { const IST = 5.5*60*60*1000; return new Date(Date.now()+IST-n*864e5).toISOString().slice(0,10); }
function todayISO() { const IST = 5.5*60*60*1000; return new Date(Date.now()+IST).toISOString().slice(0,10); }

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  const secret = process.env.DASHBOARD_SECRET;
  if (secret && req.query.key !== secret) return res.status(401).json({ ok: false, error: 'Unauthorized' });

  try {
    const watchlist = await getActiveWatchlist();
    const prices = {};
    const errors = {};

    // Sequential with small spacing — same rate-limit courtesy as elsewhere.
    // With only 3 indices this completes in a few seconds.
    for (const scrip of watchlist) {
      try {
        const candles = await getDailyHistorical({
          securityId: scrip.security_id, exchangeSegment: scrip.exchange_segment,
          instrument: scrip.instrument, fromDate: daysAgoISO(5), toDate: todayISO(),
        });
        const fallbackPrice = candles[candles.length - 1]?.close;
        const optData = await getOptionChainData(scrip, fallbackPrice);
        prices[scrip.symbol] = optData.underlyingLTP || fallbackPrice;
      } catch (e) {
        errors[scrip.symbol] = e.message;
      }
      await new Promise(r => setTimeout(r, 1200));
    }

    return res.status(200).json({ ok: true, prices, errors: Object.keys(errors).length ? errors : undefined, fetchedAt: new Date().toISOString() });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
};
