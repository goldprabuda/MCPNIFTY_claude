/* public/dashboard-client.js — SMC Dashboard browser JavaScript.
 * Served as a static file. Reads window.__DATA_URL__ from the HTML shell.
 * Uses plain var/function (no template literals) for maximum compatibility. */

var DATA_URL = window.__DATA_URL__ || '/api/dashboard-data';
var state = { scrips: [], active: null, timer: null };

function fmt(n) { if (n == null) return '—'; return Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 }); }
function fmtPct(n) { if (n == null) return '—'; return (n > 0 ? '+' : '') + n.toFixed(1) + '%'; }
function esc(s) {
  if (s == null) return '';
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
function pctWidth(val, low, high) {
  if (val == null || low == null || high == null) return 5;
  return Math.max(5, Math.min(95, ((val - low) / (high - low || 1)) * 100)).toFixed(0);
}

// Clock
function tickClock() {
  var el = document.getElementById('clk');
  if (el) el.textContent = 'IST ' + new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false });
}
tickClock(); setInterval(tickClock, 1000);

// Data
function loadData() {
  var rfinfo = document.getElementById('rfinfo');
  if (rfinfo) rfinfo.textContent = 'Refreshing...';
  clearInterval(state.timer);
  fetch(DATA_URL)
    .then(function(r) { return r.json(); })
    .then(function(d) {
      if (!d.ok) throw new Error(d.error || 'API error');
      state.scrips = d.scrips || [];
      if (!state.active && state.scrips.length) state.active = state.scrips[0].symbol;
      buildTabs(); buildPage();
      var ts = state.scrips.length && state.scrips[0].updatedAt
        ? new Date(state.scrips[0].updatedAt).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' }) : '—';
      if (rfinfo) rfinfo.textContent = 'Updated ' + ts + ' IST';
      var cd = 300;
      state.timer = setInterval(function() {
        cd--; if (rfinfo) rfinfo.textContent = 'Updated ' + ts + ' IST · ' + cd + 's';
        if (cd <= 0) { clearInterval(state.timer); loadData(); }
      }, 1000);
    })
    .catch(function(e) {
      var main = document.getElementById('main');
      if (main) main.innerHTML = '<div class="state"><div style="color:var(--rd);text-align:center">' +
        '<div style="font-size:16px;margin-bottom:8px">Could not load data</div>' +
        '<div>' + esc(e.message) + '</div>' +
        '<div style="margin-top:10px;font-size:11px;color:var(--mu)">Check /api/dashboard-data?key=SECRET in browser</div>' +
        '</div></div>';
      if (rfinfo) rfinfo.textContent = 'Error: ' + e.message;
    });
}

function buildTabs() {
  var stabs = document.getElementById('stabs'); if (!stabs) return;
  var html = '';
  for (var i = 0; i < state.scrips.length; i++) {
    var s = state.scrips[i];
    var fired = s.signal && s.signal.fired;
    var price = s.currentPrice ? '&#8377;' + fmt(s.currentPrice) : '';
    html += '<div class="stab' + (s.symbol === state.active ? ' active' : '') + '" onclick="pickScrip(\'' + s.symbol + '\')">';
    html += '<div class="dot' + (fired ? ' on' : '') + '"></div>' + esc(s.symbol);
    if (price) html += ' <span class="ptag">' + price + '</span>';
    html += '</div>';
  }
  stabs.innerHTML = html || '<div class="loading-tab">No scrips</div>';
}

function pickScrip(sym) { state.active = sym; buildTabs(); buildPage(); }

var DIM_LABELS = { ema:'Price trend (EMAs 9/21/50)', macd:'Momentum direction (MACD)', rsi:'Strength zone (RSI)', vwap:'Above/below session average (VWAP)', volume:'Volume expanding?', mtf:'All timeframes agree?' };
var CHK_LABELS = { direction:'Direction confirmed', htfAlignment:'Higher timeframes clear', levels:'Entry from a value zone', volatility:'IV not extreme', theta:'Enough time before expiry', liquidity:'Option spread and OI OK', momentum:'RSI + VWAP + Volume', risk:'Stop, target and size set' };
var CHK_ICONS  = { pass:'&#10003;', fail:'&#10007;', warn:'!', unknown:'?' };

