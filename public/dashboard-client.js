/* public/dashboard-client.js — SMC Dashboard browser code
 * This is a plain .js file served as a static asset by Vercel.
 * No Node.js template literals — avoids all escaping issues.
 * Reads window.__DATA_URL__ which is set by api/dashboard.js. */

var DATA_URL = window.__DATA_URL__ || '/api/dashboard-data';
var state = { scrips: [], active: null, timer: null };

// ── Utilities ──────────────────────────────────────────────────────────────

function fmt(n) {
  if (n == null) return '—';
  return Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 });
}

function esc(s) {
  if (s == null) return '';
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function pctWidth(val, low, high) {
  if (val == null || low == null || high == null) return 5;
  var range = high - low || 1;
  return Math.max(5, Math.min(95, ((val - low) / range) * 100)).toFixed(0);
}

// ── Clock ──────────────────────────────────────────────────────────────────

function tickClock() {
  var el = document.getElementById('clk');
  if (el) el.textContent = 'IST ' + new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false });
}
tickClock();
setInterval(tickClock, 1000);

// ── Data loading ───────────────────────────────────────────────────────────

function loadData() {
  var rfinfo = document.getElementById('rfinfo');
  if (rfinfo) rfinfo.textContent = 'Refreshing...';
  clearInterval(state.timer);

  fetch(DATA_URL)
    .then(function(r) { return r.json(); })
    .then(function(d) {
      if (!d.ok) throw new Error(d.error || 'API error');
      state.scrips = d.scrips || [];
      if (!state.active && state.scrips.length) {
        state.active = state.scrips[0].symbol;
      }
      buildTabs();
      buildPage();

      var ts = state.scrips.length && state.scrips[0].updatedAt
        ? new Date(state.scrips[0].updatedAt).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' })
        : 'unknown';
      if (rfinfo) rfinfo.textContent = 'Updated ' + ts + ' IST';

      var cd = 300;
      state.timer = setInterval(function() {
        cd--;
        if (rfinfo) rfinfo.textContent = 'Updated ' + ts + ' IST · ' + cd + 's';
        if (cd <= 0) { clearInterval(state.timer); loadData(); }
      }, 1000);
    })
    .catch(function(e) {
      var main = document.getElementById('main');
      if (main) main.innerHTML = '<div class="state">' +
        '<div style="color:var(--rd);text-align:center">' +
        '<div style="font-size:16px;margin-bottom:8px">Could not load data</div>' +
        '<div>' + esc(e.message) + '</div>' +
        '<div style="margin-top:10px;font-size:11px;color:var(--mu)">' +
        'Open /api/dashboard-data?key=YOUR_SECRET in browser to diagnose</div>' +
        '</div></div>';
      if (rfinfo) rfinfo.textContent = 'Error';
    });
}

// ── Tabs ───────────────────────────────────────────────────────────────────

function buildTabs() {
  var stabs = document.getElementById('stabs');
  if (!stabs) return;
  var html = '';
  for (var i = 0; i < state.scrips.length; i++) {
    var s = state.scrips[i];
    var fired = s.signal && s.signal.fired;
    var price = s.currentPrice ? '&#8377;' + fmt(s.currentPrice) : '';
    html += '<div class="stab' + (s.symbol === state.active ? ' active' : '') +
            '" onclick="pickScrip(\'' + s.symbol + '\')">';
    html += '<div class="dot' + (fired ? ' on' : '') + '"></div>';
    html += esc(s.symbol);
    if (price) html += ' <span class="ptag">' + price + '</span>';
    html += '</div>';
  }
  stabs.innerHTML = html || '<div class="loading-tab">No scrips</div>';
}

function pickScrip(sym) {
  state.active = sym;
  buildTabs();
  buildPage();
}

// ── Label maps (plain English) ─────────────────────────────────────────────

var DIM_LABELS = {
  ema:    'Price trend (EMAs 9/21/50)',
  macd:   'Momentum direction (MACD)',
  rsi:    'Strength zone (RSI)',
  vwap:   'Above or below session average (VWAP)',
  volume: 'Volume expanding?',
  mtf:    'All timeframes agree?'
};

var CHK_LABELS = {
  direction:    'Direction confirmed',
  htfAlignment: 'Higher timeframes clear',
  levels:       'Entry from a value zone',
  volatility:   'IV not extreme',
  theta:        'Enough time before expiry',
  liquidity:    'Option spread and OI OK',
  momentum:     'RSI + VWAP + Volume',
  risk:         'Stop, target and size set'
};

var CHK_ICONS = { pass: '&#10003;', fail: '&#10007;', warn: '!', unknown: '?' };

// ── Page render ────────────────────────────────────────────────────────────

