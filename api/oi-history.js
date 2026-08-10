/**
 * api/oi-history.js — returns today's captured OI history for one strike+leg.
 * GET /api/oi-history?symbol=NIFTY&strike=24550&type=CE&key=SECRET
 */
const { getStrikeHistory } = require('../src/oiSnapshotStore');

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const secret = process.env.DASHBOARD_SECRET;
  if (secret && req.query.key !== secret) return res.status(401).json({ error: 'Unauthorized' });

  const symbol = (req.query.symbol || '').toUpperCase();
  const strike = parseFloat(req.query.strike);
  const type   = (req.query.type || '').toUpperCase();

  if (!symbol || isNaN(strike) || !['CE', 'PE'].includes(type)) {
    return res.status(400).json({ error: 'symbol, strike, and type (CE/PE) params required' });
  }

  try {
    const rows = await getStrikeHistory(symbol, strike, type);
    const points = rows.map(r => ({
      time: r.created_at,
      timeIST: new Date(r.created_at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false, hour: '2-digit', minute: '2-digit' }),
      oi: r.oi,
      ltp: r.ltp,
    }));

    // Compute change from previous point for each row
    for (let i = 1; i < points.length; i++) {
      points[i].oiChange = points[i].oi - points[i-1].oi;
    }

    return res.status(200).json({ symbol, strike, optionType: type, count: points.length, points });
  } catch (err) {
    console.error('[oi-history]', err.message);
    return res.status(500).json({ error: err.message });
  }
};
