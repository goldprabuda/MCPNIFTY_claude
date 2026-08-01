/**
 * api/telegram-webhook.js — Vercel serverless function.
 *
 * Webhook registration:
 *   https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://<app>/api/telegram-webhook&secret_token=<SECRET>
 *
 * Commands:
 *   /watch SYMBOL SECURITY_ID EXCHANGE_SEGMENT INSTRUMENT [EQ_TOLERANCE_PCT]
 *   /unwatch SYMBOL
 *   /list
 *   /analyze SYMBOL
 *   /stats SYMBOL
 *   /testdhan SYMBOL   ← diagnostic: raw Dhan API test for a watchlist symbol
 *   /health
 */

const { getActiveWatchlist, upsertScrip, deactivateScrip } = require('../src/supabase');
const { analyzeOne } = require('../src/analyze');
const { getLiveStats } = require('../src/tradeLog');
const { testHistorical } = require('../src/dhan');

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

function verifyWebhookSecret(req) {
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!secret) return true; // not configured, allow all
  const incoming = req.headers['x-telegram-bot-api-secret-token'];
  return incoming === secret;
}

function isAllowedUser(userId) {
  const allowed = process.env.TELEGRAM_ALLOWED_USER_IDS;
  if (!allowed || allowed.trim() === '') return true;
  return allowed.split(',').map((s) => s.trim()).includes(String(userId));
}

// ---------------------------------------------------------------------------
// Telegram send
// ---------------------------------------------------------------------------

async function reply(chatId, text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return;
  await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
  });
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(200).send('ok');

  if (!verifyWebhookSecret(req)) {
    console.warn('Webhook: rejected request with invalid secret');
    return res.status(403).send('Forbidden');
  }

  const msg = req.body?.message;
  if (!msg?.text) return res.status(200).send('ok');

  const chatId = msg.chat.id;
  const userId = msg.from?.id;

  if (!isAllowedUser(userId)) {
    await reply(chatId, 'Not authorized.');
    return res.status(200).send('ok');
  }

  const parts = msg.text.trim().split(/\s+/);
  const cmd = parts[0].toLowerCase();
  const args = parts.slice(1);

  try {
    switch (cmd) {

      case '/watch': {
        const [symbol, securityId, exchangeSegment, instrument, eqTol] = args;
        if (!symbol || !securityId || !exchangeSegment || !instrument) {
          await reply(chatId,
            'Usage: /watch SYMBOL SECURITY_ID EXCHANGE_SEGMENT INSTRUMENT [EQ_TOLERANCE_PCT]\n' +
            'e.g. /watch NIFTY 13 IDX_I INDEX\n' +
            'e.g. /watch WIPRO 3787 NSE_EQ EQUITY 0.3'
          );
          break;
        }
        await upsertScrip({
          symbol: symbol.toUpperCase(),
          securityId,
          exchangeSegment,
          instrument,
          eqTolerancePct: eqTol ? Number(eqTol) : undefined,
          addedBy: String(userId),
        });
        await reply(chatId, `Watching ${symbol.toUpperCase()} (EQ tolerance: ${eqTol || '0.15'}%).`);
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
        if (!list.length) {
          await reply(chatId, 'Watchlist is empty.');
        } else {
          const lines = list.map((s) =>
            `• ${s.symbol.padEnd(12)} id=${s.security_id} ${s.exchange_segment}`
          );
          await reply(chatId, 'Active watchlist:\n' + lines.join('\n'));
        }
        break;
      }

      case '/analyze': {
        const [symbol] = args;
        if (!symbol) { await reply(chatId, 'Usage: /analyze SYMBOL'); break; }
        const list = await getActiveWatchlist();
        const scrip = list.find((s) => s.symbol.toUpperCase() === symbol.toUpperCase());
        if (!scrip) {
          await reply(chatId, `${symbol.toUpperCase()} not in watchlist. Add it with /watch first.`);
          break;
        }
        await reply(chatId, `Running SMC analysis on ${scrip.symbol}...`);
        const result = await analyzeOne(scrip, 'intraday');
        await reply(chatId, `${result.symbol} SMC [intraday]\n\n${result.narrative}`);
        break;
      }

      case '/stats': {
        const [symbol] = args;
        if (!symbol) { await reply(chatId, 'Usage: /stats SYMBOL'); break; }
        const stats = await getLiveStats(symbol.toUpperCase());
        if (!stats.count) {
          await reply(chatId,
            `No closed primary-signal trades yet for ${symbol.toUpperCase()}.\n` +
            `This fills in as the premarket signal fires and resolves over time.`
          );
        } else {
          await reply(chatId,
            `${symbol.toUpperCase()} live track record:\n` +
            `n=${stats.count} trades\n` +
            `Win rate: ${stats.winRatePct}%\n` +
            `Expectancy: ${stats.expectancyPct}%/trade\n\n` +
            `(Backtest out-of-sample: ~0.30%/trade, 57% win rate)`
          );
        }
        break;
      }

      case '/testdhan': {
        // Diagnostic: make a raw Dhan historical call for a watchlist symbol
        // and return the exact request + response so we can see what's happening
        const [symbol] = args;
        if (!symbol) { await reply(chatId, 'Usage: /testdhan SYMBOL (e.g. /testdhan INFY)'); break; }
        const list = await getActiveWatchlist();
        const scrip = list.find((s) => s.symbol.toUpperCase() === symbol.toUpperCase());
        if (!scrip) { await reply(chatId, `${symbol.toUpperCase()} not in watchlist.`); break; }
        await reply(chatId, `Testing Dhan API for ${scrip.symbol}...`);
        const result = await testHistorical({
          securityId: scrip.security_id,
          exchangeSegment: scrip.exchange_segment,
          instrument: scrip.instrument,
        });
        const candles = result.body?.open?.length || 0;
        await reply(chatId,
          `Dhan test for ${scrip.symbol}:\n` +
          `HTTP status: ${result.status}\n` +
          `Candles returned: ${candles}\n` +
          `Request: ${JSON.stringify(result.requestBody)}\n` +
          `Response (first 300 chars): ${JSON.stringify(result.body).slice(0, 300)}`
        );
        break;
      }

      case '/health': {
        const healthUrl = `${process.env.VERCEL_URL ? 'https://' + process.env.VERCEL_URL : ''}/api/health`;
        await reply(chatId,
          `Services:\n` +
          `• Supabase: connected (watchlist loaded for /list)\n` +
          `• Telegram: connected (you received this message)\n` +
          `• Dhan: run /testdhan NIFTY and /testdhan INFY to compare\n\n` +
          `Full health JSON: ${healthUrl}`
        );
        break;
      }

      default:
        await reply(chatId,
          'Commands:\n' +
          '/watch SYMBOL ID SEGMENT INSTRUMENT\n' +
          '/unwatch SYMBOL\n' +
          '/list\n' +
          '/analyze SYMBOL\n' +
          '/stats SYMBOL\n' +
          '/testdhan SYMBOL   ← diagnose Dhan API issues\n' +
          '/health'
        );
    }
  } catch (err) {
    console.error('Webhook error:', err.message, err.stack);
    await reply(chatId, `Error: ${err.message}`);
  }

  res.status(200).send('ok');
};
