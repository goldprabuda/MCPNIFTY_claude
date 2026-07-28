/**
 * dhan.js — thin wrapper around DhanHQ Data APIs (v2)
 * Docs: https://dhanhq.co/docs/v2/
 *
 * Requires env vars:
 *   DHAN_ACCESS_TOKEN
 *   DHAN_CLIENT_ID
 */
const BASE_URL = 'https://api.dhan.co/v2';

function headers() {
  return {
    'Content-Type': 'application/json',
    'access-token': process.env.DHAN_ACCESS_TOKEN,
    'client-id': process.env.DHAN_CLIENT_ID,
  };
}

async function postJSON(path, body) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(`Dhan API error ${res.status}: ${JSON.stringify(data)}`);
  }
  return data;
}

/** Daily historical OHLC. dates as 'YYYY-MM-DD'. */
async function getDailyHistorical({ securityId, exchangeSegment, instrument, fromDate, toDate }) {
  const data = await postJSON('/charts/historical', {
    securityId, exchangeSegment, instrument, fromDate, toDate,
  });
  return normalizeCandles(data);
}

/** Intraday OHLC. interval in minutes: 1, 5, 15, 25, 60. */
async function getIntraday({ securityId, exchangeSegment, instrument, interval = 15, fromDate, toDate }) {
  const data = await postJSON('/charts/intraday', {
    securityId, exchangeSegment, instrument, interval: String(interval), fromDate, toDate,
  });
  return normalizeCandles(data);
}

/** Dhan returns parallel arrays; convert to an array of candle objects sorted oldest->newest. */
function normalizeCandles(raw) {
  const { open, high, low, close, volume, timestamp } = raw;
  const n = (open || []).length;
  const candles = [];
  for (let i = 0; i < n; i++) {
    candles.push({
      open: open[i], high: high[i], low: low[i], close: close[i],
      volume: volume ? volume[i] : 0,
      timestamp: timestamp ? timestamp[i] : null,
    });
  }
  return candles;
}

/** Full option chain for an expiry: strikes with CE/PE OI, IV, LTP, volume, greeks. */
async function getOptionChain({ underlyingScrip, underlyingSeg, expiry }) {
  return postJSON('/optionchain', { UnderlyingScrip: underlyingScrip, UnderlyingSeg: underlyingSeg, Expiry: expiry });
}

/** List of available expiries for an underlying (needed to pick "nearest" / a specific date). */
async function getExpiryList({ underlyingScrip, underlyingSeg }) {
  return postJSON('/optionchain/expirylist', { UnderlyingScrip: underlyingScrip, UnderlyingSeg: underlyingSeg });
}

/** Live quote (LTP, bid/ask depth, volume) for one or more securities — used for the liquidity check. */
async function getQuote({ exchangeSegment, securityIds }) {
  return postJSON('/marketfeed/quote', { [exchangeSegment]: securityIds });
}

module.exports = { getDailyHistorical, getIntraday, getOptionChain, getExpiryList, getQuote };