function buildPage() {
  var main = document.getElementById('main');
  if (!main) return;

  var scrip = null;
  for (var i = 0; i < state.scrips.length; i++) {
    if (state.scrips[i].symbol === state.active) { scrip = state.scrips[i]; break; }
  }

  if (!scrip) {
    main.innerHTML = '<div class="state"><div>No data yet — trigger a cron run or send /analyze from Telegram</div></div>';
    return;
  }

  var sig = scrip.signal || {};
  var liq = scrip.liquidity || {};
  var ob  = scrip.orderBlocks || {};
  var pd  = scrip.premiumDiscount || {};
  var chk = scrip.checklist || {};

  // ── Signal card ──────────────────────────────────────────────────────────

  var cardClass   = sig.fired ? 'sig-fired' : (sig.confidence >= 50 ? 'sig-weak' : 'sig-none');
  var titleClass  = sig.fired ? 'c-fired'   : (sig.confidence >= 50 ? 'c-weak'   : 'c-none');
  var titleText   = sig.fired
    ? 'SIGNAL FIRED — ' + (sig.direction || '').toUpperCase()
    : (sig.scoreLabel ? 'NO SIGNAL (' + sig.scoreLabel + ' = ' + (sig.confidence || 0) + '%)' : 'NO DATA YET — run /analyze in Telegram');
  var subText     = sig.fired
    ? (sig.confLabel || 'HIGH') + ' confidence   Candle body ' + (sig.bodyRatio || '?') + '%'
    : esc((sig.reason || 'Not enough signals aligned yet.').slice(0, 200));

  var sigHtml = '<div class="sig-card ' + cardClass + '">';
  sigHtml += '<div class="sig-title ' + titleClass + '">' + esc(titleText) + '</div>';
  sigHtml += '<div class="sig-sub">' + subText + '</div>';

  // Score breakdown
  var scores = sig.scores || {};
  var scoreKeys = Object.keys(scores);
  if (scoreKeys.length) {
    sigHtml += '<div class="ct">What triggered this score</div>';
    sigHtml += '<div class="score-grid">';
    for (var k in scores) {
      var sv  = scores[k];
      var cls = sv.score === sv.max ? 'pass' : sv.score > 0 ? 'partial' : 'fail';
      var fw  = sv.max ? Math.round(sv.score / sv.max * 100) : 0;
      var lbl = DIM_LABELS[k] || k;
      var note = esc((sv.note || '').replace(/[✓✗]/g, '').trim());
      sigHtml += '<div class="sc">';
      sigHtml += '<div class="sc-lbl">' + esc(lbl) + '</div>';
      sigHtml += '<div class="sc-val ' + cls + '">' + sv.score + ' / ' + sv.max + '</div>';
      sigHtml += '<div class="sc-bar"><div class="sc-fill ' + cls + '" style="width:' + fw + '%"></div></div>';
      sigHtml += '<div class="sc-note">' + (note || '—') + '</div>';
      sigHtml += '</div>';
    }
    sigHtml += '</div>';
  }

  // Trade plan
  if (sig.fired && sig.entry) {
    var rt = sig.retest && sig.retest.type && sig.retest.type !== 'none';
    if (rt) {
      sigHtml += '<div class="retest-row">';
      sigHtml += '<span class="rtag">RETEST CONFIRMED</span>';
      sigHtml += esc(sig.retest.type) + ' @ &#8377;' + fmt(sig.retest.level);
      sigHtml += '</div>';
    }
    sigHtml += '<div class="ct">Trade Plan</div>';
    sigHtml += '<div class="tp-grid">';
    sigHtml += '<div class="tp-cell"><div class="tp-lbl">Entry zone</div>';
    sigHtml += '<div class="tp-val entry">&#8377;' + fmt(sig.entry.low) + '</div>';
    sigHtml += '<div class="tp-sub">to &#8377;' + fmt(sig.entry.high) + '</div></div>';
    sigHtml += '<div class="tp-cell"><div class="tp-lbl">Stop loss</div>';
    sigHtml += '<div class="tp-val sl">&#8377;' + fmt(sig.sl) + '</div>';
    sigHtml += '<div class="tp-sub">1 ATR below retest level</div></div>';
    sigHtml += '<div class="tp-cell"><div class="tp-lbl">Target 1</div>';
    sigHtml += '<div class="tp-val t1">&#8377;' + fmt(sig.t1) + '</div>';
    sigHtml += '<div class="tp-sub">R:R ' + (sig.rr || '—') + '&times;</div></div>';
    sigHtml += '<div class="tp-cell"><div class="tp-lbl">Target 2</div>';
    sigHtml += '<div class="tp-val t2">&#8377;' + fmt(sig.t2) + '</div>';
    sigHtml += '<div class="tp-sub">Extended target</div></div>';
    sigHtml += '</div>';
  }

  sigHtml += '</div>';

  // Narrative
  var narHtml = '';
  if (scrip.narrative) {
    narHtml = '<div class="card"><div class="ct">AI Analysis</div>';
    narHtml += '<div class="narrative">' + esc(scrip.narrative).replace(/\n/g, '<br>') + '</div></div>';
  }

  // ── Price ladder ─────────────────────────────────────────────────────────

  var rangeHigh = pd.rangeHigh || liq.swingHighExtreme;
  var rangeLow  = pd.rangeLow  || liq.swingLowExtreme;

  var ladItems = [];
  if (rangeHigh) ladItems.push({ t: 'N', p: rangeHigh, tag: 'HIGH',    lbl: 'Range top' });
  var eqh = (liq.eqhUnswept || liq.eqh || [])[0];
  if (eqh)       ladItems.push({ t: 'R', p: eqh.price, tag: 'EQH',    lbl: 'Equal highs — stops resting here' });
  if (ob.bearish && ob.bearish.bottom) ladItems.push({ t: 'R', p: ob.bearish.bottom, tag: 'BEAR OB', lbl: 'Bearish order block' });
  if (scrip.currentPrice) ladItems.push({ t: 'C', p: scrip.currentPrice, tag: 'NOW', lbl: 'Current price' });
  if (pd.equilibrium)     ladItems.push({ t: 'N', p: pd.equilibrium, tag: 'MID 50%', lbl: 'Range midpoint' });
  if (ob.bullish && ob.bullish.top)    ladItems.push({ t: 'S', p: ob.bullish.top, tag: 'BULL OB', lbl: 'Bullish order block' });
  var eql = (liq.eqlUnswept || liq.eql || [])[0];
  if (eql)       ladItems.push({ t: 'S', p: eql.price, tag: 'EQL',    lbl: 'Equal lows — stops resting here' });
  if (rangeLow)  ladItems.push({ t: 'N', p: rangeLow,  tag: 'LOW',    lbl: 'Range bottom' });

  ladItems.sort(function(a, b) { return b.p - a.p; });

  var seen = {};
  var ladHtml = '';
  for (var j = 0; j < ladItems.length; j++) {
    var item = ladItems[j];
    if (!item.p || seen[Math.round(item.p)]) continue;
    seen[Math.round(item.p)] = 1;
    var w = pctWidth(item.p, rangeLow, rangeHigh);
    ladHtml += '<div class="lrow lrow-' + item.t + '">';
    ladHtml += '<div class="lprice lprice-' + item.t + '">&#8377;' + fmt(item.p) + '</div>';
    ladHtml += '<div class="lbar-wrap"><div class="lbar lbar-' + item.t + '" style="width:' + w + '%"></div></div>';
    ladHtml += '<div class="ltag">' + esc(item.lbl) + '</div>';
    ladHtml += '<div class="ltype">' + esc(item.tag) + '</div>';
    ladHtml += '</div>';
  }

  // ── Checklist ─────────────────────────────────────────────────────────────

  var passCount = chk.passed || 0;
  var failCount = chk.failed || 0;
  var unkCount  = chk.unknown || 0;
  var clear     = chk.clearToTrade;

  var chkHtml = '';
  var chkItems = chk.items || {};
  for (var gk in chkItems) {
    var gv = chkItems[gk];
    chkHtml += '<div class="chk-row">';
    chkHtml += '<div class="chk-icon ' + gv.status + '">' + (CHK_ICONS[gv.status] || '?') + '</div>';
    chkHtml += '<div>';
    chkHtml += '<div class="chk-name">' + esc(CHK_LABELS[gk] || gk) + '</div>';
    chkHtml += '<div class="chk-note">' + esc((gv.note || '—').slice(0, 120)) + '</div>';
    chkHtml += '</div></div>';
  }

  // ── Assemble ──────────────────────────────────────────────────────────────

  var rightCol =
    '<div class="col">' +
    '<div class="card"><div class="ct">Key Price Levels</div>' +
    '<div class="ladder">' + (ladHtml || '<div style="color:var(--mu);font-size:11px;padding:8px">No levels mapped yet</div>') + '</div></div>' +
    '<div class="card">' +
    '<div class="ct">Trade Checklist — is this safe to size into?</div>' +
    '<div class="score-summary">' +
    '<div>' +
    '<div class="score-big"><span style="color:' + (clear ? 'var(--gr)' : 'var(--rd)') + '">' + passCount + '</span>' +
    '<span class="score-muted">/' + (passCount + failCount) + '</span></div>' +
    '<div style="font-size:10px;color:var(--mu)">' + unkCount + ' checks need option chain data</div>' +
    '</div>' +
    '<div class="clear-pill ' + (clear ? 'clear-y' : 'clear-n') + '">' + (clear ? 'CLEAR TO TRADE' : 'NOT CLEAR YET') + '</div>' +
    '</div>' +
    '<div class="chk-list">' + (chkHtml || '<div style="color:var(--mu)">No checklist data</div>') + '</div>' +
    '</div></div>';

  main.innerHTML =
    '<div class="page">' +
    '<div class="col">' + sigHtml + narHtml + '</div>' +
    rightCol +
    '</div>';
}

// Boot
loadData();
