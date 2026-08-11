/**
 * api/oi-strike-history.js — combined CE+PE history for one strike.
 * GET /api/oi-strike-history?symbol=NIFTY&strike=24550&key=SECRET
 *
 * Returns both legs merged by timestamp, plus local PCR (PE OI / CE OI)
 * at that specific strike over the day — different from, and more
 * granular than, the whole-chain PCR shown elsewhere.
 */
const { getCombinedStrikeHistory } = require('../src/oiSnapshotStore');

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const secret = process.env.DASHBOARD_SECRET;
  if (secret && req.query.key !== secret) return res.status(401).json({ error: 'Unauthorized' });

  const symbol = (req.query.symbol || '').toUpperCase();
  const strike = parseFloat(req.query.strike);

  if (!symbol || isNaN(strike)) {
    return res.status(400).json({ error: 'symbol and strike params required' });
  }

  try {
    const merged = await getCombinedStrikeHistory(symbol, strike);
    const points = merged.map(m => ({
      time: m.time,
      timeIST: new Date(m.time).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false, hour: '2-digit', minute: '2-digit' }),
      ceOI: m.ce.oi, ceLtp: m.ce.ltp, ceDelta: m.ce.delta,
      peOI: m.pe.oi, peLtp: m.pe.ltp, peDelta: m.pe.delta,
      localPCR: m.localPCR,
    }));

    // Change from previous point, for each tracked value
    for (let i = 1; i < points.length; i++) {
      points[i].ceOIChangePct = points[i-1].ceOI ? Math.round(((points[i].ceOI - points[i-1].ceOI) / points[i-1].ceOI) * 1000) / 10 : null;
      points[i].peOIChangePct = points[i-1].peOI ? Math.round(((points[i].peOI - points[i-1].peOI) / points[i-1].peOI) * 1000) / 10 : null;
    }

    return res.status(200).json({ symbol, strike, count: points.length, points });
  } catch (err) {
    console.error('[oi-strike-history]', err.message);
    return res.status(500).json({ error: err.message });
  }
};
