'use strict';

/**
 * Shared look + maths for the clip renderer.
 *
 * Palette matches SMC-Options-Terminal's soft blue-grey dark theme so a clip
 * dropped into Telegram reads as the same product as the dashboard.
 *
 * FONTS: DejaVu Sans / DejaVu Sans Mono only. Both ship in fonts-dejavu-core,
 * which is present on this box and on GitHub's ubuntu-latest runners. Do not
 * reach for a webfont — rsvg-convert resolves fonts through fontconfig, so a
 * font that is not installed silently falls back and the layout shifts.
 */

const C = {
  bg: '#0f1621',
  panel: '#16202e',
  panel2: '#1b2736',
  line: '#24334a',
  text: '#dce6f2',
  dim: '#8c9cb3',
  accent: '#4da3ff',
  up: '#3fbf7f',
  down: '#ef6b6b',
  warn: '#e8b33c',
  ce: '#4da3ff',
  pe: '#e8864d',
};

const F = {
  sans: 'DejaVu Sans',
  mono: 'DejaVu Sans Mono',
};

/* ------------------------------- easing ------------------------------- */

const clamp01 = (t) => (t < 0 ? 0 : t > 1 ? 1 : t);
const easeOut = (t) => 1 - Math.pow(1 - clamp01(t), 3);
const easeInOut = (t) => {
  t = clamp01(t);
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
};

/**
 * Maps an absolute frame onto a 0..1 progress for a timed segment.
 * `hold` keeps it at 1 once the segment is done, which is what you want for
 * elements that stay on screen.
 */
function seg(frame, fps, startSec, durSec, ease = easeOut) {
  const start = startSec * fps;
  const dur = Math.max(1, durSec * fps);
  return ease((frame - start) / dur);
}

/* ---------------------------- number format --------------------------- */

/** Indian grouping, e.g. 1234567 -> 12,34,567 */
function inr(v, decimals = 0) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—';
  return Number(v).toLocaleString('en-IN', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

/** Compact OI: 12,34,567 -> 12.3L */
function lakh(v) {
  if (!Number.isFinite(Number(v))) return '—';
  const n = Number(v);
  if (Math.abs(n) >= 1e7) return (n / 1e7).toFixed(2) + 'Cr';
  if (Math.abs(n) >= 1e5) return (n / 1e5).toFixed(1) + 'L';
  if (Math.abs(n) >= 1e3) return (n / 1e3).toFixed(1) + 'K';
  return String(Math.round(n));
}

const signed = (v, d = 0) => (Number(v) >= 0 ? '+' : '') + inr(v, d);

/* ------------------------------ SVG utils ----------------------------- */

/** XML-escape. Every string that reaches the SVG goes through this. */
function esc(s) {
  return String(s === null || s === undefined ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function text(str, x, y, opts = {}) {
  const {
    size = 28,
    fill = C.text,
    family = F.sans,
    weight = 'normal',
    anchor = 'start',
    opacity = 1,
    spacing = null,
  } = opts;
  if (opacity <= 0.001) return '';
  const ls = spacing !== null ? ` letter-spacing="${spacing}"` : '';
  return (
    `<text x="${r(x)}" y="${r(y)}" font-family="${family}" font-size="${size}" ` +
    `font-weight="${weight}" fill="${fill}" text-anchor="${anchor}" opacity="${r(opacity, 3)}"${ls}>` +
    `${esc(str)}</text>`
  );
}

function rect(x, y, w, h, opts = {}) {
  const { fill = C.panel, rx = 0, stroke = null, sw = 1, opacity = 1 } = opts;
  if (opacity <= 0.001 || w <= 0 || h <= 0) return '';
  const st = stroke ? ` stroke="${stroke}" stroke-width="${sw}"` : '';
  return `<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" rx="${rx}" fill="${fill}"${st} opacity="${r(opacity, 3)}"/>`;
}

function line(x1, y1, x2, y2, opts = {}) {
  const { stroke = C.line, sw = 1, opacity = 1, dash = null } = opts;
  if (opacity <= 0.001) return '';
  const d = dash ? ` stroke-dasharray="${dash}"` : '';
  return `<line x1="${r(x1)}" y1="${r(y1)}" x2="${r(x2)}" y2="${r(y2)}" stroke="${stroke}" stroke-width="${sw}" opacity="${r(opacity, 3)}"${d}/>`;
}

/** Rounding keeps the SVG small; 420 frames of long decimals adds up. */
function r(v, digits = 2) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Number(n.toFixed(digits));
}

/**
 * Greedy word wrap by estimated pixel width.
 *
 * SVG has no auto-wrap, and rsvg-convert will happily run a long note straight
 * off the canvas. DejaVu Sans averages ~0.54em per character at these sizes;
 * the estimate only has to be close, since the measure is generous.
 */
function wrap(str, fontSize, maxPx, family = F.sans) {
  const per = fontSize * (family === F.mono ? 0.602 : 0.54);
  const maxChars = Math.max(8, Math.floor(maxPx / per));
  const words = String(str || '').split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = '';
  for (const w of words) {
    if (!cur) cur = w;
    else if ((cur + ' ' + w).length <= maxChars) cur += ' ' + w;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

/** Wraps body markup in a full SVG document at the given canvas size. */
function doc(w, h, body, bg = C.bg) {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
    `<rect width="${w}" height="${h}" fill="${bg}"/>` +
    body +
    `</svg>`
  );
}

/** Slide-up + fade entrance, returns a <g> transform wrapper. */
function enter(progress, body, dy = 24) {
  const p = clamp01(progress);
  if (p <= 0.001) return '';
  return `<g transform="translate(0 ${r((1 - p) * dy)})" opacity="${r(p, 3)}">${body}</g>`;
}

module.exports = { C, F, clamp01, easeOut, easeInOut, seg, inr, lakh, signed, esc, text, rect, line, r, doc, enter, wrap };
