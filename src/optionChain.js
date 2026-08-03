/**
 * src/optionChain.js — fills the three checklist gates that were "unknown":
 *   volatility (raw IV%), theta (days to expiry), liquidity (bid-ask, OI)
 *
 * Endpoints confirmed from official Dhan v2 documentation:
 *   POST https://api.dhan.co/v2/optionchain/expirylist  ← expiry list
 *   POST https://api.dhan.co/v2/optionchain             ← option chain
 *
 * Response format (from docs):
 *   resp.data.last_price  → underlying LTP
 *   resp.data.oc          → object keyed by strike string e.g. "24200.000000"
 *     each strike: { ce: { implied_volatility, last_price, oi,
 *                           top_bid_price, top_ask_price, volume, greeks },
 *                    pe: { ... } }
 *
 * Rate limit: 1 unique request per 3 seconds (Dhan docs).
 */

const BASE = 'https://api.dhan.co/v2';

function authHeaders() {
  return {
    'Content-Type': 'application/json',
    'access-token': process.env.DHAN_ACCESS_TOKEN,
    'client-id':    process.env.DHAN_CLIENT_ID,
  };
}

async function postDhan(path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`Dhan ${path} HTTP ${res.status}: ${JSON.stringify(data)}`);
  return data;
}

// ── Expiry list ──────────────────────────────────────────────────────────────

async function getNearestExpiry(securityId, exchangeSegment) {
  const resp = await postDhan('/optionchain/expirylist', {
    UnderlyingScrip: Number(securityId),
    UnderlyingSeg: exchangeSegment.toUpperCase(),
  });

  const dates = resp?.data || [];
  if (!dates.length) {
    console.warn(`[optionChain] expirylist returned no dates for ${securityId}:`, JSON.stringify(resp));
    return null;
  }

  const today = new Date(); today.setHours(0, 0, 0, 0);
  const future = dates
    .map(d => new Date(d))
    .filter(d => d >= today)
    .sort((a, b) => a - b);

  return future[0] || null;
}

function daysTo(d) {
  if (!d) return null;
  return Math.max(0, Math.ceil((d - new Date()) / (1000 * 60 * 60 * 24)));
}

// ── Option chain parsing ─────────────────────────────────────────────────────

/**
 * Dhan returns oc as a dictionary: { "24200.000000": { ce: {...}, pe: {...} } }
 * Convert to a sorted array and find the strike closest to currentPrice.
 */
function findATMFromOC(oc, currentPrice) {
  if (!oc || typeof oc !== 'object') return null;

  let bestStrikeKey = null;
  let bestDiff = Infinity;

  for (const strikeKey of Object.keys(oc)) {
    const strike = parseFloat(strikeKey);
    if (isNaN(strike)) continue;
    const diff = Math.abs(strike - currentPrice);
    if (diff < bestDiff) { bestDiff = diff; bestStrikeKey = strikeKey; }
  }

  if (!bestStrikeKey) return null;

  const row = oc[bestStrikeKey];
  return {
    strikePrice: parseFloat(bestStrikeKey),
    ce: row?.ce || {},
    pe: row?.pe || {},
  };
}

// ── Main export ───────────────────────────────────────────────────────────────

/**
 * @param scrip        - watchlist row (security_id, exchange_segment, instrument, symbol)
 * @param currentPrice - latest close price, used to find the ATM strike
 */
async function getOptionChainData(scrip, currentPrice) {
  try {
    const expiry = await getNearestExpiry(scrip.security_id, scrip.exchange_segment);
    const daysToExpiry = daysTo(expiry);
    const expiryStr = expiry ? expiry.toISOString().slice(0, 10) : null;

    if (!expiryStr) {
      return { expiry: null, daysToExpiry: null, ivAtm: null, bidAskSpreadPct: null, strikeOI: null };
    }

    const resp = await postDhan('/optionchain', {
      UnderlyingScrip: Number(scrip.security_id),
      UnderlyingSeg: scrip.exchange_segment.toUpperCase(),
      Expiry: expiryStr,
    });

    // Use underlying LTP from option chain response if available
    const underlyingLTP = resp?.data?.last_price;
    const priceForATM = underlyingLTP || currentPrice;

    const oc = resp?.data?.oc;
    if (!oc) {
      console.warn(`[optionChain] ${scrip.symbol}: no oc in response. Keys:`, Object.keys(resp?.data || {}));
      return { expiry: expiryStr, daysToExpiry, ivAtm: null, bidAskSpreadPct: null, strikeOI: null };
    }

    const atm = findATMFromOC(oc, priceForATM);
    if (!atm) {
      console.warn(`[optionChain] ${scrip.symbol}: ATM not found near ${priceForATM}`);
      return { expiry: expiryStr, daysToExpiry, ivAtm: null, bidAskSpreadPct: null, strikeOI: null };
    }

    const { ce, pe } = atm;
    console.log(`[optionChain] ${scrip.symbol} ATM ${atm.strikePrice} iv_ce=${ce.implied_volatility} bid=${ce.top_bid_price} ask=${ce.top_ask_price} oi=${ce.oi}`);

    // IV: average of CE and PE implied volatility at ATM
    const ceIV = ce.implied_volatility != null ? Number(ce.implied_volatility) : null;
    const peIV = pe.implied_volatility != null ? Number(pe.implied_volatility) : null;
    let ivAtm = null;
    if (ceIV != null && peIV != null) ivAtm = (ceIV + peIV) / 2;
    else ivAtm = ceIV ?? peIV ?? null;

    // Bid-ask spread % on CE leg (most liquid for directional call trades)
    let bidAskSpreadPct = null;
    const bid = ce.top_bid_price != null ? Number(ce.top_bid_price) : null;
    const ask = ce.top_ask_price != null ? Number(ce.top_ask_price) : null;
    const ltp = ce.last_price    != null ? Number(ce.last_price)    : null;
    if (bid != null && ask != null && ltp > 0) {
      bidAskSpreadPct = Math.round(((ask - bid) / ltp) * 10000) / 100;
    }

    // OI: sum CE + PE at ATM
    const ceOI = ce.oi != null ? Number(ce.oi) : 0;
    const peOI = pe.oi != null ? Number(pe.oi) : 0;
    const strikeOI = (ceOI || peOI) ? ceOI + peOI : null;

    return { expiry: expiryStr, daysToExpiry, ivAtm, bidAskSpreadPct, strikeOI };

  } catch (err) {
    console.warn(`[optionChain] ${scrip.symbol} failed (non-fatal):`, err.message);
    return { expiry: null, daysToExpiry: null, ivAtm: null, bidAskSpreadPct: null, strikeOI: null };
  }
}

module.exports = { getOptionChainData };
