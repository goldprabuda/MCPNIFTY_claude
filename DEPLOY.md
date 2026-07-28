# Deployment Guide

Complete walkthrough from zero to a live trading alert system.
Estimated time: 30–45 minutes.

---

## What you need before starting

- A Supabase account (free tier is fine): https://supabase.com
- A Vercel account (free tier is fine): https://vercel.com
- A GitHub account (already have this if you cloned the repo)
- This repo pushed to a GitHub repository
- A Telegram account and the @BotFather bot
- An ntfy.sh account or just a chosen topic name (no signup needed)
- All your API keys ready: Dhan, Anthropic

---

## Step 1 — Supabase: create project and run schema

1. Go to https://supabase.com → New project
2. Name it `smc-bot`, pick the closest region (Singapore or Mumbai for lowest latency from India)
3. Copy the **Project URL** and **service_role key** (Settings → API → service_role, not anon)
4. Open the SQL editor (left sidebar → SQL Editor)
5. Paste the entire contents of `supabase-schema.sql` and click Run
6. Confirm it created two tables: `watchlist` and `trade_log`

You should see 7 rows in the watchlist after the seed insert runs.

---

## Step 2 — Telegram: create bot and get IDs

1. Open Telegram, search for @BotFather
2. Send `/newbot` → follow prompts → copy the **bot token**
3. Message your new bot (send it "hello") so it has a chat with you
4. Run this to get your chat ID:
   ```
   curl https://api.telegram.org/bot<YOUR_TOKEN>/getUpdates
   ```
   Look for `"chat": {"id": <number>}` — that number is your `TELEGRAM_CHAT_ID`
5. Pick a webhook secret (any unguessable string, e.g. `openssl rand -hex 20`):
   ```
   openssl rand -hex 20
   ```

---

## Step 3 — ntfy.sh: choose topics

1. Install the ntfy app on your phone (Android/iOS)
2. Pick two topic names — they just need to be unguessable:
   - Trade alerts: e.g. `princeda-smc-a8x2`  → NTFY_TOPIC
   - Health alerts: e.g. `princeda-health-k9m1` → NTFY_HEALTH_TOPIC
3. Subscribe to both topics in the ntfy app

No signup needed — just subscribe in the app.

---

## Step 4 — local validation

1. Copy `.env.example` to `.env`:
   ```
   cp .env.example .env
   ```
2. Fill in every value in `.env`
3. Install dependencies:
   ```
   npm install
   ```
4. Run the pre-flight check:
   ```
   node scripts/validate-env.js
   ```
   Fix anything that shows ✗ before continuing.

5. Seed the database:
   ```
   node scripts/seed-db.js
   ```
   Confirm 7 scrips appear in the output.

---

## Step 5 — GitHub: push repo and add secrets

1. Push this repo to GitHub if not already done:
   ```
   git init
   git add .
   git commit -m "initial"
   git remote add origin https://github.com/<you>/<repo>.git
   git push -u origin main
   ```

2. Go to GitHub → your repo → Settings → Secrets and variables → Actions → New repository secret
3. Add every key from `.env.example`:
   - DHAN_ACCESS_TOKEN
   - DHAN_CLIENT_ID
   - ANTHROPIC_API_KEY
   - SUPABASE_URL
   - SUPABASE_SERVICE_ROLE_KEY
   - TELEGRAM_BOT_TOKEN
   - TELEGRAM_CHAT_ID
   - TELEGRAM_WEBHOOK_SECRET
   - NTFY_TOPIC
   - NTFY_HEALTH_TOPIC

---

## Step 6 — Vercel: deploy the webhook

1. Go to https://vercel.com → Add New Project → Import from GitHub
2. Select your repo
3. Framework preset: **Other**
4. Root directory: leave as `/`
5. Add all the same env vars from Step 5 under Environment Variables in Vercel
6. Click Deploy
7. Copy your Vercel URL (e.g. `https://smc-bot-xyz.vercel.app`)

8. Register the Telegram webhook:
   ```
   node scripts/register-webhook.js https://smc-bot-xyz.vercel.app
   ```
   You should receive a test message in Telegram confirming it works.

9. Verify the health endpoint:
   ```
   curl https://smc-bot-xyz.vercel.app/api/health
   ```
   All three services should show `"ok": true`.

---

## Step 7 — GitHub Actions: enable and test

1. Go to GitHub → your repo → Actions tab
2. The `SMC Watchlist Alerts` workflow should appear
3. Enable it if prompted
4. Click → Run workflow → mode: `premarket` → Run
5. Watch the workflow run in the Actions tab
6. Check Telegram — you should receive a structure digest for each of the 7 scrips
7. Check the ntfy health topic — if anything failed you'll see a health alert there

---

## Step 8 — first real trading day

On the next trading day at 08:45 IST, the system will fire automatically.

What to expect:
- **08:45 IST** — premarket digest for each scrip (Telegram, no push)
- **09:15 IST** — opening run; if the primary signal fires on any scrip, you get a push alert on both Telegram and ntfy
- **Every 20 min 09:30–15:30** — intraday rechecks; completely silent if nothing fired, push alert if the primary signal fires
- **Health alerts** — any token expiry, Supabase failure, or circuit-breaker trip goes to NTFY_HEALTH_TOPIC immediately, separate from trade noise

---

## Ongoing maintenance

### Dhan token expires
The system will send a health alert when it detects a DH-901 error. To renew:
1. Go to https://auth.dhan.co and log in
2. Copy the new access token
3. Update `DHAN_ACCESS_TOKEN` in:
   - GitHub repo secrets (Settings → Secrets)
   - Vercel project env vars (Project → Settings → Environment Variables)

### Add a new scrip
In Telegram, message your bot:
```
/watch SYMBOL SECURITY_ID SEGMENT INSTRUMENT
e.g. /watch WIPRO 3787 NSE_EQ EQUITY
```

### Check live track record
```
/stats NIFTY
/stats BANKNIFTY
/stats RELIANCE
```

### Check pipeline health
```
/health
```

### On-demand analysis anytime
```
/analyze NIFTY
```

### Set position size for the risk checklist gate
In Supabase SQL editor:
```sql
update watchlist set risk_size_pct = 1 where symbol = 'NIFTY';
```
(1 = 1% of capital per trade — the risk checklist gate stays 'warn' until this is set)

### NSE holiday list
Update `NSE_HOLIDAYS_2026` in `src/marketGuard.js` at the start of each year.
Official list: https://www.nseindia.com/products-services/holiday-master

---

## Architecture at a glance

```
Telegram /watch → Vercel webhook → Supabase watchlist
                                         ↓
                         GitHub Actions cron (3x daily)
                                         ↓
                         Dhan OHLC (daily + intraday)
                                         ↓
                         SMC engine (swings, OB, FVG, EQH/EQL)
                                         ↓
                         Primary signal (EQH/EQL sweep-reversal
                         filtered by EMA10/30 trend — backtested)
                                         ↓
                         8-point trade checklist
                                         ↓
                         Claude narrative
                                         ↓
                    Trade alert → Telegram (push) + ntfy (push)
                    Structure digest → Telegram only
                    Health alert → ntfy HEALTH_TOPIC (urgent)
                                         ↓
                         trade_log table (auto-close on stop/target)
                                         ↓
                         /stats → live forward track record
```
