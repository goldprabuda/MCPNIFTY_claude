/**
 * src/claude.js — narrative generation with 3-tier failover.
 *
 * Tier 1: Claude API (claude-sonnet-4-6)          ← ANTHROPIC_API_KEY
 * Tier 2: Gemini API (gemini-2.0-flash)            ← GEMINI_API_KEY
 * Tier 3: Rule-based summary                       ← always works, no API needed
 *
 * The pipeline (signal, option advice, cache write, alerts) always completes
 * regardless of which tier handles the narrative.
 */

const SYSTEM_PROMPT =
  'You are an SMC (Smart Money Concepts) trading analyst for Indian equity and index markets. ' +
  'Given symbol, mode, price, structure (order blocks, EQH/EQL, BOS/CHoCH, premium/discount), ' +
  'signal engine result and trade checklist, write a concise push-notification alert of max 120 words. ' +
  'If signal fired: lead with direction, score, retest type, entry zone, SL, T1 in one paragraph. ' +
  'If no signal: one-line structure read, Scenario A (bullish trigger + target), ' +
  'Scenario B (bearish trigger + target), one invalidation level. ' +
  'End with checklist summary (pass/fail/unknown counts, clearToTrade true/false). ' +
  'Numbers must be specific. No markdown, no headers, plain text only.';

// ── Tier 3: rule-based fallback ───────────────────────────────────────────────

function buildFallbackNarrative({ symbol, mode, structure }) {
  const sig   = structure.signal || {};
  const pd    = structure.macroPremiumDiscount || structure.premiumDiscount || {};
  const liq   = structure.liquidity || {};
  const chk   = structure.checklist || {};
  const price = structure.currentPrice;
  const trend = structure.trend;
  const fmt   = n => n != null ? Number(n).toLocaleString('en-IN', { maximumFractionDigits: 0 }) : '—';
  const eqh   = (liq.eqhUnswept || [])[0];
  const eql   = (liq.eqlUnswept || [])[0];
  const ob    = structure.orderBlocks || {};

  if (sig.fired) {
    return (
      symbol + ' — ' + (sig.direction || '').toUpperCase() + ' SIGNAL [' + mode + ']\n' +
      'Score ' + (sig.scoreLabel || '?') + ' (' + (sig.confidence || '?') + '%) — ' + (sig.confLabel || 'GOOD') + '. ' +
      (sig.retest && sig.retest.type !== 'none' ? sig.retest.type + ' retest confirmed. ' : '') +
      'Entry ₹' + fmt(sig.entry?.low) + '–' + fmt(sig.entry?.high) +
      ' | Stop ₹' + fmt(sig.sl) +
      ' | T1 ₹' + fmt(sig.t1) + ' (R:R ' + (sig.rr || '?') + '×).\n' +
      'Checklist: ' + (chk.passed || 0) + ' pass / ' + (chk.failed || 0) + ' fail / ' +
      (chk.unknown || 0) + ' unknown. ' +
      (chk.clearToTrade ? 'CLEAR TO TRADE.' : 'NOT clear — check failing gates.')
    );
  }

  const zone = pd.pctIntoRange != null
    ? (pd.pctIntoRange > 60 ? 'premium zone' : pd.pctIntoRange < 40 ? 'discount zone' : 'equilibrium')
    : '';

  return (
    symbol + ' [' + mode + '] — ' +
    (trend === 'up' ? 'Uptrend' : trend === 'down' ? 'Downtrend' : 'Trend unclear') +
    (zone ? ', price in ' + zone : '') + '. ' +
    'Score ' + (sig.scoreLabel || 'pending') + '.\n' +
    'Scenario A ↑: Break above ₹' +
    fmt(ob.bearish?.bottom || (price && Math.round(price * 1.005))) +
    ' → EQH ₹' + fmt(eqh?.price) + '.\n' +
    'Scenario B ↓: Fail below ₹' +
    fmt(ob.bullish?.top || (price && Math.round(price * 0.995))) +
    ' → EQL ₹' + fmt(eql?.price) + '.\n' +
    'Invalidation: Close beyond ₹' + fmt(eql?.price || (price && Math.round(price * 0.985))) + '.\n' +
    'Checklist: ' + (chk.passed || 0) + '/' + ((chk.passed || 0) + (chk.failed || 0)) +
    ' pass. ' + (chk.clearToTrade ? 'Clear to trade.' : 'Not clear yet.')
  );
}

