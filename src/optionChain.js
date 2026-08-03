/**
 * src/optionChain.js — fills the three checklist gates that were "unknown":
 *   volatility (raw IV%), theta (days to expiry), liquidity (bid-ask, OI)
 *
 * FIX LOG:
 *   v2 - Corrected double /v2 in URL (was hitting /v2/v2/expirylist)
 *   v2 - Added raw response logging so field names can be verified on first deploy
 *   v2 - Try exhaustive list of possible field names for CE/PE legs
 */

const BASE = 'https://api.dhan.co/v2';   // paths below start with /  (no /v2 prefix)

function authHeaders() {
  return {
    'Content-Type': 'application/json',
    'access-token': process.env.DHAN_ACCESS_TOKEN,
    'client-id':    process.env.DHAN_CLIENT_ID,
  };
}

async function postDhan(path, body) {
  const url = `${BASE}${path}`;          // e.g. https://api.dhan.co/v2/expirylist
  const res = await fetch(url, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`Dhan ${path} HTTP ${res.status}: ${JSON.stringify(data)}`);
  return data;
}

async function getNearestExpiry(securityId, exchangeSegment) {
  const resp = await postDhan('/expirylist', {     // ← fixed: was '/v2/expirylist'
    UnderlyingScrip: Number(securityId),
    UnderlyingSeg: exchangeSegment.toUpperCase(),
  });

  // Dhan may return dates in `data`, `expiryList`, or `Expirylist`
  const dates = resp?.data || resp?.expiryList || resp?.Expirylist || [];
  if (!dates.length) {
    console.warn('[optionChain] expirylist returned no dates:', JSON.stringify(resp));
    return null;
  }
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const future = dates.map(d => new Date(d)).filter(d => d >= today).sort((a, b) => a - b);
  return future[0] || null;
}

function daysTo(d) {
  if (!d) return null;
  return Math.max(0, Math.ceil((d - new Date()) / (1000 * 60 * 60 * 24)));
}

function findATM(chain, currentPrice) {
  if (!Array.isArray(chain) || !chain.length || !currentPrice) return null;
  return chain.reduce((best, row) => {
    // try every possible field name Dhan might use for strike price
    const sp = row.strike_price ?? row.strikePrice ?? row.STRIKE_PRICE
            ?? row.StrikePrice ?? row.strikeprice ?? null;
    if (sp == null) return best;
    const bestSp = best
      ? (best.strike_price ?? best.strikePrice ?? best.STRIKE_PRICE ?? best.StrikePrice ?? 0)
      : 0;
    return Math.abs(sp - currentPrice) < Math.abs(bestSp - currentPrice) ? row : best;
  }, null);
}

function extractLeg(legObj) {
  if (!legObj || typeof legObj !== 'object') {
    return { ltp: null, oi: null, bid: null, ask: null, iv: null, volume: null };
  }
  // Try every field name variant Dhan might use
  const get = (...keys) => { for (const k of keys) if (legObj[k] != null) return legObj[k]; return null; };
  return {
    ltp:    get('ltp', 'last_price', 'lastTradedPrice', 'lastPrice', 'LTP'),
    oi:     get('oi', 'open_interest', 'openInterest', 'OI', 'openInt'),
    bid:    get('bid_price', 'bidPrice', 'bid', 'BID', 'bidRate'),
    ask:    get('ask_price', 'askPrice', 'ask', 'ASK', 'askRate'),
    iv:     get('iv', 'implied_volatility', 'impliedVolatility', 'IV', 'impVol'),
    volume: get('volume', 'vol', 'tradedVolume', 'Volume'),
  };
}

function normalizeRow(row) {
  if (!row) return null;

  // Try every possible nesting Dhan might use for CE/PE legs
  const ceRaw = row.CE ?? row.call_CE ?? row.callData ?? row.callOption
              ?? row.CALL ?? row.ce ?? row.Call ?? null;
  const peRaw = row.PE ?? row.put_PE ?? row.putData  ?? row.putOption
              ?? row.PUT ?? row.pe ?? row.Put ?? null;

  return {
    strikePrice: row.strike_price ?? row.strikePrice ?? row.STRIKE_PRICE ?? row.StrikePrice,
    ce: extractLeg(ceRaw),
    pe: extractLeg(peRaw),
  };
}

