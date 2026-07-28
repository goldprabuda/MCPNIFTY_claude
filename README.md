# SMC Watchlist Bot

Generic, multi-scrip Smart Money Concepts alert bot. Add any scrip (index, stock,
future) from Telegram, and it gets pre-market, opening, and periodic intraday
SMC structure checks — pushed to both Telegram and ntfy.sh.

Works for Nifty, Bank Nifty, individual stocks, or (with a different data source
swapped into `src/dhan.js`) even XAUUSD/XAGUSD if you want to fold your gold/silver
pipeline into the same watchlist later.

## How it works

1. **Telegram** → `/watch NIFTY 13 IDX_I INDEX` hits a Vercel webhook
   (`api/telegram-webhook.js`), which upserts the scrip into a Supabase
   `watchlist` table.
2. **GitHub Actions cron** (`.github/workflows/smc-cron.yml`) fires three ways
   a day: pre-market (~08:45 IST), opening (~09:15 IST), and every 20 min
   through the session (09:30–15:30 IST).
3. Each run reads the active watchlist from Supabase, pulls OHLC from **Dhan**
   (`src/dhan.js`), runs it through the **SMC engine** (`src/smc.js` — swings,
   order blocks, FVGs, BOS/CHoCH, premium/discount, liquidity pools), sends
   the structured JSON to **Claude** (`src/claude.js`) for a short scenario
   narrative, and pushes it to **Telegram + ntfy** (`src/notify.js`).
4. You can also trigger an on-demand check any time with `/analyze NIFTY`.

## The primary signal — backtested, now wired live

Beyond the general SMC read, the checklist's `direction` gate now leads with
one specific, stress-tested trigger (`src/primarySignal.js`): **a fresh
EQH/EQL sweep-and-reversal, taken only when it agrees with the EMA10/30
trend.** Full methodology in `backtest/stress_test_output.txt`:

- Permutation test: beat 99.3% of random-entry runs at the same trade count
- Positive expectancy across all 16 nearby parameter combos tested (not fragile to exact settings)
- Survives up to ~50bps round-trip cost, breaks even around ~75-100bps — this is
  exactly why the checklist's `liquidity` gate (spread/OI at your strike) matters,
  not just as a formality
- **Caveat that matters most**: the most recent 12-month backtest fold showed the
  edge nearly vanish (11 trades, 0.01%/trade) vs ~1.2-2.0%/trade in earlier folds.
  Promising, not proven.

Because of that last point, every time this fires live it gets logged to a
`trade_log` Supabase table (`src/tradeLog.js`) **before** the outcome is known,
and closed out automatically once price hits the stop or target. Check the
live track record any time with `/stats SYMBOL` in Telegram. **This live
data — not more backtesting — is what should decide whether it ever gets
sized up.**

Important mechanics:
- The primary signal is only ever computed from **daily** candles, even
  during opening/intraday runs — it was backtested on daily closes with
  next-day-open entries, and applying the same EMA+sweep logic to intraday
  bars would silently be a different, unvalidated signal.
- It's only actually *logged* (not just displayed) during the `premarket`
  run, since the underlying daily candle doesn't change across that day's
  later opening/intraday reruns — logging in every mode would duplicate it.

## The trade validity checklist

Beyond the SMC read, every opening/intraday alert is scored against 8 gates
(`src/tradeChecklist.js`) before the narrative frames anything as tradeable:

| # | Check | Source |
|---|---|---|
| 1 | Direction — SMC vs 5m change-in-OI | SMC engine + futures OI (not yet wired) |
| 2 | HTF alignment — 15m/1h/daily not against you | SMC engine, multi-timeframe |
| 3 | Levels — entry from a value zone, not mid-range | SMC engine (order blocks / premium-discount) |
| 4 | Volatility — IV not at an extreme | Option chain (not yet wired) |
| 5 | Theta — enough runway to expiry | Option chain expiry list |
| 6 | Liquidity — tight spread, decent OI at strike | Option chain (not yet wired) |
| 7 | Momentum — RSI/VWAP/volume confirming | `src/indicators.js` |
| 8 | Risk — stop/target/size predefined | Stop/target auto-derived from structure; size requires `risk_size_pct` set per scrip |

