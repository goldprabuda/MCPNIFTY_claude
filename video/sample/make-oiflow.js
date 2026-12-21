// Generates a plausible OI session for the demo payload: 09:15 -> 15:15 at 15m,
// nine strikes around the 18-Dec NIFTY close. Shape only - CE builds above spot
// through the morning, PE builds below it after the midday reversal.
const fs = require('fs');
const SPOT0 = 25660, SPOT1 = 25728.55;
const strikes = [25550,25600,25650,25700,25750,25800,25850,25900,25950];
const times = [];
for (let m = 0; m <= 360; m += 15) {
  const h = 9 + Math.floor((15 + m) / 60), mm = (15 + m) % 60;
  times.push(`2026-12-18T${String(h).padStart(2,'0')}:${String(mm).padStart(2,'0')}:00+05:30`);
}
const snapshots = times.map((time, i) => {
  const t = i / (times.length - 1);
  const spot = SPOT0 + (SPOT1 - SPOT0) * t + Math.sin(t * 5) * 22;
  const rows = strikes.map(k => {
    const dist = Math.abs(k - spot) / 50;
    const decay = Math.exp(-dist * dist / 9);
    const above = k > spot;
    // calls written above spot, puts written below; both grow through the day
    const ceOi = Math.round((2.1e6 * decay) * (0.55 + 0.75 * t) * (above ? 1.35 : 0.8));
    const peOi = Math.round((2.3e6 * decay) * (0.5 + 0.95 * t) * (above ? 0.7 : 1.45));
    return { strike: k, ceOi, peOi };
  });
  const totalCeOi = rows.reduce((s,r)=>s+r.ceOi,0);
  const totalPeOi = rows.reduce((s,r)=>s+r.peOi,0);
  return { time, spot: Number(spot.toFixed(2)), totalCeOi, totalPeOi,
           pcr: Number((totalPeOi/totalCeOi).toFixed(2)), strikes: rows };
});
fs.writeFileSync('sample/oiflow.json', JSON.stringify({
  symbol: 'NIFTY', expiry: '2026-12-24', date: '2026-12-18', snapshots }, null, 1));
console.log('snapshots:', snapshots.length, '| strikes:', strikes.length,
  '| PCR', snapshots[0].pcr, '->', snapshots[snapshots.length-1].pcr);
