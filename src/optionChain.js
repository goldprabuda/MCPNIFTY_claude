/**
 * src/optionChain.js — fills three checklist gates:
 *   volatility (raw IV%), theta (days to expiry), liquidity (bid-ask, OI)
 *   + PCR-based OI direction (proxy for 5m futures COI direction)
 *
 * Endpoints (confirmed from Dhan v2 docs):
 *   POST /v2/optionchain/expirylist  — expiry dates
 *   POST /v2/optionchain             — full chain with OI, greeks, bid/ask
 *
 * Response: resp.data.oc is an object keyed by strike string "24200.000000"
 * Each strike: { ce: { implied_volatility, last_price, oi, previous_oi,
 *                       top_bid_price, top_ask_price, ... }, pe: { ... } }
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
    console.warn(`[optionChain] expirylist empty for ${securityId}:`, JSON.stringify(resp));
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

// ── ATM detection ────────────────────────────────────────────────────────────

function findATMFromOC(oc, currentPrice) {
  if (!oc || typeof oc !== 'object') return null;
  let bestKey = null, bestDiff = Infinity;
  for (const key of Object.keys(oc)) {
    const diff = Math.abs(parseFloat(key) - currentPrice);
    if (diff < bestDiff) { bestDiff = diff; bestKey = key; }
  }
  if (!bestKey) return null;
  return { strikePrice: parseFloat(bestKey), ce: oc[bestKey]?.ce || {}, pe: oc[bestKey]?.pe || {} };
}

// ── PCR-based OI direction ───────────────────────────────────────────────────
//
// Put-Call Ratio (PCR) = Total PE OI / Total CE OI across ALL strikes.
// PCR direction combined with price trend gives a proxy for futures COI:
//
//   Price UP  + PCR falling = Long buildup  (real bullish — calls > puts, longs adding)
//   Price UP  + PCR rising  = Short covering (price up but hedging increasing — caution)
//   Price DOWN + PCR rising  = Short buildup (real bearish — puts > calls, shorts adding)
//   Price DOWN + PCR falling = Long unwinding (price down but hedging easing — weak move)
//
// This uses OPTION CHAIN OI, not futures OI. It's a proxy, not identical to
// 5-min futures COI, but it's derived from the same data we already fetch and
// reflects real positional intent of market participants.

function computePCR(oc) {
  let totalCE = 0, totalPE = 0, prevCE = 0, prevPE = 0;
  for (const row of Object.values(oc)) {
    totalCE += Number(row?.ce?.oi          || 0);
    totalPE += Number(row?.pe?.oi          || 0);
    prevCE  += Number(row?.ce?.previous_oi || 0);
    prevPE  += Number(row?.pe?.previous_oi || 0);
  }
  const pcr     = totalCE > 0 ? totalPE / totalCE : null;
  const prevPcr = prevCE  > 0 ? prevPE  / prevCE  : null;
  const pcrRising = (pcr != null && prevPcr != null) ? pcr > prevPcr : null;
  return { pcr, prevPcr, pcrRising, totalCE, totalPE };
}

// ── Main export ───────────────────────────────────────────────────────────────

async function getOptionChainData(scrip, currentPrice) {
  try {
    const expiry = await getNearestExpiry(scrip.security_id, scrip.exchange_segment);
    const daysToExpiry = daysTo(expiry);
    const expiryStr = expiry ? expiry.toISOString().slice(0, 10) : null;

    if (!expiryStr) {
      return { expiry: null, daysToExpiry: null, ivAtm: null, bidAskSpreadPct: null,
               strikeOI: null, pcr: null, pcrRising: null };
    }

    const resp = await postDhan('/optionchain', {
      UnderlyingScrip: Number(scrip.security_id),
      UnderlyingSeg: scrip.exchange_segment.toUpperCase(),
      Expiry: expiryStr,
    });

    const priceForATM = resp?.data?.last_price || currentPrice;
    const oc = resp?.data?.oc;
    if (!oc) {
      console.warn(`[optionChain] ${scrip.symbol}: no oc in response`);
      return { expiry: expiryStr, daysToExpiry, ivAtm: null, bidAskSpreadPct: null,
               strikeOI: null, pcr: null, pcrRising: null };
    }

    // ATM data
    const atm = findATMFromOC(oc, priceForATM);
    const { ce, pe } = atm || { ce: {}, pe: {} };

    // IV: average ATM CE + PE
    const ceIV = ce.implied_volatility != null ? Number(ce.implied_volatility) : null;
    const peIV = pe.implied_volatility != null ? Number(pe.implied_volatility) : null;
    const ivAtm = (ceIV != null && peIV != null) ? (ceIV + peIV) / 2 : ceIV ?? peIV ?? null;

    // Bid-ask spread % on CE
    const bid = Number(ce.top_bid_price || 0), ask = Number(ce.top_ask_price || 0);
    const ltp = Number(ce.last_price || 0);
    const bidAskSpreadPct = (bid && ask && ltp > 0)
      ? Math.round(((ask - bid) / ltp) * 10000) / 100
      : null;

    // OI at ATM
    const ceOI = Number(ce.oi || 0), peOI = Number(pe.oi || 0);
    const strikeOI = (ceOI || peOI) ? ceOI + peOI : null;

    // PCR across ALL strikes (for OI direction gate)
    const { pcr, pcrRising, totalCE, totalPE } = computePCR(oc);

    if (atm) {
      console.log(`[optionChain] ${scrip.symbol} expiry=${expiryStr} ATM=${atm.strikePrice} ` +
        `iv=${ivAtm?.toFixed(1)}% spread=${bidAskSpreadPct}% PCR=${pcr?.toFixed(2)} pcrRising=${pcrRising}`);
    }

    return { expiry: expiryStr, daysToExpiry, ivAtm, bidAskSpreadPct, strikeOI,
             pcr, pcrRising, totalCE, totalPE, rawChain: oc };

  } catch (err) {
    console.warn(`[optionChain] ${scrip.symbol} failed (non-fatal):`, err.message);
    return { expiry: null, daysToExpiry: null, ivAtm: null, bidAskSpreadPct: null,
             strikeOI: null, pcr: null, pcrRising: null, rawChain: null };
  }
}

module.exports = { getOptionChainData };
