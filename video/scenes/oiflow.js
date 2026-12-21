'use strict';

/**
 * Clip B — OI session replay.
 *
 * Plays the per-strike OI series back from 09:15 as a diverging bar chart:
 * CE OI to the left of the strike axis, PE OI to the right, one row per strike,
 * with a clock and the PCR / spot header advancing through the session.
 *
 * Input is exactly what /api/oi?action=history and the per-strike snapshots
 * already return — see sample/oiflow.json for the shape. Frames are a straight
 * interpolation between consecutive snapshots, so the bars move at the pace the
 * data was actually captured; nothing is smoothed into a trend that wasn't there.
 */

const T = require('../theme');
const { C, F, text, rect, line, enter, seg, inr, lakh, clamp01, r } = T;

const W = 1080;
const H = 1350;
const FPS = 30;
const PAD = 48;
const SECONDS_PER_SNAPSHOT = 0.5; // playback pace
const INTRO = 1.2;
const OUTRO = 2.0;

/** Linear blend between two snapshots' per-strike values. */
function blend(a, b, t) {
  const out = new Map();
  const keys = new Set([...a.keys(), ...b.keys()]);
  for (const k of keys) {
    const x = a.get(k) || { ceOi: 0, peOi: 0 };
    const y = b.get(k) || x;
    out.set(k, {
      ceOi: x.ceOi + (y.ceOi - x.ceOi) * t,
      peOi: x.peOi + (y.peOi - x.peOi) * t,
    });
  }
  return out;
}

function indexByStrike(snap) {
  const m = new Map();
  for (const row of snap.strikes || []) {
    m.set(Number(row.strike), { ceOi: Number(row.ceOi) || 0, peOi: Number(row.peOi) || 0 });
  }
  return m;
}

function prepare(d) {
  const snaps = (d.snapshots || []).filter((s) => Array.isArray(s.strikes) && s.strikes.length);
  const strikes = [...new Set(snaps.flatMap((s) => s.strikes.map((x) => Number(x.strike))))].sort((a, b) => a - b);
  // Peak OI across the whole session fixes the bar scale, so bars never rescale
  // mid-clip — a rescaling axis makes flat OI look like it is moving.
  let peak = 0;
  for (const s of snaps) for (const x of s.strikes) peak = Math.max(peak, Number(x.ceOi) || 0, Number(x.peOi) || 0);
  return { snaps, strikes, peak: peak || 1, indexed: snaps.map(indexByStrike) };
}

function durationFor(d) {
  const { snaps } = prepare(d);
  return INTRO + Math.max(1, snaps.length - 1) * SECONDS_PER_SNAPSHOT + OUTRO;
}

