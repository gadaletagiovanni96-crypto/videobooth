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

const express = require('express');
const { createApp } = require('./app');
const { caRouter } = require('./routes/ca');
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
  // HTTP: pagina/download del certificato (/ca…) + redirect di tutto il resto verso HTTPS
  const plain = express();
  plain.use(caRouter());
  plain.use((req, res) => {
    const host = (req.headers.host || 'localhost').replace(/:\d+$/, '');
    res.redirect(302, `https://${host}:${cfg.HTTPS_PORT}${req.originalUrl}`);
  });
  http.createServer(plain).listen(cfg.HTTP_PORT, '0.0.0.0');
} else {
  mainServer = http.createServer(app);
  mainServer.listen(cfg.HTTP_PORT, '0.0.0.0');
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
  const lan = network.lanAddresses();
  for (const a of lan) {
    lines.push(`  │ ${a.virtual ? '(virtuale) ' : '★ '}[${a.name}] ${proto}://${a.address}:${port}/  →  /display  /camera  /dashboard`);
  }
  if (useHttps && lan[0]) lines.push(`  │ Certificato per i dispositivi: http://${lan[0].address}:${cfg.HTTP_PORT}/ca`);
  checkCertCoversIps(lan);
  lines.push('  └──────────────────────────────────────────────────────────', '');
  console.log(lines.join('\n'));
});

/** Avvisa se l'IP attuale del PC non è nel certificato (es. cambio rete/hotspot) */
function checkCertCoversIps(lan) {
  if (!useHttps) return;
  try {
    const { X509Certificate } = require('crypto');
    const san = new X509Certificate(fs.readFileSync(certFile)).subjectAltName || '';
    const missing = lan.filter((a) => !a.virtual && !san.includes(`IP Address:${a.address}`));
    for (const a of missing) {
      console.log(`  ⚠️  L'IP ${a.address} (${a.name}) NON è nel certificato: riesegui lo script setup-https e riavvia.`);
    }
  } catch { /* certificato non leggibile */ }
}

function shutdown() {
  console.log('\nArresto: salvataggio database…');
  db.flush();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
