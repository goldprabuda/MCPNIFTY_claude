/**
 * src/notify.js — plain-text alerts to Telegram and ntfy.sh.
 * NO parse_mode — Telegram silently drops messages with broken Markdown.
 */

const FMT = n => n != null ? Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 }) : '—';
const PCT  = n => n != null ? (n > 0 ? '+' : '') + n.toFixed(1) + '%' : '—';

async function tg(text, notify = false) {
  const token = process.env.TELEGRAM_BOT_TOKEN, chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) { console.warn('[notify] Telegram not configured.'); return; }
  const res = await fetch('https://api.telegram.org/bot' + token + '/sendMessage', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text: String(text).slice(0, 4000), disable_notification: !notify, disable_web_page_preview: true }),
  });
  if (!res.ok) console.error('[notify] Telegram failed:', await res.text());
}

async function ntfy(topic, title, body, priority = 3) {
  if (!topic) { console.warn('[notify] ntfy not configured.'); return; }
  const safeTitle = (title || '').replace(/[^\x00-\x7F]/g, '').trim() || 'SMC Alert';
  const res = await fetch('https://ntfy.sh/' + topic, {
    method: 'POST', headers: { 'Title': safeTitle, 'Priority': String(priority) },
    body: String(body).slice(0, 2000),
  });
  if (!res.ok) console.error('[notify] ntfy failed:', await res.text());
}

function buildOptionBlock(advice) {
  if (!advice) return '';
  const r = advice.recommendation, m = r && r.metrics;
  if (!r || !m) return '';
  const lines = [
    '',
    '=== ' + r.strike + ' ' + r.optionType + ' — ' + (advice.optionType === 'CE' ? 'CALL' : 'PUT') + ' OPTION ===',
    'Expiry:      ' + (advice.expiry || '—') + ' (' + (advice.daysToExpiry || '?') + ' days)',
    'Buy at:      ₹' + FMT(m.ask) + ' (ask price)',
    'Lot size:    ' + (advice.lotSize || '—') + ' units',
    '',
    'Break-even:  ₹' + FMT(r.breakEven) + ' at expiry',
    'Expected T1: ' + PCT(m.pnlAtT1Pct) + ' (₹' + FMT(m.pnlAtT1) + ')',
    'Expected T2: ' + PCT(m.pnlAtT2Pct) + ' (₹' + FMT(m.pnlAtT2) + ')',
    'Loss at SL:  ' + PCT(m.pnlAtSLPct) + ' (₹' + FMT(m.pnlAtSL) + ')',
    'Delta: ' + m.delta + '   Theta: ' + (m.theta != null ? m.theta + '/day' : '—'),
    'IV:    ' + (advice.ivStatus || '—'),
  ];
  if (advice.thetaWarning) lines.push('Theta: ' + advice.thetaWarning);
  if (advice.alternatives && advice.alternatives.length) {
    lines.push('');
    lines.push('Alternatives:');
    advice.alternatives.forEach(a => {
      lines.push('  ' + a.strike + ' ' + a.optionType + ' ₹' + FMT(a.metrics.ask) + '  delta ' + a.metrics.delta + '  T1: ' + PCT(a.metrics.pnlAtT1Pct));
    });
  }
  lines.push('');
  lines.push('(P&L estimates are approximate — actual depends on IV and holding period.)');
  return lines.join('\n');
}

async function sendTradeAlert({ symbol, mode, signal, checklist, narrative }) {
  const dir      = signal.direction === 'long' ? 'LONG' : 'SHORT';
  const retest   = signal.retest && signal.retest.type !== 'none' ? signal.retest.type + ' @ ₹' + FMT(signal.retest?.level) : null;
  const dimLine  = Object.entries(signal.scores || {}).map(([k, v]) => k.slice(0,3).toUpperCase() + ' ' + v.score + '/' + v.max).join('  ');
  const chkLine  = checklist ? 'Checklist: ' + checklist.passed + '/' + (checklist.passed + checklist.failed) + ' | clearToTrade: ' + (checklist.clearToTrade ? 'YES' : 'NO') : '';

  const tgText = [
    '=== ' + symbol + ' — ' + dir + ' SIGNAL ===',
    'Score: ' + signal.scoreLabel + ' (' + signal.confidence + '%) — ' + (signal.confLabel || 'GOOD'),
    'Candle body: ' + (signal.bodyRatio || '?') + '%',
    retest ? 'Retest: ' + retest : null,
    '',
    '--- Trade Plan ---',
    'Entry:  ₹' + FMT(signal.entry?.low) + ' – ' + FMT(signal.entry?.high),
    'Stop:   ₹' + FMT(signal.sl),
    'T1:     ₹' + FMT(signal.t1) + '  (R:R ' + signal.rr + 'x)',
    'T2:     ₹' + FMT(signal.t2),
    '',
    dimLine,
    chkLine,
    buildOptionBlock(signal.optionAdvice),
  ].filter(s => s !== null).join('\n');

  const optShort = signal.optionAdvice
    ? 'Option: ' + signal.optionAdvice.recommendation.strike + ' ' + signal.optionAdvice.optionType +
      ' ₹' + FMT(signal.optionAdvice.recommendation.metrics.ask) +
      ' | T1: ' + PCT(signal.optionAdvice.recommendation.metrics.pnlAtT1Pct)
    : 'Score ' + signal.scoreLabel;

  const ntfyBody = [
    symbol + ' ' + dir + ' ' + signal.confidence + '% | ' + (retest || 'no retest'),
    'Entry ₹' + FMT(signal.entry?.low) + '-' + FMT(signal.entry?.high) + ' | SL ₹' + FMT(signal.sl) + ' | T1 ₹' + FMT(signal.t1) + ' (' + signal.rr + 'x)',
    optShort,
  ].join('\n');

  const topic = process.env.NTFY_TOPIC;
  await Promise.all([tg(tgText, true), ntfy(topic, symbol + ' ' + dir + ' SIGNAL', ntfyBody, 4)]);
  console.log('[notify] Trade alert: ' + symbol + ' ' + signal.direction + ' score=' + signal.scoreLabel);
}

async function sendStructureDigest({ symbol, narrative }) {
  const text = symbol + ' — Premarket\n\n' + (narrative || 'No analysis available.');
  await tg(text, false);
  console.log('[notify] Digest: ' + symbol);
}

async function sendHealthAlert(text) {
  const healthTopic = process.env.NTFY_HEALTH_TOPIC || process.env.NTFY_TOPIC;
  const safeText = String(text || '').replace(/[^\x00-\x7F]/g, '').trim();
  await Promise.all([tg('HEALTH ALERT\n' + text, true), ntfy(healthTopic, 'SMC Bot Health Alert', safeText, 5)]);
}

module.exports = { sendTradeAlert, sendStructureDigest, sendHealthAlert };