function buildPage() {
  var main = document.getElementById('main'); if (!main) return;
  var scrip = null;
  for (var i = 0; i < state.scrips.length; i++) { if (state.scrips[i].symbol === state.active) { scrip = state.scrips[i]; break; } }
  if (!scrip) { main.innerHTML = '<div class="state"><div>No data yet — trigger a cron run or send /analyze from Telegram</div></div>'; return; }

  var sig = scrip.signal || {}, liq = scrip.liquidity || {}, ob = scrip.orderBlocks || {}, pd = scrip.premiumDiscount || {}, chk = scrip.checklist || {};

  // Signal card
  var cardClass  = sig.fired ? 'sig-fired' : (sig.confidence >= 50 ? 'sig-weak' : 'sig-none');
  var titleClass = sig.fired ? 'c-fired'   : (sig.confidence >= 50 ? 'c-weak'   : 'c-none');
  var titleText  = sig.fired ? 'SIGNAL FIRED — ' + (sig.direction || '').toUpperCase()
    : (sig.scoreLabel ? 'NO SIGNAL (' + sig.scoreLabel + ' = ' + (sig.confidence || 0) + '%)' : 'NO DATA YET — run /analyze');
  var subText    = sig.fired
    ? (sig.confLabel || 'GOOD') + ' confidence   Candle body ' + (sig.bodyRatio || '?') + '%'
    : esc((sig.reason || 'Not enough signals aligned.').slice(0, 200));

  var sigHtml = '<div class="sig-card ' + cardClass + '">';
  sigHtml += '<div class="sig-title ' + titleClass + '">' + esc(titleText) + '</div>';
  sigHtml += '<div class="sig-sub">' + subText + '</div>';

  // Score breakdown
  var scores = sig.scores || {}, scoreKeys = Object.keys(scores);
  if (scoreKeys.length) {
    sigHtml += '<div class="ct">What triggered this score</div><div class="score-grid">';
    for (var k in scores) {
      var sv = scores[k], cls = sv.score === sv.max ? 'pass' : sv.score > 0 ? 'partial' : 'fail';
      var fw = sv.max ? Math.round(sv.score / sv.max * 100) : 0;
      sigHtml += '<div class="sc"><div class="sc-lbl">' + esc(DIM_LABELS[k] || k) + '</div>';
      sigHtml += '<div class="sc-val ' + cls + '">' + sv.score + ' / ' + sv.max + '</div>';
      sigHtml += '<div class="sc-bar"><div class="sc-fill ' + cls + '" style="width:' + fw + '%"></div></div>';
      sigHtml += '<div class="sc-note">' + esc((sv.note || '').replace(/[✓✗]/g,'').trim() || '—') + '</div></div>';
    }
    sigHtml += '</div>';
  }

  // Trade plan
  if (sig.fired && sig.entry) {
    var rt = sig.retest && sig.retest.type && sig.retest.type !== 'none';
    if (rt) sigHtml += '<div class="retest-row"><span class="rtag">RETEST</span>' + esc(sig.retest.type) + ' @ &#8377;' + fmt(sig.retest.level) + '</div>';
    sigHtml += '<div class="ct">Trade Plan</div><div class="tp-grid">';
    sigHtml += '<div class="tp-cell"><div class="tp-lbl">Entry zone</div><div class="tp-val entry">&#8377;' + fmt(sig.entry.low) + '</div><div class="tp-sub">to &#8377;' + fmt(sig.entry.high) + '</div></div>';
    sigHtml += '<div class="tp-cell"><div class="tp-lbl">Stop loss</div><div class="tp-val sl">&#8377;' + fmt(sig.sl) + '</div><div class="tp-sub">1 ATR below retest</div></div>';
    sigHtml += '<div class="tp-cell"><div class="tp-lbl">Target 1</div><div class="tp-val t1">&#8377;' + fmt(sig.t1) + '</div><div class="tp-sub">R:R ' + (sig.rr || '—') + '&times;</div></div>';
    sigHtml += '<div class="tp-cell"><div class="tp-lbl">Target 2</div><div class="tp-val t2">&#8377;' + fmt(sig.t2) + '</div><div class="tp-sub">Extended target</div></div>';
    sigHtml += '</div>';
  }
  sigHtml += '</div>';

  // Option advice card
  var optHtml = buildOptionCard(sig.optionAdvice);

  // Narrative
  var narHtml = scrip.narrative ? '<div class="card"><div class="ct">AI Analysis</div><div class="narrative">' + esc(scrip.narrative).replace(/\n/g,'<br>') + '</div></div>' : '';

  // Price ladder
  var rangeHigh = pd.rangeHigh || liq.swingHighExtreme, rangeLow = pd.rangeLow || liq.swingLowExtreme;
  var ladItems = [];
  if (rangeHigh) ladItems.push({t:'N',p:rangeHigh,tag:'HIGH',lbl:'Range top'});
  var eqh = (liq.eqhUnswept || liq.eqh || [])[0]; if (eqh) ladItems.push({t:'R',p:eqh.price,tag:'EQH',lbl:'Equal highs (stops above)'});
  if (ob.bearish && ob.bearish.bottom) ladItems.push({t:'R',p:ob.bearish.bottom,tag:'BEAR OB',lbl:'Bearish order block'});
  if (scrip.currentPrice) ladItems.push({t:'C',p:scrip.currentPrice,tag:'NOW',lbl:'Current price'});
  if (pd.equilibrium) ladItems.push({t:'N',p:pd.equilibrium,tag:'MID 50%',lbl:'Range midpoint'});
  if (ob.bullish && ob.bullish.top) ladItems.push({t:'S',p:ob.bullish.top,tag:'BULL OB',lbl:'Bullish order block'});
  var eql = (liq.eqlUnswept || liq.eql || [])[0]; if (eql) ladItems.push({t:'S',p:eql.price,tag:'EQL',lbl:'Equal lows (stops below)'});
  if (rangeLow) ladItems.push({t:'N',p:rangeLow,tag:'LOW',lbl:'Range bottom'});

  ladItems.sort(function(a,b){return b.p-a.p;});
  var seen = {}, ladHtml = '';
  for (var j = 0; j < ladItems.length; j++) {
    var item = ladItems[j]; if (!item.p || seen[Math.round(item.p)]) continue; seen[Math.round(item.p)] = 1;
    var w = pctWidth(item.p, rangeLow, rangeHigh);
    ladHtml += '<div class="lrow lrow-' + item.t + '"><div class="lprice lprice-' + item.t + '">&#8377;' + fmt(item.p) + '</div>';
    ladHtml += '<div class="lbar-wrap"><div class="lbar lbar-' + item.t + '" style="width:' + w + '%"></div></div>';
    ladHtml += '<div class="ltag">' + esc(item.lbl) + '</div><div class="ltype">' + esc(item.tag) + '</div></div>';
  }

  // Checklist
  var passCount = chk.passed || 0, failCount = chk.failed || 0, unkCount = chk.unknown || 0, clear = chk.clearToTrade;
  var chkHtml = '';
  var chkItems = chk.items || {};
  for (var gk in chkItems) {
    var gv = chkItems[gk];
    chkHtml += '<div class="chk-row"><div class="chk-icon ' + gv.status + '">' + (CHK_ICONS[gv.status] || '?') + '</div>';
    chkHtml += '<div><div class="chk-name">' + esc(CHK_LABELS[gk] || gk) + '</div><div class="chk-note">' + esc((gv.note || '—').slice(0,120)) + '</div></div></div>';
  }

  var rightCol = '<div class="col">';
  rightCol += '<div class="card"><div class="ct">Key Price Levels</div><div class="ladder">' + (ladHtml || '<div style="color:var(--mu);font-size:11px;padding:8px">No levels mapped yet</div>') + '</div></div>';
  rightCol += '<div class="card"><div class="ct">Trade Checklist — is this safe to size into?</div>';
  rightCol += '<div class="score-summary"><div><div class="score-big"><span style="color:' + (clear?'var(--gr)':'var(--rd)') + '">' + passCount + '</span><span class="score-muted">/' + (passCount+failCount) + '</span></div>';
  rightCol += '<div style="font-size:10px;color:var(--mu)">' + unkCount + ' checks need option chain data</div></div>';
  rightCol += '<div class="clear-pill ' + (clear?'clear-y':'clear-n') + '">' + (clear?'CLEAR TO TRADE':'NOT CLEAR YET') + '</div></div>';
  rightCol += '<div class="chk-list">' + (chkHtml || '<div style="color:var(--mu)">No checklist data</div>') + '</div></div></div>';

  main.innerHTML = '<div class="page"><div class="col">' + sigHtml + optHtml + narHtml + '</div>' + rightCol + '</div>';
}

