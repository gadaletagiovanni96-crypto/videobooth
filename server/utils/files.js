'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EVENTS_DIR, DATA_DIR } = require('../config');

const id = (len = 10) => crypto.randomBytes(16).toString('base64url').replace(/[-_]/g, '').slice(0, len);

const slugify = (s) =>
  String(s || 'evento')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'evento';

const stamp = (d = new Date()) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Cartelle di lavoro di un evento: raw (grezzi), final (montati), tmp (intermedi) */
function eventDirs(event) {
  const base = path.join(EVENTS_DIR, `${event.slug}-${event.id}`);
  return {
    base,
    raw: ensureDir(path.join(base, 'raw')),
    final: ensureDir(path.join(base, 'final')),
    tmp: ensureDir(path.join(base, 'tmp')),
  };
}

/** Converte un path assoluto in DATA_DIR in un URL servito da /media */
const mediaUrl = (abs) => (abs ? '/media/' + path.relative(DATA_DIR, abs).split(path.sep).map(encodeURIComponent).join('/') : null);

const safeUnlink = (p) => { try { if (p) fs.unlinkSync(p); } catch { /* ignore */ } };

module.exports = { id, slugify, stamp, ensureDir, eventDirs, mediaUrl, safeUnlink };
