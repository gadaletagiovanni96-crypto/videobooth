'use strict';
/**
 * Distribuzione della root CA di mkcert ai dispositivi (servita anche in HTTP sulla porta 3000,
 * perché prima di installarla il dispositivo non si fida ancora dell'HTTPS).
 *
 *   /ca              pagina con istruzioni e pulsanti (iPhone/iPad e Android)
 *   /ca.mobileconfig profilo di configurazione iOS/iPadOS (metodo più affidabile su Safari)
 *   /ca.crt          certificato PEM (Android, Windows, macOS)
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const cfg = require('../config');

const CA_FILE = path.join(cfg.CERTS_DIR, 'rootCA.pem');

function readCa() {
  if (!fs.existsSync(CA_FILE)) return null;
  const pem = fs.readFileSync(CA_FILE, 'utf8');
  const b64 = pem.replace(/-----(BEGIN|END) CERTIFICATE-----/g, '').replace(/\s+/g, '');
  return { pem, b64, hash: crypto.createHash('sha256').update(b64).digest('hex') };
}

/** UUID deterministico (stesso certificato → stesso profilo, la reinstallazione lo sostituisce) */
const uuidFrom = (hex) => `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`.toUpperCase();

function mobileconfig(ca) {
  const wrapped = ca.b64.match(/.{1,64}/g).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <array>
    <dict>
      <key>PayloadCertificateFileName</key><string>videobooth-rootCA.cer</string>
      <key>PayloadContent</key>
      <data>
${wrapped}
      </data>
      <key>PayloadDescription</key><string>Certificato radice locale del Video Booth 360</string>
      <key>PayloadDisplayName</key><string>Video Booth 360 Root CA</string>
      <key>PayloadIdentifier</key><string>local.videobooth.rootca.cert</string>
      <key>PayloadType</key><string>com.apple.security.root</string>
      <key>PayloadUUID</key><string>${uuidFrom(ca.hash.slice(0, 32))}</string>
      <key>PayloadVersion</key><integer>1</integer>
    </dict>
  </array>
  <key>PayloadDescription</key><string>Permette a questo dispositivo di aprire in HTTPS le pagine del Video Booth sulla rete locale.</string>
  <key>PayloadDisplayName</key><string>Video Booth 360 – Certificato</string>
  <key>PayloadIdentifier</key><string>local.videobooth.rootca</string>
  <key>PayloadRemovalDisallowed</key><false/>
  <key>PayloadType</key><string>Configuration</string>
  <key>PayloadUUID</key><string>${uuidFrom(ca.hash.slice(32, 64))}</string>
  <key>PayloadVersion</key><integer>1</integer>
</dict>
</plist>
`;
}

const PAGE = (httpsPort) => `<!doctype html>
<html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Certificato Video Booth</title>
<style>
  body{font:16px/1.5 system-ui,-apple-system,sans-serif;background:#0b0b12;color:#ecebf5;margin:0;padding:24px;max-width:560px;margin:auto}
  h1{font-size:22px} h2{font-size:17px;margin-top:28px}
  a.btn{display:block;text-align:center;background:#ff3d7f;color:#fff;text-decoration:none;font-weight:700;padding:16px;border-radius:12px;margin:12px 0}
  a.btn.alt{background:#7c5cff}
  ol{padding-left:20px} li{margin:6px 0} .muted{color:#9a98b3;font-size:14px}
  .warn{background:#3b2a0d;border:1px solid #f5a524;border-radius:10px;padding:10px 12px;font-size:14px}
</style></head><body>
<h1>🔐 Certificato Video Booth</h1>
<p class="muted">Da fare una sola volta per ogni dispositivo. Serve per usare la fotocamera e tenere lo schermo acceso.</p>

<h2>📱 iPhone / iPad</h2>
<div class="warn" id="notSafari" hidden>⚠️ Apri questa pagina con <b>Safari</b>: Chrome e gli altri browser su iPhone non possono installare profili.</div>
<a class="btn" href="/ca.mobileconfig">Scarica profilo per iPhone/iPad</a>
<ol>
  <li>Tocca il pulsante sopra e poi <b>Consenti</b>. Compare "Profilo scaricato": tocca <b>Chiudi</b>.</li>
  <li>Apri <b>Impostazioni</b>: in alto c'è <b>Profilo scaricato</b>. Se non c'è: Generali → <b>VPN e gestione dispositivi</b>. Toccalo, poi <b>Installa</b> (3 volte) e inserisci il codice del telefono.</li>
  <li><b>Impostazioni → Generali → Info → Impostazioni attendibilità certificati</b>: attiva <b>Video Booth 360 Root CA</b> (o "mkcert"). <i>Senza questo passo non funziona.</i></li>
  <li>Apri <a href="#" class="go">la pagina del booth in HTTPS</a>.</li>
</ol>

<h2>🤖 Android</h2>
<a class="btn alt" href="/ca.crt">Scarica certificato per Android</a>
<ol>
  <li>Impostazioni → Sicurezza → Altre impostazioni → <b>Installa da memoria</b> → <b>Certificato CA</b> (cerca "certificato CA" nelle impostazioni).</li>
  <li>Scegli il file scaricato e conferma.</li>
</ol>
<script>
  var https = 'https://' + location.hostname + ':${httpsPort}/';
  document.querySelectorAll('.go').forEach(function(a){ a.href = https; a.textContent = https; });
  var ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua) && /CriOS|FxiOS|EdgiOS|OPiOS/.test(ua)) document.getElementById('notSafari').hidden = false;
</script>
</body></html>`;

function caRouter() {
  const r = express.Router();
  const missing = (res) => res.status(404).type('text/plain; charset=utf-8')
    .send('Certificato non trovato: sul PC esegui lo script setup-https e riavvia il server.');

  r.get('/ca', (_req, res) => res.type('html').send(PAGE(cfg.HTTPS_PORT)));
  r.get('/ca.mobileconfig', (_req, res) => {
    const ca = readCa();
    if (!ca) return missing(res);
    res.set('Cache-Control', 'no-store');
    res.type('application/x-apple-aspen-config').send(mobileconfig(ca));
  });
  r.get(['/ca.crt', '/ca.pem'], (_req, res) => {
    const ca = readCa();
    if (!ca) return missing(res);
    res.set('Cache-Control', 'no-store');
    res.type('application/x-x509-ca-cert').attachment('videobooth-rootCA.crt').send(ca.pem);
  });
  return r;
}

module.exports = { caRouter, readCa, mobileconfig };
