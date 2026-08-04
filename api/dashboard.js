/**
 * api/dashboard.js — serves the full dashboard HTML with inlined JavaScript.
 * Inlined to avoid static file serving issues (vercel.json filesystem handler
 * may not be active depending on deployment config).
 */
const fs   = require('fs');
const path = require('path');

module.exports = (req, res) => {
  const secret = process.env.DASHBOARD_SECRET;
  const key    = req.query.key || '';

  if (secret && key !== secret) {
    return res.status(401).send(
      '<html><body style="background:#0d0f14;color:#ef4444;font-family:monospace;display:flex;align-items:center;justify-content:center;height:100vh">Unauthorized</body></html>'
    );
  }

  const dataUrl = JSON.stringify('/api/dashboard-data?key=' + encodeURIComponent(key));

  // Try to read the external JS file; fall back to minimal inline if missing
  let clientJs = '';
  try {
    clientJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'dashboard-client.js'), 'utf8');
  } catch (_) {
    clientJs = 'document.getElementById("main").innerHTML="<div style=\\"color:#22c55e;padding:20px\\">Dashboard JS not found — push public/dashboard-client.js to repo.</div>";';
  }

  let clientCss = '';
  try {
    clientCss = fs.readFileSync(path.join(__dirname, '..', 'public', 'dashboard-styles.css'), 'utf8');
  } catch (_) {
    clientCss = '';
  }

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).send(
    '<!DOCTYPE html><html lang="en"><head>' +
    '<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>SMC Dashboard</title>' +
    (clientCss ? '<style>' + clientCss + '</style>' : '') +
    '</head><body>' +
    '<div id="topbar"><div class="brand">SMC TERMINAL</div>' +
    '<div class="tr"><span class="rfinfo" id="rfinfo">Loading...</span>' +
    '<button class="rfbtn" onclick="loadData()">Refresh</button>' +
    '<span class="clock" id="clk"></span></div></div>' +
    '<div class="stabs" id="stabs"><div class="loading-tab">Loading...</div></div>' +
    '<div id="main"><div class="state"><div class="spinner"></div><div>Fetching analysis...</div></div></div>' +
    '<script>window.__DATA_URL__ = ' + dataUrl + ';</script>' +
    '<script>' + clientJs + '</script>' +
    '</body></html>'
  );
};
