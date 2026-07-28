/**
 * notify.js — send alerts to Telegram and ntfy.sh.
 *
 * Three distinct channels (never mix them — each has a different urgency):
 *   sendTradeAlert  — a primary-signal or meaningful checklist change. High priority.
 *   sendStructureDigest — a routine structure read with no primary signal. Low priority.
 *   sendHealthAlert — pipeline failures, token expiry, circuit-breaker trips.
 *                     Goes to a SEPARATE ntfy topic so it can't get buried under trade noise.
 *
 * Requires env vars:
 *   TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID
 *   NTFY_TOPIC          (trade alerts)
 *   NTFY_HEALTH_TOPIC   (pipeline health — different topic, different ntfy subscription)
 */

// ntfy chokes on non-ASCII in headers (learned the hard way on the gold pipeline)
function asciiOnly(s) { return String(s).replace(/[^\x00-\x7F]/g, ''); }

async function postTelegram(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) { console.warn('Telegram not configured, skipping.'); return; }
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
  });
  if (!res.ok) console.error('Telegram send failed:', await res.text());
}

async function postNtfy(topic, title, body, priority = 3) {
  if (!topic) { console.warn('ntfy topic not configured, skipping.'); return; }
  const res = await fetch(`https://ntfy.sh/${topic}`, {
    method: 'POST',
    headers: { 'Title': asciiOnly(title), 'Priority': String(priority) },
    body,
  });
  if (!res.ok) console.error('ntfy send failed:', await res.text());
}

/** HIGH PRIORITY — primary signal fired or meaningful checklist change. */
async function sendTradeAlert({ symbol, mode, narrative, direction }) {
  const emoji = direction === 'long' ? 'LONG' : direction === 'short' ? 'SHORT' : 'SIGNAL';
  const title = `${symbol} ${emoji} [${mode}]`;
  const body = `${title}\n\n${narrative}`;
  await Promise.all([
    postTelegram(body),
    postNtfy(process.env.NTFY_TOPIC, title, narrative, 4), // priority 4 = high
  ]);
}

/** LOW PRIORITY — routine structure read, no actionable signal. Telegram only,
 * no push notification — you can read it in the chat at your own pace. */
async function sendStructureDigest({ symbol, mode, narrative }) {
  const body = `[digest] ${symbol} ${mode}\n\n${narrative}`;
  await postTelegram(body);
  // no ntfy push — deliberate. A push notification that says "nothing fired"
  // trains you to ignore pushes, which defeats the purpose of the signal channel.
}

/** PIPELINE HEALTH — failures, expired tokens, circuit-breaker trips.
 * Goes to NTFY_HEALTH_TOPIC so it can't get mixed with trade alerts.
 * You want to be woken up by this even if you've muted trade notifications. */
async function sendHealthAlert(message) {
  const title = 'SMC Bot - Pipeline Alert';
  console.error('[HEALTH]', message);
  await Promise.all([
    postTelegram(`PIPELINE ALERT\n\n${message}`),
    postNtfy(process.env.NTFY_HEALTH_TOPIC || process.env.NTFY_TOPIC, title, message, 5), // priority 5 = urgent
  ]);
}

module.exports = { sendTradeAlert, sendStructureDigest, sendHealthAlert, postTelegram };
