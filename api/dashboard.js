/**
 * api/dashboard.js — serves the live SMC trading dashboard.
 *
 * Protected by DASHBOARD_SECRET env var.
 * Usage: https://your-app.vercel.app/api/dashboard?key=<DASHBOARD_SECRET>
 *
 * The page fetches /api/dashboard-data every 5 minutes and re-renders.
 * No heavy computation happens here — all data comes from analysis_cache.
 */
module.exports = (req, res) => {
  const secret = process.env.DASHBOARD_SECRET;
  const key = req.query.key || '';

  if (secret && key !== secret) {
    return res.status(401).send(`
      <html><body style="background:#0d0f14;color:#ef4444;font-family:monospace;display:flex;align-items:center;justify-content:center;height:100vh;margin:0">
        <div style="text-align:center"><div style="font-size:48px;margin-bottom:16px">⛔</div><div>Unauthorized — add ?key=YOUR_DASHBOARD_SECRET to the URL</div></div>
      </body></html>
    `);
  }

  const dataUrl = `/api/dashboard-data?key=${encodeURIComponent(key)}`;

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.status(200).send(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>SMC Trading Dashboard</title>
<style>
@import url('https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;600;700&family=Inter:wght@400;500;600&display=swap');
*{box-sizing:border-box;margin:0;padding:0}
:root{
  --bg:#0d0f14;--surface:#13161e;--surface2:#1a1e28;--border:#252936;
  --text:#e2e5f0;--muted:#6b7280;--green:#22c55e;--red:#ef4444;
  --amber:#f59e0b;--blue:#3b82f6;--cyan:#06b6d4;--purple:#a855f7;
  --mono:'JetBrains Mono',monospace;--sans:'Inter',sans-serif;
}
body{background:var(--bg);color:var(--text);font-family:var(--sans);font-size:13px;min-height:100vh}

/* ── Top bar ── */
.topbar{display:flex;align-items:center;justify-content:space-between;padding:12px 20px;background:var(--surface);border-bottom:1px solid var(--border);position:sticky;top:0;z-index:100}
.brand{font-family:var(--mono);font-size:15px;font-weight:700;color:#fff;letter-spacing:2px}
.topbar-right{display:flex;align-items:center;gap:14px}
.clock{font-family:var(--mono);font-size:12px;color:var(--cyan)}
.refresh-info{font-size:11px;color:var(--muted)}
.refresh-btn{font-size:11px;padding:5px 12px;border-radius:4px;border:1px solid var(--border);background:var(--surface2);color:var(--text);cursor:pointer}
.refresh-btn:hover{border-color:var(--cyan);color:var(--cyan)}

/* ── Scrip tabs ── */
.scrip-bar{display:flex;gap:2px;padding:0 16px;background:var(--surface);border-bottom:1px solid var(--border);overflow-x:auto}
.scrip-tab{display:flex;align-items:center;gap:6px;padding:10px 14px;font-family:var(--mono);font-size:12px;font-weight:600;color:var(--muted);cursor:pointer;border-bottom:2px solid transparent;white-space:nowrap;transition:all .15s}
.scrip-tab:hover{color:var(--text)}
.scrip-tab.active{color:#fff;border-bottom-color:var(--cyan)}
.scrip-tab .sig-dot{width:7px;height:7px;border-radius:50%;background:var(--green);animation:pulse 1.5s infinite}
.scrip-tab .sig-dot.none{background:var(--border);animation:none}
.scrip-tab .price-tiny{font-size:10px;font-weight:400;color:var(--muted)}

/* ── Dashboard grid ── */
.dash{display:grid;grid-template-columns:240px 1fr 260px;grid-template-rows:auto auto;gap:12px;padding:14px 16px;min-height:calc(100vh - 96px)}
@media(max-width:1000px){.dash{grid-template-columns:1fr 1fr}.side-right{grid-column:1/-1}}
@media(max-width:640px){.dash{grid-template-columns:1fr}}

/* ── Cards ── */
.card{background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:14px}
.card-title{font-size:10px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;color:var(--muted);margin-bottom:12px}

/* ── Signal banner ── */
.signal-banner{grid-column:1/-1;border-radius:8px;padding:14px 18px;display:flex;align-items:flex-start;gap:14px}
.signal-banner.fired{background:rgba(34,197,94,.06);border:1px solid rgba(34,197,94,.3)}
.signal-banner.filtered{background:rgba(245,158,11,.06);border:1px solid rgba(245,158,11,.25)}
.signal-banner.none{background:var(--surface);border:1px solid var(--border)}
.sig-indicator{width:42px;height:42px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:18px;flex-shrink:0}
.sig-indicator.fired{background:rgba(34,197,94,.15)}
.sig-indicator.filtered{background:rgba(245,158,11,.15)}
.sig-indicator.none{background:var(--surface2)}
.sig-label{font-size:11px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;margin-bottom:4px}
.sig-label.fired{color:var(--green)}
.sig-label.filtered{color:var(--amber)}
.sig-label.none{color:var(--muted)}
.sig-reason{font-size:12px;color:var(--text);line-height:1.5}

/* ── Price ladder ── */
.ladder{display:flex;flex-direction:column;gap:2px}
.lrow{display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:4px;font-family:var(--mono);font-size:11px}
.lrow.R{background:rgba(239,68,68,.07)}
.lrow.C{background:rgba(59,130,246,.1);border:1px solid rgba(59,130,246,.2)}
.lrow.S{background:rgba(34,197,94,.07)}
.lrow.N{background:transparent}
.lprice{width:76px;text-align:right;font-weight:600;flex-shrink:0}
.lprice.R{color:var(--red)}.lprice.C{color:var(--blue)}.lprice.S{color:var(--green)}.lprice.N{color:var(--muted)}
.lbar-wrap{flex:1;height:4px;background:var(--surface2);border-radius:2px;overflow:hidden}
.lbar{height:100%;border-radius:2px}
.lbar.R{background:var(--red)}.lbar.C{background:var(--blue)}.lbar.S{background:var(--green)}.lbar.N{background:var(--border)}
.ltag{font-size:9px;color:var(--muted);width:80px;flex-shrink:0}
.ltype{font-size:9px;padding:1px 5px;border-radius:2px;flex-shrink:0}
.ltype.eqh,.ltype.ob-{background:rgba(239,68,68,.12);color:var(--red)}
.ltype.cur{background:rgba(59,130,246,.15);color:var(--blue)}
.ltype.eql,.ltype.ob+{background:rgba(34,197,94,.12);color:var(--green)}
.ltype.fvg{background:rgba(168,85,247,.12);color:var(--purple)}
.ltype.eq{background:rgba(107,114,128,.12);color:var(--muted)}

/* ── Scenarios ── */
.scenario{padding:10px 12px;border-radius:6px;margin-bottom:8px}
.scenario.A{background:rgba(34,197,94,.07);border:1px solid rgba(34,197,94,.2)}
.scenario.B{background:rgba(239,68,68,.07);border:1px solid rgba(239,68,68,.2)}
.scenario-lbl{font-size:10px;font-weight:700;letter-spacing:1px;margin-bottom:4px}
.scenario.A .scenario-lbl{color:var(--green)}.scenario.B .scenario-lbl{color:var(--red)}
.scenario-body{font-family:var(--mono);font-size:11px;color:var(--text);line-height:1.6}
.invalidation{font-family:var(--mono);font-size:11px;color:var(--amber);margin-top:10px;padding:6px 10px;background:rgba(245,158,11,.07);border-radius:4px;border-left:2px solid var(--amber)}

/* ── Checklist ── */
.score-row{display:flex;align-items:center;gap:10px;margin-bottom:12px;padding:8px 10px;background:var(--surface2);border-radius:5px}
.score-big{font-family:var(--mono);font-size:22px;font-weight:700}
.score-sub{font-size:10px;color:var(--muted)}
.clear-pill{margin-left:auto;font-size:10px;font-weight:700;padding:3px 10px;border-radius:20px}
.clear-pill.no{background:rgba(239,68,68,.12);color:var(--red);border:1px solid rgba(239,68,68,.25)}
.clear-pill.yes{background:rgba(34,197,94,.12);color:var(--green);border:1px solid rgba(34,197,94,.25)}
.chk-list{display:flex;flex-direction:column;gap:5px}
.chk{display:flex;align-items:flex-start;gap:8px;padding:7px 9px;border-radius:5px;background:var(--surface2)}
.chk-icon{width:16px;height:16px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:9px;font-weight:700;flex-shrink:0;margin-top:1px}
.chk-icon.pass{background:rgba(34,197,94,.18);color:var(--green)}
.chk-icon.fail{background:rgba(239,68,68,.18);color:var(--red)}
.chk-icon.warn{background:rgba(245,158,11,.18);color:var(--amber)}
.chk-icon.unknown{background:rgba(107,114,128,.18);color:var(--muted)}
.chk-name{font-size:11px;font-weight:600;color:var(--text)}
.chk-note{font-size:10px;color:var(--muted);margin-top:1px;line-height:1.4}

/* ── Momentum ── */
.mom-grid{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:12px}
.mom-card{background:var(--surface2);border-radius:5px;padding:8px 10px}
.mom-lbl{font-size:10px;color:var(--muted);margin-bottom:3px}
.mom-val{font-family:var(--mono);font-size:17px;font-weight:700}
.mom-val.g{color:var(--green)}.mom-val.r{color:var(--red)}.mom-val.a{color:var(--amber)}.mom-val.b{color:var(--blue)}
.mom-sub{font-size:10px;color:var(--muted);margin-top:2px}

/* ── Narrative box ── */
.narrative{font-size:12px;line-height:1.7;color:var(--text);padding:12px;background:var(--surface2);border-radius:6px;border-left:2px solid var(--border)}

/* ── Loading / error states ── */
.state{display:flex;align-items:center;justify-content:center;height:300px;flex-direction:column;gap:10px;color:var(--muted)}
.spinner{width:32px;height:32px;border:3px solid var(--border);border-top-color:var(--cyan);border-radius:50%;animation:spin .8s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
@keyframes pulse{0%,100%{opacity:1}50%{opacity:.3}}
</style>
</head>
<body>

<div class="topbar">
  <div class="brand">◈ SMC TERMINAL</div>
  <div class="topbar-right">
    <div class="refresh-info" id="refreshInfo">—</div>
    <button class="refresh-btn" onclick="loadData()">↻ Refresh</button>
    <div class="clock" id="clock"></div>
  </div>
</div>

<div class="scrip-bar" id="scripBar">
  <div style="padding:12px;color:var(--muted);font-size:12px">Loading...</div>
</div>

<div id="dashWrap">
  <div class="state"><div class="spinner"></div><div>Fetching analysis...</div></div>
</div>

<script>
const DATA_URL = '${dataUrl}';
let state = { scrips: [], active: null, timer: null };

// ── Clock ──
function tick() {
  const ist = new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata', hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:false });
  document.getElementById('clock').textContent = 'IST ' + ist;
}
tick();
setInterval(tick, 1000);

// ── Data fetching ──
let countdown = 0;
async function loadData() {
  try {
    document.getElementById('refreshInfo').textContent = 'Fetching...';
    const r = await fetch(DATA_URL);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const data = await r.json();
    if (!data.ok) throw new Error(data.error || 'Unknown error');
    state.scrips = data.scrips;
    if (!state.active && data.scrips.length) state.active = data.scrips[0].symbol;
    renderScripBar();
    renderDash();
    const updated = data.scrips[0]?.updatedAt ? new Date(data.scrips[0].updatedAt).toLocaleTimeString('en-IN', {timeZone:'Asia/Kolkata'}) : '—';
    document.getElementById('refreshInfo').textContent = 'Last data: ' + updated + ' IST';
    startCountdown(300);
  } catch(e) {
    document.getElementById('dashWrap').innerHTML = '<div class="state"><div style="color:var(--red)">⚠ ' + e.message + '</div><div style="font-size:11px">Check /api/health and your DASHBOARD_SECRET</div></div>';
    document.getElementById('refreshInfo').textContent = 'Error — retrying in 60s';
    startCountdown(60);
  }
}

function startCountdown(sec) {
  clearInterval(state.timer);
  countdown = sec;
  state.timer = setInterval(() => {
    countdown--;
    if (countdown <= 0) { clearInterval(state.timer); loadData(); }
    else document.getElementById('refreshInfo').textContent =
      (document.getElementById('refreshInfo').textContent.split('·')[0] || 'Auto-refresh') + ' · ' + countdown + 's';
  }, 1000);
}

// ── Scrip bar ──
function renderScripBar() {
  const bar = document.getElementById('scripBar');
  bar.innerHTML = state.scrips.map(s => {
    const fired = s.primarySignal?.fired;
    const price = s.currentPrice ? '₹' + Number(s.currentPrice).toLocaleString('en-IN', {maximumFractionDigits:1}) : '';
    return \`<div class="scrip-tab \${s.symbol === state.active ? 'active' : ''}" onclick="switchScrip('\${s.symbol}')">
      <div class="sig-dot \${fired ? '' : 'none'}"></div>
      \${s.symbol}
      <span class="price-tiny">\${price}</span>
    </div>\`;
  }).join('');
}

function switchScrip(symbol) {
  state.active = symbol;
  renderScripBar();
  renderDash();
}

// ── Main render ──
function renderDash() {
  const s = state.scrips.find(x => x.symbol === state.active);
  if (!s) { document.getElementById('dashWrap').innerHTML = '<div class="state">No data</div>'; return; }

  const sig = s.primarySignal || {};
  const pd = s.premiumDiscount || {};
  const ob = s.orderBlocks || {};
  const liq = s.liquidity || {};
  const chk = s.checklist || {};
  const items = chk.items || {};

  const sigState = sig.fired ? 'fired' : (sig.sweep ? 'filtered' : 'none');
  const sigIcon = sig.fired ? '🔔' : (sig.sweep ? '⚡' : '◎');
  const sigLabel = sig.fired ? 'PRIMARY SIGNAL FIRED' : (sig.sweep ? 'SWEEP DETECTED — FILTERED' : 'NO SIGNAL TODAY');
  const sigReason = sig.reason || (s.trend ? 'Daily SMC trend: ' + s.trend + '. Monitoring for EQH/EQL sweep.' : 'No analysis data yet — run /analyze from Telegram or wait for next cron.');

  // Build price ladder from available structure
  const high = pd.rangeHigh || liq.swingHighExtreme;
  const low  = pd.rangeLow  || liq.swingLowExtreme;
  const range = high && low ? high - low : 1;
  const pct = v => Math.max(5, Math.min(95, ((v - low) / range) * 100));

  const ladder = [];
  if (high) ladder.push({ type:'N', label:'ATH / range high', tag:'ATH', price: high });
  const eqh = liq.eqhUnswept?.[0] || liq.eqh?.[0];
  if (eqh) ladder.push({ type:'R', label:'EQH — resting stops', tag:'EQH', price: eqh.price });
  if (ob.bearish?.top) ladder.push({ type:'R', label:'Bearish OB top', tag:'OB−', price: ob.bearish.top });
  if (ob.bearish?.bottom) ladder.push({ type:'R', label:'Bearish OB bottom', tag:'OB−', price: ob.bearish.bottom });
  if (s.currentPrice) ladder.push({ type:'C', label:'Current price', tag:'NOW', price: s.currentPrice });
  if (pd.equilibrium) ladder.push({ type:'N', label:'Equilibrium 50%', tag:'EQ', price: pd.equilibrium });
  if (ob.bullish?.top) ladder.push({ type:'S', label:'Bullish OB top', tag:'OB+', price: ob.bullish.top });
  if (ob.bullish?.bottom) ladder.push({ type:'S', label:'Bullish OB bottom', tag:'OB+', price: ob.bullish.bottom });
  const eql = liq.eqlUnswept?.[0] || liq.eql?.[0];
  if (eql) ladder.push({ type:'S', label:'EQL — resting stops', tag:'EQL', price: eql.price });
  if (low) ladder.push({ type:'N', label:'Range low', tag:'LOW', price: low });

  // De-dupe and sort high to low
  const seen = new Set();
  const ladderRows = ladder.filter(r => r.price != null && !seen.has(Math.round(r.price)) && seen.add(Math.round(r.price)))
    .sort((a, b) => b.price - a.price);

  const fmt = v => v ? Number(v).toLocaleString('en-IN', {maximumFractionDigits:1}) : '—';
  const fmtP = v => v ? '₹' + fmt(v) : '—';

  // Scenarios from structure
  const bullTarget = eqh?.price || ob.bearish?.bottom;
  const bearTarget = eql?.price || ob.bullish?.top;
  const bullStop = ob.bullish?.bottom;
  const bearStop = ob.bearish?.top;
  const trend = s.trend || 'unknown';

  // Checklist items
  const GATES = [
    {key:'direction',      name:'Direction'},
    {key:'htfAlignment',   name:'HTF Alignment'},
    {key:'levels',         name:'Levels'},
    {key:'volatility',     name:'Volatility (IV)'},
    {key:'theta',          name:'Theta'},
    {key:'liquidity',      name:'Liquidity'},
    {key:'momentum',       name:'Momentum'},
    {key:'risk',           name:'Risk'},
  ];

  const statusIcon = {pass:'✓', fail:'✗', warn:'!', unknown:'?'};

  document.getElementById('dashWrap').innerHTML = \`
  <div class="dash">

    <!-- Signal banner -->
    <div class="signal-banner \${sigState}">
      <div class="sig-indicator \${sigState}">\${sigIcon}</div>
      <div>
        <div class="sig-label \${sigState}">\${sigLabel}</div>
        <div class="sig-reason">\${sigReason}</div>
      </div>
    </div>

    <!-- Price ladder -->
    <div class="card side-left">
      <div class="card-title">Price Structure</div>
      <div class="ladder">
        \${ladderRows.map(r => \`
          <div class="lrow \${r.type}">
            <div class="lprice \${r.type}">\${fmtP(r.price)}</div>
            <div class="lbar-wrap"><div class="lbar \${r.type}" style="width:\${pct(r.price)}%"></div></div>
            <div class="ltag">\${r.label}</div>
            <div class="ltype \${r.tag === 'OB−' ? 'ob-' : r.tag === 'OB+' ? 'ob+' : r.tag.toLowerCase()}">\${r.tag}</div>
          </div>
        \`).join('')}
      </div>
    </div>

    <!-- Middle: scenarios + momentum + narrative -->
    <div style="display:flex;flex-direction:column;gap:12px;">

      <div class="card">
        <div class="card-title">Trade Scenarios — \${trend} bias</div>
        <div class="scenario A">
          <div class="scenario-lbl">▲ SCENARIO A — Bullish</div>
          <div class="scenario-body">\${
            bullTarget ? \`Target: \${fmtP(bullTarget)}\${ob.bearish?.top && ob.bearish.top !== bullTarget ? ' then ' + fmtP(ob.bearish.top) : ''}\` : 'No bullish target mapped'
          }\${bullStop ? \`<br>Stop: \${fmtP(bullStop)}\` : ''}</div>
        </div>
        <div class="scenario B">
          <div class="scenario-lbl">▼ SCENARIO B — Bearish</div>
          <div class="scenario-body">\${
            bearTarget ? \`Target: \${fmtP(bearTarget)}\${ob.bullish?.bottom && ob.bullish.bottom !== bearTarget ? ' then ' + fmtP(ob.bullish.bottom) : ''}\` : 'No bearish target mapped'
          }\${bearStop ? \`<br>Stop: \${fmtP(bearStop)}\` : ''}</div>
        </div>
        \${(pd.rangeLow || ob.bullish?.bottom) ? \`<div class="invalidation">⚠ Invalidation: close below \${fmtP(eql?.price || ob.bullish?.bottom)} flips structure bearish</div>\` : ''}
      </div>

      \${s.narrative ? \`
      <div class="card">
        <div class="card-title">AI Narrative</div>
        <div class="narrative">\${s.narrative.replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\\n/g,'<br>')}</div>
      </div>\` : ''}

    </div>

    <!-- Checklist -->
    <div class="card side-right">
      <div class="card-title">Trade Checklist</div>
      <div class="score-row">
        <div>
          <div class="score-big"><span style="color:var(--green)">\${chk.passed ?? '—'}</span><span style="color:var(--muted);font-size:14px;">/ \${(chk.passed ?? 0) + (chk.failed ?? 0)}</span></div>
          <div class="score-sub">\${chk.unknown ?? 0} unknown (not verified)</div>
        </div>
        <div class="clear-pill \${chk.clearToTrade ? 'yes' : 'no'}">\${chk.clearToTrade ? 'CLEAR' : 'NOT CLEAR'}</div>
      </div>
      <div class="chk-list">
        \${GATES.map(g => {
          const item = items[g.key] || {};
          const st = item.status || 'unknown';
          return \`<div class="chk">
            <div class="chk-icon \${st}">\${statusIcon[st] || '?'}</div>
            <div><div class="chk-name">\${g.name}</div><div class="chk-note">\${item.note || '—'}</div></div>
          </div>\`;
        }).join('')}
      </div>
    </div>

  </div>
  \`;
}

// ── Boot ──
loadData();
</script>
</body></html>`);
};
