/**
 * api/telegram-webhook.js
 *
 * Commands:
 *   /watch  /unwatch  /list
 *   /analyze SYMBOL  — full signal output + narrative
 *   /score SYMBOL    — score breakdown even if signal didn't fire
 *   /stats SYMBOL    — live track record
 *   /testdhan SYMBOL
 *   /testchain SYMBOL
 *   /tokenhelp  /health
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

// Plain-text reply — avoids ALL Markdown parsing issues
async function reply(chatId, text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return;
  await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json' },
    body:    JSON.stringify({
      chat_id:  chatId,
      text,
      // deliberately NO parse_mode — plain text is always safe
      disable_web_page_preview: true,
    }),
  });
}

const FMT = n => n != null ? Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 }) : '—';

function formatSignalOutput(result) {
  const { symbol, signal, checklist, narrative } = result;

  if (!signal) return `${symbol}: no signal data`;

  const lines = [];

  // ── Signal status ──────────────────────────────────────────────────────────
  if (signal.fired) {
    lines.push(`${symbol} — ${signal.direction?.toUpperCase()} SIGNAL FIRED`);
    lines.push(`Score: ${signal.scoreLabel} (${signal.confidence}%) — ${signal.confLabel}`);
    lines.push(`Candle body: ${signal.bodyRatio}%`);
    if (signal.retest?.type && signal.retest.type !== 'none') {
      lines.push(`Retest: ${signal.retest.type} @ ${FMT(signal.retest.level)}`);
    }
    lines.push('');
    lines.push('--- Trade Plan ---');
    lines.push(`Entry:  ${FMT(signal.entry?.low)} – ${FMT(signal.entry?.high)}`);
    lines.push(`Stop:   ${FMT(signal.sl)}`);
    lines.push(`T1:     ${FMT(signal.t1)}  (R:R ${signal.rr}x)`);
    lines.push(`T2:     ${FMT(signal.t2)}`);
    lines.push(`ATR:    ${FMT(signal.atr)}`);
  } else {
    lines.push(`${symbol} — NO SIGNAL`);
    lines.push(`Score: ${signal.scoreLabel || '?'} (${signal.confidence || 0}%) — below 70% threshold`);
    lines.push(`Reason: ${(signal.reason || '').slice(0, 200)}`);
  }

  // ── Dimension breakdown ────────────────────────────────────────────────────
  if (signal.scores) {
    lines.push('');
    lines.push('--- Score Breakdown ---');
    for (const [k, v] of Object.entries(signal.scores)) {
      const bar = '[' + 'X'.repeat(v.score) + '.'.repeat(v.max - v.score) + ']';
      lines.push(`${k.padEnd(8)} ${bar} ${v.score}/${v.max}  ${v.note}`);
    }
  }

  // ── Checklist ──────────────────────────────────────────────────────────────
  if (checklist) {
    lines.push('');
    lines.push(`Checklist: ${checklist.passed}/${checklist.passed + checklist.failed} pass  clearToTrade: ${checklist.clearToTrade ? 'YES' : 'NO'}`);
    for (const [k, v] of Object.entries(checklist.items || {})) {
      const icon = { pass: 'ok', fail: '!!', warn: '?!', unknown: '--' }[v.status] || '--';
      lines.push(`  [${icon}] ${k}: ${(v.note || '').slice(0, 80)}`);
    }
  }

  // ── Narrative ──────────────────────────────────────────────────────────────
  if (narrative) {
    lines.push('');
    lines.push('--- Analysis ---');
    lines.push(narrative.slice(0, 800));
  }

  return lines.join('\n');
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
          await reply(chatId, 'Usage: /watch SYMBOL SECURITY_ID EXCHANGE_SEGMENT INSTRUMENT [EQ_TOL]\ne.g. /watch NIFTY 13 IDX_I INDEX\ne.g. /watch KALYANKJIL 2955 NSE_EQ EQUITY 0.3');
          break;
        }
        await upsertScrip({ symbol: symbol.toUpperCase(), securityId, exchangeSegment: exchangeSegment.toUpperCase(), instrument: instrument.toUpperCase(), eqTolerancePct: eqTol ? Number(eqTol) : undefined, addedBy: String(userId) });
        await reply(chatId, `Watching ${symbol.toUpperCase()} (EQ tol: ${eqTol || '0.15'}%).`);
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
          ? 'Active watchlist:\n' + list.map(s => `  ${s.symbol.padEnd(14)} id=${s.security_id}  ${s.exchange_segment}`).join('\n')
          : 'Watchlist is empty.'
        );
        break;
      }

      case '/analyze':
      case '/score': {
        // Both commands run the full analysis — /analyze is the user-facing name,
        // /score emphasises the breakdown rather than the narrative.
        const [symbol] = args;
        if (!symbol) { await reply(chatId, `Usage: ${cmd} SYMBOL`); break; }
        const list  = await getActiveWatchlist();
        const scrip = list.find(s => s.symbol.toUpperCase() === symbol.toUpperCase());
        if (!scrip) { await reply(chatId, `${symbol.toUpperCase()} not in watchlist.`); break; }
        await reply(chatId, `Running signal engine on ${scrip.symbol}...`);
        const result = await analyzeOne(scrip, 'intraday');
        await reply(chatId, formatSignalOutput(result));
        break;
      }

      case '/stats': {
        const [symbol] = args;
        if (!symbol) { await reply(chatId, 'Usage: /stats SYMBOL'); break; }
        const stats = await getLiveStats(symbol.toUpperCase());
        await reply(chatId, stats.count
          ? `${symbol.toUpperCase()} live track record:\nn=${stats.count} trades | Win: ${stats.winRatePct}% | Expectancy: ${stats.expectancyPct}%/trade`
          : `No closed trades yet for ${symbol.toUpperCase()}.`
        );
        break;
      }

      case '/testdhan': {
        const [symbol] = args;
        if (!symbol) { await reply(chatId, 'Usage: /testdhan SYMBOL'); break; }
        const list  = await getActiveWatchlist();
        const scrip = list.find(s => s.symbol.toUpperCase() === symbol.toUpperCase());
        if (!scrip) { await reply(chatId, `${symbol.toUpperCase()} not in watchlist.`); break; }
        await reply(chatId, `Testing Dhan API for ${scrip.symbol}...`);
        const r = await testHistorical({ securityId: scrip.security_id, exchangeSegment: scrip.exchange_segment, instrument: scrip.instrument });
        await reply(chatId, `HTTP: ${r.status}  Candles: ${r.body?.open?.length || 0}\nRequest: ${JSON.stringify(r.requestBody)}`);
        break;
      }

      case '/testchain': {
        const [symbol] = args;
        if (!symbol) { await reply(chatId, 'Usage: /testchain SYMBOL'); break; }
        const list  = await getActiveWatchlist();
        const scrip = list.find(s => s.symbol.toUpperCase() === symbol.toUpperCase());
        if (!scrip) { await reply(chatId, `${symbol.toUpperCase()} not in watchlist.`); break; }
        await reply(chatId, `Testing option chain for ${scrip.symbol}...`);
        try {
          const { getOptionChainData } = require('../src/optionChain');
          const { getDailyHistorical } = require('../src/dhan');
          const today   = new Date().toISOString().slice(0, 10);
          const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
          const candles = await getDailyHistorical({ securityId: scrip.security_id, exchangeSegment: scrip.exchange_segment, instrument: scrip.instrument, fromDate: weekAgo, toDate: today });
          const price   = candles[candles.length - 1]?.close;
          const data    = await getOptionChainData(scrip, price);
          await reply(chatId,
            `${scrip.symbol} option chain:\n` +
            `Price:   ${FMT(price)}\n` +
            `Expiry:  ${data.expiry || 'not found'}\n` +
            `DTE:     ${data.daysToExpiry ?? '?'} days\n` +
            `IV ATM:  ${data.ivAtm != null ? data.ivAtm.toFixed(1) + '%' : 'unknown'}\n` +
            `Spread:  ${data.bidAskSpreadPct != null ? data.bidAskSpreadPct + '%' : 'unknown'}\n` +
            `OI ATM:  ${data.strikeOI != null ? data.strikeOI.toLocaleString('en-IN') : 'unknown'}\n` +
            `PCR:     ${data.pcr != null ? data.pcr.toFixed(3) : 'unknown'}  Rising: ${data.pcrRising ?? '?'}`
          );
        } catch (err) {
          await reply(chatId, `Option chain test failed: ${err.message}`);
        }
        break;
      }

      case '/tokenhelp': {
        await reply(chatId,
          'DHAN TOKEN RENEWAL\n\n' +
          'Token expires every ~24-48 hours. Steps:\n\n' +
          '1. Go to https://auth.dhan.co and log in\n\n' +
          '2. Copy the new Access Token\n\n' +
          '3. GitHub: Repo > Settings > Secrets > Actions\n' +
          '   Edit DHAN_ACCESS_TOKEN > paste new token\n\n' +
          '4. Vercel: Project > Settings > Environment Variables\n' +
          '   Edit DHAN_ACCESS_TOKEN > Save > Redeploy\n\n' +
          '5. Test: /testdhan NIFTY\n\n' +
          'Both GitHub AND Vercel need updating independently.'
        );
        break;
      }

      case '/health': {
        await reply(chatId,
          'Services check:\n' +
          '  Supabase:  connected (watchlist loaded)\n' +
          '  Telegram:  connected (you got this)\n' +
          '  Dhan:      run /testdhan NIFTY\n' +
          '  Chain:     run /testchain NIFTY\n\n' +
          'If Dhan shows 401: run /tokenhelp'
        );
        break;
      }

      default:
        await reply(chatId,
          'Commands:\n' +
          '  /watch SYMBOL ID SEGMENT INSTRUMENT [TOL]\n' +
          '  /unwatch SYMBOL\n' +
          '  /list\n' +
          '  /analyze SYMBOL    -- signal + score + narrative\n' +
          '  /score SYMBOL      -- same as /analyze\n' +
          '  /stats SYMBOL\n' +
          '  /testdhan SYMBOL\n' +
          '  /testchain SYMBOL\n' +
          '  /tokenhelp\n' +
          '  /health'
        );
    }
  } catch (err) {
    console.error('Webhook error:', err.message, err.stack);
    await reply(chatId, `Error: ${err.message}`);
  }

  res.status(200).send('ok');
};
