/**
 * src/optionChain.js — fills three checklist gates (volatility, theta, liquidity)
 * and provides raw chain data for the option advisor.
 *
 * Endpoints (Dhan v2):
 *   POST /v2/optionchain/expirylist
 *   POST /v2/optionchain
 *
 * Response: resp.data.oc = { "24200.000000": { ce: {...}, pe: {...} }, ... }
 * Fields used: implied_volatility, last_price, oi, previous_oi, top_bid_price, top_ask_price, greeks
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
  const res = await fetch(BASE + path, {
    method: 'POST', headers: authHeaders(), body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),   // hard 15s timeout — a stalled request must not hang the cron loop
  });
  const data = await res.json();
  if (!res.ok) throw new Error('Dhan ' + path + ' HTTP ' + res.status + ': ' + JSON.stringify(data));
  return data;
}

async function getNearestExpiry(securityId, exchangeSegment) {
  const resp = await postDhan('/optionchain/expirylist', {
    UnderlyingScrip: Number(securityId),
    UnderlyingSeg:   exchangeSegment.toUpperCase(),
  });
  const dates = resp?.data || [];
  if (!dates.length) { console.warn('[optionChain] expirylist empty for', securityId); return null; }
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const future = dates.map(d => new Date(d)).filter(d => d >= today).sort((a, b) => a - b);
  return future[0] || null;
}

function daysTo(d) {
  if (!d) return null;
  return Math.max(0, Math.ceil((d - new Date()) / (1000 * 60 * 60 * 24)));
}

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

async function getOptionChainData(scrip, currentPrice) {
  try {
    const expiry = await getNearestExpiry(scrip.security_id, scrip.exchange_segment);
    const daysToExpiry = daysTo(expiry);
    const expiryStr = expiry ? expiry.toISOString().slice(0, 10) : null;

    if (!expiryStr) return { expiry: null, daysToExpiry: null, ivAtm: null, bidAskSpreadPct: null, strikeOI: null, pcr: null, pcrRising: null, rawChain: null, underlyingLTP: null };

    const resp = await postDhan('/optionchain', {
      UnderlyingScrip: Number(scrip.security_id),
      UnderlyingSeg:   scrip.exchange_segment.toUpperCase(),
      Expiry:          expiryStr,
    });

    const priceForATM = resp?.data?.last_price || currentPrice;
    const oc = resp?.data?.oc;
    if (!oc) {
      console.warn('[optionChain] ' + scrip.symbol + ': no oc in response');
      return { expiry: expiryStr, daysToExpiry, ivAtm: null, bidAskSpreadPct: null, strikeOI: null, pcr: null, pcrRising: null, rawChain: null, underlyingLTP: null };
    }

    const atm = findATMFromOC(oc, priceForATM);
    const { ce, pe } = atm || { ce: {}, pe: {} };

    const ceIV = ce.implied_volatility != null ? Number(ce.implied_volatility) : null;
    const peIV = pe.implied_volatility != null ? Number(pe.implied_volatility) : null;
    const ivAtm = (ceIV != null && peIV != null) ? (ceIV + peIV) / 2 : ceIV ?? peIV ?? null;

    const bid = Number(ce.top_bid_price || 0), ask = Number(ce.top_ask_price || 0), ltp = Number(ce.last_price || 0);
    const bidAskSpreadPct = (bid && ask && ltp > 0) ? Math.round(((ask - bid) / ltp) * 10000) / 100 : null;

    const ceOI = Number(ce.oi || 0), peOI = Number(pe.oi || 0);
    const strikeOI = (ceOI || peOI) ? ceOI + peOI : null;

    const { pcr, pcrRising, totalCE, totalPE } = computePCR(oc);

    if (atm) console.log('[optionChain] ' + scrip.symbol + ' ATM=' + atm.strikePrice + ' expiry=' + expiryStr + ' iv=' + (ivAtm ? ivAtm.toFixed(1) : '?') + '% PCR=' + (pcr ? pcr.toFixed(2) : '?') + ' rising=' + pcrRising);

    return { expiry: expiryStr, daysToExpiry, ivAtm, bidAskSpreadPct, strikeOI, pcr, pcrRising, totalCE, totalPE, rawChain: oc, underlyingLTP: priceForATM };

  } catch (err) {
    console.warn('[optionChain] ' + scrip.symbol + ' failed (non-fatal):', err.message);
    return { expiry: null, daysToExpiry: null, ivAtm: null, bidAskSpreadPct: null, strikeOI: null, pcr: null, pcrRising: null, rawChain: null, underlyingLTP: null };
  }
}

module.exports = { getOptionChainData };
