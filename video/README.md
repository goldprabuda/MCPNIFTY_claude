# video/ — on-demand clip renderer

Turns the bot's analysis output into short MP4s. Three clip types were asked
for; **A and B are built and working**, C is specced below but not built.

| | Clip | Status |
|---|---|---|
| A | Signal card — verdict, 7-dim score, spot ladder, option leg, checklist, **WHY panel** | **working** |
| B | OI session replay — per-strike CE/PE OI from 09:15 | **working** |
| C | Social / YouTube market video | specced, not built |

## How it renders

```
payload JSON  →  SVG per frame  →  rsvg-convert → PNG  →  ffmpeg → MP4
```

No browser, no Remotion, no React. On `ubuntu-latest` the whole toolchain is
`apt-get install -y librsvg2-bin ffmpeg fonts-dejavu-core` — about five seconds,
versus ~1 minute and 300 MB for Playwright. For fixed-layout data cards a
browser buys nothing.

Output is H.264 **yuv420p** with `+faststart`. Telegram will not inline-play a
video without yuv420p — it degrades to a file attachment.

## Run it locally

```bash
sudo apt-get install -y librsvg2-bin ffmpeg fonts-dejavu-core

node video/render.js --scene signal --in video/sample/signal.json --out video/out/signal.mp4
node video/render.js --scene oiflow --in video/sample/oiflow.json --out video/out/oiflow.mp4
```

`--keep-frames` leaves the PNGs behind for inspecting a single frame.

Clip A is 24s / 720 frames (~60s to render); clip B is ~15s / 456 frames (~45s).
Both samples are built from the real NIFTY close of 18-Dec-2026 (25,728.55).

## The WHY panel (clip A, phase 2)

The card states *what* fired. At 12.9s it crossfades to a panel stating *why*:

- **TRIGGER** — the retest level and the body ratio that cleared the hard gate
- **WHAT CONFIRMED IT** — dimensions that scored their maximum, with the
  engine's own note for each
- **WHAT ARGUED AGAINST** — dimensions that fell short, with the shortfall
- **Recap strip** — entry / SL / T1 / T2 and the option leg, so a viewer who
  scrubs to the end still has the trade
- **BIGGEST RISK** — one line, picked by a fixed priority order

`why.js` composes these from payload fields only. **No model writes them at
render time, by design.** A clip that narrates a reason the engine did not
actually have would read as justification for a trade rather than a record of
one — and it would be impossible to audit afterwards. If a field is missing the
line is dropped, never softened into something vague.

Risk priority, highest first: `beyondExpiry` → any FAIL gate → any WARN gate →
multi-timeframe disagreement → the raw R:R and what one stop costs.

A no-trade payload renders too: the headline becomes the reject reason and the
risk line names the gate that blocked it.

## Files

| File | Role |
|---|---|
| `theme.js` | palette, fonts, easing, Indian number formatting, SVG helpers |
| `scenes/signal.js` | clip A — pure `(frame, payload) → SVG`, two phases |
| `why.js` | rule-based reasoning composer (no model at render time) |
| `scenes/oiflow.js` | clip B — same contract |
| `render.js` | CLI driver: frames → PNG → MP4 |
| `adapt.js` | live API response → scene payload |
| `sample/*.json` | payloads that render without a Dhan token |
| `render-clip.yml` | → copy to `.github/workflows/` |

Scenes are pure functions of `(frame, payload)`. That is what lets you iterate on
layout against `sample/` with no token, no deploy and no market hours — and it
means a changed API shape only ever moves `adapt.js`.

## Wiring it up

Rendering runs in **GitHub Actions**, not Vercel:

1. `ffmpeg` does not exist in the Vercel Node runtime.
2. This repo sat one file over the **12-function limit** for six weeks, and that
   failure is silent — the build prints `Build Completed`, dies at
   `Deploying outputs...`, and Vercel keeps serving the last good deployment.
   A renderer in Actions adds **zero** functions.

Copy `render-clip.yml` into `.github/workflows/`. It runs on `workflow_dispatch`
(the Actions tab) and on `repository_dispatch` with type `render-clip`.

### Telegram trigger, without adding a function

Add a `/clip` and `/replay` branch to the **existing** `api/telegram-webhook.js`
— no new file, so the function count does not move:

```js
if (cmd === '/clip' || cmd === '/replay') {
  const scene = cmd === '/clip' ? 'signal' : 'oiflow';
  const sym = resolveInstrument(arg) ? arg : 'NIFTY';
  await fetch('https://api.github.com/repos/goldprabuda/MCPNIFTY_claude/dispatches', {
    method: 'POST',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${process.env.GITHUB_DISPATCH_TOKEN}`,
    },
    body: JSON.stringify({
      event_type: 'render-clip',
      client_payload: { scene, symbol: sym, send_telegram: 'true' },
    }),
  });
  reply = `Rendering the ${sym} ${scene} clip — it lands here in about a minute.`;
}
```

**Required secrets** — repo: `APP_URL`, `DASHBOARD_SECRET`, `TELEGRAM_BOT_TOKEN`,
`TELEGRAM_CHAT_ID`. Vercel: `GITHUB_DISPATCH_TOKEN` (a fine-grained PAT scoped to
this one repo, **Contents: read & write** — that is what `repository_dispatch`
checks; nothing wider is needed).

## Prerequisite

Both clips read from the live bot. Right now `mcpnifty-claude.vercel.app` returns
`DEPLOYMENT_NOT_FOUND`, so clip A has no analysis to draw and clip B has no
snapshots. The October fix still applies first:

```bash
git rm api/oi-history.js api/oi-flow-history.js api/oi-strike-history.js \
       api/oi-snapshot-capture.js api/oi-snapshot-status.js
ls api/*.js | wc -l      # must print 9
```

Until then, `sample/` is how you iterate on the clips.

## Clip C — social / YouTube video (not built)

Different shape, and worth keeping separate:

- **Numbers stay deterministic.** Render the data cards exactly as clips A and B
  do. Generative video cannot be trusted to draw `25,750 CE @ ₹112.40` — it
  garbles glyphs, and a garbled strike in a public video is worse than no video.
- **Voiceover** from a script built off the same payload, so the words and the
  numbers on screen cannot drift apart.
- **AI video only as B-roll** — an opening shot, a transition — never carrying a
  number.
- 9:16, 45–75s, concatenated with `ffmpeg -f concat`.

Rough cost per clip: voiceover ~28 credits per 1,000 characters; any generated
B-roll shot is priced per clip on top. Clips A and B cost nothing to render.