Every item is `pass` / `fail` / `unknown` — never a silent pass. `unknown` means
that data source isn't wired up yet (mainly the option-chain-dependent checks —
still blocked on enabling that Dhan permission). The alert always states the
passed/failed/unknown counts and whether `clearToTrade` is true, and never
frames a setup as ready to size into while `clearToTrade` is false.

To let the risk check actually pass, set `risk_size_pct` on a watchlist row in
Supabase (e.g. `update watchlist set risk_size_pct = 1 where symbol = 'NIFTY'`)
— this is deliberately not exposed as a Telegram command yet, since position
sizing should be a considered decision, not a one-line command.

## Backtest suite (`/backtest`)

- `nifty_daily_5y.json` — 5 years of Nifty daily OHLC (Aug 2021–Jul 2026), parsed from a Dhan CSV export
- `run.js` / `grid.js` — SMC pattern-mechanics validation (order block hold rate, EQH/EQL reversal rate, BOS continuation) with train/test split
- `strategies.js` / `pnl.js` / `compare_strategies.js` — full P&L simulation across 7 candidate strategies (EMA cross, RSI pullback, Donchian breakout, Bollinger reversion, gap fade, SMC sweep-reversal, and SMC+EMA-trend-filtered)
- `stress_test.js` / `stress_test_output.txt` — the four stress tests on the winning strategy: multi-fold walk-forward, permutation significance test, cost sensitivity, parameter robustness
- `ta.js` — EMA/ATR/Bollinger/Donchian indicator helpers used only by the backtest suite

Re-run anytime with `node backtest/stress_test.js backtest/nifty_daily_5y.json`.

## Current watchlist (seeded in supabase-schema.sql)

All verified live against Dhan before adding:

| Symbol | Security ID | Segment | Type | EQH/EQL tolerance |
|---|---|---|---|---|
| NIFTY | 13 | IDX_I | INDEX | 0.15% |
| BANKNIFTY | 25 | IDX_I | INDEX | 0.15% |
| RELIANCE | 2885 | NSE_EQ | EQUITY | 0.3% |
| HDFCBANK | 1333 | NSE_EQ | EQUITY | 0.3% |
| TCS | 11536 | NSE_EQ | EQUITY | 0.3% |
| INFY | 1594 | NSE_EQ | EQUITY | 0.3% |
| ICICIBANK | 4963 | NSE_EQ | EQUITY | 0.3% |

Confirmed the option-chain-dependent checklist items (volatility/theta/liquidity)
work identically for single stocks — same `expirylist`/`optionchain` calls,
just `UnderlyingSeg: 'NSE_EQ'` instead of `'IDX_I'`. No code changes needed to
extend from indices to stocks.

**Gold/Silver — deliberately deferred.** Dhan lists MCX Gold/Silver only as
expiring futures contracts (e.g. `GOLD-05Aug2026-FUT`), not a continuous
instrument like the index. The current watchlist schema assumes one fixed
`security_id` per symbol forever, which breaks the moment that contract
expires. Folding gold/silver in properly needs contract-roll logic (detect
the nearest active contract, switch `security_id` before expiry) — a real
feature, not a config change. Decided to keep gold/silver on the separate
MetalFlow pipeline for now and revisit this as its own piece of work.

## Setup

### 1. Supabase
Run `supabase-schema.sql` in the Supabase SQL editor. It creates the
`watchlist` table and seeds Nifty 50 as an example row.

### 2. Dhan
Enable **Data APIs** under Dhan → Developer settings (you already did this).
Generate an access token + note your client ID.

