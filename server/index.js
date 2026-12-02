'use strict';
/**
 * Avvio del server Video Booth 360.
 * - Se in ./certs ci sono cert.pem + key.pem → HTTPS su HTTPS_PORT (necessario per
 *   getUserMedia e Wake Lock su mobile in LAN) + HTTP su HTTP_PORT che reindirizza
 *   a HTTPS e serve /ca.crt per installare la root CA sui dispositivi.
 * - Altrimenti solo HTTP (la fotocamera funzionerà solo su localhost).
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');

const cfg = require('./config');
const db = require('./db');
const { ensureDir } = require('./utils/files');

db.load();
for (const d of [cfg.EVENTS_DIR, cfg.ASSETS_DIR]) ensureDir(d);

const { createApp, caHandler } = require('./app');
const realtime = require('./realtime');
const network = require('./services/network');
const renderQueue = require('./services/renderQueue');
const uploads = require('./services/uploadQueue');
const ff = require('./services/ffmpeg');
const drive = require('./services/drive');

const certFile = path.join(cfg.CERTS_DIR, 'cert.pem');
const keyFile = path.join(cfg.CERTS_DIR, 'key.pem');
const useHttps = fs.existsSync(certFile) && fs.existsSync(keyFile);

const app = createApp({ https: useHttps });
let mainServer;

if (useHttps) {
  mainServer = https.createServer({ cert: fs.readFileSync(certFile), key: fs.readFileSync(keyFile) }, app);
  mainServer.listen(cfg.HTTPS_PORT, '0.0.0.0');
  // HTTP: redirect verso HTTPS + download della root CA
  http.createServer((req, res) => {
    if (req.url === '/ca.crt') return caHandler(req, Object.assign(res, expressShim(res)));
    const host = (req.headers.host || 'localhost').replace(/:\d+$/, '');
    res.writeHead(302, { Location: `https://${host}:${cfg.HTTPS_PORT}${req.url}` });
    res.end();
  }).listen(cfg.HTTP_PORT, '0.0.0.0');
} else {
  mainServer = http.createServer(app);
  mainServer.listen(cfg.HTTP_PORT, '0.0.0.0');
}

/** Mini-shim per riusare caHandler sul server HTTP "nudo" */
function expressShim(res) {
  return {
    status(c) { res.statusCode = c; return this; },
    type(t) { res.setHeader('Content-Type', t); return this; },
    attachment(n) { res.setHeader('Content-Disposition', `attachment; filename="${n}"`); return this; },
    send(b) { res.end(b); return this; },
  };
}

realtime.init(mainServer);
network.startInternetProbe();
uploads.init();
renderQueue.resume(db.data.takes);

mainServer.on('listening', async () => {
  const proto = useHttps ? 'https' : 'http';
  const port = useHttps ? cfg.HTTPS_PORT : cfg.HTTP_PORT;
  const ffv = await ff.checkFfmpeg();
  const ds = drive.status();
  const lines = [
    '',
    '  ┌─ VIDEO BOOTH 360 ───────────────────────────────────────',
    `  │ FFmpeg:  ${ffv || '❌ NON TROVATO – installa FFmpeg o imposta FFMPEG_PATH'}`,
    `  │ Drive:   ${ds.configured ? `✅ ${ds.mode}` : `⚠️  ${ds.hint}`}`,
    `  │ HTTPS:   ${useHttps ? '✅ attivo' : '⚠️  disattivo – la fotocamera mobile NON funzionerà (npm run https:setup)'}`,
    `  │ Dati:    ${cfg.DATA_DIR}`,
    '  │',
    `  │ Dashboard  ${proto}://localhost:${port}/dashboard`,
  ];
  for (const a of network.lanAddresses()) {
    lines.push(`  │ [${a.name}] ${proto}://${a.address}:${port}/  →  /display  /camera  /dashboard`);
  }
  if (useHttps) lines.push(`  │ Root CA per i dispositivi: http://<IP>:${cfg.HTTP_PORT}/ca.crt`);
  lines.push('  └──────────────────────────────────────────────────────────', '');
  console.log(lines.join('\n'));
});

function shutdown() {
  console.log('\nArresto: salvataggio database…');
  db.flush();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
