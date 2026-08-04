/**
 * api/dashboard.js — serves the HTML shell only.
 * The actual dashboard JavaScript is in public/dashboard-client.js
 * which Vercel serves as a static file (no escaping issues).
 */
module.exports = (req, res) => {
  const secret = process.env.DASHBOARD_SECRET;
  const key    = req.query.key || '';

  if (secret && key !== secret) {
    return res.status(401).send(
      '<!DOCTYPE html><html><body style="background:#0d0f14;color:#ef4444;' +
      'font-family:monospace;display:flex;align-items:center;justify-content:center;height:100vh">' +
      'Unauthorized &mdash; add ?key=YOUR_SECRET to the URL</body></html>'
    );
  }

  // Safely embed the data URL using JSON.stringify (handles all special chars)
  const dataUrl  = '/api/dashboard-data?key=' + encodeURIComponent(key);
  const safeUrl  = JSON.stringify(dataUrl);   // produces a properly quoted JSON string

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).send(
    '<!DOCTYPE html>' +
    '<html lang="en"><head>' +
    '<meta charset="UTF-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>SMC Dashboard</title>' +
    '<link rel="stylesheet" href="/dashboard-styles.css">' +
    '</head><body>' +
    '<div id="topbar">' +
    '  <div class="brand">SMC TERMINAL</div>' +
    '  <div class="tr">' +
    '    <span class="rfinfo" id="rfinfo">Loading...</span>' +
    '    <button class="rfbtn" onclick="loadData()">Refresh</button>' +
    '    <span class="clock" id="clk"></span>' +
    '  </div>' +
    '</div>' +
    '<div class="stabs" id="stabs"><div class="loading-tab">Loading...</div></div>' +
    '<div id="main"><div class="state"><div class="spinner"></div><div>Fetching analysis...</div></div></div>' +
    // Inject the data URL as a global before loading the script
    '<script>window.__DATA_URL__ = ' + safeUrl + ';</script>' +
    '<script src="/dashboard-client.js"></script>' +
    '</body></html>'
  );
};
