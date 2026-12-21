'use strict';

/**
 * Clip A — the signal card.
 *
 * A 15s portrait (1080x1350) clip that states one fired setup: verdict, the
 * seven-dimension score, the spot ladder, the option leg and the checklist.
 *
 * Every number is drawn as SVG text straight from the payload. Nothing here is
 * modelled, inferred or regenerated — if a field is missing it renders as "—"
 * rather than a guess, because a clip that invents a premium is worse than no
 * clip at all.
 */

const T = require('../theme');
const { buildWhy } = require('../why');
const { C, F, text, rect, line, enter, seg, inr, signed, clamp01, r, wrap } = T;

const W = 1080;
const H = 1350;
const FPS = 30;
const DURATION = 24; // seconds — card (0-13s), crossfade, then the WHY panel
const PAD = 56;
const WHY_AT = 12.9; // phase-2 crossfade begins here

/** Row of label/value with a staggered entrance. */
function statRow(frame, startSec, y, label, value, opts = {}) {
  const p = seg(frame, FPS, startSec, 0.5);
  if (p <= 0.001) return '';
  const { valueColor = C.text, size = 30 } = opts;
  return enter(
    p,
    text(label, PAD, y, { size: 24, fill: C.dim, family: F.sans }) +
      text(value, W - PAD, y, { size, fill: valueColor, family: F.mono, anchor: 'end', weight: 'bold' }),
    16
  );
}

function scoreDimension(frame, startSec, y, name, d) {
  const p = seg(frame, FPS, startSec, 0.55);
  if (p <= 0.001) return '';
  const score = Number(d.score) || 0;
  const max = Number(d.max) || 1;
  const frac = clamp01(score / max);
  const barX = PAD + 190;
  const barW = 300;
  const col = frac >= 0.99 ? C.up : frac >= 0.5 ? C.accent : frac > 0 ? C.warn : C.down;

  return enter(
    p,
    text(name.toUpperCase(), PAD, y, { size: 22, fill: C.dim, spacing: 1.5 }) +
      rect(barX, y - 14, barW, 10, { fill: C.panel2, rx: 5 }) +
      rect(barX, y - 14, barW * frac * p, 10, { fill: col, rx: 5 }) +
      text(`${score}/${max}`, W - PAD, y, { size: 22, fill: col, family: F.mono, anchor: 'end', weight: 'bold' }),
    12
  );
}

/**
 * Spot ladder. Prices are positioned by value, so LONG and SHORT lay out
 * correctly without a special case — higher price is always higher on screen.
 */
