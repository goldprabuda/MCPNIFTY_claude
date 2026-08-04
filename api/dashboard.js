/**
 * api/dashboard.js — SMC Trading Dashboard v2
 * Rebuilt with string concatenation (no nested template literals) to avoid
 * JavaScript parse errors from escaping issues in the served HTML.
 */
module.exports = (req, res) => {
  const secret = process.env.DASHBOARD_SECRET;
  const key    = req.query.key || '';

  if (secret && key !== secret) {
    return res.status(401).send(
      '<html><body style="background:#0d0f14;color:#ef4444;font-family:monospace;' +
      'display:flex;align-items:center;justify-content:center;height:100vh">' +
      'Unauthorized — add ?key=YOUR_DASHBOARD_SECRET</body></html>'
    );
  }

  const dataUrl = '/api/dashboard-data?key=' + encodeURIComponent(key);

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.status(200).send(buildHTML(dataUrl));
};

function buildHTML(dataUrl) {
  return `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>SMC Dashboard</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
:root{--bg:#0d0f14;--s1:#13161e;--s2:#1a1e28;--bd:#252936;--tx:#e2e5f0;--mu:#6b7280;
      --gr:#22c55e;--rd:#ef4444;--am:#f59e0b;--bl:#3b82f6;--cy:#06b6d4}
body{background:var(--bg);color:var(--tx);font-family:'Inter',sans-serif;font-size:13px}
.topbar{display:flex;align-items:center;justify-content:space-between;padding:12px 20px;
        background:var(--s1);border-bottom:1px solid var(--bd);position:sticky;top:0;z-index:100}
.brand{font-family:monospace;font-size:15px;font-weight:700;color:#fff;letter-spacing:2px}
.tr{display:flex;align-items:center;gap:12px}
.clock{font-family:monospace;font-size:12px;color:var(--cy)}
.rfbtn{font-size:11px;padding:5px 12px;border-radius:4px;border:1px solid var(--bd);
       background:var(--s2);color:var(--tx);cursor:pointer}
.rfbtn:hover{border-color:var(--cy);color:var(--cy)}
.rfinfo{font-size:11px;color:var(--mu)}
.stabs{display:flex;gap:2px;padding:0 16px;background:var(--s1);border-bottom:1px solid var(--bd);overflow-x:auto}
.stab{display:flex;align-items:center;gap:6px;padding:10px 14px;font-family:monospace;
      font-size:12px;font-weight:600;color:var(--mu);cursor:pointer;border-bottom:2px solid transparent;white-space:nowrap}
.stab.active{color:#fff;border-bottom-color:var(--cy)}
.stab:hover:not(.active){color:var(--tx)}
.dot{width:7px;height:7px;border-radius:50%;background:var(--bd)}
.dot.on{background:var(--gr);animation:blink 1.5s infinite}
@keyframes blink{0%,100%{opacity:1}50%{opacity:.3}}
.ptag{font-size:10px;font-weight:400;color:var(--mu)}
.page{padding:14px 16px;display:grid;gap:12px;grid-template-columns:1fr 300px}
@media(max-width:900px){.page{grid-template-columns:1fr}}
.col{display:flex;flex-direction:column;gap:12px}
.card{background:var(--s1);border:1px solid var(--bd);border-radius:10px;padding:14px 16px}
.ct{font-size:10px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;color:var(--mu);margin-bottom:12px}
.sig-card{border-radius:10px;padding:16px}
.sig-fired{background:rgba(34,197,94,.06);border:1px solid rgba(34,197,94,.3)}
.sig-weak{background:rgba(245,158,11,.05);border:1px solid rgba(245,158,11,.2)}
.sig-none{background:var(--s1);border:1px solid var(--bd)}
.sig-title{font-size:18px;font-weight:700;margin-bottom:6px}
.sig-title.fired{color:var(--gr)}.sig-title.weak{color:var(--am)}.sig-title.none{color:var(--mu)}
.sig-sub{font-size:12px;color:var(--mu);margin-bottom:14px;line-height:1.5}
.score-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:14px}
.sc{background:var(--s2);border-radius:6px;padding:10px 12px}
.sc-lbl{font-size:10px;color:var(--mu);margin-bottom:4px;font-weight:500}
.sc-val{font-family:monospace;font-size:16px;font-weight:700;margin-bottom:4px}
.sc-val.pass{color:var(--gr)}.sc-val.partial{color:var(--am)}.sc-val.fail{color:var(--rd)}
.sc-bar{height:4px;background:var(--bd);border-radius:2px;margin-bottom:4px;overflow:hidden}
.sc-fill{height:4px;border-radius:2px}
.sc-fill.pass{background:var(--gr)}.sc-fill.partial{background:var(--am)}.sc-fill.fail{background:var(--rd)}
.sc-note{font-size:10px;color:var(--mu);line-height:1.4}
.tp-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px}
.tp-cell{background:var(--s2);border-radius:6px;padding:10px 12px}
.tp-lbl{font-size:10px;color:var(--mu);margin-bottom:3px}
.tp-val{font-family:monospace;font-size:15px;font-weight:700}
.tp-val.entry{color:var(--bl)}.tp-val.t1{color:var(--gr)}.tp-val.t2{color:var(--cy)}.tp-val.sl{color:var(--rd)}
.tp-sub{font-size:10px;color:var(--mu);margin-top:2px}
.retest-row{display:flex;align-items:center;gap:8px;padding:8px 12px;background:var(--s2);border-radius:6px;margin-bottom:10px;font-size:12px}
.rtag{font-size:10px;font-weight:700;padding:2px 7px;border-radius:3px;background:rgba(59,130,246,.12);color:var(--bl)}
.chk-list{display:flex;flex-direction:column;gap:5px}
.chk-row{display:flex;align-items:flex-start;gap:8px;padding:8px 10px;border-radius:6px;background:var(--s2)}
.chk-icon{width:18px;height:18px;border-radius:50%;display:flex;align-items:center;justify-content:center;
          font-size:9px;font-weight:700;flex-shrink:0;margin-top:1px}
.chk-icon.pass{background:rgba(34,197,94,.18);color:var(--gr)}
.chk-icon.fail{background:rgba(239,68,68,.18);color:var(--rd)}
.chk-icon.warn{background:rgba(245,158,11,.18);color:var(--am)}
.chk-icon.unknown{background:rgba(107,114,128,.18);color:var(--mu)}
.chk-name{font-size:11px;font-weight:600;color:var(--tx)}
.chk-note{font-size:10px;color:var(--mu);margin-top:1px;line-height:1.4}
.score-row{display:flex;align-items:center;gap:10px;padding:10px 12px;background:var(--s2);border-radius:6px;margin-bottom:12px}
.score-big{font-family:monospace;font-size:24px;font-weight:700}
.clear-pill{margin-left:auto;font-size:10px;font-weight:700;padding:3px 10px;border-radius:20px}
.clear-y{background:rgba(34,197,94,.12);color:var(--gr);border:1px solid rgba(34,197,94,.25)}
.clear-n{background:rgba(239,68,68,.12);color:var(--rd);border:1px solid rgba(239,68,68,.25)}
.narrative{font-size:12px;line-height:1.7;color:var(--tx);padding:12px;background:var(--s2);border-radius:6px;border-left:2px solid var(--bd)}
.ladder{display:flex;flex-direction:column;gap:2px}
.lrow{display:flex;align-items:center;gap:8px;padding:5px 8px;border-radius:4px;font-family:monospace;font-size:11px}
.lrow-R{background:rgba(239,68,68,.07)}.lrow-C{background:rgba(59,130,246,.1);border:1px solid rgba(59,130,246,.2)}
.lrow-S{background:rgba(34,197,94,.07)}.lrow-N{background:transparent}
.lprice{width:80px;text-align:right;font-weight:600;flex-shrink:0}
.lprice-R{color:var(--rd)}.lprice-C{color:var(--bl)}.lprice-S{color:var(--gr)}.lprice-N{color:var(--mu)}
.lbar-wrap{flex:1;height:4px;background:var(--s2);border-radius:2px;overflow:hidden}
.lbar{height:4px;border-radius:2px}
.lbar-R{background:var(--rd)}.lbar-C{background:var(--bl)}.lbar-S{background:var(--gr)}.lbar-N{background:var(--bd)}
.ltag{font-size:9px;color:var(--mu);width:90px;flex-shrink:0}
.ltype{font-size:9px;padding:1px 5px;border-radius:2px;flex-shrink:0;background:var(--s2);color:var(--mu)}
.state{display:flex;align-items:center;justify-content:center;height:300px;flex-direction:column;gap:10px;color:var(--mu)}
.spinner{width:30px;height:30px;border:3px solid var(--bd);border-top-color:var(--cy);border-radius:50%;animation:spin .8s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
.error-box{color:var(--rd);text-align:center;padding:20px}
</style></head><body>

<div class="topbar">
  <div class="brand">SMC TERMINAL</div>
  <div class="tr">
    <span class="rfinfo" id="rfinfo">Loading...</span>
    <button class="rfbtn" onclick="loadData()">Refresh</button>
    <span class="clock" id="clk"></span>
  </div>
</div>

<div class="stabs" id="stabs">
  <div style="padding:12px;color:var(--mu);font-size:12px">Loading...</div>
</div>

<div id="main">
  <div class="state">
    <div class="spinner"></div>
    <div>Fetching analysis...</div>
  </div>
</div>

<script>
// ── State ──
var DATA_URL = '${dataUrl}';
var state = { scrips: [], active: null, refreshTimer: null };

// ── Clock ──
function tickClock() {
  var t = new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false });
  document.getElementById('clk').textContent = 'IST ' + t;
}
tickClock();
setInterval(tickClock, 1000);

// ── Formatters ──
function fmt(n) {
  if (n == null) return '—';
  return Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 });
}
function esc(s) {
  if (!s) return '';
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ── Data loading ──
function loadData() {
  document.getElementById('rfinfo').textContent = 'Refreshing...';
  clearInterval(state.refreshTimer);

  fetch(DATA_URL)
    .then(function(r) { return r.json(); })
    .then(function(d) {
      if (!d.ok) throw new Error(d.error || 'API returned error');
      state.scrips = d.scrips || [];
      if (!state.active && state.scrips.length) {
        state.active = state.scrips[0].symbol;
      }
      renderTabs();
      renderPage();

      var ts = state.scrips[0] && state.scrips[0].updatedAt
        ? new Date(state.scrips[0].updatedAt).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' })
        : '—';
      document.getElementById('rfinfo').textContent = 'Updated ' + ts + ' IST';

      var cd = 300;
      state.refreshTimer = setInterval(function() {
        cd--;
        document.getElementById('rfinfo').textContent = 'Updated ' + ts + ' IST · ' + cd + 's';
        if (cd <= 0) { clearInterval(state.refreshTimer); loadData(); }
      }, 1000);
    })
    .catch(function(e) {
      document.getElementById('main').innerHTML =
        '<div class="state"><div class="error-box">' +
        '<div style="font-size:18px;margin-bottom:8px">Could not load data</div>' +
        '<div>' + esc(e.message) + '</div>' +
        '<div style="margin-top:12px;font-size:11px">Check: /api/dashboard-data?key=YOUR_SECRET directly in browser</div>' +
        '</div></div>';
      document.getElementById('rfinfo').textContent = 'Error — ' + e.message;
    });
}

// ── Tabs ──
function renderTabs() {
  var html = '';
  for (var i = 0; i < state.scrips.length; i++) {
    var s = state.scrips[i];
    var fired = s.signal && s.signal.fired;
    var p = s.currentPrice ? '&#8377;' + fmt(s.currentPrice) : '';
    html += '<div class="stab' + (s.symbol === state.active ? ' active' : '') + '" onclick="pickScrip(\'' + s.symbol + '\')">';
    html += '<div class="dot' + (fired ? ' on' : '') + '"></div>';
    html += s.symbol;
    if (p) html += ' <span class="ptag">' + p + '</span>';
    html += '</div>';
  }
  document.getElementById('stabs').innerHTML = html || '<div style="padding:12px;color:var(--mu)">No scrips</div>';
}

function pickScrip(sym) {
  state.active = sym;
  renderTabs();
  renderPage();
}

// ── Dimension labels (plain English) ──
var DIM_LABELS = {
  ema: 'Price trend (3 EMAs)',
  macd: 'Momentum (MACD)',
  rsi: 'Strength zone (RSI)',
  vwap: 'vs Session average',
  volume: 'Volume spike',
  mtf: 'All timeframes agree'
};

var CHK_LABELS = {
  direction: 'Direction confirmed',
  htfAlignment: 'Higher timeframes clear',
  levels: 'Entry from value zone',
  volatility: 'IV not extreme',
  theta: 'Enough time to expiry',
  liquidity: 'Option spread & OI OK',
  momentum: 'RSI + VWAP + Volume',
  risk: 'Stop, target & size set'
};

var CHK_ICONS = { pass: '&#10003;', fail: '&#10007;', warn: '!', unknown: '?' };

// ── Main render ──
function renderPage() {
  var scrip = null;
  for (var i = 0; i < state.scrips.length; i++) {
    if (state.scrips[i].symbol === state.active) { scrip = state.scrips[i]; break; }
  }

  if (!scrip) {
    document.getElementById('main').innerHTML =
      '<div class="state"><div>No data yet — run a cron or /analyze from Telegram</div></div>';
    return;
  }

  var sig = scrip.signal || {};
  var liq = scrip.liquidity || {};
  var ob = scrip.orderBlocks || {};
  var pd = scrip.premiumDiscount || {};
  var chk = scrip.checklist || {};

  // Signal state
  var sigClass = sig.fired ? 'sig-fired' : (sig.confidence >= 50 ? 'sig-weak' : 'sig-none');
  var titleClass = sig.fired ? 'fired' : (sig.confidence >= 50 ? 'weak' : 'none');
  var title = sig.fired
    ? 'SIGNAL FIRED — ' + (sig.direction || '').toUpperCase()
    : (sig.scoreLabel ? 'NO SIGNAL (' + sig.scoreLabel + ' = ' + (sig.confidence || 0) + '%)' : 'NO DATA YET');
  var subtitle = sig.fired
    ? (sig.confLabel || 'HIGH') + ' confidence · Candle body ' + (sig.bodyRatio || '?') + '%'
    : (sig.reason ? esc(sig.reason.slice(0, 180)) : 'Run /analyze from Telegram to get a score breakdown');

  var html = '';

  // ── Signal card ──────────────────────────────────────────────────────────
  html += '<div class="sig-card ' + sigClass + '">';
  html += '<div class="sig-title ' + titleClass + '">' + esc(title) + '</div>';
  html += '<div class="sig-sub">' + subtitle + '</div>';

  // Score breakdown
  var scores = sig.scores || {};
  var scoreKeys = Object.keys(scores);
  if (scoreKeys.length) {
    html += '<div class="ct">What triggered this score</div>';
    html += '<div class="score-grid">';
    for (var k in scores) {
      var v = scores[k];
      var cls = v.score === v.max ? 'pass' : v.score > 0 ? 'partial' : 'fail';
      var fillW = v.max ? Math.round(v.score / v.max * 100) : 0;
      var lbl = DIM_LABELS[k] || k;
      var note = esc((v.note || '').replace(/[✓✗]/g, '').trim());
      html += '<div class="sc">';
      html += '<div class="sc-lbl">' + esc(lbl) + '</div>';
      html += '<div class="sc-val ' + cls + '">' + v.score + '/' + v.max + '</div>';
      html += '<div class="sc-bar"><div class="sc-fill ' + cls + '" style="width:' + fillW + '%"></div></div>';
      html += '<div class="sc-note">' + (note || '—') + '</div>';
      html += '</div>';
    }
    html += '</div>';
  }

  // Trade plan (only when signal fired)
  if (sig.fired && sig.entry) {
    var retestType = sig.retest && sig.retest.type && sig.retest.type !== 'none' ? sig.retest.type : null;
    if (retestType) {
      html += '<div class="retest-row">';
      html += '<span class="rtag">RETEST</span>';
      html += 'Confirmed: ' + esc(retestType) + ' level @ &#8377;' + fmt(sig.retest.level);
      html += '</div>';
    }
    html += '<div class="ct">Trade Plan</div>';
    html += '<div class="tp-grid">';
    html += '<div class="tp-cell"><div class="tp-lbl">Entry zone</div>';
    html += '<div class="tp-val entry">&#8377;' + fmt(sig.entry.low) + '</div>';
    html += '<div class="tp-sub">to &#8377;' + fmt(sig.entry.high) + '</div></div>';
    html += '<div class="tp-cell"><div class="tp-lbl">Stop loss</div>';
    html += '<div class="tp-val sl">&#8377;' + fmt(sig.sl) + '</div>';
    html += '<div class="tp-sub">ATR: ' + fmt(sig.atr) + '</div></div>';
    html += '<div class="tp-cell"><div class="tp-lbl">Target 1</div>';
    html += '<div class="tp-val t1">&#8377;' + fmt(sig.t1) + '</div>';
    html += '<div class="tp-sub">R:R ' + (sig.rr || '—') + '&times;</div></div>';
    html += '<div class="tp-cell"><div class="tp-lbl">Target 2</div>';
    html += '<div class="tp-val t2">&#8377;' + fmt(sig.t2) + '</div>';
    html += '<div class="tp-sub">Extended target</div></div>';
    html += '</div>';
  }

  html += '</div>'; // end sig-card

  // ── Narrative ──────────────────────────────────────────────────────────────
  if (scrip.narrative) {
    html += '<div class="card">';
    html += '<div class="ct">AI Analysis</div>';
    html += '<div class="narrative">' + esc(scrip.narrative).replace(/\n/g, '<br>') + '</div>';
    html += '</div>';
  }

  // ── Wrap left column ────────────────────────────────────────────────────────
  var leftCol = '<div class="col">' + html + '</div>';

  // ── Price ladder ────────────────────────────────────────────────────────────
  var high = (pd.rangeHigh || liq.swingHighExtreme);
  var low  = (pd.rangeLow  || liq.swingLowExtreme);
  var range = (high && low) ? high - low : 1;
  function pct(v) { return Math.max(5, Math.min(95, ((v - low) / range) * 100)); }

  var items = [];
  if (high) items.push({ t: 'N', p: high, tag: 'HIGH', lbl: 'Range resistance' });
  var eqh = ((liq.eqhUnswept || liq.eqh || [])[0]);
  if (eqh) items.push({ t: 'R', p: eqh.price, tag: 'EQH', lbl: 'Equal highs (stops above)' });
  if (ob.bearish && ob.bearish.bottom) items.push({ t: 'R', p: ob.bearish.bottom, tag: 'BEAR OB', lbl: 'Bearish order block' });
  if (scrip.currentPrice) items.push({ t: 'C', p: scrip.currentPrice, tag: 'NOW', lbl: 'Current price' });
  if (pd.equilibrium) items.push({ t: 'N', p: pd.equilibrium, tag: 'MID 50%', lbl: 'Range midpoint' });
  if (ob.bullish && ob.bullish.top) items.push({ t: 'S', p: ob.bullish.top, tag: 'BULL OB', lbl: 'Bullish order block' });
  var eql = ((liq.eqlUnswept || liq.eql || [])[0]);
  if (eql) items.push({ t: 'S', p: eql.price, tag: 'EQL', lbl: 'Equal lows (stops below)' });
  if (low) items.push({ t: 'N', p: low, tag: 'LOW', lbl: 'Range support' });

  var seen = {};
  var ladderHtml = '';
  items.sort(function(a, b) { return b.p - a.p; });
  for (var j = 0; j < items.length; j++) {
    var item = items[j];
    if (!item.p || seen[Math.round(item.p)]) continue;
    seen[Math.round(item.p)] = 1;
    ladderHtml += '<div class="lrow lrow-' + item.t + '">';
    ladderHtml += '<div class="lprice lprice-' + item.t + '">&#8377;' + fmt(item.p) + '</div>';
    ladderHtml += '<div class="lbar-wrap"><div class="lbar lbar-' + item.t + '" style="width:' + pct(item.p).toFixed(0) + '%"></div></div>';
    ladderHtml += '<div class="ltag">' + esc(item.lbl) + '</div>';
    ladderHtml += '<div class="ltype">' + esc(item.tag) + '</div>';
    ladderHtml += '</div>';
  }

  // ── Checklist ───────────────────────────────────────────────────────────────
  var passCount = chk.passed || 0;
  var failCount = chk.failed || 0;
  var chkHtml = '';
  var items2 = chk.items || {};
  for (var gk in items2) {
    var gv = items2[gk];
    chkHtml += '<div class="chk-row">';
    chkHtml += '<div class="chk-icon ' + gv.status + '">' + (CHK_ICONS[gv.status] || '?') + '</div>';
    chkHtml += '<div>';
    chkHtml += '<div class="chk-name">' + esc(CHK_LABELS[gk] || gk) + '</div>';
    chkHtml += '<div class="chk-note">' + esc((gv.note || '—').slice(0, 120)) + '</div>';
    chkHtml += '</div></div>';
  }

  var rightCol = '<div class="col">';
  rightCol += '<div class="card"><div class="ct">Key Price Levels</div>';
  rightCol += '<div class="ladder">' + (ladderHtml || '<div style="color:var(--mu);font-size:11px">No levels mapped yet</div>') + '</div></div>';
  rightCol += '<div class="card"><div class="ct">Trade Checklist — is this safe to size into?</div>';
  rightCol += '<div class="score-row">';
  rightCol += '<div><div class="score-big"><span style="color:' + (chk.clearToTrade ? 'var(--gr)' : 'var(--rd)') + '">' + passCount + '</span><span style="color:var(--mu);font-size:16px">/' + (passCount + failCount) + '</span></div>';
  rightCol += '<div style="font-size:10px;color:var(--mu)">' + (chk.unknown || 0) + ' checks need more data</div></div>';
  rightCol += '<div class="clear-pill ' + (chk.clearToTrade ? 'clear-y' : 'clear-n') + '">' + (chk.clearToTrade ? 'CLEAR TO TRADE' : 'NOT CLEAR YET') + '</div></div>';
  rightCol += '<div class="chk-list">' + (chkHtml || '<div style="color:var(--mu)">No checklist data</div>') + '</div>';
  rightCol += '</div></div>'; // end checklist card + right col

  document.getElementById('main').innerHTML = '<div class="page">' + leftCol + rightCol + '</div>';
}

// Boot
loadData();
</script>
</body></html>`;
}
