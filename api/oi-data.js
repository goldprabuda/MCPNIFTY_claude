/**
 * api/oi-data.js — live option chain snapshot for the OI panel.
 * GET /api/oi-data?symbol=NIFTY&key=SECRET
 *
 * IMPORTANT: this fetches Dhan LIVE on every call — it is NOT a stored
 * 5-minute history. "previous_oi" from Dhan represents the previous
 * session's close, not 5 minutes ago. True intraday 5-min OI-change
 * tracking would need a snapshot table written every 5 minutes, which
 * doesn't exist yet. This endpoint is honest about that in its response.
 */
const { getActiveWatchlist } = require('../src/supabase');
const { getOptionChainData } = require('../src/optionChain');
const { getDailyHistorical }  = require('../src/dhan');

function getVal(obj, ...keys) { for (const k of keys) if (obj?.[k] != null) return obj[k]; return null; }
function daysAgoISO(n) { const IST = 5.5*60*60*1000; return new Date(Date.now()+IST-n*864e5).toISOString().slice(0,10); }
function todayISO() { const IST = 5.5*60*60*1000; return new Date(Date.now()+IST).toISOString().slice(0,10); }

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const secret = process.env.DASHBOARD_SECRET;
  if (secret && req.query.key !== secret) return res.status(401).json({ error: 'Unauthorized' });

  const symbol = (req.query.symbol || '').toUpperCase();
  if (!symbol) return res.status(400).json({ error: 'symbol param required' });

  try {
    const watchlist = await getActiveWatchlist();
    const scrip = watchlist.find(s => s.symbol === symbol);
    if (!scrip) return res.status(404).json({ error: symbol + ' not in watchlist' });

    // Current price for ATM detection
    const candles = await getDailyHistorical({
      securityId: scrip.security_id, exchangeSegment: scrip.exchange_segment,
      instrument: scrip.instrument, fromDate: daysAgoISO(5), toDate: todayISO(),
    });
    const currentPrice = candles[candles.length - 1]?.close;
    if (!currentPrice) return res.status(500).json({ error: 'Could not get current price' });

    const optData = await getOptionChainData(scrip, currentPrice);
    if (!optData.rawChain) return res.status(500).json({ error: 'No option chain available (' + (optData.expiry ? 'expiry found but chain empty' : 'no expiry found') + ')' });

    // Find ATM + 4 nearest strikes
    const oc = optData.rawChain;
    const strikes = Object.entries(oc)
      .map(([k, v]) => ({ strike: parseFloat(k), ce: v.ce || {}, pe: v.pe || {} }))
      .filter(s => !isNaN(s.strike))
      .sort((a, b) => a.strike - b.strike);

    let atmIdx = 0, minDiff = Infinity;
    strikes.forEach((s, i) => { const d = Math.abs(s.strike - currentPrice); if (d < minDiff) { minDiff = d; atmIdx = i; } });

    const nearby = strikes.slice(Math.max(0, atmIdx - 2), atmIdx + 3);

    const rows = nearby.map(s => {
      const ceOI = getVal(s.ce, 'oi', 'open_interest') || 0;
      const cePrevOI = getVal(s.ce, 'previous_oi') || 0;
      const peOI = getVal(s.pe, 'oi', 'open_interest') || 0;
      const pePrevOI = getVal(s.pe, 'previous_oi') || 0;
      const ceChangePct = cePrevOI > 0 ? Math.round(((ceOI - cePrevOI) / cePrevOI) * 1000) / 10 : null;
      const peChangePct = pePrevOI > 0 ? Math.round(((peOI - pePrevOI) / pePrevOI) * 1000) / 10 : null;
      const ceDelta = getVal(s.ce.greeks || {}, 'delta') ;
      const peDelta = getVal(s.pe.greeks || {}, 'delta') ;
      return {
        strike: s.strike, isATM: s.strike === strikes[atmIdx].strike,
        ceOI, ceChangePct, ceDelta: ceDelta != null ? Math.round(ceDelta*100)/100 : null,
        peOI, peChangePct, peDelta: peDelta != null ? Math.round(peDelta*100)/100 : null,
      };
    });

    return res.status(200).json({
      symbol, currentPrice, expiry: optData.expiry, daysToExpiry: optData.daysToExpiry,
      pcr: optData.pcr != null ? Math.round(optData.pcr*1000)/1000 : null,
      pcrRising: optData.pcrRising,
      strikes: rows,
      fetchedAt: new Date().toISOString(),
      _note: 'Live snapshot fetched on-demand. OI change % is vs previous trading session close, not 5-minute intraday history.',
    });

  } catch (err) {
    console.error('[oi-data] error:', err.message);
    return res.status(500).json({ error: err.message });
  }
};
