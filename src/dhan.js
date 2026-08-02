/**
 * src/dhan.js — DhanHQ Data API v2 client
 * Docs: https://dhanhq.co/docs/v2/
 *
 * Requires env vars:
 *   DHAN_ACCESS_TOKEN
 *   DHAN_CLIENT_ID
 *
 * IMPORTANT: exchangeSegment and instrument must be UPPERCASE for Dhan API.
 * We enforce this here so lowercase values in Supabase never cause DH-905.
 */

const BASE_URL = 'https://api.dhan.co/v2';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function headers() {
  return {
    'Content-Type': 'application/json',
    'access-token': process.env.DHAN_ACCESS_TOKEN,
    'client-id': process.env.DHAN_CLIENT_ID,
  };
}

async function postJSON(path, body, retries = 3, backoffMs = 2000) {
  for (let attempt = 1; attempt <= retries; attempt++) {
    const res = await fetch(`${BASE_URL}${path}`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify(body),
    });

    if (res.status === 429) {
      const wait = backoffMs * attempt;
      console.warn(`[Dhan] rate limit attempt ${attempt}/${retries}, waiting ${wait}ms...`);
      await sleep(wait);
      continue;
    }

    const data = await res.json();
    if (!res.ok) {
      console.error('[Dhan] failed request body:', JSON.stringify(body));
      console.error('[Dhan] error response:', JSON.stringify(data));
      throw new Error(`Dhan API error ${res.status}: ${JSON.stringify(data)}`);
    }
    return data;
  }
  throw new Error('Dhan API error: rate limit after all retries (DH-904).');
}

/**
 * Daily historical OHLC.
 * fromDate / toDate as 'YYYY-MM-DD'.
 */
async function getDailyHistorical({ securityId, exchangeSegment, instrument, fromDate, toDate }) {
  const body = {
    securityId: String(securityId),
    exchangeSegment: exchangeSegment.toUpperCase(),   // Dhan requires uppercase
    instrument: instrument.toUpperCase(),              // Dhan requires uppercase
    fromDate,
    toDate,
  };
  console.log(`[Dhan] historical ${body.instrument}/${body.exchangeSegment} id=${securityId} ${fromDate}→${toDate}`);
  const data = await postJSON('/charts/historical', body);
  return normalizeCandles(data);
}

/**
 * Intraday OHLC.
 * interval in minutes: 1 | 5 | 15 | 25 | 60
 */
async function getIntraday({ securityId, exchangeSegment, instrument, interval = 15, fromDate, toDate }) {
  const body = {
    securityId: String(securityId),
    exchangeSegment: exchangeSegment.toUpperCase(),   // Dhan requires uppercase
    instrument: instrument.toUpperCase(),              // Dhan requires uppercase
    interval: String(interval),
    fromDate,
    toDate,
  };
  console.log(`[Dhan] intraday ${body.instrument}/${body.exchangeSegment} id=${securityId} ${interval}m`);
  const data = await postJSON('/charts/intraday', body);
  return normalizeCandles(data);
}

/**
 * Minimal test call — 7 days of data.
 * Used by the /testdhan Telegram command.
 */
async function testHistorical({ securityId, exchangeSegment, instrument }) {
  const toDate = new Date().toISOString().slice(0, 10);
  const fromDate = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const body = {
    securityId: String(securityId),
    exchangeSegment: exchangeSegment.toUpperCase(),
    instrument: instrument.toUpperCase(),
    fromDate,
    toDate,
  };
  console.log('[Dhan] testHistorical body:', JSON.stringify(body));
  const res = await fetch(`${BASE_URL}/charts/historical`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(body),
  });
  const data = await res.json();
  return { status: res.status, body: data, requestBody: body };
}

function normalizeCandles(raw) {
  const { open, high, low, close, volume, timestamp } = raw;
  const n = (open || []).length;
  const candles = [];
  for (let i = 0; i < n; i++) {
    candles.push({
      open: open[i],
      high: high[i],
      low: low[i],
      close: close[i],
      volume: volume ? volume[i] : 0,
      timestamp: timestamp ? timestamp[i] : null,
    });
  }
  return candles;
}

module.exports = { getDailyHistorical, getIntraday, testHistorical };
