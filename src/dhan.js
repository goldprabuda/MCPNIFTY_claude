/**
 * src/dhan.js — DhanHQ Data API v2 client.
 * Requires: DHAN_ACCESS_TOKEN, DHAN_CLIENT_ID
 *
 * FIX (Aug 2026): Dhan tightened validation on /charts/historical and
 * /charts/intraday — requests now need expiryCode and oi explicitly
 * present in the body, even though docs describe them as "optional".
 * Omitting them now returns DH-905 "Missing required fields" on every
 * request, for every symbol — confirmed as a known issue other Dhan API
 * users hit around June 2026, not specific to this codebase.
 */

const BASE_URL = 'https://api.dhan.co/v2';
const FETCH_TIMEOUT_MS = 15000;
const sleep = ms => new Promise(r => setTimeout(r, ms));

function headers() {
  return {
    'Content-Type': 'application/json',
    'access-token': process.env.DHAN_ACCESS_TOKEN,
    'client-id':    process.env.DHAN_CLIENT_ID,
  };
}

async function postJSON(path, body, retries = 3, backoffMs = 2000) {
  for (let attempt = 1; attempt <= retries; attempt++) {
    let res;
    try {
      res = await fetch(BASE_URL + path, {
        method: 'POST', headers: headers(), body: JSON.stringify(body),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch (err) {
      if (attempt === retries) throw new Error('Dhan ' + path + ' failed after ' + retries + ' attempts: ' + err.message);
      const wait = backoffMs * attempt;
      console.warn('[Dhan] ' + path + ' network error attempt ' + attempt + '/' + retries + ' (' + err.message + '), retrying in ' + wait + 'ms...');
      await sleep(wait);
      continue;
    }

    if (res.status === 429) {
      const wait = backoffMs * attempt;
      console.warn('[Dhan] rate limit attempt ' + attempt + '/' + retries + ', waiting ' + wait + 'ms...');
      await sleep(wait);
      continue;
    }

    const data = await res.json();
    if (!res.ok) {
      console.error('[Dhan] failed body:', JSON.stringify(body));
      console.error('[Dhan] error response:', JSON.stringify(data));
      throw new Error('Dhan API error ' + res.status + ': ' + JSON.stringify(data));
    }
    return data;
  }
  throw new Error('Dhan API error: rate limit after all retries (DH-904).');
}

function normalizeCandles(raw) {
  const { open, high, low, close, volume, timestamp } = raw;
  const n = (open || []).length;
  const candles = [];
  for (let i = 0; i < n; i++) {
    candles.push({ open: open[i], high: high[i], low: low[i], close: close[i], volume: volume ? volume[i] : 0, timestamp: timestamp ? timestamp[i] : null });
  }
  return candles;
}

async function getDailyHistorical({ securityId, exchangeSegment, instrument, fromDate, toDate }) {
  const body = {
    securityId: String(securityId),
    exchangeSegment: exchangeSegment.toUpperCase(),
    instrument: instrument.toUpperCase(),
    expiryCode: 0,      // now required explicitly, even for non-derivative instruments
    oi: false,          // now required explicitly
    fromDate, toDate,
  };
  console.log('[Dhan] historical ' + body.instrument + '/' + body.exchangeSegment + ' id=' + securityId + ' ' + fromDate + '->' + toDate);
  return normalizeCandles(await postJSON('/charts/historical', body));
}

async function getIntraday({ securityId, exchangeSegment, instrument, interval = 15, fromDate, toDate }) {
  const body = {
    securityId: String(securityId),
    exchangeSegment: exchangeSegment.toUpperCase(),
    instrument: instrument.toUpperCase(),
    interval: String(interval),
    oi: false,          // now required explicitly
    fromDate, toDate,
  };
  console.log('[Dhan] intraday ' + body.instrument + '/' + body.exchangeSegment + ' id=' + securityId + ' ' + interval + 'm');
  return normalizeCandles(await postJSON('/charts/intraday', body));
}

async function testHistorical({ securityId, exchangeSegment, instrument }) {
  const toDate   = new Date().toISOString().slice(0, 10);
  const fromDate = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
  const body = {
    securityId: String(securityId),
    exchangeSegment: exchangeSegment.toUpperCase(),
    instrument: instrument.toUpperCase(),
    expiryCode: 0,
    oi: false,
    fromDate, toDate,
  };
  console.log('[Dhan] testHistorical body:', JSON.stringify(body));
  const res  = await fetch(BASE_URL + '/charts/historical', { method: 'POST', headers: headers(), body: JSON.stringify(body), signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  const data = await res.json();
  return { status: res.status, body: data, requestBody: body };
}

module.exports = { getDailyHistorical, getIntraday, testHistorical };