function ladder(frame, startSec, top, height, d) {
  const p = seg(frame, FPS, startSec, 0.9, T.easeInOut);
  if (p <= 0.001) return '';
  const t = d.trade || {};
  const vals = [t.stopLoss, t.entryLow, t.entryHigh, t.target1, t.target2, d.ltp].filter(Number.isFinite);
  if (vals.length < 3) return '';

  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  const span = hi - lo || 1;
  const padY = 42;
  const yOf = (v) => top + padY + (1 - (v - lo) / span) * (height - padY * 2);

  const axisX = PAD + 150;
  let out = '';

  // axis
  out += line(axisX, top + padY, axisX, top + height - padY, { stroke: C.line, sw: 2, opacity: p });

  // entry band
  if (Number.isFinite(t.entryLow) && Number.isFinite(t.entryHigh)) {
    const y1 = yOf(t.entryHigh);
    const y2 = yOf(t.entryLow);
    out += rect(axisX, y1, W - PAD - axisX, Math.max(3, y2 - y1), { fill: C.accent, rx: 3, opacity: 0.16 * p });
  }

  const mark = (v, label, col, bold) => {
    if (!Number.isFinite(v)) return '';
    const y = yOf(v);
    const w = (W - PAD - axisX) * p;
    return (
      line(axisX, y, axisX + w, y, { stroke: col, sw: bold ? 3 : 2, opacity: p, dash: bold ? null : '8 6' }) +
      text(label, axisX - 14, y + 8, { size: 23, fill: col, anchor: 'end', weight: 'bold', opacity: p }) +
      text(inr(v, 2), axisX + w - 6, y - 12, { size: 25, fill: col, family: F.mono, anchor: 'end', weight: 'bold', opacity: p })
    );
  };

  out += mark(t.target2, 'T2', C.up, false);
  out += mark(t.target1, 'T1', C.up, true);
  out += mark(t.entryHigh, 'ENTRY', C.accent, true);
  out += mark(t.stopLoss, 'SL', C.down, true);

  // Live spot marker. On a fresh signal the spot usually sits inside the entry
  // band, so its label would land on top of the ENTRY label — when they are
  // within a line's height of each other, keep the dot and drop the word.
  if (Number.isFinite(d.ltp)) {
    const y = yOf(d.ltp);
    out += `<circle cx="${r(axisX)}" cy="${r(y)}" r="${r(9 * p)}" fill="${C.text}"/>`;
    const crowded = Number.isFinite(t.entryHigh) && Math.abs(y - yOf(t.entryHigh)) < 24;
    if (!crowded) out += text('SPOT', axisX - 14, y + 8, { size: 20, fill: C.text, anchor: 'end', opacity: p });
  }

  return out;
}

/**
 * Phase 2 — the WHY panel.
 *
 * Reasoning composed by why.js from the payload's own fields. The score bars in
 * phase 1 say EMA scored 2/2; this says what was actually aligned, what was
 * not, and the one thing most likely to kill the trade.
 */
