'use strict';
const path = require('path');
const express = require('express');
const cfg = require('./config');
const api = require('./routes/api');
const { caRouter } = require('./routes/ca');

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

  // Root CA di mkcert da installare su iPad/smartphone: /ca, /ca.mobileconfig, /ca.crt
  app.use(caRouter());

  app.use('/api', api);
  return app;
}

module.exports = { createApp };
