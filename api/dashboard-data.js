/**
 * api/dashboard-data.js — serve cached analysis as JSON.
 * Wrapped in try-catch so any crash returns readable JSON, not a 500 HTML page.
 */
const { readCache } = require('../src/cache');

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Content-Type', 'application/json');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const secret = process.env.DASHBOARD_SECRET;
  if (secret && req.query.key !== secret) {
    return res.status(401).json({ ok: false, error: 'Unauthorized' });
  }

  try {
    const rows = await readCache();

    // Group by symbol, newest mode wins
    const bySymbol = {};
    for (const row of rows) {
      if (!bySymbol[row.symbol]) bySymbol[row.symbol] = {};
      bySymbol[row.symbol][row.mode] = row;
    }

    const scrips = Object.entries(bySymbol).map(([symbol, modes]) => {
      try {
        const data = modes.intraday || modes.opening || modes.premarket || Object.values(modes)[0];
        if (!data) return null;
        return {
          symbol,
          currentPrice:    data.current_price    ?? null,
          trend:           data.trend            ?? null,
          signal:          data.primary_signal   ?? null,
          orderBlocks:     data.order_blocks     ?? null,
          liquidity:       data.liquidity        ?? null,
          premiumDiscount: data.premium_discount ?? null,
          checklist:       data.checklist        ?? null,
          recentEvents:    data.recent_events    ?? null,
          narrative:       data.narrative        ?? null,
          mode:            data.mode,
          updatedAt:       data.updated_at,
          allModes:        Object.fromEntries(
            Object.entries(modes).map(([m, d]) => [m, d.updated_at])
          ),
        };
      } catch (rowErr) {
        console.error('[dashboard-data] row error for ' + symbol + ':', rowErr.message);
        return { symbol, error: rowErr.message };
      }
    }).filter(Boolean);

    // Fired signals first, then alphabetical
    scrips.sort((a, b) => {
      const af = a.signal?.fired ? 1 : 0;
      const bf = b.signal?.fired ? 1 : 0;
      if (bf !== af) return bf - af;
      return a.symbol.localeCompare(b.symbol);
    });

    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({
      ok: true,
      generatedAt: new Date().toISOString(),
      count: scrips.length,
      scrips,
    });

  } catch (err) {
    console.error('[dashboard-data] CRASH:', err.message, err.stack);
    return res.status(500).json({
      ok: false,
      error: err.message,
      stack: err.stack?.split('\n').slice(0, 4).join(' | '),
    });
  }
};
