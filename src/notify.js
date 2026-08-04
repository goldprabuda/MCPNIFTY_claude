/**
 * src/notify.js — alert delivery to Telegram and ntfy.sh
 *
 * ALL messages are plain text — no parse_mode Markdown.
 * Telegram silently drops messages when Markdown fails,
 * which was causing alerts to disappear entirely.
 */

const FMT = n => n != null ? Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 }) : '—';

async function tg(text, notify = false) {
  const token  = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) { console.warn('[notify] Telegram not configured.'); return; }
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json' },
    body:    JSON.stringify({
      chat_id:              chatId,
      text:                 String(text).slice(0, 4000),   // Telegram 4096 char limit
      disable_notification: !notify,
      disable_web_page_preview: true,
      // NO parse_mode — plain text always works
    }),
  });
  if (!res.ok) {
    const err = await res.text();
    console.error('[notify] Telegram failed:', err);
  }
}

async function ntfy(topic, title, body, priority = 3) {
  if (!topic) { console.warn('[notify] ntfy topic not configured.'); return; }
  // ntfy rejects non-ASCII in HTTP headers — strip from title header only
  const safeTitle = (title || '').replace(/[^\x00-\x7F]/g, '').trim() || 'SMC Alert';
  const res = await fetch(`https://ntfy.sh/${topic}`, {
    method:  'POST',
    headers: { 'Title': safeTitle, 'Priority': String(priority) },
    body:    String(body).slice(0, 2000),
  });
  if (!res.ok) console.error('[notify] ntfy failed:', await res.text());
}

// ── Formatters ───────────────────────────────────────────────────────────────

function buildTradeAlertText({ symbol, signal, checklist }) {
  const FMT = n => n != null ? Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 }) : '—';
const PCT  = n => n != null ? (n > 0 ? '+' : '') + n.toFixed(1) + '%' : '—';

function buildOptionAdviceText(advice) {
  if (!advice) return '';
  const r   = advice.recommendation;
  const m   = r.metrics;
  const alt = advice.alternatives;

  const lines = [
    '',
    '=== ' + r.strike + ' ' + r.optionType + ' — ' + (advice.optionType === 'CE' ? 'CALL' : 'PUT') + ' OPTION ===',
    'Expiry:      ' + advice.expiry + ' (' + (advice.daysToExpiry || '?') + ' days)',
    'Buy at:      ₹' + FMT(m.ask) + ' (ask price)',
    'Lot size:    ' + advice.lotSize + ' units',
    '',
    'Break-even:  ₹' + FMT(r.breakEven) + ' at expiry',
    'Expected at T1: ' + PCT(m.pnlAtT1Pct) + ' (₹' + FMT(m.pnlAtT1) + ')',
    'Expected at T2: ' + PCT(m.pnlAtT2Pct) + ' (₹' + FMT(m.pnlAtT2) + ')',
    'Loss at SL:  ' + PCT(m.pnlAtSLPct) + ' (₹' + FMT(m.pnlAtSL) + ')',
    '',
    'Delta: ' + m.delta + '   Theta: ' + (m.theta != null ? m.theta + '/day' : '—'),
    'IV:    ' + advice.ivStatus,
  ];

  if (advice.thetaWarning) {
    lines.push('Theta warn: ' + advice.thetaWarning);
  }

  if (alt && alt.length) {
    lines.push('');
    lines.push('Alternatives:');
    alt.forEach(function(a) {
      lines.push(
        '  ' + a.strike + ' ' + a.optionType +
        ' ₹' + FMT(a.metrics.ask) +
        '  delta ' + a.metrics.delta +
        '  T1: ' + PCT(a.metrics.pnlAtT1Pct)
      );
    });
  }

  lines.push('');
  lines.push('(P&L estimates are approximate. Actual depends on IV and holding period.)');
  return lines.join('\n');
}