function whyPanel(frame, d, alpha) {
  if (alpha <= 0.001) return '';
  const w = buildWhy(d);
  const long = String(d.direction).toUpperCase() === 'LONG';
  const accent = d.fired ? (long ? C.up : C.down) : C.warn;
  const maxW = W - PAD * 2 - 44;
  let s = '';
  let y = 150;

  const ph = seg(frame, FPS, WHY_AT + 0.15, 0.6);
  s += enter(
    ph,
    text('WHY', PAD, 96, { size: 58, weight: 'bold', spacing: 4, fill: accent }) +
      text(`${String(d.symbol || '').toUpperCase()}  ·  ${d.timeIST || ''}`, W - PAD, 92, {
        size: 26,
        fill: C.dim,
        anchor: 'end',
      }),
    26
  );

  // headline
  const phd = seg(frame, FPS, WHY_AT + 0.35, 0.5);
  if (phd > 0.001) {
    const lines = wrap(w.headline, 30, maxW);
    s += enter(phd, lines.map((l, i) => text(l, PAD, y + i * 38, { size: 30, fill: C.text })).join(''), 18);
    y += lines.length * 38 + 30;
  }

  // trigger
  if (w.trigger) {
    const p = seg(frame, FPS, WHY_AT + 0.6, 0.5);
    if (p > 0.001) {
      const lines = wrap(w.trigger, 27, maxW - 40);
      s += enter(
        p,
        rect(PAD, y - 26, W - PAD * 2, 42 + lines.length * 36, { fill: C.panel, rx: 10 }) +
          rect(PAD, y - 26, 6, 42 + lines.length * 36, { fill: C.accent, rx: 3 }) +
          text('TRIGGER', PAD + 26, y + 2, { size: 19, fill: C.dim, spacing: 2 }) +
          lines.map((l, i) => text(l, PAD + 26, y + 40 + i * 36, { size: 27, fill: C.text })).join(''),
        16
      );
      y += 42 + lines.length * 36 + 34;
    }
  }

  // what confirmed it
  const block = (title, items, col, startSec) => {
    if (!items.length) return 0;
    const p0 = seg(frame, FPS, startSec, 0.45);
    if (p0 <= 0.001) return 0;
    let h = 0;
    s += enter(p0, text(title, PAD, y, { size: 20, fill: C.dim, spacing: 2 }), 12);
    h += 34;
    items.forEach((item, i) => {
      const p = seg(frame, FPS, startSec + 0.2 + i * 0.22, 0.45);
      if (p <= 0.001) return;
      const lines = wrap(item, 26, maxW - 36);
      s += enter(
        p,
        `<circle cx="${PAD + 7}" cy="${r(y + h + 12)}" r="7" fill="${col}"/>` +
          lines.map((l, j) => text(l, PAD + 32, y + h + 20 + j * 34, { size: 26, fill: C.text })).join(''),
        14
      );
      h += lines.length * 34 + 14;
    });
    return h + 24;
  };

  y += block('WHAT CONFIRMED IT', w.forIt, C.up, WHY_AT + 1.4);
  y += block('WHAT ARGUED AGAINST', w.against, C.warn, WHY_AT + 2.9);

  // The risk box is pinned to the bottom so it always lands in the same place.
  // Its top edge is computed first, because the recap strip fills the gap
  // between the reasoning and it.
  const riskLines = wrap(w.risk, 27, maxW - 40);
  const riskBoxH = 56 + riskLines.length * 36;
  const riskTop = H - 72 - riskBoxH;

  // Recap strip — the actionable numbers, centred in whatever space is left.
  // Someone who scrubs straight to the end of the clip still sees the trade.
  const leg = d.leg || {};
  const tr = d.trade || {};
  const prc = seg(frame, FPS, WHY_AT + 3.9, 0.55);
  if (prc > 0.001 && riskTop - y > 150) {
    const stripH = 150;
    const sy = y + (riskTop - y - stripH) / 2;
    const col = (i) => PAD + 26 + i * ((W - PAD * 2 - 52) / 4);
    const cell = (i, label, value, colr) =>
      text(label, col(i), sy + 34, { size: 18, fill: C.dim, spacing: 1.5 }) +
      text(value, col(i), sy + 70, { size: 27, family: F.mono, weight: 'bold', fill: colr || C.text });

    s += enter(
      prc,
      rect(PAD, sy, W - PAD * 2, stripH, { fill: C.panel, rx: 10 }) +
        cell(0, 'ENTRY', inr(tr.entryHigh, 0), C.accent) +
        cell(1, 'SL', inr(tr.stopLoss, 0), C.down) +
        cell(2, 'T1', inr(tr.target1, 0), C.up) +
        cell(3, 'T2', inr(tr.target2, 0), C.up) +
        line(PAD + 20, sy + 92, W - PAD - 20, sy + 92, { stroke: C.line, sw: 1 }) +
        text(
          leg.strike ? `${inr(leg.strike)} ${leg.optionType || ''}  @  ${inr(leg.buyPrice, 2)}` : '—',
          PAD + 26,
          sy + 128,
          { size: 26, family: F.mono, weight: 'bold', fill: C.accent }
        ) +
        text(leg.quantity ? `${inr(leg.quantity)} qty  ·  ₹${inr(leg.capital)}` : '', W - PAD - 26, sy + 128, {
          size: 24,
          fill: C.dim,
          anchor: 'end',
        }),
      18
    );
  }

  const pr = seg(frame, FPS, WHY_AT + 4.9, 0.6);
  if (pr > 0.001) {
    const lines = riskLines;
    const boxH = riskBoxH;
    const by = riskTop;
    s += enter(
      pr,
      rect(PAD, by, W - PAD * 2, boxH, { fill: C.down, rx: 10, opacity: 0.13 }) +
        rect(PAD, by, 6, boxH, { fill: C.down, rx: 3 }) +
        text('BIGGEST RISK', PAD + 26, by + 32, { size: 19, fill: C.down, spacing: 2 }) +
        lines.map((l, i) => text(l, PAD + 26, by + 72 + i * 36, { size: 27, fill: C.text })).join(''),
      18
    );
  }

  return `<g opacity="${r(alpha, 3)}">${s}</g>`;
}

