'use strict';
/**
 * API REST. Le mutazioni passano da qui; i cambi di stato vengono poi
 * propagati ai client tramite Socket.IO (bus → realtime).
 */
const fs = require('fs');
const path = require('path');
const express = require('express');
const multer = require('multer');
const QRCode = require('qrcode');

const cfg = require('../config');
const db = require('../db');
const events = require('../services/events');
const takes = require('../services/takes');
const presets = require('../services/presets');
const renderQueue = require('../services/renderQueue');
const uploads = require('../services/uploadQueue');
const drive = require('../services/drive');
const booth = require('../services/booth');
const network = require('../services/network');
const ff = require('../services/ffmpeg');
const { assetUpload } = require('./upload');
const { eventDirs, stamp, safeUnlink } = require('../utils/files');
const { extractFolderId } = require('../utils/driveFolder');

const router = express.Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const notFound = (res, what = 'Risorsa') => res.status(404).json({ error: `${what} non trovato/a` });

/* ------------------------------------------------------------ sistema */

let ffmpegVersion = null;
router.get('/system', wrap(async (req, res) => {
  ffmpegVersion = ffmpegVersion || (await ff.checkFfmpeg());
  const https = req.app.locals.https;
  const port = https ? cfg.HTTPS_PORT : cfg.HTTP_PORT;
  const proto = https ? 'https' : 'http';
  const lan = network.lanAddresses();
  res.json({
    https,
    ffmpeg: ffmpegVersion,
    drive: drive.status(),
    internet: network.isOnline(),
    render: renderQueue.stats(),
    uploads: uploads.summary(),
    urls: lan.map((a) => ({ ...a, base: `${proto}://${a.address}:${port}` })),
    caUrl: https && lan[0] && fs.existsSync(path.join(cfg.CERTS_DIR, 'rootCA.pem')) ? `http://${lan[0].address}:${cfg.HTTP_PORT}/ca.crt` : null,
  });
}));

router.get('/qr', wrap(async (req, res) => {
  const text = String(req.query.text || '').slice(0, 1000);
  if (!text) return res.status(400).end();
  res.type('image/svg+xml').send(await QRCode.toString(text, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }));
}));

router.get('/state', (_req, res) => res.json(require('../realtime').snapshot()));
router.get('/presets', (_req, res) => res.json(presets.PRESETS));

/* -------------------------------------------------------------- eventi */

const logoUpload = assetUpload('logo').single('logo');

router.get('/events', (_req, res) => res.json(db.data.events.map(events.eventPublic)));

router.post('/events', logoUpload, (req, res) => {
  const e = events.createEvent(req.body || {}, req.file?.path);
  res.status(201).json(events.eventPublic(e));
});

router.put('/events/:id', logoUpload, (req, res) => {
  const e = events.updateEvent(req.params.id, req.body || {}, req.file?.path);
  return e ? res.json(events.eventPublic(e)) : notFound(res, 'Evento');
});

router.delete('/events/:id', (req, res) => (events.deleteEvent(req.params.id) ? res.json({ ok: true }) : notFound(res, 'Evento')));

router.post('/events/:id/activate', (req, res) => (events.setActive(req.params.id) ? res.json({ ok: true }) : notFound(res, 'Evento')));

/** Verifica link/ID cartella Drive (anche prima di salvare l'evento) */
router.post('/drive/check', express.json(), wrap(async (req, res) => {
  const folderId = extractFolderId(req.body?.url);
  if (!folderId) return res.status(400).json({ error: 'Link Google Drive non valido' });
  try {
    res.json({ folderId, ...(await drive.checkFolder(folderId)) });
  } catch (err) {
    res.status(400).json({ folderId, error: err.errors?.[0]?.message || err.message });
  }
}));

/* --------------------------------------------------------------- asset */

router.get('/assets', (req, res) => res.json(events.listAssets(req.query.type)));

router.post('/assets/:type', (req, res, next) => {
  const { type } = req.params;
  if (!['overlay', 'audio'].includes(type)) return res.status(400).json({ error: 'Tipo asset non valido' });
  assetUpload(type).single('file')(req, res, async (err) => {
    if (err) return next(err);
    if (!req.file) return res.status(400).json({ error: 'Nessun file ricevuto' });
    const name = req.body?.name || path.parse(req.file.originalname).name;
    const extra = {};
    try {
      if (type === 'audio') {
        // durata del brano: serve al trimmer da 15s
        const info = await ff.probe(req.file.path);
        extra.duration = Number(info.duration?.toFixed(2)) || null;
        extra.clipStart = 0;
        extra.clipLength = 15;
      } else {
        const info = await ff.probe(req.file.path);
        extra.width = info.width; extra.height = info.height;
        if (info.width && info.height && Math.abs(info.width / info.height - 9 / 16) > 0.02) {
          extra.warning = `Proporzioni ${info.width}x${info.height}: non è 9:16, verrà deformata a 1080x1920`;
        }
      }
    } catch {
      safeUnlink(req.file.path);
      return res.status(400).json({ error: 'File non leggibile da FFmpeg' });
    }
    res.status(201).json(events.assetPublic(events.addAsset(type, name, req.file.path, extra)));
  });
});

/** Trimmer audio: salva il punto di inizio del pezzo (es. 15s) scelto per il brano */
router.put('/assets/:id/clip', express.json(), (req, res) => {
  const a = events.setAudioClip(req.params.id, req.body?.clipStart, req.body?.clipLength);
  return a ? res.json(events.assetPublic(a)) : notFound(res, 'Brano');
});

