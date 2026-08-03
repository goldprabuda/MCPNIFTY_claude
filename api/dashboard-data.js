/**
 * api/dashboard-data.js — serve cached analysis as JSON.
 *
 * Protected by DASHBOARD_SECRET env var.
 * Usage: GET /api/dashboard-data?key=<DASHBOARD_SECRET>
 *
 * Returns the latest cached analysis for all scrips, grouped by symbol.
 * The dashboard reads this every 5 minutes — no Dhan or Claude calls here.
 */
const { readCache } = require('../src/cache');

module.exports = async (req, res) => {
  // Auth check
  const secret = process.env.DASHBOARD_SECRET;
  if (secret && req.query.key !== secret) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    const rows = await readCache();

    // Group by symbol, pick the most recent mode for each
    const bySymbol = {};
    for (const row of rows) {
      if (!bySymbol[row.symbol]) {
        bySymbol[row.symbol] = {};
      }
      bySymbol[row.symbol][row.mode] = row;
    }

    // Build response: one entry per symbol with the freshest intraday/premarket data
    const scrips = Object.entries(bySymbol).map(([symbol, modes]) => {
      // prefer intraday > opening > premarket (most live)
      const data = modes.intraday || modes.opening || modes.premarket || Object.values(modes)[0];
      return {
        symbol,
        currentPrice: data.current_price,
        trend: data.trend,
        primarySignal: data.primary_signal,
        orderBlocks: data.order_blocks,
        liquidity: data.liquidity,
        premiumDiscount: data.premium_discount,
        checklist: data.checklist,
        recentEvents: data.recent_events,
        narrative: data.narrative,
        mode: data.mode,
        updatedAt: data.updated_at,
        allModes: Object.fromEntries(
          Object.entries(modes).map(([m, d]) => [m, d.updated_at])
        ),
      };
    });

    // Sort: fired signals first, then by symbol name
    scrips.sort((a, b) => {
      const aFired = a.primarySignal?.fired ? 1 : 0;
      const bFired = b.primarySignal?.fired ? 1 : 0;
      if (bFired !== aFired) return bFired - aFired;
      return a.symbol.localeCompare(b.symbol);
    });

    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({
      ok: true,
      generatedAt: new Date().toISOString(),
      count: scrips.length,
      scrips,
    });
  } catch (err) {
    console.error('dashboard-data error:', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
};
