/**
 * src/dhan.js — DhanHQ Data API v2 client
 * Docs: https://dhanhq.co/docs/v2/
 *
 * Requires env vars:
 *   DHAN_ACCESS_TOKEN
 *   DHAN_CLIENT_ID
 *
 * Includes retry-with-backoff on DH-904 rate limit errors.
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

/**
 * POST with automatic retry on 429 rate-limit responses.
 * Waits backoffMs * attempt before each retry (2s, 4s, 6s by default).
 */
async function postJSON(path, body, retries = 3, backoffMs = 2000) {
  for (let attempt = 1; attempt <= retries; attempt++) {
    const res = await fetch(`${BASE_URL}${path}`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify(body),
    });

    if (res.status === 429) {
      const wait = backoffMs * attempt;
      console.warn(`[Dhan] DH-904 rate limit on attempt ${attempt}/${retries}. Waiting ${wait}ms...`);
      await sleep(wait);
      continue;
    }

    const data = await res.json();
    if (!res.ok) {
      throw new Error(`Dhan API error ${res.status}: ${JSON.stringify(data)}`);
    }
    return data;
  }
  throw new Error('Dhan API error: rate limit persisted after all retries (DH-904).');
}

/**
 * Daily historical OHLC.
 * fromDate / toDate as 'YYYY-MM-DD'.
 */
async function getDailyHistorical({ securityId, exchangeSegment, instrument, fromDate, toDate }) {
  const data = await postJSON('/charts/historical', {
    securityId,
    exchangeSegment,
    instrument,
    fromDate,
    toDate,
  });
  return normalizeCandles(data);
}

/**
 * Intraday OHLC.
 * interval in minutes: 1 | 5 | 15 | 25 | 60
 * fromDate / toDate as 'YYYY-MM-DD HH:MM:SS' or 'YYYY-MM-DD'
 */
async function getIntraday({ securityId, exchangeSegment, instrument, interval = 15, fromDate, toDate }) {
  const data = await postJSON('/charts/intraday', {
    securityId,
    exchangeSegment,
    instrument,
    interval: String(interval),
    fromDate,
    toDate,
  });
  return normalizeCandles(data);
}

/**
 * Dhan returns parallel arrays — convert to [{open,high,low,close,volume,timestamp}]
 * sorted oldest to newest.
 */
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

module.exports = { getDailyHistorical, getIntraday };