/**
 * Builds the SVG for one frame.
 * @param {number} frame 0-based frame index
 * @param {object} d payload (see sample/signal.json)
 */
function frameSvg(frame, d) {
  // Phase 1 fades out as phase 2 fades in; when the card is fully gone we skip
  // building it entirely, which halves render time over the second half.
  const toWhy = seg(frame, FPS, WHY_AT, 0.55);
  const cardAlpha = 1 - toWhy;
  if (cardAlpha <= 0.001) return T.doc(W, H, whyPanel(frame, d, 1));
  if (toWhy > 0.001) return T.doc(W, H, `<g opacity="${r(cardAlpha, 3)}">${cardSvg(frame, d)}</g>` + whyPanel(frame, d, toWhy));
  return T.doc(W, H, cardSvg(frame, d));
}

/** Phase 1 — the signal card. */
function cardSvg(frame, d) {
  const fired = Boolean(d.fired);
  const long = String(d.direction).toUpperCase() === 'LONG';
  const verdict = fired ? (long ? 'BUY CALL  CE' : 'BUY PUT  PE') : 'NO TRADE';
  const vCol = fired ? (long ? C.up : C.down) : C.warn;
  const leg = d.leg || {};
  const br = d.breakdown || {};

  let s = '';

  /* ---------- header: 0.0 - 1.2s ---------- */
  const ph = seg(frame, FPS, 0.0, 1.0);
  s += enter(
    ph,
    text(String(d.symbol || '').toUpperCase(), PAD, 86, { size: 56, weight: 'bold', spacing: 2 }) +
      text(d.expiry ? `EXP ${d.expiry}` : '', PAD, 126, { size: 23, fill: C.dim, spacing: 1.5 }) +
      text(inr(d.ltp, 2), W - PAD, 86, { size: 52, family: F.mono, weight: 'bold', anchor: 'end' }) +
      text(d.timeIST ? `${d.timeIST} IST` : '', W - PAD, 126, { size: 23, fill: C.dim, anchor: 'end' }),
    28
  );

  const pv = seg(frame, FPS, 0.55, 0.7);
  s += enter(
    pv,
    rect(PAD, 156, W - PAD * 2, 76, { fill: vCol, rx: 10, opacity: 0.14 }) +
      text(verdict, PAD + 28, 205, { size: 40, fill: vCol, weight: 'bold', spacing: 2 }) +
      text(d.retest ? d.retest : '', W - PAD - 28, 203, { size: 24, fill: C.dim, anchor: 'end' }),
    20
  );

  /* ---------- score: 1.2 - 4.8s ---------- */
  const ps = seg(frame, FPS, 1.15, 0.8);
  const pct = Number(d.scorePct) || 0;
  s += enter(
    ps,
    text('SIGNAL SCORE', PAD, 296, { size: 23, fill: C.dim, spacing: 2 }) +
      text(`${Math.round(pct * clamp01(ps))}%`, W - PAD, 300, {
        size: 44,
        family: F.mono,
        weight: 'bold',
        anchor: 'end',
        fill: pct >= 70 ? C.up : C.warn,
      }),
    18
  );
  const pbar = seg(frame, FPS, 1.4, 1.0, T.easeInOut);
  if (pbar > 0.001) {
    s += rect(PAD, 318, W - PAD * 2, 12, { fill: C.panel2, rx: 6 });
    s += rect(PAD, 318, (W - PAD * 2) * (pct / 100) * pbar, 12, { fill: pct >= 70 ? C.up : C.warn, rx: 6 });
    // threshold tick
    const tx = PAD + (W - PAD * 2) * ((Number(d.threshold) || 70) / 100);
    s += line(tx, 312, tx, 336, { stroke: C.text, sw: 2, opacity: 0.55 * pbar });
  }

  const dims = ['ema', 'macd', 'rsi', 'vwap', 'volume', 'mtf'];
  dims.forEach((k, i) => {
    if (!br[k]) return;
    s += scoreDimension(frame, 2.0 + i * 0.18, 382 + i * 44, k, br[k]);
  });

  /* ---------- ladder: 4.8 - 7.0s ---------- */
  const pl = seg(frame, FPS, 4.75, 0.5);
  s += enter(pl, text('SPOT LADDER', PAD, 684, { size: 23, fill: C.dim, spacing: 2 }), 14);
  s += ladder(frame, 4.9, 700, 250, d);

  /* ---------- option leg: 7.0 - 9.6s ---------- */
  const po = seg(frame, FPS, 6.95, 0.6);
  s += enter(
    po,
    rect(PAD - 16, 976, W - PAD * 2 + 32, 232, { fill: C.panel, rx: 12 }) +
      text('OPTION LEG', PAD, 1012, { size: 23, fill: C.dim, spacing: 2 }) +
      text(leg.strike ? `${inr(leg.strike)} ${leg.optionType || ''}` : '—', W - PAD, 1014, {
        size: 32,
        family: F.mono,
        weight: 'bold',
        anchor: 'end',
        fill: C.accent,
      }),
    20
  );
  s += statRow(frame, 7.3, 1060, 'Buy  (bid / ask)', `${inr(leg.buyPrice, 2)}   (${inr(leg.bid, 2)} / ${inr(leg.ask, 2)})`, { size: 26 });
  s += statRow(frame, 7.5, 1100, `Qty  ${leg.lotSize || '—'} x ${leg.lots || 1}`, `${inr(leg.quantity)}  =  ₹${inr(leg.capital)}`, { size: 26 });
  s += statRow(frame, 7.7, 1140, 'T1  /  T2  premium', `${inr(leg.t1 && leg.t1.premium, 2)}  /  ${inr(leg.t2 && leg.t2.premium, 2)}`, {
    size: 26,
    valueColor: C.up,
  });
  s += statRow(frame, 7.9, 1180, 'T1  /  T2  P&L', `${signed(leg.t1 && leg.t1.pnl)}  /  ${signed(leg.t2 && leg.t2.pnl)}`, {
    size: 26,
    valueColor: C.up,
  });

  /* ---------- checklist: 9.6 - 12s ---------- */
  const gates = Array.isArray(d.gates) ? d.gates.slice(0, 4) : [];
  const pg = seg(frame, FPS, 9.55, 0.5);
  s += enter(
    pg,
    text('CHECKLIST', PAD, 1252, { size: 23, fill: C.dim, spacing: 2 }) +
      text(d.checklist || '', W - PAD, 1252, { size: 24, fill: C.dim, anchor: 'end' }),
    14
  );
  // Four gates across one strip, each in its own column.
  if (gates.length) {
    const colW = (W - PAD * 2) / gates.length;
    gates.forEach((g, i) => {
      const p = seg(frame, FPS, 9.8 + i * 0.16, 0.45);
      if (p <= 0.001) return;
      const st = String(g.status || '').toUpperCase();
      const col = st === 'PASS' ? C.up : st === 'FAIL' ? C.down : st === 'WARN' ? C.warn : C.dim;
      const cx = PAD + colW * i + colW / 2;
      s += enter(
        p,
        text(String(g.name).toUpperCase(), cx, 1298, { size: 19, fill: C.dim, anchor: 'middle', spacing: 0.5 }) +
          text(st, cx, 1328, { size: 24, fill: col, weight: 'bold', anchor: 'middle' }),
        10
      );
    });
  }

  // Body markup only — frameSvg owns the document wrapper and the crossfade.
  return s;
}

module.exports = { frameSvg, W, H, FPS, DURATION, name: 'signal', WHY_AT };
