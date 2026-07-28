/**
 * correlationGuard.js — prevents correlated scrips from all alerting as
 * if they were independent signals on the same run.
 *
 * Correlation groups (based on known co-movement, not computed dynamically):
 *   INDICES_GROUP: NIFTY + BANKNIFTY — heavily co-move; if both fire the
 *     same direction, only alert the one with the stronger checklist score.
 *   BANK_STOCKS: HDFCBANK + ICICIBANK — both PSU-adjacent banks, move together
 *     vs. rate news; same rule applies.
 *   Standalone (no suppression): RELIANCE, TCS, INFY — different sectors,
 *     sector-specific drivers, treated as genuinely independent.
 *
 * This is a heuristic, not a calculated correlation matrix. The intent is to
 * stop 4 "BUY" pushes arriving simultaneously that all say the same thing for
 * different reasons that are actually one reason (Nifty went up).
 *
 * Logic: each group can only fire ONE alert per run, for the scrip with the
 * highest checklist pass count. Others in the group get silently downgraded to
 * a digest (structure read, no push notification). On-demand /analyze is never
 * suppressed.
 */

const CORRELATION_GROUPS = [
  { name: 'indices', symbols: ['NIFTY', 'BANKNIFTY'] },
  { name: 'banks', symbols: ['HDFCBANK', 'ICICIBANK'] },
];

/**
 * Given an array of fired signals this run, returns which ones should be
 * promoted to trade alerts and which should be downgraded to digests.
 *
 * @param firedSignals - array of { symbol, checklistPassCount, direction }
 * @returns { promoted: Set<string>, downgraded: Set<string> }
 */
function applyCorrelationFilter(firedSignals) {
  const promoted = new Set(firedSignals.map(s => s.symbol));
  const downgraded = new Set();

  for (const group of CORRELATION_GROUPS) {
    const groupFired = firedSignals.filter(s => group.symbols.includes(s.symbol));
    if (groupFired.length < 2) continue; // only 1 or 0 fired, no conflict

    // all firing the same direction is the correlated case
    const directions = new Set(groupFired.map(s => s.direction));
    if (directions.size > 1) continue; // different directions — not correlated, both get through

    // same direction: keep highest checklist pass count, downgrade the rest
    const sorted = [...groupFired].sort((a, b) => (b.checklistPassCount || 0) - (a.checklistPassCount || 0));
    for (let i = 1; i < sorted.length; i++) {
      promoted.delete(sorted[i].symbol);
      downgraded.add(sorted[i].symbol);
    }
    console.log(`[correlation] ${group.name}: kept ${sorted[0].symbol}, downgraded ${sorted.slice(1).map(s => s.symbol).join(', ')} to digest (same ${[...directions][0]} direction, correlated group).`);
  }
  return { promoted, downgraded };
}

module.exports = { applyCorrelationFilter, CORRELATION_GROUPS };
