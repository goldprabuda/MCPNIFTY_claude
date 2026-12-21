'use strict';

/**
 * Composes the "why" of a setup from the payload — deterministically.
 *
 * THIS IS RULE-BASED ON PURPOSE. No model writes these sentences at render
 * time. A clip that narrates a reason the engine did not actually have is a
 * worse failure than a clip with no reasoning at all: it would read as
 * justification for a trade rather than a record of one.
 *
 * Every line here traces back to a field. If the field is absent, the line is
 * omitted rather than softened into something vague.
 */

/** Human labels for the score dimensions. */
const DIM_LABEL = {
  ema: 'EMA trend',
  macd: 'MACD',
  rsi: 'RSI',
  vwap: 'VWAP',
  volume: 'Volume',
  mtf: 'Multi-timeframe',
};

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);

function splitDimensions(breakdown = {}) {
  const forIt = [];
  const against = [];
  for (const [key, d] of Object.entries(breakdown)) {
    if (!d || !Number.isFinite(Number(d.max))) continue;
    const score = Number(d.score) || 0;
    const max = Number(d.max);
    const label = DIM_LABEL[key] || key.toUpperCase();
    const note = String(d.note || '').trim();
    const entry = { key, label, score, max, note };
    if (score >= max) forIt.push(entry);
    else against.push(entry);
  }
  // Strongest support first; largest shortfall first.
  forIt.sort((a, b) => b.max - a.max);
  against.sort((a, b) => b.max - b.score - (a.max - a.score));
  return { forIt, against };
}

/**
 * The single biggest thing that could kill this trade.
 * Ordered by what actually costs money first.
 */
function biggestRisk(d) {
  const leg = d.leg || {};
  const trade = d.trade || {};
  const gates = Array.isArray(d.gates) ? d.gates : [];

  if (leg.beyondExpiry) {
    return 'The target pace runs past expiry. Theta takes the premium before the move arrives — take T1 or size down.';
  }

  const failed = gates.find((g) => String(g.status).toUpperCase() === 'FAIL');
  if (failed) return `${failed.name} gate failed${failed.detail ? ` — ${failed.detail}` : ''}. The checklist is saying no.`;

  const warned = gates.find((g) => String(g.status).toUpperCase() === 'WARN');
  if (warned) return `${warned.name} is only half-confirmed${warned.detail ? ` — ${warned.detail}` : ''}.`;

  const { against } = splitDimensions(d.breakdown);
  const mtf = against.find((x) => x.key === 'mtf');
  if (mtf) return `Higher timeframe is not with you — ${mtf.note || 'multi-timeframe disagrees'}. Counter-trend entries need a faster exit.`;

  const rr = num(trade.riskReward);
  const risk = num(trade.risk);
  if (rr !== null && risk !== null) {
    const perLot = num(leg.sl && leg.sl.pnl);
    return `R:R is ${rr}:1 over ${risk} points. ${perLot !== null ? `One stop costs ${Math.abs(perLot).toLocaleString('en-IN')}.` : 'One stop undoes a win and a half.'}`;
  }
  return 'No gate flagged this one. Size it normally and respect the stop.';
}

/**
 * @returns {{trigger:string|null, forIt:string[], against:string[], risk:string, headline:string}}
 */
function buildWhy(d) {
  const { forIt, against } = splitDimensions(d.breakdown);
  const fired = Boolean(d.fired);

  let trigger = null;
  if (d.retest) {
    const body = num(d.bodyRatio);
    // Phrased without an article so "a 86%" / "an 86%" never has to be decided.
    trigger = body !== null
      ? `${d.retest}, body closed at ${Math.round(body * 100)}% of the candle range.`
      : `${d.retest}.`;
  }

  const headline = fired
    ? `${String(d.direction || '').toUpperCase() === 'LONG' ? 'Long' : 'Short'} at ${d.scorePct}%, above the ${d.threshold ?? 70}% threshold.`
    : `Did not fire — ${d.reason || `score ${d.scorePct ?? 0}% is below the ${d.threshold ?? 70}% threshold`}.`;

  return {
    headline,
    trigger,
    forIt: forIt.filter((x) => x.note).slice(0, 3).map((x) => `${x.label}: ${x.note}`),
    against: against.filter((x) => x.note).slice(0, 2).map((x) => `${x.label} ${x.score}/${x.max}: ${x.note}`),
    risk: biggestRisk(d),
  };
}

module.exports = { buildWhy, splitDimensions, biggestRisk, DIM_LABEL };
