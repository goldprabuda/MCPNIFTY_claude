/**
 * api/health.js — lightweight health check endpoint.
 *
 * GET /api/health (or any non-webhook route) returns a JSON status
 * showing which services are reachable. Useful for:
 *   - Vercel deployment verification
 *   - Uptime monitors
 *   - Quick manual checks before a trading session
 *
 * Never exposes env var values — only whether each connection succeeded.
 */
const { createClient } = require('@supabase/supabase-js');

async function checkSupabase() {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return { ok: false, reason: 'env vars not set' };
  }
  try {
    const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
    const { error } = await sb.from('watchlist').select('id').limit(1);
    return error ? { ok: false, reason: error.message } : { ok: true };
  } catch (e) {
    return { ok: false, reason: e.message };
  }
}

async function checkTelegram() {
  if (!process.env.TELEGRAM_BOT_TOKEN) return { ok: false, reason: 'env var not set' };
  try {
    const res = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/getMe`);
    const data = await res.json();
    return data.ok ? { ok: true, botName: data.result.username } : { ok: false, reason: data.description };
  } catch (e) {
    return { ok: false, reason: e.message };
  }
}

async function checkDhan() {
  if (!process.env.DHAN_ACCESS_TOKEN || !process.env.DHAN_CLIENT_ID) {
    return { ok: false, reason: 'env vars not set' };
  }
  try {
    const res = await fetch('https://api.dhan.co/v2/funds', {
      headers: { 'access-token': process.env.DHAN_ACCESS_TOKEN, 'client-id': process.env.DHAN_CLIENT_ID },
    });
    if (res.status === 200) return { ok: true };
    if (res.status === 401) return { ok: false, reason: 'token expired (DH-901) — renew at https://auth.dhan.co' };
    return { ok: false, reason: `HTTP ${res.status}` };
  } catch (e) {
    return { ok: false, reason: e.message };
  }
}

module.exports = async (req, res) => {
  const [supabase, telegram, dhan] = await Promise.all([
    checkSupabase(),
    checkTelegram(),
    checkDhan(),
  ]);

  const allOk = supabase.ok && telegram.ok && dhan.ok;
  const envVarsSet = [
    'DHAN_ACCESS_TOKEN', 'DHAN_CLIENT_ID', 'ANTHROPIC_API_KEY',
    'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY',
    'TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'TELEGRAM_WEBHOOK_SECRET',
    'NTFY_TOPIC',
  ].map(k => ({ key: k, set: !!process.env[k] }));

  res.status(allOk ? 200 : 503).json({
    status: allOk ? 'ok' : 'degraded',
    timestamp: new Date().toISOString(),
    services: { supabase, telegram, dhan },
    envVars: envVarsSet,
  });
};