/**
 * Main export — returns data for the three checklist gates.
 * Degrades gracefully: returns null for any field it can't find.
 * @param scrip  - watchlist row (security_id, exchange_segment, instrument, symbol)
 * @param currentPrice - latest price to locate the ATM strike
 */
async function getOptionChainData(scrip, currentPrice) {
  try {
    const expiry = await getNearestExpiry(scrip.security_id, scrip.exchange_segment);
    const daysToExpiry = daysTo(expiry);
    const expiryStr = expiry ? expiry.toISOString().slice(0, 10) : null;

    if (!expiryStr) {
      console.warn(`[optionChain] ${scrip.symbol}: no upcoming expiry found`);
      return { expiry: null, daysToExpiry: null, ivAtm: null, bidAskSpreadPct: null, strikeOI: null };
    }

    const resp = await postDhan('/optionchain', {   // ← fixed: was '/v2/optionchain'
      UnderlyingScrip: Number(scrip.security_id),
      UnderlyingSeg: scrip.exchange_segment.toUpperCase(),
      Expiry: expiryStr,
    });

    // Log raw structure once so field names can be confirmed (shows just first element)
    const rawChain = resp?.data ?? resp?.OptionChain ?? resp?.optionChain ?? resp ?? [];
    const chain = Array.isArray(rawChain) ? rawChain : [];
    if (chain.length) {
      console.log(`[optionChain] ${scrip.symbol} raw sample row keys:`, Object.keys(chain[0]));
      const firstLegKey = Object.keys(chain[0]).find(k => typeof chain[0][k] === 'object' && chain[0][k] !== null && !Array.isArray(chain[0][k]));
      if (firstLegKey) console.log(`[optionChain] ${scrip.symbol} first leg (${firstLegKey}) keys:`, Object.keys(chain[0][firstLegKey] || {}));
    } else {
      console.warn(`[optionChain] ${scrip.symbol}: empty chain. Raw response keys:`, Object.keys(resp || {}));
    }

    const atm = normalizeRow(findATM(chain, currentPrice));
    if (!atm) {
      console.warn(`[optionChain] ${scrip.symbol}: no ATM strike found near ${currentPrice}`);
      return { expiry: expiryStr, daysToExpiry, ivAtm: null, bidAskSpreadPct: null, strikeOI: null };
    }

    console.log(`[optionChain] ${scrip.symbol} ATM ${atm.strikePrice}: CE iv=${atm.ce.iv} bid=${atm.ce.bid} ask=${atm.ce.ask} oi=${atm.ce.oi}`);

    // IV: average of CE + PE at ATM
    const ceIV = atm.ce.iv, peIV = atm.pe.iv;
    let ivAtm = null;
    if (ceIV != null && peIV != null) ivAtm = (ceIV + peIV) / 2;
    else ivAtm = ceIV ?? peIV ?? null;

    // Bid-ask spread % on CE leg (call = what you'd buy for a long trade)
    let bidAskSpreadPct = null;
    if (atm.ce.bid != null && atm.ce.ask != null && atm.ce.ltp > 0) {
      bidAskSpreadPct = Math.round(((atm.ce.ask - atm.ce.bid) / atm.ce.ltp) * 10000) / 100;
    }

    // OI: sum of CE + PE at ATM
    const ceOI = atm.ce.oi ?? 0;
    const peOI = atm.pe.oi ?? 0;
    const strikeOI = (ceOI || peOI) ? ceOI + peOI : null;

    return { expiry: expiryStr, daysToExpiry, ivAtm, bidAskSpreadPct, strikeOI };

  } catch (err) {
    console.warn(`[optionChain] ${scrip.symbol} failed (non-fatal):`, err.message);
    return { expiry: null, daysToExpiry: null, ivAtm: null, bidAskSpreadPct: null, strikeOI: null };
  }
}

module.exports = { getOptionChainData };
