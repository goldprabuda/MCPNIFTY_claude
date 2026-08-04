/**
 * api/dashboard.js — SMC Trading Dashboard (signal engine edition)
 * GET /dashboard?key=<DASHBOARD_SECRET>
 */
module.exports = (req, res) => {
  const secret = process.env.DASHBOARD_SECRET;
  const key    = req.query.key || '';
  if (secret && key !== secret) {
    return res.status(401).send('<html><body style="background:#0d0f14;color:#ef4444;font-family:monospace;display:flex;align-items:center;justify-content:center;height:100vh">Unauthorized — add ?key=YOUR_SECRET</body></html>');
  }
  const dataUrl = `/api/dashboard-data?key=${encodeURIComponent(key)}`;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.status(200).send(`<!DOCTYPE html>
<html lang="en"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>SMC Dashboard</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
:root{--bg:#0d0f14;--s1:#13161e;--s2:#1a1e28;--bd:#252936;--tx:#e2e5f0;--mu:#6b7280;--gr:#22c55e;--rd:#ef4444;--am:#f59e0b;--bl:#3b82f6;--cy:#06b6d4;--pu:#a855f7;--fn:'JetBrains Mono',monospace;--fs:'Inter',sans-serif}
body{background:var(--bg);color:var(--tx);font-family:var(--fs);font-size:13px;min-height:100vh}
.topbar{display:flex;align-items:center;justify-content:space-between;padding:12px 20px;background:var(--s1);border-bottom:1px solid var(--bd);position:sticky;top:0;z-index:100}
.brand{font-family:var(--fn);font-size:15px;font-weight:700;color:#fff;letter-spacing:2px}
.tr{display:flex;align-items:center;gap:12px}
.clock{font-family:var(--fn);font-size:12px;color:var(--cy)}
.rfbtn{font-size:11px;padding:5px 12px;border-radius:4px;border:1px solid var(--bd);background:var(--s2);color:var(--tx);cursor:pointer}
.rfbtn:hover{border-color:var(--cy);color:var(--cy)}
.rfinfo{font-size:11px;color:var(--mu)}
/* Scrip tabs */
.stabs{display:flex;gap:2px;padding:0 16px;background:var(--s1);border-bottom:1px solid var(--bd);overflow-x:auto}
.stab{display:flex;align-items:center;gap:6px;padding:10px 14px;font-family:var(--fn);font-size:12px;font-weight:600;color:var(--mu);cursor:pointer;border-bottom:2px solid transparent;white-space:nowrap;transition:all .15s}
.stab.active{color:#fff;border-bottom-color:var(--cy)}
.stab:hover:not(.active){color:var(--tx)}
.sig-dot{width:7px;height:7px;border-radius:50%;background:var(--bd);flex-shrink:0}
.sig-dot.on{background:var(--gr);animation:blink 1.5s infinite}
@keyframes blink{0%,100%{opacity:1}50%{opacity:.3}}
.ptag{font-size:10px;font-weight:400;color:var(--mu)}
/* Layout */
.page{padding:14px 16px;display:grid;gap:12px;grid-template-columns:1fr 300px}
@media(max-width:900px){.page{grid-template-columns:1fr}}
.col{display:flex;flex-direction:column;gap:12px}
.card{background:var(--s1);border:1px solid var(--bd);border-radius:10px;padding:14px 16px}
.card-title{font-size:10px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;color:var(--mu);margin-bottom:12px}
/* Signal card */
.sig-card{border-radius:10px;padding:16px}
.sig-card.fired{background:rgba(34,197,94,.06);border:1px solid rgba(34,197,94,.3)}
.sig-card.weak{background:rgba(245,158,11,.05);border:1px solid rgba(245,158,11,.2)}
.sig-card.none{background:var(--s1);border:1px solid var(--bd)}
.sig-top{display:flex;align-items:center;justify-content:space-between;margin-bottom:12px}
.sig-name{font-size:18px;font-weight:700}
.sig-name.fired{color:var(--gr)}.sig-name.weak{color:var(--am)}.sig-name.none{color:var(--mu)}
.sig-badge{font-family:var(--fn);font-size:12px;padding:4px 10px;border-radius:4px}
.sig-badge.fired{background:rgba(34,197,94,.15);color:var(--gr)}
.sig-badge.weak{background:rgba(245,158,11,.12);color:var(--am)}
.sig-badge.none{background:var(--s2);color:var(--mu)}
.sig-reason{font-size:12px;color:var(--mu);margin-bottom:14px;line-height:1.5}
/* Score grid */
.score-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:14px}
.score-cell{background:var(--s2);border-radius:6px;padding:10px 12px}
.sc-label{font-size:10px;color:var(--mu);margin-bottom:4px;font-weight:500}
.sc-val{font-family:var(--fn);font-size:16px;font-weight:700;margin-bottom:4px}
.sc-val.pass{color:var(--gr)}.sc-val.partial{color:var(--am)}.sc-val.fail{color:var(--rd)}
.sc-bar{height:4px;background:var(--bd);border-radius:2px;margin-bottom:4px;overflow:hidden}
.sc-fill{height:4px;border-radius:2px}
.sc-fill.pass{background:var(--gr)}.sc-fill.partial{background:var(--am)}.sc-fill.fail{background:var(--rd)}
.sc-note{font-size:10px;color:var(--mu);line-height:1.4}
/* Trade plan */
.tp{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.tp-cell{background:var(--s2);border-radius:6px;padding:10px 12px}
.tp-label{font-size:10px;color:var(--mu);margin-bottom:3px}
.tp-val{font-family:var(--fn);font-size:15px;font-weight:700}
.tp-val.entry{color:var(--bl)}.tp-val.t1{color:var(--gr)}.tp-val.t2{color:var(--cy)}.tp-val.sl{color:var(--rd)}
.tp-sub{font-size:10px;color:var(--mu);margin-top:2px}
.retest-row{display:flex;align-items:center;gap:8px;padding:8px 12px;background:var(--s2);border-radius:6px;margin-bottom:10px;font-size:12px}
.retest-badge{font-size:10px;font-weight:700;padding:2px 7px;border-radius:3px;background:rgba(59,130,246,.12);color:var(--bl);letter-spacing:.5px}
/* Checklist */
.chk-list{display:flex;flex-direction:column;gap:5px}
.chk-row{display:flex;align-items:flex-start;gap:8px;padding:8px 10px;border-radius:6px;background:var(--s2)}
.chk-icon{width:18px;height:18px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:9px;font-weight:700;flex-shrink:0;margin-top:1px}
.chk-icon.pass{background:rgba(34,197,94,.18);color:var(--gr)}
.chk-icon.fail{background:rgba(239,68,68,.18);color:var(--rd)}
.chk-icon.warn{background:rgba(245,158,11,.18);color:var(--am)}
.chk-icon.unknown{background:rgba(107,114,128,.18);color:var(--mu)}
.chk-name{font-size:11px;font-weight:600;color:var(--tx)}
.chk-note{font-size:10px;color:var(--mu);margin-top:1px;line-height:1.4}
/* Score summary */
.score-row{display:flex;align-items:center;gap:10px;padding:10px 12px;background:var(--s2);border-radius:6px;margin-bottom:12px}
.score-big{font-family:var(--fn);font-size:24px;font-weight:700}
.score-big span{color:var(--mu);font-size:16px}
.clear-pill{margin-left:auto;font-size:10px;font-weight:700;padding:3px 10px;border-radius:20px}
.clear-pill.y{background:rgba(34,197,94,.12);color:var(--gr);border:1px solid rgba(34,197,94,.25)}
.clear-pill.n{background:rgba(239,68,68,.12);color:var(--rd);border:1px solid rgba(239,68,68,.25)}
/* Narrative */
.narrative{font-size:12px;line-height:1.7;color:var(--tx);padding:12px;background:var(--s2);border-radius:6px;border-left:2px solid var(--bd)}
/* Ladder */
.ladder{display:flex;flex-direction:column;gap:2px}
.lrow{display:flex;align-items:center;gap:8px;padding:5px 8px;border-radius:4px;font-family:var(--fn);font-size:11px}
.lrow.R{background:rgba(239,68,68,.07)}.lrow.C{background:rgba(59,130,246,.1);border:1px solid rgba(59,130,246,.2)}.lrow.S{background:rgba(34,197,94,.07)}.lrow.N{background:transparent}
.lprice{width:80px;text-align:right;font-weight:600;flex-shrink:0}
.lprice.R{color:var(--rd)}.lprice.C{color:var(--bl)}.lprice.S{color:var(--gr)}.lprice.N{color:var(--mu)}
.lbar-wrap{flex:1;height:4px;background:var(--s2);border-radius:2px;overflow:hidden}
.lbar{height:4px;border-radius:2px}
.lbar.R{background:var(--rd)}.lbar.C{background:var(--bl)}.lbar.S{background:var(--gr)}.lbar.N{background:var(--bd)}
.ltag{font-size:9px;color:var(--mu);width:90px;flex-shrink:0}
.ltype{font-size:9px;padding:1px 5px;border-radius:2px;flex-shrink:0;background:var(--s2);color:var(--mu)}
/* State */
.state{display:flex;align-items:center;justify-content:center;height:300px;flex-direction:column;gap:10px;color:var(--mu)}
.spinner{width:30px;height:30px;border:3px solid var(--bd);border-top-color:var(--cy);border-radius:50%;animation:spin .8s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
</style></head><body>

<div class="topbar">
  <div class="brand">SMC TERMINAL</div>
  <div class="tr">
    <div class="rfinfo" id="rfinfo">Loading...</div>
    <button class="rfbtn" onclick="load()">Refresh</button>
    <div class="clock" id="clock"></div>
  </div>
</div>

<div class="stabs" id="stabs"><div style="padding:12px;color:var(--mu)">Loading...</div></div>
<div id="main"><div class="state"><div class="spinner"></div><div>Fetching analysis...</div></div></div>

<script>
const DATA_URL='${dataUrl}';
let S={scrips:[],active:null,timer:null};

// Clock
setInterval(()=>{document.getElementById('clock').textContent='IST '+new Date().toLocaleTimeString('en-IN',{timeZone:'Asia/Kolkata',hour12:false})},1000);

const FMT=n=>n!=null?Number(n).toLocaleString('en-IN',{maximumFractionDigits:2}):'—';
const PCT=n=>n!=null?Math.round(n*100)/100+'%':'—';

async function load(){
  document.getElementById('rfinfo').textContent='Refreshing...';
  clearInterval(S.timer);
  try{
    const r=await fetch(DATA_URL);
    const d=await r.json();
    if(!d.ok)throw new Error(d.error||'Server error');
    S.scrips=d.scrips;
    if(!S.active&&d.scrips.length)S.active=d.scrips[0].symbol;
    renderTabs();renderPage();
    const ts=d.scrips[0]?.updatedAt?new Date(d.scrips[0].updatedAt).toLocaleTimeString('en-IN',{timeZone:'Asia/Kolkata'}):'—';
    document.getElementById('rfinfo').textContent='Updated '+ts+' IST';
    let cd=300;S.timer=setInterval(()=>{cd--;document.getElementById('rfinfo').textContent='Updated '+ts+' IST · refresh in '+cd+'s';if(cd<=0){clearInterval(S.timer);load();}},1000);
  }catch(e){
    document.getElementById('main').innerHTML='<div class="state"><div style="color:var(--rd)">Error: '+e.message+'</div><div>Check /api/health</div></div>';
    document.getElementById('rfinfo').textContent='Error';
  }
}

function renderTabs(){
  const bar=document.getElementById('stabs');
  bar.innerHTML=S.scrips.map(s=>{
    const f=s.signal?.fired;
    const p=s.currentPrice?'₹'+FMT(s.currentPrice):'';
    return \`<div class="stab \${s.symbol===S.active?'active':''}" onclick="pick('\${s.symbol}')">
      <div class="sig-dot \${f?'on':''}"></div>\${s.symbol}<span class="ptag">\${p}</span></div>\`;
  }).join('');
}

function pick(sym){S.active=sym;renderTabs();renderPage();}

// Plain-English labels for each scoring dimension
const DIM_LABELS={
  ema:'Price trend',macd:'Momentum',rsi:'Strength zone',
  vwap:'vs Session avg',volume:'Volume spike',mtf:'Timeframes agree'
};
const DIM_HELP={
  ema:'Are the 3 trend lines (EMA 9/21/50) all pointing the same way?',
  macd:'Is momentum building in the trade direction?',
  rsi:'Is RSI in the ideal zone (50–65 for longs, 35–50 for shorts)?',
  vwap:'Is price on the right side of today\'s volume-weighted average?',
  volume:'Is today\'s volume at least 1.3× the recent average?',
  mtf:'Do the daily, 1h and 15m charts all agree on direction?'
};
const CHK_LABELS={
  direction:'Direction confirmed',htfAlignment:'Higher timeframes clear',
  levels:'Entry is from a value zone',volatility:'IV not extreme',
  theta:'Enough time to expiry',liquidity:'Option spread & OI OK',
  momentum:'RSI + VWAP + Volume',risk:'Stop, target & size set'
};
const CHK_ICON={pass:'✓',fail:'✗',warn:'!',unknown:'?'};

function scoreClass(s,m){if(s===m)return 'pass';if(s>0)return 'partial';return 'fail';}

function renderPage(){
  const s=S.scrips.find(x=>x.symbol===S.active);
  if(!s){document.getElementById('main').innerHTML='<div class="state">No data</div>';return;}

  const sig=s.signal||{};
  const liq=s.liquidity||{};
  const ob=s.orderBlocks||{};
  const pd=s.premiumDiscount||{};
  const chk=s.checklist||{};

  // Signal state
  const sigState=sig.fired?'fired':((sig.scoreLabel&&sig.confidence>=50)?'weak':'none');
  const sigTitle=sig.fired
    ?'SIGNAL FIRED — '+sig.direction?.toUpperCase()
    :(sig.scoreLabel?'NO SIGNAL ('+sig.scoreLabel+' — '+sig.confidence+'%)':'NO DATA YET');

  // Confidence label
  const confLabel=sig.fired
    ?(sig.confidence>=90?'Very high confidence':sig.confidence>=80?'High confidence':'Good confidence')
    :(sig.confidence>=50?'Getting close — watch for more confirmation':'Not enough signals aligned yet');

  // Retest
  const retestActive=sig.retest&&sig.retest.type&&sig.retest.type!=='none';
  const retestText=retestActive?\`Retest pattern: \${sig.retest.type} at ₹\${FMT(sig.retest.level)}\`:'No retest pattern detected this candle';

  // Score breakdown rows
  const scores=sig.scores||{};
  const scoreDims=Object.entries(scores).map(([k,v])=>{
    const cls=scoreClass(v.score,v.max);
    const fillW=v.max?Math.round(v.score/v.max*100):0;
    const label=DIM_LABELS[k]||k;
    const help=DIM_HELP[k]||'';
    const noteClean=(v.note||'').replace(/[✓✗]/g,'').trim();
    return \`<div class="score-cell" title="\${help}">
      <div class="sc-label">\${label}</div>
      <div class="sc-val \${cls}">\${v.score}/\${v.max}</div>
      <div class="sc-bar"><div class="sc-fill \${cls}" style="width:\${fillW}%"></div></div>
      <div class="sc-note">\${noteClean||'—'}</div>
    </div>\`;
  }).join('');

  // Trade plan (only when fired)
  const tpSection=sig.fired&&sig.entry?\`
    \${retestActive?\`<div class="retest-row"><span class="retest-badge">RETEST</span>\${retestText}</div>\`:''}
    <div class="card-title">Trade Plan</div>
    <div class="tp">
      <div class="tp-cell">
        <div class="tp-label">Entry zone</div>
        <div class="tp-val entry">₹\${FMT(sig.entry?.low)}</div>
        <div class="tp-sub">to ₹\${FMT(sig.entry?.high)}</div>
      </div>
      <div class="tp-cell">
        <div class="tp-label">Stop loss</div>
        <div class="tp-val sl">₹\${FMT(sig.sl)}</div>
        <div class="tp-sub">ATR: \${FMT(sig.atr)}</div>
      </div>
      <div class="tp-cell">
        <div class="tp-label">Target 1</div>
        <div class="tp-val t1">₹\${FMT(sig.t1)}</div>
        <div class="tp-sub">R:R \${sig.rr}×</div>
      </div>
      <div class="tp-cell">
        <div class="tp-label">Target 2</div>
        <div class="tp-val t2">₹\${FMT(sig.t2)}</div>
        <div class="tp-sub">Extended target</div>
      </div>
    </div>\`
  :\`<div class="retest-row" style="color:var(--mu)">\${retestText}</div>\`;

  // Price ladder
  const high=pd.rangeHigh||liq.swingHighExtreme;
  const low=pd.rangeLow||liq.swingLowExtreme;
  const range=(high&&low)?high-low:1;
  const pct=v=>Math.max(5,Math.min(95,((v-low)/range)*100));
  const ladderItems=[];
  if(high) ladderItems.push({t:'N',p:high,tag:'RANGE HIGH',lbl:'Resistance extreme'});
  const eqh=(liq.eqhUnswept||liq.eqh||[])[0];
  if(eqh) ladderItems.push({t:'R',p:eqh.price,tag:'EQH',lbl:'Equal highs — stops above here'});
  if(ob.bearish?.bottom) ladderItems.push({t:'R',p:ob.bearish.bottom,tag:'BEAR OB',lbl:'Bearish order block'});
  if(s.currentPrice) ladderItems.push({t:'C',p:s.currentPrice,tag:'NOW',lbl:'Current price'});
  if(pd.equilibrium) ladderItems.push({t:'N',p:pd.equilibrium,tag:'MID 50%',lbl:'Range midpoint'});
  if(ob.bullish?.top) ladderItems.push({t:'S',p:ob.bullish.top,tag:'BULL OB',lbl:'Bullish order block'});
  const eql=(liq.eqlUnswept||liq.eql||[])[0];
  if(eql) ladderItems.push({t:'S',p:eql.price,tag:'EQL',lbl:'Equal lows — stops below here'});
  if(low) ladderItems.push({t:'N',p:low,tag:'RANGE LOW',lbl:'Support extreme'});
  const seen=new Set();
  const ladderRows=ladderItems.filter(r=>r.p!=null&&!seen.has(Math.round(r.p))&&seen.add(Math.round(r.p)))
    .sort((a,b)=>b.p-a.p)
    .map(r=>\`<div class="lrow \${r.t}">
      <div class="lprice \${r.t}">₹\${FMT(r.p)}</div>
      <div class="lbar-wrap"><div class="lbar \${r.t}" style="width:\${pct(r.p)}%"></div></div>
      <div class="ltag">\${r.lbl}</div>
      <div class="ltype">\${r.tag}</div>
    </div>\`).join('');

  // Checklist
  const chkItems=Object.entries(chk.items||{}).map(([k,v])=>\`
    <div class="chk-row">
      <div class="chk-icon \${v.status}">\${CHK_ICON[v.status]||'?'}</div>
      <div>
        <div class="chk-name">\${CHK_LABELS[k]||k}</div>
        <div class="chk-note">\${(v.note||'—').slice(0,120)}</div>
      </div>
    </div>\`).join('');

  document.getElementById('main').innerHTML=\`
  <div class="page">
    <div class="col">
      <!-- Signal card -->
      <div class="sig-card \${sigState}">
        <div class="sig-top">
          <div class="sig-name \${sigState}">\${sigTitle}</div>
          \${sig.bodyRatio?'<div class="sig-badge '+sigState+'">Candle body '+sig.bodyRatio+'%</div>':''}
        </div>
        <div class="sig-reason">\${confLabel}</div>

        \${scoreDims?'<div class="card-title">What triggered this score</div><div class="score-grid">'+scoreDims+'</div>':''}

        \${tpSection}
      </div>

      <!-- Narrative -->
      \${s.narrative?\`<div class="card"><div class="card-title">AI Analysis</div><div class="narrative">\${s.narrative.replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\\n/g,'<br>')}</div></div>\`:''}
    </div>

    <div class="col">
      <!-- Key levels -->
      <div class="card">
        <div class="card-title">Key Price Levels</div>
        <div class="ladder">\${ladderRows||'<div style="color:var(--mu);font-size:11px">No levels mapped yet</div>'}</div>
      </div>

      <!-- Checklist -->
      <div class="card">
        <div class="card-title">Trade Checklist — is this safe to size into?</div>
        <div class="score-row">
          <div>
            <div class="score-big"><span style="color:\${chk.clearToTrade?'var(--gr)':'var(--rd)'};">\${chk.passed??'—'}</span><span>/\${(chk.passed??0)+(chk.failed??0)}</span></div>
            <div style="font-size:10px;color:var(--mu)">\${chk.unknown??0} checks need more data</div>
          </div>
          <div class="clear-pill \${chk.clearToTrade?'y':'n'}">\${chk.clearToTrade?'CLEAR TO TRADE':'NOT CLEAR YET'}</div>
        </div>
        <div class="chk-list">\${chkItems||'<div style="color:var(--mu)">No checklist data</div>'}</div>
      </div>
    </div>
  </div>\`;
}

load();
</script></body></html>`);
};
