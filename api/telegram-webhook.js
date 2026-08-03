/**
 * api/telegram-webhook.js — Vercel serverless function.
 *
 * Commands:
 *   /watch SYMBOL SECURITY_ID EXCHANGE_SEGMENT INSTRUMENT [EQ_TOLERANCE]
 *   /unwatch SYMBOL
 *   /list
 *   /analyze SYMBOL
 *   /stats SYMBOL
 *   /testdhan SYMBOL
 *   /tokenhelp          ← P5: step-by-step Dhan token renewal guide
 *   /health
 */
const { getActiveWatchlist, upsertScrip, deactivateScrip } = require('../src/supabase');
const { analyzeOne }     = require('../src/analyze');
const { getLiveStats }   = require('../src/tradeLog');
const { testHistorical } = require('../src/dhan');

function verifyWebhookSecret(req) {
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!secret) return true;
  return req.headers['x-telegram-bot-api-secret-token'] === secret;
}

function isAllowedUser(userId) {
  const allowed = process.env.TELEGRAM_ALLOWED_USER_IDS;
  if (!allowed || !allowed.trim()) return true;
  return allowed.split(',').map(s => s.trim()).includes(String(userId));
}

async function reply(chatId, text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return;
  await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
  });
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(200).send('ok');
  if (!verifyWebhookSecret(req)) return res.status(403).send('Forbidden');

  const msg = req.body?.message;
  if (!msg?.text) return res.status(200).send('ok');

  const chatId  = msg.chat.id;
  const userId  = msg.from?.id;
  if (!isAllowedUser(userId)) { await reply(chatId, 'Not authorized.'); return res.status(200).send('ok'); }

  const parts = msg.text.trim().split(/\s+/);
  const cmd   = parts[0].toLowerCase();
  const args  = parts.slice(1);

  try {
    switch (cmd) {

      case '/watch': {
        const [symbol, securityId, exchangeSegment, instrument, eqTol] = args;
        if (!symbol || !securityId || !exchangeSegment || !instrument) {
          await reply(chatId,
            'Usage: /watch SYMBOL SECURITY_ID EXCHANGE_SEGMENT INSTRUMENT [EQ_TOLERANCE_PCT]\n' +
            'e.g. /watch NIFTY 13 IDX_I INDEX\n' +
            'e.g. /watch KALYANKJIL 2955 NSE_EQ EQUITY 0.3'
          );
          break;
        }
        await upsertScrip({ symbol: symbol.toUpperCase(), securityId, exchangeSegment: exchangeSegment.toUpperCase(), instrument: instrument.toUpperCase(), eqTolerancePct: eqTol ? Number(eqTol) : undefined, addedBy: String(userId) });
        await reply(chatId, `Watching ${symbol.toUpperCase()} (tolerance: ${eqTol || '0.15'}%).`);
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
          ? 'Active watchlist:\n' + list.map(s => `• ${s.symbol.padEnd(12)} id=${s.security_id} ${s.exchange_segment}`).join('\n')
          : 'Watchlist is empty.'
        );
        break;
      }

      case '/analyze': {
        const [symbol] = args;
        if (!symbol) { await reply(chatId, 'Usage: /analyze SYMBOL'); break; }
        const list = await getActiveWatchlist();
        const scrip = list.find(s => s.symbol.toUpperCase() === symbol.toUpperCase());
        if (!scrip) { await reply(chatId, `${symbol.toUpperCase()} not in watchlist.`); break; }
        await reply(chatId, `Running SMC analysis on ${scrip.symbol}...`);
        const result = await analyzeOne(scrip, 'intraday');
        await reply(chatId, `${result.symbol} SMC [intraday]\n\n${result.narrative}`);
        break;
      }

      case '/stats': {
        const [symbol] = args;
        if (!symbol) { await reply(chatId, 'Usage: /stats SYMBOL'); break; }
        const stats = await getLiveStats(symbol.toUpperCase());
        await reply(chatId, stats.count
          ? `${symbol.toUpperCase()} live track record:\nn=${stats.count} trades | Win: ${stats.winRatePct}% | Expectancy: ${stats.expectancyPct}%/trade\n\n(Backtest out-of-sample: ~0.30%/trade, 57% win rate)`
          : `No closed primary-signal trades yet for ${symbol.toUpperCase()}.`
        );
        break;
      }

      case '/testdhan': {
        const [symbol] = args;
        if (!symbol) { await reply(chatId, 'Usage: /testdhan SYMBOL'); break; }
        const list = await getActiveWatchlist();
        const scrip = list.find(s => s.symbol.toUpperCase() === symbol.toUpperCase());
        if (!scrip) { await reply(chatId, `${symbol.toUpperCase()} not in watchlist.`); break; }
        await reply(chatId, `Testing Dhan API for ${scrip.symbol}...`);
        const result = await testHistorical({ securityId: scrip.security_id, exchangeSegment: scrip.exchange_segment, instrument: scrip.instrument });
        const candles = result.body?.open?.length || 0;
        await reply(chatId, `Dhan test: ${scrip.symbol}\nHTTP: ${result.status}\nCandles: ${candles}\nRequest: ${JSON.stringify(result.requestBody)}\nResponse: ${JSON.stringify(result.body).slice(0, 200)}`);
        break;
      }

      case '/testchain': {
        // Diagnostic: verify option chain API works and show raw data
        const [symbol] = args;
        if (!symbol) { await reply(chatId, 'Usage: /testchain SYMBOL (e.g. /testchain NIFTY)'); break; }
        const list = await getActiveWatchlist();
        const scrip = list.find(s => s.symbol.toUpperCase() === symbol.toUpperCase());
        if (!scrip) { await reply(chatId, `${symbol.toUpperCase()} not in watchlist.`); break; }
        await reply(chatId, `Testing option chain for ${scrip.symbol}...`);
        try {
          const { getOptionChainData } = require('../src/optionChain');
          // get current price first
          const { getDailyHistorical } = require('../src/dhan');
          const today = new Date().toISOString().slice(0, 10);
          const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
          const candles = await getDailyHistorical({ securityId: scrip.security_id, exchangeSegment: scrip.exchange_segment, instrument: scrip.instrument, fromDate: weekAgo, toDate: today });
          const currentPrice = candles[candles.length - 1]?.close;
          const data = await getOptionChainData(scrip, currentPrice);
          await reply(chatId,
            `Option chain: ${scrip.symbol}\n` +
            `Current price: ₹${currentPrice}\n` +
            `Nearest expiry: ${data.expiry || 'not found'}\n` +
            `Days to expiry: ${data.daysToExpiry ?? 'unknown'}\n` +
            `IV at ATM: ${data.ivAtm != null ? data.ivAtm.toFixed(1) + '%' : 'unknown — check GitHub Actions logs for field names'}\n` +
            `Bid-ask spread: ${data.bidAskSpreadPct != null ? data.bidAskSpreadPct + '%' : 'unknown'}\n` +
            `Strike OI: ${data.strikeOI != null ? data.strikeOI.toLocaleString('en-IN') : 'unknown'}`
          );
        } catch (err) {
          await reply(chatId, `Option chain test failed: ${err.message}`);
        }
        break;
      }


      case '/tokenhelp': {
        await reply(chatId,
          '🔑 DHAN TOKEN RENEWAL\n\n' +
          'Your Dhan access token expires every ~24-48 hours.\n' +
          'When it does, the cron fails with DH-901 and you get a health alert.\n\n' +
          'STEPS TO RENEW:\n\n' +
          '1. Go to https://auth.dhan.co and log in\n\n' +
          '2. Copy the new Access Token from the developer/API section\n\n' +
          '3. Update in GitHub:\n' +
          '   → Repo → Settings → Secrets → Actions\n' +
          '   → Edit DHAN_ACCESS_TOKEN → paste new token\n\n' +
          '4. Update in Vercel:\n' +
          '   → Project → Settings → Environment Variables\n' +
          '   → Edit DHAN_ACCESS_TOKEN → paste same token → Save\n' +
          '   → Then: Deployments → Redeploy latest\n\n' +
          '5. Test it: /testdhan NIFTY\n\n' +
          'Both GitHub AND Vercel must be updated — they store tokens independently.'
        );
        break;
      }

      case '/health': {
        await reply(chatId,
          'Services:\n' +
          '• Supabase: connected (you received /list)\n' +
          '• Telegram: connected (you received this)\n' +
          '• Dhan: run /testdhan NIFTY to check\n\n' +
          'If Dhan shows 401/DH-901: run /tokenhelp for renewal steps.'
        );
        break;
      }

      default:
        await reply(chatId,
          'Commands:\n' +
          '/watch SYMBOL ID SEGMENT INSTRUMENT [TOL]\n' +
          '/unwatch SYMBOL\n' +
          '/list\n' +
          '/analyze SYMBOL\n' +
          '/stats SYMBOL\n' +
          '/testdhan SYMBOL    ← verify Dhan OHLC API\n' +
          '/testchain SYMBOL   ← verify option chain (IV/theta/OI)\n' +
          '/tokenhelp          ← Dhan token renewal steps\n' +
          '/health'
        );
    }
  } catch (err) {
    console.error('Webhook error:', err.message, err.stack);
    await reply(chatId, `Error: ${err.message}`);
  }

  res.status(200).send('ok');
};
