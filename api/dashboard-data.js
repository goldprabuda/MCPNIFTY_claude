/**
 * api/dashboard-data.js — serve cached analysis as JSON.
 * Protected by DASHBOARD_SECRET env var.
 * GET /api/dashboard-data?key=<secret>
 */
res.setHeader('Access-Control-Allow-Origin', '*');
const { readCache } = require('../src/cache');

module.exports = async (req, res) => {
  const secret = process.env.DASHBOARD_SECRET;
  if (secret && req.query.key !== secret) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    const rows = await readCache();

    // Group by symbol, pick freshest mode for each
    const bySymbol = {};
    for (const row of rows) {
      if (!bySymbol[row.symbol]) bySymbol[row.symbol] = {};
      bySymbol[row.symbol][row.mode] = row;
    }

    const scrips = Object.entries(bySymbol).map(([symbol, modes]) => {
      const data = modes.intraday || modes.opening || modes.premarket || Object.values(modes)[0];
      const signal = data.primary_signal;
      return {
        symbol,
        currentPrice:    data.current_price,
        trend:           data.trend,
        signal,                               // full signal engine output
        orderBlocks:     data.order_blocks,
        liquidity:       data.liquidity,
        premiumDiscount: data.premium_discount,
        checklist:       data.checklist,
        recentEvents:    data.recent_events,
        narrative:       data.narrative,
        mode:            data.mode,
        updatedAt:       data.updated_at,
        allModes:        Object.fromEntries(Object.entries(modes).map(([m, d]) => [m, d.updated_at])),
      };
    });

    // Sort: fired signals first, then by symbol
    scrips.sort((a, b) => {
      const af = a.signal?.fired ? 1 : 0, bf = b.signal?.fired ? 1 : 0;
      if (bf !== af) return bf - af;
      return a.symbol.localeCompare(b.symbol);
    });

    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ ok: true, generatedAt: new Date().toISOString(), count: scrips.length, scrips });
  } catch (err) {
    console.error('dashboard-data error:', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
};
