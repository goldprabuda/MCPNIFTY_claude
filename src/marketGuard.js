/**
 * marketGuard.js — two responsibilities:
 *
 * 1. Is today actually a trading day?
 *    Skips weekends and a hard-coded list of NSE holidays for 2026.
 *    The cron fires on those days regardless (GitHub Actions doesn't know
 *    about Indian market holidays) — this module stops the pipeline before
 *    it wastes API calls and sends empty/stale alerts.
 *
 * 2. Circuit breaker.
 *    Reads from Supabase: if there are already MAX_OPEN_SIGNALS open logged
 *    trades, or if today's closed trades have lost more than MAX_DAILY_LOSS_PCT
 *    (summed as a rough index-point proxy), suppress new primary-signal alerts.
 *    The breaker resets automatically at the next premarket run on a new day.
 *
 * Neither of these affects /analyze on-demand commands from Telegram — those
 * are deliberate user actions and should always run.
 */
const { createClient } = require('@supabase/supabase-js');

// NSE trading holidays 2026 — update at the start of each year.
// Source: https://www.nseindia.com/products-services/holiday-master
const NSE_HOLIDAYS_2026 = new Set([
  '2026-01-26', // Republic Day
  '2026-03-17', // Holi
  '2026-04-02', // Ram Navami (tentative)
  '2026-04-03', // Good Friday
  '2026-04-14', // Dr Ambedkar Jayanti
  '2026-05-01', // Maharashtra Day
  '2026-06-17', // Eid al-Adha (tentative)
  '2026-08-15', // Independence Day
  '2026-08-27', // Ganesh Chaturthi
  '2026-10-02', // Gandhi Jayanti
  '2026-10-20', // Dussehra (tentative)
  '2026-11-04', // Diwali Laxmi Pujan (tentative)
  '2026-11-05', // Diwali Balipratipada (tentative)
  '2026-11-25', // Guru Nanak Jayanti (tentative)
  '2026-12-25', // Christmas
]);

const MAX_OPEN_SIGNALS = 3;         // max simultaneous open logged trades across all scrips
const MAX_DAILY_LOSS_PCT = -3.0;    // cumulative return% on today's closed trades before stopping

function isTradingDay(date = new Date()) {
  // IST offset: UTC+5:30
  const ist = new Date(date.getTime() + (5.5 * 60 * 60 * 1000));
  const day = ist.getUTCDay(); // 0=Sun, 6=Sat
  if (day === 0 || day === 6) return { trading: false, reason: 'Weekend' };
  const iso = ist.toISOString().slice(0, 10);
  if (NSE_HOLIDAYS_2026.has(iso)) return { trading: false, reason: `NSE holiday (${iso})` };
  return { trading: true, reason: null };
}

async function checkCircuitBreaker() {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return { tripped: false, reason: null }; // no DB in local dev — don't block
  }
  const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

  // 1. open signal count
  const { data: openTrades, error: openErr } = await sb.from('trade_log').select('id').eq('status', 'open');
  if (!openErr && openTrades?.length >= MAX_OPEN_SIGNALS) {
    return { tripped: true, reason: `${openTrades.length} open signals already logged — max is ${MAX_OPEN_SIGNALS}. Wait for some to resolve before adding new exposure.` };
  }

  // 2. today's cumulative loss
  const todayIST = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
  const { data: todayTrades, error: dayErr } = await sb.from('trade_log')
    .select('return_pct').eq('status', 'closed')
    .gte('closed_at', `${todayIST}T00:00:00+05:30`);
  if (!dayErr && todayTrades?.length) {
    const cumReturn = todayTrades.reduce((s, t) => s + (t.return_pct || 0), 0);
    if (cumReturn <= MAX_DAILY_LOSS_PCT) {
      return { tripped: true, reason: `Today's closed trades are at ${cumReturn.toFixed(1)}% — hit the ${MAX_DAILY_LOSS_PCT}% daily loss limit. No new signals until tomorrow.` };
    }
  }
  return { tripped: false, reason: null };
}

module.exports = { isTradingDay, checkCircuitBreaker, MAX_OPEN_SIGNALS, MAX_DAILY_LOSS_PCT };
