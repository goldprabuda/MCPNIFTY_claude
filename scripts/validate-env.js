#!/usr/bin/env node
/**
 * scripts/validate-env.js — run this BEFORE deploying.
 * Checks every required env var and confirms each service actually responds.
 *
 * Usage: node scripts/validate-env.js
 *
 * Expects a .env file in the project root (copy from .env.example).
 */
require('dotenv').config();

const REQUIRED = [
  ['DHAN_ACCESS_TOKEN',        'Dhan API access token'],
  ['DHAN_CLIENT_ID',           'Dhan client ID'],
  ['ANTHROPIC_API_KEY',        'Anthropic API key'],
  ['SUPABASE_URL',             'Supabase project URL'],
  ['SUPABASE_SERVICE_ROLE_KEY','Supabase service role key'],
  ['TELEGRAM_BOT_TOKEN',       'Telegram bot token from @BotFather'],
  ['TELEGRAM_CHAT_ID',         'Your Telegram chat ID with the bot'],
  ['TELEGRAM_WEBHOOK_SECRET',  'Any unguessable string for webhook auth'],
  ['NTFY_TOPIC',               'ntfy.sh topic for trade alerts'],
];

const OPTIONAL = [
  ['NTFY_HEALTH_TOPIC',        'Separate ntfy topic for pipeline health alerts (falls back to NTFY_TOPIC)'],
  ['TELEGRAM_ALLOWED_USER_IDS','Comma-separated Telegram user IDs (leave blank to allow any user)'],
];

let allGood = true;

function check(label, ok, detail = '') {
  const icon = ok ? '  ✓' : '  ✗';
  console.log(`${icon}  ${label}${detail ? '  —  ' + detail : ''}`);
  if (!ok) allGood = false;
}

async function run() {
  console.log('\n── Required environment variables ──');
  for (const [key, desc] of REQUIRED) {
    check(desc, !!process.env[key], process.env[key] ? '' : `${key} is not set`);
  }

  console.log('\n── Optional environment variables ──');
  for (const [key, desc] of OPTIONAL) {
    const set = !!process.env[key];
    console.log(`  ${set ? '✓' : '○'}  ${desc} (${key})${set ? '' : ' — not set, using fallback'}`);
  }

  console.log('\n── Service connectivity checks ──');

  // Dhan
  try {
    const res = await fetch('https://api.dhan.co/v2/funds', {
      headers: {
        'access-token': process.env.DHAN_ACCESS_TOKEN || '',
        'client-id': process.env.DHAN_CLIENT_ID || '',
      },
    });
    if (res.status === 200) check('Dhan API', true);
    else if (res.status === 401) check('Dhan API', false, 'token expired — renew at https://auth.dhan.co');
    else check('Dhan API', false, `HTTP ${res.status}`);
  } catch (e) { check('Dhan API', false, e.message); }

  // Telegram
  try {
    const res = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN || 'MISSING'}/getMe`);
    const data = await res.json();
    check('Telegram bot', data.ok, data.ok ? `@${data.result.username}` : data.description);
  } catch (e) { check('Telegram bot', false, e.message); }

  // Supabase
  try {
    const { createClient } = require('@supabase/supabase-js');
    const sb = createClient(process.env.SUPABASE_URL || '', process.env.SUPABASE_SERVICE_ROLE_KEY || '');
    const { data, error } = await sb.from('watchlist').select('symbol').limit(3);
    if (error) check('Supabase', false, error.message);
    else {
      const symbols = (data || []).map(r => r.symbol).join(', ');
      check('Supabase', true, `watchlist: [${symbols || 'empty — run schema SQL first'}]`);
    }
  } catch (e) { check('Supabase', false, e.message); }

  // Anthropic
  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY || '',
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({ model: 'claude-sonnet-4-6', max_tokens: 8, messages: [{ role: 'user', content: 'Hi' }] }),
    });
    const data = await res.json();
    check('Anthropic API', res.status === 200, res.status !== 200 ? data.error?.message : '');
  } catch (e) { check('Anthropic API', false, e.message); }

  // ntfy — just check the URL format
  const ntfyTopic = process.env.NTFY_TOPIC;
  check('ntfy topic set', !!ntfyTopic, ntfyTopic ? `https://ntfy.sh/${ntfyTopic}` : 'NTFY_TOPIC not set');

  console.log('\n── SMC engine self-test ──');
  try {
    const { analyzeSMC } = require('../src/smc');
    const { detectPrimarySignal } = require('../src/primarySignal');
    const candles = Array.from({ length: 40 }, (_, i) => ({ open: 24000 + i * 10, high: 24020 + i * 10, low: 23990 + i * 10, close: 24010 + i * 10, volume: 1000 }));
    const s = analyzeSMC(candles, { eqTolerancePct: 0.15 });
    detectPrimarySignal(candles, s);
    check('SMC engine + primary signal', true);
  } catch (e) { check('SMC engine + primary signal', false, e.message); }

  console.log('\n' + (allGood
    ? '✓  All checks passed. Ready to deploy.\n'
    : '✗  Some checks failed. Fix the issues above before deploying.\n'));
  process.exit(allGood ? 0 : 1);
}

run().catch(e => { console.error(e); process.exit(1); });
