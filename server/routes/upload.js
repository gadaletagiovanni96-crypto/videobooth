'use strict';
/** Middleware multer condivisi per gli upload (video grezzi e asset). */
const path = require('path');
const multer = require('multer');
const cfg = require('../config');
const { ensureDir, id } = require('../utils/files');

const ASSET_RULES = {
  logo: { dir: 'logos', exts: ['.png', '.jpg', '.jpeg', '.svg', '.webp'], mimes: /^image\// },
  overlay: { dir: 'overlays', exts: ['.png'], mimes: /^image\/png$/ },
  audio: { dir: 'audio', exts: ['.mp3', '.m4a', '.aac', '.wav'], mimes: /^audio\// },
};

function assetUpload(type) {
  const rule = ASSET_RULES[type];
  return multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => cb(null, ensureDir(path.join(cfg.ASSETS_DIR, rule.dir))),
      filename: (_req, file, cb) => cb(null, `${id(8)}${path.extname(file.originalname).toLowerCase()}`),
    }),
    limits: { fileSize: cfg.limits.assetBytes },
    fileFilter: (_req, file, cb) => {
      const ok = rule.exts.includes(path.extname(file.originalname).toLowerCase()) && rule.mimes.test(file.mimetype);
      cb(ok ? null : Object.assign(new Error(`Formato non valido per ${type}: ammessi ${rule.exts.join(', ')}`), { status: 400 }), ok);
    },
  });
}

module.exports = { assetUpload, ASSET_RULES };
