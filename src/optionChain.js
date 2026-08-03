/**
 * src/optionChain.js — option chain data for the three checklist gates
 * previously always "unknown": volatility, theta, liquidity.
 *
 * Falls back gracefully — returns null for any field it can't extract,
 * so gates degrade to "unknown" rather than crashing.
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

async function getNearestExpiry(securityId, exchangeSegment) {
  const resp = await postDhan('/v2/expirylist', {
    UnderlyingScrip: Number(securityId),
    UnderlyingSeg: exchangeSegment.toUpperCase(),
  });
  const dates = resp?.data || resp?.expiryList || [];
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const future = dates.map(d => new Date(d)).filter(d => d >= today).sort((a, b) => a - b);
  return future[0] || null;
}

function daysTo(d) {
  if (!d) return null;
  return Math.max(0, Math.ceil((d - new Date()) / (1000 * 60 * 60 * 24)));
}

function findATM(chain, currentPrice) {
  if (!chain?.length || !currentPrice) return null;
  return chain.reduce((best, row) => {
    const sp = row.strike_price ?? row.strikePrice ?? row.STRIKE_PRICE;
    if (sp == null) return best;
    const diff = Math.abs(sp - currentPrice);
    const bestSp = best ? (best.strike_price ?? best.strikePrice ?? 0) : 0;
    return !best || diff < Math.abs(bestSp - currentPrice) ? row : best;
  }, null);
}

function val(obj, ...keys) {
  for (const k of keys) if (obj?.[k] != null) return obj[k];
  return null;
}

function normalizeLeg(leg) {
  if (!leg) return { ltp: null, oi: null, bid: null, ask: null, iv: null };
  return {
    ltp:    val(leg, 'ltp', 'last_price', 'lastTradedPrice', 'lastPrice'),
    oi:     val(leg, 'oi', 'open_interest', 'openInterest', 'OI'),
    bid:    val(leg, 'bid_price', 'bidPrice', 'bid'),
    ask:    val(leg, 'ask_price', 'askPrice', 'ask'),
    iv:     val(leg, 'iv', 'implied_volatility', 'impliedVolatility', 'IV'),
    volume: val(leg, 'volume', 'vol', 'tradedVolume'),
  };
}

function normalizeRow(row) {
  if (!row) return null;
  const ce = normalizeLeg(row.CE ?? row.call_CE ?? row.callData ?? row.callOption);
  const pe = normalizeLeg(row.PE ?? row.put_PE ?? row.putData  ?? row.putOption);
  return { strikePrice: val(row, 'strike_price', 'strikePrice', 'STRIKE_PRICE'), ce, pe };
}

async function getOptionChainData(scrip, currentPrice) {
  try {
    const expiry = await getNearestExpiry(scrip.security_id, scrip.exchange_segment);
    const daysToExpiry = daysTo(expiry);
    const expiryStr = expiry ? expiry.toISOString().slice(0, 10) : null;

    if (!expiryStr) {
      return { expiry: null, daysToExpiry: null, ivAtm: null, bidAskSpreadPct: null, strikeOI: null };
    }

    const resp = await postDhan('/v2/optionchain', {
      UnderlyingScrip: Number(scrip.security_id),
      UnderlyingSeg: scrip.exchange_segment.toUpperCase(),
      Expiry: expiryStr,
    });

    const chain = Array.isArray(resp?.data) ? resp.data : Array.isArray(resp) ? resp : [];
    const atm = normalizeRow(findATM(chain, currentPrice));

    let ivAtm = null;
    let bidAskSpreadPct = null;
    let strikeOI = null;

    if (atm) {
      const ceIV = atm.ce.iv, peIV = atm.pe.iv;
      if (ceIV != null && peIV != null) ivAtm = (ceIV + peIV) / 2;
      else ivAtm = ceIV ?? peIV ?? null;

      if (atm.ce.bid != null && atm.ce.ask != null && atm.ce.ltp > 0) {
        bidAskSpreadPct = Math.round(((atm.ce.ask - atm.ce.bid) / atm.ce.ltp) * 10000) / 100;
      }

      const ceOI = atm.ce.oi ?? 0, peOI = atm.pe.oi ?? 0;
      if (ceOI || peOI) strikeOI = ceOI + peOI;
    }

    return { expiry: expiryStr, daysToExpiry, ivAtm, bidAskSpreadPct, strikeOI };

  } catch (err) {
    console.warn(`[optionChain] ${scrip.symbol}: ${err.message}`);
    return { expiry: null, daysToExpiry: null, ivAtm: null, bidAskSpreadPct: null, strikeOI: null };
  }
}

module.exports = { getOptionChainData };