function frameSvg(frame, d) {
  const { snaps, strikes, peak, indexed } = prepare(d);
  if (!snaps.length) return T.doc(W, H, text('No OI snapshots for this session', PAD, H / 2, { size: 34, fill: C.dim }));

  const tSec = frame / FPS;
  const playT = clamp01((tSec - INTRO) / (Math.max(1, snaps.length - 1) * SECONDS_PER_SNAPSHOT));
  const pos = playT * (snaps.length - 1);
  const i0 = Math.min(snaps.length - 1, Math.floor(pos));
  const i1 = Math.min(snaps.length - 1, i0 + 1);
  const frac = pos - i0;

  const cur = snaps[i1 === i0 ? i0 : i0];
  const nxt = snaps[i1];
  const vals = blend(indexed[i0], indexed[i1], frac);

  // Header values track the nearer snapshot so the clock reads honestly.
  const head = frac < 0.5 ? cur : nxt;

  let s = '';

  /* ---------- header ---------- */
  const ph = seg(frame, FPS, 0.0, 0.9);
  s += enter(
    ph,
    text(`${String(d.symbol || '').toUpperCase()}  OI FLOW`, PAD, 78, { size: 44, weight: 'bold', spacing: 2 }) +
      text(d.expiry ? `EXP ${d.expiry}  ·  ${d.date || ''}` : d.date || '', PAD, 116, { size: 22, fill: C.dim, spacing: 1.2 }),
    24
  );

  if (ph > 0.001) {
    const clock = String(head.time || '').slice(11, 16);
    s += text(clock || '—', W - PAD, 78, { size: 46, family: F.mono, weight: 'bold', anchor: 'end', opacity: ph });
    s += text('IST', W - PAD, 112, { size: 22, fill: C.dim, anchor: 'end', opacity: ph });
  }

  const pm = seg(frame, FPS, 0.5, 0.7);
  if (pm > 0.001) {
    const pcr = Number(head.pcr);
    const pcrCol = Number.isFinite(pcr) ? (pcr > 1 ? C.up : C.down) : C.dim;
    s += enter(
      pm,
      rect(PAD, 142, W - PAD * 2, 70, { fill: C.panel, rx: 10 }) +
        text('SPOT', PAD + 24, 172, { size: 20, fill: C.dim, spacing: 1.5 }) +
        text(inr(head.spot, 2), PAD + 24, 200, { size: 30, family: F.mono, weight: 'bold' }) +
        text('PCR', PAD + 300, 172, { size: 20, fill: C.dim, spacing: 1.5 }) +
        text(Number.isFinite(pcr) ? pcr.toFixed(2) : '—', PAD + 300, 200, {
          size: 30,
          family: F.mono,
          weight: 'bold',
          fill: pcrCol,
        }) +
        text('CE OI', PAD + 540, 172, { size: 20, fill: C.ce, spacing: 1.5 }) +
        text(lakh(head.totalCeOi), PAD + 540, 200, { size: 30, family: F.mono, weight: 'bold', fill: C.ce }) +
        text('PE OI', PAD + 780, 172, { size: 20, fill: C.pe, spacing: 1.5 }) +
        text(lakh(head.totalPeOi), PAD + 780, 200, { size: 30, family: F.mono, weight: 'bold', fill: C.pe }),
      18
    );
  }

  /* ---------- diverging bars ---------- */
  const areaTop = 258;
  const areaBottom = H - 150;
  // Cap the row height so a short chain doesn't produce absurdly fat bars, then
  // centre the block in the area — otherwise a 9-strike chain renders in the top
  // half with a dead lower third.
  const rowH = Math.min(68, (areaBottom - areaTop) / Math.max(1, strikes.length));
  const chartTop = areaTop + ((areaBottom - areaTop) - rowH * strikes.length) / 2;
  const axisX = W / 2;
  // Reserved centre gutter for the strike labels. Without it the bars grow over
  // the strike numbers and the chart becomes unreadable at exactly the moment
  // the OI is interesting.
  const GUTTER = 62;
  const halfW = axisX - PAD - GUTTER;

  const pc = seg(frame, FPS, 0.9, 0.6);
  s += text('CE  OI', axisX - 70, chartTop - 18, { size: 22, fill: C.ce, anchor: 'end', weight: 'bold', opacity: pc, spacing: 1.5 });
  s += text('PE  OI', axisX + 70, chartTop - 18, { size: 22, fill: C.pe, weight: 'bold', opacity: pc, spacing: 1.5 });

  const spot = Number(head.spot);
  strikes.forEach((k, i) => {
    const y = chartTop + i * rowH;
    const v = vals.get(k) || { ceOi: 0, peOi: 0 };
    const rp = seg(frame, FPS, 0.9 + i * 0.03, 0.5);
    if (rp <= 0.001) return;

    const ceW = (v.ceOi / peak) * halfW * rp;
    const peW = (v.peOi / peak) * halfW * rp;
    const barH = Math.max(8, rowH - 12);

    // the strike nearest spot is highlighted as the live ATM row
    const isAtm = Number.isFinite(spot) && strikes.reduce((b, x) => (Math.abs(x - spot) < Math.abs(b - spot) ? x : b), strikes[0]) === k;
    if (isAtm) s += rect(PAD, y - 2, W - PAD * 2, barH + 4, { fill: C.accent, rx: 6, opacity: 0.1 });

    const ceRight = axisX - GUTTER;
    const peLeft = axisX + GUTTER;
    s += rect(ceRight - ceW, y, ceW, barH, { fill: C.ce, rx: 3, opacity: 0.85 });
    s += rect(peLeft, y, peW, barH, { fill: C.pe, rx: 3, opacity: 0.85 });

    s += text(inr(k), axisX, y + barH / 2 + 7, {
      size: isAtm ? 21 : 19,
      family: F.mono,
      anchor: 'middle',
      fill: isAtm ? C.text : C.dim,
      weight: isAtm ? 'bold' : 'normal',
      opacity: rp,
    });

    // Value sits inside the bar only when the bar is wide enough to hold it,
    // otherwise it spills outside in the bar's own colour.
    const vy = y + barH / 2 + 6;
    if (ceW > 92) s += text(lakh(v.ceOi), ceRight - ceW + 12, vy, { size: 17, family: F.mono, fill: C.bg, weight: 'bold' });
    else if (ceW > 6) s += text(lakh(v.ceOi), ceRight - ceW - 10, vy, { size: 17, family: F.mono, fill: C.ce, anchor: 'end' });

    if (peW > 92) s += text(lakh(v.peOi), peLeft + peW - 12, vy, { size: 17, family: F.mono, fill: C.bg, weight: 'bold', anchor: 'end' });
    else if (peW > 6) s += text(lakh(v.peOi), peLeft + peW + 10, vy, { size: 17, family: F.mono, fill: C.pe });
  });

  const chartBottom = chartTop + rowH * strikes.length;
  s += line(axisX - GUTTER, chartTop - 6, axisX - GUTTER, chartBottom, { stroke: C.line, sw: 1, opacity: 0.6 * pc });
  s += line(axisX + GUTTER, chartTop - 6, axisX + GUTTER, chartBottom, { stroke: C.line, sw: 1, opacity: 0.6 * pc });

  /* ---------- progress / footer ---------- */
  const barY = H - 104;
  s += text(
    `${String(snaps[0].time || '').slice(11, 16)}  →  ${String(snaps[snaps.length - 1].time || '').slice(11, 16)}`,
    PAD,
    barY - 16,
    { size: 20, fill: C.dim }
  );
  s += text(`${i1 + 1} / ${snaps.length} snapshots`, W - PAD, barY - 16, { size: 20, fill: C.dim, anchor: 'end' });
  s += rect(PAD, barY, W - PAD * 2, 8, { fill: C.panel2, rx: 4 });
  s += rect(PAD, barY, (W - PAD * 2) * playT, 8, { fill: C.accent, rx: 4 });

  return T.doc(W, H, s);
}

module.exports = { frameSvg, W, H, FPS, durationFor, name: 'oiflow', SECONDS_PER_SNAPSHOT };
