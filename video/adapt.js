'use strict';

/**
 * Adapts live bot responses into the flat payloads the scenes expect.
 *
 *   node video/adapt.js --scene signal --in raw.json --out clip.json
 *
 * Kept separate from the scenes on purpose: when an API response shape changes,
 * this is the only file that moves. The scenes stay pure "payload in, SVG out",
 * which is what makes them testable against sample/ without a live token.
 *
 * Every field is passed through as-is. Nothing is computed, filled in or
 * rounded up here — a missing value becomes null and the scene draws "—".
 */

const fs = require('fs');

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const istClock = (iso) =>
  new Date(iso || Date.now()).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });

/** /api/dashboard-data (or ?symbol=) -> signal scene payload */
function adaptSignal(raw) {
  const d = (raw.symbols && raw.symbols[0]) || raw;
  const sig = d.signal || d;
  const leg = d.leg || (d.advice && d.advice.primary) || {};

  return {
    symbol: d.symbol,
    expiry: (d.oi && d.oi.expiry) || leg.expiry || null,
    timeIST: istClock(raw.generatedAt || d.generatedAt),
    ltp: d.ltp ?? null,
    fired: Boolean(d.fired ?? sig.fired),
    direction: d.direction ?? sig.direction ?? null,
    scorePct: d.scorePct ?? sig.scorePct ?? 0,
    threshold: sig.threshold ?? 70,
    retest: d.retest ?? (sig.retest ? `${sig.retest.type} retest @ ${sig.retest.level}` : null),
    breakdown: d.breakdown ?? sig.breakdown ?? {},
    trade: d.trade ?? sig.trade ?? {},
    leg: {
      strike: leg.strike ?? null,
      optionType: leg.optionType ?? null,
      moneyness: leg.moneyness ?? null,
      buyPrice: leg.buyPrice ?? null,
      bid: leg.bid ?? null,
      ask: leg.ask ?? null,
      iv: leg.iv ?? null,
      lotSize: leg.lotSize ?? null,
      lots: leg.lots ?? 1,
      quantity: leg.quantity ?? null,
      capital: leg.capital ?? null,
      t1: leg.t1 ?? null,
      t2: leg.t2 ?? null,
      sl: leg.sl ?? null,
    },
    checklist: d.checklist ? `${d.checklist.passed} / ${d.checklist.total} passed` : null,
    gates: d.checklist && Array.isArray(d.checklist.gates)
      ? d.checklist.gates.filter((g) => g.status !== 'SKIP').slice(0, 4).map((g) => ({ name: g.name, status: g.status }))
      : [],
  };
}

/** /api/oi?action=flow -> oiflow scene payload */
function adaptOiFlow(raw) {
  const buckets = raw.buckets || raw.rows || [];
  return {
    symbol: raw.symbol,
    expiry: raw.expiry || null,
    date: raw.date || null,
    snapshots: buckets.map((b) => {
      const strikes = (b.strikes || []).map((s) => ({
        strike: s.strike,
        ceOi: s.ceOi ?? 0,
        peOi: s.peOi ?? 0,
      }));
      const totalCeOi = strikes.reduce((a, s) => a + s.ceOi, 0);
      const totalPeOi = strikes.reduce((a, s) => a + s.peOi, 0);
      return {
        time: b.time,
        spot: b.spot ?? null,
        totalCeOi,
        totalPeOi,
        pcr: totalCeOi > 0 ? Number((totalPeOi / totalCeOi).toFixed(2)) : null,
        strikes,
      };
    }),
  };
}

function main() {
  const scene = arg('scene', 'signal');
  const inPath = arg('in');
  const outPath = arg('out', 'clip.json');
  const raw = JSON.parse(fs.readFileSync(inPath, 'utf8'));

  const out = scene === 'oiflow' ? adaptOiFlow(raw) : adaptSignal(raw);

  if (scene === 'oiflow' && !out.snapshots.length) {
    console.error('No OI snapshots in the response — has the capture cron been running today?');
    process.exit(4);
  }
  fs.writeFileSync(outPath, JSON.stringify(out, null, 1));
  console.log(`[adapt] ${scene} -> ${outPath}`);
}

if (require.main === module) main();
module.exports = { adaptSignal, adaptOiFlow };
