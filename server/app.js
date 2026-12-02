'use strict';
const path = require('path');
const fs = require('fs');
const express = require('express');
const cfg = require('./config');
const api = require('./routes/api');

function createApp({ https }) {
  const app = express();
  app.locals.https = https;
  app.disable('x-powered-by');

  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false }));

  // Le 3 interfacce
  for (const page of ['display', 'camera', 'dashboard']) {
    app.get(`/${page}`, (_req, res) => res.sendFile(path.join(cfg.PUBLIC_DIR, page, 'index.html')));
  }
  app.use(express.static(cfg.PUBLIC_DIR, { extensions: ['html'] }));

  // Media (solo video/asset: il db.json NON è esposto). Range request supportate → player con seek.
  app.use('/media/events', express.static(cfg.EVENTS_DIR, { fallthrough: false, maxAge: 0 }));
  app.use('/media/assets', express.static(cfg.ASSETS_DIR, { fallthrough: false, maxAge: '1h' }));

  // Root CA di mkcert, da installare su iPad/smartphone (vedi docs/SETUP-HTTPS.md)
  app.get('/ca.crt', caHandler);

  app.use('/api', api);
  return app;
}

function caHandler(_req, res) {
  const ca = path.join(cfg.CERTS_DIR, 'rootCA.pem');
  if (!fs.existsSync(ca)) return res.status(404).send('rootCA.pem non trovato: esegui npm run https:setup');
  res.type('application/x-x509-ca-cert').attachment('videobooth-rootCA.crt').send(fs.readFileSync(ca));
}

module.exports = { createApp, caHandler };
