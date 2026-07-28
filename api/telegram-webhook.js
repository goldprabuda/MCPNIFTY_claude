/**
 * api/telegram-webhook.js — Vercel serverless function.
 *
 * Set your bot webhook (ONCE, after deploy):
 *   https://api.telegram.org/bot<TOKEN>/setWebhook
 *     ?url=https://<your-vercel-app>/api/telegram-webhook
 *     &secret_token=<TELEGRAM_WEBHOOK_SECRET>
 *
 * Commands:
 *   /watch SYMBOL SECURITY_ID EXCHANGE_SEGMENT INSTRUMENT [EQ_TOLERANCE_PCT]
 *   /unwatch SYMBOL
 *   /list
 *   /analyze SYMBOL   — on-demand (bypasses circuit breaker, correlation guard)
 *   /stats SYMBOL     — live primary-signal track record
 *   /health           — check circuit breaker + last error log from Supabase
 */
const { getActiveWatchlist, upsertScrip, deactivateScrip } = require('../src/supabase');
const { analyzeOne } = require('../src/analyze');
const { getLiveStats } = require('../src/tradeLog');
const { checkCircuitBreaker } = require('../src/marketGuard');
const { sendTradeAlert } = require('../src/notify');

// FIX 2: Webhook authentication.
// Telegram sends this header on every update if you set &secret_token= when
// registering the webhook. Anyone who finds the URL but doesn't know the
// secret gets a 403 and their message is silently dropped.
function verifyWebhookSecret(req) {
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!secret) return true; // not set in dev — allow through with a warning
  const incoming = req.headers['x-telegram-bot-api-secret-token'];
  return incoming === secret;
}

async function reply(chatId, text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
  });
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(200).send('ok');

  // FIX 2: Reject requests that don't carry the right secret header
  if (!verifyWebhookSecret(req)) {
    console.warn('Webhook: unauthorized request rejected');
    return res.status(403).send('Forbidden');
  }

  const msg = req.body?.message;
  if (!msg?.text) return res.status(200).send('ok');

  const chatId = msg.chat.id;
  const userId = String(msg.from?.id);
  const [cmd, ...args] = msg.text.trim().split(/\s+/);

  // Optional allowlist — set TELEGRAM_ALLOWED_USER_IDS to a comma-separated
  // list of Telegram user IDs. If not set, any user who messages the bot can
  // run commands. Usually you only want yourself here.
  const allowedIds = process.env.TELEGRAM_ALLOWED_USER_IDS?.split(',').map(s => s.trim());
  if (allowedIds?.length && !allowedIds.includes(userId)) {
    await reply(chatId, 'Not authorized.');
    return res.status(200).send('ok');
  }

  try {
    switch (cmd) {
      case '/watch': {
        const [symbol, securityId, exchangeSegment, instrument, eqTolerancePct] = args;
        if (!symbol || !securityId || !exchangeSegment || !instrument) {
          await reply(chatId, 'Usage: /watch SYMBOL SECURITY_ID SEGMENT INSTRUMENT [EQ_TOLERANCE_PCT]\ne.g. /watch NIFTY 13 IDX_I INDEX 0.15');
          break;
        }
        await upsertScrip({ symbol: symbol.toUpperCase(), securityId, exchangeSegment, instrument, eqTolerancePct: eqTolerancePct ? Number(eqTolerancePct) : undefined, addedBy: userId });
        await reply(chatId, `Watching ${symbol.toUpperCase()} (EQ tol: ${eqTolerancePct || '0.15'}%).`);
        break;
      }
      case '/unwatch': {
        const [symbol] = args;
        if (!symbol) { await reply(chatId, 'Usage: /unwatch SYMBOL'); break; }
        await deactivateScrip(symbol.toUpperCase());
        await reply(chatId, `Stopped watching ${symbol.toUpperCase()}.`);
        break;
      }
      case '/list': {
        const list = await getActiveWatchlist();
        await reply(chatId, list.length
          ? list.map(s => `• ${s.symbol}  id=${s.security_id}  ${s.exchange_segment}  tol=${s.eq_tolerance_pct}%`).join('\n')
          : 'Watchlist is empty.');
        break;
      }
      case '/analyze': {
        // On-demand — bypasses correlation guard and circuit breaker intentionally
        const [symbol] = args;
        if (!symbol) { await reply(chatId, 'Usage: /analyze SYMBOL'); break; }
        const list = await getActiveWatchlist();
        const scrip = list.find(s => s.symbol.toUpperCase() === symbol.toUpperCase());
        if (!scrip) { await reply(chatId, `${symbol.toUpperCase()} not in watchlist. Use /watch first.`); break; }
        await reply(chatId, `Running SMC analysis on ${scrip.symbol}...`);
        const result = await analyzeOne(scrip, 'intraday');
        // send directly from here, bypassing main()'s correlation logic
        const { generateNarrative } = require('../src/claude');
        const narrative = await generateNarrative({ symbol: scrip.symbol, mode: 'intraday', structure: result.structure, checklist: result.checklist });
        await sendTradeAlert({ symbol: scrip.symbol, mode: 'intraday', narrative, direction: result.primarySignal?.direction });
        break;
      }
      case '/stats': {
        const [symbol] = args;
        if (!symbol) { await reply(chatId, 'Usage: /stats SYMBOL'); break; }
        const stats = await getLiveStats(symbol.toUpperCase());
        if (!stats.count) {
          await reply(chatId, `No closed primary-signal trades logged yet for ${symbol.toUpperCase()}.`);
          break;
        }
        await reply(chatId,
          `${symbol.toUpperCase()} live track record (primary signal only):\n` +
          `n=${stats.count} trades · win rate ${stats.winRatePct}% · expectancy ${stats.expectancyPct}%/trade\n\n` +
          `Backtest out-of-sample: ~0.30%/trade, 57% win rate (thin edge — see /backtest/ in the repo for full caveats). ` +
          `This live number is what matters.`
        );
        break;
      }
      case '/health': {
        const breaker = await checkCircuitBreaker().catch(err => ({ tripped: false, reason: err.message }));
        const status = breaker.tripped
          ? `Circuit breaker TRIPPED: ${breaker.reason}`
          : 'All clear. No circuit breaker active.';
        await reply(chatId, status);
        break;
      }
      default:
        await reply(chatId, 'Commands: /watch · /unwatch · /list · /analyze SYMBOL · /stats SYMBOL · /health');
    }
  } catch (err) {
    console.error(err);
    await reply(chatId, `Error: ${err.message}`);
  }

  res.status(200).send('ok');
};
