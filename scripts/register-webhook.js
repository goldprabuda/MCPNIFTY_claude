#!/usr/bin/env node
/**
 * scripts/register-webhook.js — binds your Telegram bot to the Vercel endpoint.
 *
 * Run ONCE after your first Vercel deploy:
 *   node scripts/register-webhook.js https://your-app.vercel.app
 *
 * What it does:
 *   1. Sets the bot webhook URL with the secret token header
 *   2. Gets your Telegram user ID (you'll need this for TELEGRAM_ALLOWED_USER_IDS)
 *   3. Sends a test message to confirm the bot can reach your chat
 */
require('dotenv').config();

async function run() {
  const vercelUrl = process.argv[2];
  if (!vercelUrl) {
    console.error('Usage: node scripts/register-webhook.js https://your-app.vercel.app');
    process.exit(1);
  }

  const token = process.env.TELEGRAM_BOT_TOKEN;
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !secret || !chatId) {
    console.error('TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET, and TELEGRAM_CHAT_ID must be set in .env');
    process.exit(1);
  }

  const webhookUrl = `${vercelUrl.replace(/\/$/, '')}/api/telegram-webhook`;

  // 1. Register webhook
  console.log(`Registering webhook: ${webhookUrl}`);
  const res = await fetch(
    `https://api.telegram.org/bot${token}/setWebhook?url=${encodeURIComponent(webhookUrl)}&secret_token=${encodeURIComponent(secret)}`
  );
  const data = await res.json();
  if (!data.ok) {
    console.error('setWebhook failed:', data.description);
    process.exit(1);
  }
  console.log('✓ Webhook registered:', data.description);

  // 2. Confirm webhook info
  const infoRes = await fetch(`https://api.telegram.org/bot${token}/getWebhookInfo`);
  const info = await infoRes.json();
  console.log('\nWebhook info:');
  console.log('  URL:', info.result.url);
  console.log('  Pending updates:', info.result.pending_update_count);
  console.log('  Has custom certificate:', info.result.has_custom_certificate);
  if (info.result.last_error_message) console.log('  Last error:', info.result.last_error_message);

  // 3. Send a test message
  console.log('\nSending test message to your chat...');
  const msgRes = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text: '✓ SMC Bot deployed and connected. Webhook is live.' }),
  });
  const msg = await msgRes.json();
  if (msg.ok) {
    console.log('✓ Test message sent successfully.');
    console.log('\nYour Telegram user ID (add to TELEGRAM_ALLOWED_USER_IDS):');
    console.log(' ', msg.result?.chat?.id);
  } else {
    console.error('Message send failed:', msg.description);
    console.log('  Check TELEGRAM_CHAT_ID is correct — message the bot first, then run:');
    console.log(`  curl https://api.telegram.org/bot${token}/getUpdates`);
  }

  console.log('\n✓ Done. Bot is live.\n');
}

run().catch(e => { console.error(e); process.exit(1); });