router.delete('/assets/:id', (req, res) => (events.deleteAsset(req.params.id) ? res.json({ ok: true }) : notFound(res, 'Asset')));

/* --------------------------------------------------------------- takes */

router.get('/takes', (req, res) => {
  res.json(takes.list({ eventId: req.query.eventId || db.data.settings.activeEventId, limit: Number(req.query.limit) || 100 }));
});

router.post('/booth/start', wrap(async (_req, res) => {
  try { res.json({ ok: true, takeId: (await booth.start()).id }); } catch (e) { res.status(409).json({ error: e.message }); }
}));
router.post('/booth/cancel', (_req, res) => res.json({ ok: booth.cancel() }));

/** Ricezione del video grezzo dallo smartphone (multipart, campo "video") */
const EXT_BY_MIME = { 'video/mp4': '.mp4', 'video/quicktime': '.mov', 'video/webm': '.webm', 'video/x-matroska': '.mkv' };
const rawUpload = multer({
  storage: multer.diskStorage({
    destination: (req, _file, cb) => cb(null, req.rawDir),
    filename: (req, file, cb) => {
      const ext = EXT_BY_MIME[file.mimetype.split(';')[0]] || path.extname(file.originalname) || '.webm';
      cb(null, `${req.rawBase}_raw${ext}`);
    },
  }),
  limits: { fileSize: cfg.limits.rawVideoBytes },
}).single('video');

router.post('/takes/:id/raw', (req, res, next) => {
  const take = takes.get(req.params.id);
  if (!take) return notFound(res, 'Ripresa');
  if (take.rawPath && fs.existsSync(take.rawPath)) return res.status(409).json({ error: 'Video già ricevuto', alreadyReceived: true });
  if (!['starting', 'countdown', 'recording', 'uploading', 'failed'].includes(take.status)) {
    return res.status(409).json({ error: `Ripresa in stato ${take.status}` });
  }
  const event = events.eventById(take.eventId);
  if (!event) return notFound(res, 'Evento');
  req.rawDir = eventDirs(event).raw;
  req.rawBase = `${event.slug}_${stamp(new Date(take.createdAt))}_${take.id}`;
  rawUpload(req, res, (err) => {
    if (err) return next(err);
    if (!req.file || req.file.size < 1000) return res.status(400).json({ error: 'File video vuoto' });
    booth.rawReceived(take.id);
    takes.update(take.id, {
      rawPath: req.file.path,
      rawSize: req.file.size,
      rawMime: req.file.mimetype,
      cameraSettings: safeJson(req.body?.settings),
      transfer: { progress: 100, loaded: req.file.size, total: req.file.size },
      error: null,
    });
    renderQueue.add(take.id);
    res.json({ ok: true });
  });
});

const safeJson = (s) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };

router.post('/takes/:id/approve', (req, res) => {
  const t = takes.get(req.params.id);
  if (!t) return notFound(res, 'Ripresa');
  if (t.status !== 'ready') return res.status(409).json({ error: 'La ripresa non è pronta per l\'approvazione' });
  takes.update(t.id, { status: 'approved', approvedAt: new Date().toISOString() });
  uploads.enqueue(t.id);
  res.json({ ok: true });
});

router.post('/takes/:id/discard', (req, res) => {
  const t = takes.get(req.params.id);
  if (!t) return notFound(res, 'Ripresa');
  if (!['ready', 'failed'].includes(t.status)) return res.status(409).json({ error: 'Ripresa non scartabile' });
  // i file restano su disco come backup; la ripresa non verrà caricata
  takes.update(t.id, { status: 'discarded', discardedAt: new Date().toISOString() });
  res.json({ ok: true });
});

router.post('/takes/:id/retry-upload', (req, res) => (uploads.retry(req.params.id) ? res.json({ ok: true }) : res.status(409).json({ error: 'Nulla da riprovare' })));

/** Rimonta una ripresa (es. dopo errore o per cambiare preset/cornice/audio) */
router.post('/takes/:id/rerender', express.json(), (req, res) => {
  const t = takes.get(req.params.id);
  if (!t) return notFound(res, 'Ripresa');
  if (!t.rawPath || !fs.existsSync(t.rawPath)) return res.status(409).json({ error: 'File grezzo non disponibile' });
  if (['queued', 'processing'].includes(t.status)) return res.status(409).json({ error: 'Rendering già in corso' });
  if (t.drive?.status === 'uploaded' || t.drive?.status === 'uploading') return res.status(409).json({ error: 'Già caricata su Drive' });
  const e = events.eventById(t.eventId);
  if (req.body?.useCurrentSettings && e) {
    t.config = { ...t.config, presetId: e.presetId, overlayId: e.overlayId, audioId: e.audioId, audioOffset: e.audioOffset };
  }
  takes.update(t.id, { drive: { status: 'none', attempts: 0, error: null } });
  renderQueue.add(t.id);
  res.json({ ok: true });
});

/* -------------------------------------------------------------- errori */

router.use((err, _req, res, _next) => {
  const status = err.status || (err instanceof multer.MulterError ? 400 : 500);
  if (status >= 500) console.error('[api]', err);
  res.status(status).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'File troppo grande' : err.message });
});

module.exports = router;