// ── Option Advisor Card ─────────────────────────────────────────────────────

function buildOptionCard(advice) {
  if (!advice) return '';
  var r = advice.recommendation, m = r && r.metrics, alt = advice.alternatives || [];
  if (!r || !m) return '';

  var optLabel = advice.optionType === 'CE' ? 'CALL (CE)' : 'PUT (PE)';
  var dirColor = advice.optionType === 'CE' ? 'var(--gr)' : 'var(--rd)';
  var d = m.absDelta;
  var dLabel = d >= 0.55 ? 'ATM — good delta' : d >= 0.40 ? 'near-ATM — balanced' : 'OTM — higher risk';
  var dColor = d >= 0.40 ? 'var(--gr)' : 'var(--am)';

  var signalLabel = advice.signalBased ? 'SIGNAL CONFIRMED' : 'SMC DIRECTION (no active signal)';
  var h = '<div class="card"><div class="ct">Option Suggestion: ' + optLabel + ' &mdash; ' + signalLabel + '</div>';
  h += '<div style="background:var(--s2);border-radius:8px;padding:14px;margin-bottom:10px">';
  h += '<div style="font-size:10px;color:var(--mu);margin-bottom:6px">RECOMMENDED STRIKE</div>';
  h += '<div style="font-size:20px;font-weight:700;color:' + dirColor + ';font-family:monospace">' + esc(String(r.strike)) + ' ' + esc(advice.optionType) + '</div>';
  h += '<div style="font-size:11px;color:var(--mu);margin-top:2px">' + esc(advice.expiry || '—') + ' (' + (advice.daysToExpiry || '?') + ' days) &nbsp;|&nbsp; Lot: ' + (advice.lotSize || '—') + ' units</div></div>';
  if (!advice.signalBased) {
    h += '<div style="font-size:11px;padding:7px 10px;border-radius:5px;background:rgba(245,158,11,.07);border-left:2px solid var(--am);margin-bottom:10px;color:var(--am)">No active signal &mdash; suggestion based on SMC trend direction only. Consider smaller size until signal confirms.</div>';
  }

  h += '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:10px">';
  h += optCell('Buy at (ask)', '&#8377;' + fmt(m.ask), 'var(--bl)');
  h += optCell('Break-even at expiry', '&#8377;' + fmt(r.breakEven), 'var(--am)');
  h += optCell('Delta', m.delta + ' — ' + esc(dLabel), dColor);
  h += optCell('Theta (daily decay)', m.theta != null ? '-&#8377;' + fmt(Math.abs(m.theta)) + '/day' : '—', 'var(--rd)');
  h += '</div>';

  h += '<div class="ct" style="margin-top:12px">Expected P&amp;L (approximate)</div>';
  h += '<div style="display:flex;flex-direction:column;gap:4px;margin-bottom:12px">';
  h += pnlRow('At Target 1 (&#8377;' + fmt(advice.signal && advice.signal.t1) + ')', m.pnlAtT1Pct, m.pnlAtT1);
  h += pnlRow('At Target 2 (&#8377;' + fmt(advice.signal && advice.signal.t2) + ')', m.pnlAtT2Pct, m.pnlAtT2);
  h += pnlRow('At Stop loss (&#8377;' + fmt(advice.signal && advice.signal.sl) + ')', m.pnlAtSLPct, m.pnlAtSL);
  h += '</div>';

  var ivColor = (advice.ivStatus || '').indexOf('ELEVATED') >= 0 ? 'var(--rd)' : 'var(--gr)';
  h += '<div style="font-size:11px;padding:7px 10px;border-radius:5px;background:var(--s2);margin-bottom:8px">';
  h += '<span style="color:var(--mu)">IV: </span><span style="color:' + ivColor + '">' + esc(advice.ivStatus || '—') + '</span></div>';

  if (advice.thetaWarning) {
    h += '<div style="font-size:11px;padding:7px 10px;border-radius:5px;background:rgba(239,68,68,.07);border-left:2px solid var(--rd);margin-bottom:8px;color:var(--am)">' + esc(advice.thetaWarning) + '</div>';
  }

  if (alt.length) {
    h += '<div class="ct" style="margin-top:12px">Strike comparison</div>';
    h += '<table style="width:100%;border-collapse:collapse;font-size:11px;font-family:monospace">';
    h += '<tr style="color:var(--mu);font-size:9px;letter-spacing:1px"><th style="text-align:left;padding:4px 6px">Strike</th><th style="text-align:right;padding:4px 6px">Ask</th><th style="text-align:right;padding:4px 6px">Delta</th><th style="text-align:right;padding:4px 6px">T1 gain</th><th style="text-align:right;padding:4px 6px">Break-even</th></tr>';
    h += '<tr style="background:rgba(59,130,246,.08)">';
    h += '<td style="padding:6px;font-weight:700;color:var(--bl)">' + esc(String(r.strike)) + ' ' + esc(advice.optionType) + ' &#9733;</td>';
    h += '<td style="text-align:right;padding:6px">&#8377;' + fmt(m.ask) + '</td><td style="text-align:right;padding:6px;color:var(--cy)">' + m.delta + '</td>';
    h += '<td style="text-align:right;padding:6px;color:var(--gr)">' + fmtPct(m.pnlAtT1Pct) + '</td><td style="text-align:right;padding:6px;color:var(--mu)">&#8377;' + fmt(r.breakEven) + '</td></tr>';
    for (var ai = 0; ai < alt.length; ai++) {
      var a = alt[ai], am = a.metrics;
      h += '<tr style="border-top:1px solid var(--bd)"><td style="padding:6px;color:var(--mu)">' + esc(String(a.strike)) + ' ' + esc(a.optionType) + '</td>';
      h += '<td style="text-align:right;padding:6px">&#8377;' + fmt(am.ask) + '</td><td style="text-align:right;padding:6px;color:var(--mu)">' + am.delta + '</td>';
      h += '<td style="text-align:right;padding:6px;color:var(--mu)">' + fmtPct(am.pnlAtT1Pct) + '</td><td style="text-align:right;padding:6px;color:var(--mu)">&#8377;' + fmt(a.breakEven) + '</td></tr>';
    }
    h += '</table>';
  }

  h += '<div style="font-size:10px;color:var(--mu);margin-top:10px;line-height:1.5">' + esc(advice.disclaimer || '') + '</div>';
  h += '</div>';
  return h;
}

function optCell(label, val, color) {
  return '<div style="background:var(--s2);border-radius:6px;padding:10px 12px"><div style="font-size:10px;color:var(--mu);margin-bottom:4px">' + label + '</div>' +
    '<div style="font-family:monospace;font-size:15px;font-weight:700;color:' + color + '">' + val + '</div></div>';
}

function pnlRow(label, pct, abs) {
  var positive = pct != null && pct >= 0, c = positive ? 'var(--gr)' : 'var(--rd)';
  return '<div style="display:flex;justify-content:space-between;padding:6px 10px;background:var(--s2);border-radius:4px">' +
    '<span style="color:var(--mu)">' + label + '</span>' +
    '<span style="font-family:monospace;font-weight:600;color:' + c + '">' + fmtPct(pct) + '  &#8377;' + fmt(abs) + '</span></div>';
}

loadData();