// ── Build prompt (shared by Claude + Gemini) ──────────────────────────────────

function buildUserPrompt(symbol, mode, structure) {
  return JSON.stringify({
    symbol, mode,
    currentPrice:    structure.currentPrice,
    trend:           structure.trend,
    signal:          structure.signal,
    orderBlocks:     structure.orderBlocks,
    premiumDiscount: structure.macroPremiumDiscount || structure.premiumDiscount,
    liquidity: {
      eqhUnswept: (structure.liquidity?.eqhUnswept || []).slice(0, 2),
      eqlUnswept: (structure.liquidity?.eqlUnswept || []).slice(0, 2),
    },
    recentEvents: (structure.recentEvents || []).slice(-3),
    checklist:    structure.checklist,
  });
}

// ── Tier 1: Claude ────────────────────────────────────────────────────────────

async function callClaude(userMsg) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY not set');

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model: 'claude-sonnet-4-6', max_tokens: 300,
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: userMsg }],
    }),
    signal: AbortSignal.timeout(15000),   // hard timeout — never let narrative gen hang the cron
  });

  const data = await res.json();
  if (!res.ok) {
    const msg = data?.error?.message || JSON.stringify(data);
    // Classify as credits error so caller knows to failover
    if (msg.includes('credit') || msg.includes('balance')) throw new Error('CREDITS_EXHAUSTED: ' + msg);
    if (res.status === 429) throw new Error('RATE_LIMITED: ' + msg);
    throw new Error('CLAUDE_ERROR: ' + msg);
  }

  const text = data.content?.[0]?.text;
  if (!text) throw new Error('CLAUDE_ERROR: empty response');
  return text;
}

// ── Tier 2: Gemini ────────────────────────────────────────────────────────────

async function callGemini(userMsg) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error('GEMINI_API_KEY not set');

  const model = process.env.GEMINI_MODEL || 'gemini-2.0-flash';
  const url   = 'https://generativelanguage.googleapis.com/v1beta/models/' +
                model + ':generateContent?key=' + apiKey;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [{ role: 'user', parts: [{ text: userMsg }] }],
      generationConfig: { maxOutputTokens: 300, temperature: 0.3 },
    }),
    signal: AbortSignal.timeout(15000),
  });

  const data = await res.json();
  if (!res.ok) throw new Error('GEMINI_ERROR: ' + JSON.stringify(data?.error || data));

  const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new Error('GEMINI_ERROR: empty response');
  return text;
}

// ── Main export ───────────────────────────────────────────────────────────────

async function generateNarrative({ symbol, mode, structure }) {
  const userMsg = buildUserPrompt(symbol, mode, structure);

  // Tier 1 — Claude
  try {
    const text = await callClaude(userMsg);
    console.log('[claude] Tier 1 (Claude) succeeded for ' + symbol);
    return text;
  } catch (err) {
    console.warn('[claude] Tier 1 failed for ' + symbol + ': ' + err.message);
  }

  // Tier 2 — Gemini
  try {
    const text = await callGemini(userMsg);
    console.log('[claude] Tier 2 (Gemini) succeeded for ' + symbol);
    return text;
  } catch (err) {
    console.warn('[claude] Tier 2 failed for ' + symbol + ': ' + err.message);
  }

  // Tier 3 — Rule-based (always works)
  console.warn('[claude] Tier 3 (rule-based) for ' + symbol + ' — add ANTHROPIC_API_KEY or GEMINI_API_KEY');
  return buildFallbackNarrative({ symbol, mode, structure });
}

module.exports = { generateNarrative };