### 3. Telegram bot
- Create a bot via [@BotFather](https://t.me/BotFather), grab the token.
- Message the bot once, then hit
  `https://api.telegram.org/bot<TOKEN>/getUpdates` to find your chat id.
- After deploying to Vercel, register the webhook:
  ```
  https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://<your-app>.vercel.app/api/telegram-webhook
  ```

### 4. ntfy.sh
Pick an unguessable topic name (e.g. `princeda-smc-a8x2`), subscribe to
`https://ntfy.sh/<topic>` in the ntfy app.

### 5. Environment variables
Copy `.env.example` to `.env` for local runs. For GitHub Actions, add the same
keys as **repo secrets** (Settings → Secrets and variables → Actions). For
Vercel (the webhook), add them as **Vercel project env vars**.

### 6. Deploy
- **Vercel**: `vercel deploy` (only `api/telegram-webhook.js` needs to run
  there — it's the only part that needs to be always-on/reachable).
- **GitHub Actions**: just push — the cron schedule in the workflow file
  handles the rest. You can also trigger it manually from the Actions tab
  (`workflow_dispatch`) with a specific `mode`/`symbol` for testing.

## Telegram commands

| Command | Effect |
|---|---|
| `/watch SYMBOL SECURITY_ID SEGMENT INSTRUMENT` | Add/reactivate a scrip. e.g. `/watch NIFTY 13 IDX_I INDEX` |
| `/unwatch SYMBOL` | Stop monitoring a scrip |
| `/list` | Show active watchlist |
| `/analyze SYMBOL` | Run an on-demand check right now |

Finding `SECURITY_ID`/`SEGMENT`/`INSTRUMENT` for a new scrip: Dhan publishes a
security master CSV listing every tradable instrument — search it for your
symbol. (Nifty 50 index = `13` / `IDX_I` / `INDEX`, already seeded.)

## Trade checklist (the confluence gate)

Every opening/intraday alert now runs through an 8-point checklist
(`src/tradeChecklist.js`) before the narrative is allowed to sound like a
"go" — SMC structure alone isn't enough to suggest a trade:

| # | Check | Source |
|---|---|---|
| 1 | Direction — SMC vs 5m change-in-OI agree | SMC trend + option chain (not yet wired: see below) |
| 2 | HTF alignment — 15m/1h/daily not against you | `analyzeSMC()` run per timeframe |
| 3 | Levels — entry from a valid zone, not mid-range | order blocks + premium/discount % |
| 4 | Volatility — IV not at an extreme high | option chain IV (needs IV history for a percentile — currently `unknown` until that's built) |
| 5 | Theta — enough time left | days to nearest expiry |
| 6 | Liquidity — tight spread, decent volume/OI | ATM option chain quote |
| 7 | Momentum — RSI/VWAP/volume confirming | `src/indicators.js` |
| 8 | Risk — stop/target/size predefined | always starts unset — you fill this in per trade, it never auto-passes |

Each item resolves to `pass` / `fail` / `unknown` — **unknown is never
treated as a pass**. `clearToTrade` is only `true` when nothing failed and at
most 2 items are unknown. The Claude narrative states failed items by name
and explicitly says whether the checklist clears the bar, rather than
producing a "go" phrasing when data is missing.

**Still open (marked `unknown` until built):**
- 5-min change-in-OI direction (item 1) — needs a rolling OI snapshot store, not just one chain pull
- IV percentile (item 4) — needs IV history per strike, not just a current snapshot
- The option chain wiring in `analyze.js` (`extractAtmLeg`) is best-effort and
  will need its field names checked against Dhan's actual `/optionchain`
  response shape once that endpoint is live end-to-end.



- **Swing sensitivity**: `analyzeSMC(candles, { swingLeft: 2, swingRight: 2 })`
  in `src/smc.js` — lower values catch more (noisier) swings, higher values
  catch only major ones. Worth backtesting per scrip/timeframe.
- **This is decision support, not a signal generator to auto-trade off.** The
  Claude narrative frames both bullish and bearish scenarios with trigger
  levels — it deliberately doesn't issue a single "buy/sell" call. Treat
  alerts as a prompt to check the chart yourself, same as we did manually.
- Dhan intraday history depth is limited (typically a few days at 5–15 min
  resolution) — the `daily` slice is blended in for macro premium/discount so
  short intraday windows don't distort the zone.