// Updated sendTradeAlert — drop this into notify.js
async function sendTradeAlert({ symbol, mode, signal, checklist, narrative, optionAdvice }) {
  const dir       = signal.direction === 'long' ? 'LONG' : 'SHORT';
  const retestType = signal.retest && signal.retest.type !== 'none' ? signal.retest.type : null;
  const dimLine   = Object.entries(signal.scores || {})
    .map(([k, v]) => k.slice(0,3).toUpperCase() + ' ' + v.score + '/' + v.max).join('  ');
  const chkLine   = checklist
    ? 'Checklist: ' + checklist.passed + '/' + (checklist.passed + checklist.failed) +
      ' pass | clearToTrade: ' + (checklist.clearToTrade ? 'YES' : 'NO')
    : '';

  const tgText = [
    '=== ' + symbol + ' — ' + dir + ' SIGNAL ===',
    'Score: ' + signal.scoreLabel + ' (' + signal.confidence + '%) — ' + (signal.confLabel || 'GOOD'),
    'Candle body: ' + signal.bodyRatio + '%',
    retestType ? 'Retest: ' + retestType + ' @ ₹' + FMT(signal.retest?.level) : null,
    '',
    '--- Trade Plan (Index) ---',
    'Entry:  ₹' + FMT(signal.entry?.low) + ' – ' + FMT(signal.entry?.high),
    'Stop:   ₹' + FMT(signal.sl),
    'T1:     ₹' + FMT(signal.t1) + '  (R:R ' + signal.rr + 'x)',
    'T2:     ₹' + FMT(signal.t2),
    '',
    dimLine,
    chkLine,
    buildOptionAdviceText(optionAdvice),
  ].filter(s => s !== null).join('\n');

  const ntfyBody = [
    symbol + ' ' + dir + ' ' + signal.confidence + '% | ' + (retestType || 'no retest'),
    'Entry ₹' + FMT(signal.entry?.low) + '-' + FMT(signal.entry?.high) +
      ' | SL ₹' + FMT(signal.sl) +
      ' | T1 ₹' + FMT(signal.t1) + ' (' + signal.rr + 'x)',
    optionAdvice
      ? 'Option: ' + optionAdvice.recommendation.strike + ' ' + optionAdvice.optionType +
        ' ₹' + FMT(optionAdvice.recommendation.metrics.ask) +
        ' | T1: ' + PCT(optionAdvice.recommendation.metrics.pnlAtT1Pct)
      : 'Score ' + signal.scoreLabel,
  ].join('\n');

  const topic = process.env.NTFY_TOPIC;
  await Promise.all([
    tg(tgText, true),
    ntfy(topic, symbol + ' ' + dir + ' SIGNAL', ntfyBody, 4),
  ]);
  console.log('[notify] Trade alert: ' + symbol + ' ' + signal.direction + ' score=' + signal.scoreLabel);
}

function buildNtfyBody({ symbol, signal }) {
  return [
    `${symbol} ${signal.direction?.toUpperCase()} ${signal.confidence}% | ${signal.retest?.type || 'no retest'}`,
    `Entry ${FMT(signal.entry?.low)}-${FMT(signal.entry?.high)} | SL ${FMT(signal.sl)} | T1 ${FMT(signal.t1)} (${signal.rr}x)`,
    `Score ${signal.scoreLabel} | R:R ${signal.rr}x`,
  ].join('\n');
}

// ── Public ────────────────────────────────────────────────────────────────────

async function sendTradeAlert({ symbol, mode, signal, checklist, narrative }) {
  const tgText   = buildTradeAlertText({ symbol, signal, checklist });
  const ntfyBody = buildNtfyBody({ symbol, signal });
  const topic    = process.env.NTFY_TOPIC;
  await Promise.all([
    tg(tgText, true),                               // push notification
    ntfy(topic, `${symbol} ${signal.direction?.toUpperCase()} SIGNAL`, ntfyBody, 4),
  ]);
  console.log(`[notify] Trade alert: ${symbol} ${signal.direction} score=${signal.scoreLabel}`);
}

async function sendStructureDigest({ symbol, narrative }) {
  const text = `${symbol} — Premarket\n\n${narrative || 'No analysis available.'}`;
  await tg(text, false);                            // no push sound
  console.log(`[notify] Digest: ${symbol}`);
}

async function sendHealthAlert(text) {
  const healthTopic = process.env.NTFY_HEALTH_TOPIC || process.env.NTFY_TOPIC;
  const safeText    = String(text || '').replace(/[^\x00-\x7F]/g, '').trim();
  await Promise.all([
    tg(`HEALTH ALERT\n${text}`, true),
    ntfy(healthTopic, 'SMC Bot Health Alert', safeText, 5),
  ]);
}

module.exports = { sendTradeAlert, sendStructureDigest, sendHealthAlert };
