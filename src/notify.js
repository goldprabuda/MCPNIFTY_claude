/**
 * src/notify.js — alert delivery to Telegram and ntfy.sh
 *
 * Three alert types:
 *   sendTradeAlert      — signal fired (high-priority push on both channels)
 *   sendStructureDigest — premarket structural read (Telegram only, no push)
 *   sendHealthAlert     — pipeline health / token expiry (ntfy health topic, urgent)
 */

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ── Telegram ──────────────────────────────────────────────────────────────────

async function tg(text, priority = false) {
  const token  = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) { console.warn('[notify] Telegram not configured, skipping.'); return; }

  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json' },
    body:    JSON.stringify({
      chat_id:                chatId,
      text,
      parse_mode:             'Markdown',
      disable_notification:   !priority,
      disable_web_page_preview: true,
    }),
  });
  if (!res.ok) console.error('[notify] Telegram send failed:', await res.text());
}

// ── ntfy ─────────────────────────────────────────────────────────────────────

async function ntfy(topic, title, body, priority = 3) {
  if (!topic) { console.warn('[notify] ntfy topic not configured, skipping.'); return; }
  // ntfy chokes on non-ASCII in headers — strip emoji from title header only
  const safeTitle = (title || '').replace(/[^\x00-\x7F]/g, '').trim();
  const res = await fetch(`https://ntfy.sh/${topic}`, {
    method:  'POST',
    headers: { 'Title': safeTitle, 'Priority': String(priority) },
    body,
  });
  if (!res.ok) console.error('[notify] ntfy send failed:', await res.text());
}

// ── Formatters ───────────────────────────────────────────────────────────────

const FMT = n => n != null ? Number(n).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 }) : '—';

function formatTradeAlert({ symbol, mode, signal, checklist }) {
  const dir        = signal.direction === 'long' ? '🟢 LONG' : '🔴 SHORT';
  const confBadge  = signal.confLabel === 'VERY HIGH' ? '🔥' : signal.confLabel === 'HIGH' ? '✅' : '📊';
  const retest     = signal.retest?.type !== 'none' ? signal.retest.type : 'no retest';
  const retestLvl  = signal.retest?.level ? ` @ ₹${FMT(signal.retest.level)}` : '';

  // Score bar: filled squares for each point
  const dimScores  = Object.entries(signal.scores || {});
  const scoreLine  = dimScores.map(([k, v]) =>
    v.score === v.max ? `${k[0].toUpperCase()}✓` : v.score > 0 ? `${k[0].toUpperCase()}~` : `${k[0].toUpperCase()}✗`
  ).join(' · ');

  const chkLine = checklist
    ? `Checklist: ${checklist.passed}/${checklist.passed + checklist.failed} · ${checklist.clearToTrade ? 'CLEAR ✅' : 'NOT CLEAR ⚠'}`
    : '';

  // Telegram (full detail, Markdown)
  const tgMsg = [
    `*${symbol} — ${dir} SIGNAL*`,
    `${confBadge} Score *${signal.scoreLabel}* (${signal.confidence}%) · Body *${signal.bodyRatio}%*`,
    `Retest: *${retest}*${retestLvl}`,
    ``,
    `📊 *Trade Plan*`,
    `Entry:  ₹${FMT(signal.entry?.low)} – ${FMT(signal.entry?.high)}`,
    `Stop:   ₹${FMT(signal.sl)}`,
    `T1:     ₹${FMT(signal.t1)}  *(R:R ${signal.rr}×)*`,
    `T2:     ₹${FMT(signal.t2)}`,
    ``,
    `${scoreLine}`,
    chkLine,
  ].filter(Boolean).join('\n');

  // ntfy (compact, plain text)
  const ntfyBody = [
    `${symbol} ${signal.direction?.toUpperCase()} ${signal.confidence}% | ${retest}${retestLvl}`,
    `Entry ₹${FMT(signal.entry?.low)}-${FMT(signal.entry?.high)} | SL ₹${FMT(signal.sl)} | T1 ₹${FMT(signal.t1)} (${signal.rr}×)`,
    `Score ${signal.scoreLabel} | ${scoreLine}`,
  ].join('\n');

  return { tgMsg, ntfyBody };
}

function formatDigest({ symbol, narrative }) {
  return `*${symbol} — Premarket*\n\n${narrative || 'No narrative available.'}`;
}

// ── Public functions ──────────────────────────────────────────────────────────

async function sendTradeAlert({ symbol, mode, signal, checklist, narrative }) {
  const { tgMsg, ntfyBody } = formatTradeAlert({ symbol, mode, signal, checklist });
  const topic = process.env.NTFY_TOPIC;
  await Promise.all([
    tg(tgMsg, true),
    ntfy(topic, `${symbol} ${signal.direction?.toUpperCase()} SIGNAL`, ntfyBody, 4),
  ]);
  console.log(`[notify] Trade alert sent: ${symbol} ${signal.direction} score=${signal.scoreLabel}`);
}

async function sendStructureDigest({ symbol, narrative }) {
  const msg = formatDigest({ symbol, narrative });
  await tg(msg, false);  // no push sound for premarket digest
  console.log(`[notify] Digest sent: ${symbol}`);
}

async function sendHealthAlert(text) {
  const healthTopic = process.env.NTFY_HEALTH_TOPIC || process.env.NTFY_TOPIC;
  const safeText    = (text || '').replace(/[^\x00-\x7F]/g, '').trim();
  await Promise.all([
    tg(`⚠ *Health Alert*\n${text}`, true),
    ntfy(healthTopic, 'SMC Bot Health Alert', safeText, 5),
  ]);
}

module.exports = { sendTradeAlert, sendStructureDigest, sendHealthAlert };
