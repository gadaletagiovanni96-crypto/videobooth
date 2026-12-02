'use strict';
/** Gestione eventi (configurazioni) e asset (loghi, cornici PNG, audio MP3). */
const path = require('path');
const db = require('../db');
const bus = require('../bus');
const { id, slugify, mediaUrl, safeUnlink } = require('../utils/files');
const { extractFolderId, folderUrl } = require('../utils/driveFolder');
const { byId: presetById } = require('./presets');

const clamp = (v, min, max, def) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
};

const assetById = (assetId) => db.data.assets.find((a) => a.id === assetId) || null;
const eventById = (eventId) => db.data.events.find((e) => e.id === eventId) || null;
const activeEvent = () => eventById(db.data.settings.activeEventId);

function assetPublic(a) {
  if (!a) return null;
  const { file, ...rest } = a;
  return { ...rest, url: mediaUrl(file) };
}

function eventPublic(e) {
  if (!e) return null;
  const { logoFile, ...rest } = e;
  return { ...rest, logoUrl: mediaUrl(logoFile), driveFolderLink: folderUrl(e.driveFolderId), qrUrl: qrTarget(e) };
}

const qrTarget = (e) => (e && (e.qrUrlOverride || folderUrl(e.driveFolderId))) || null;

/** Normalizza/valida i campi provenienti dal form della dashboard */
function sanitize(input, prev = {}) {
  const out = { ...prev };
  if (input.name !== undefined) out.name = String(input.name).trim().slice(0, 80) || 'Evento senza nome';
  if (input.driveFolderUrl !== undefined) {
    out.driveFolderUrl = String(input.driveFolderUrl).trim();
    out.driveFolderId = extractFolderId(out.driveFolderUrl);
  }
  if (input.qrUrlOverride !== undefined) out.qrUrlOverride = String(input.qrUrlOverride).trim() || null;
  if (input.recordDuration !== undefined) out.recordDuration = clamp(input.recordDuration, 3, 30, 10);
  if (input.countdown !== undefined) out.countdown = clamp(input.countdown, 0, 10, 3);
  if (input.audioOffset !== undefined) out.audioOffset = clamp(input.audioOffset, 0, 600, 0);
  if (input.presetId !== undefined) out.presetId = presetById(input.presetId).id;
  for (const k of ['overlayId', 'audioId']) {
    if (input[k] !== undefined) out[k] = input[k] && assetById(input[k]) ? input[k] : null;
  }
  // Cambio brano senza offset esplicito → usa il pezzo da 15s scelto per quel brano
  if (input.audioId !== undefined && input.audioOffset === undefined && out.audioId !== prev.audioId) {
    out.audioOffset = assetById(out.audioId)?.clipStart || 0;
  }
  const d = { ...(prev.display || {}) };
  if (input.subtitle !== undefined) d.subtitle = String(input.subtitle).slice(0, 120);
  if (input.bgColor !== undefined && /^#[0-9a-f]{6}$/i.test(input.bgColor)) d.bgColor = input.bgColor;
  if (input.accentColor !== undefined && /^#[0-9a-f]{6}$/i.test(input.accentColor)) d.accentColor = input.accentColor;
  out.display = d;
  return out;
}

function createEvent(input, logoFile) {
  const e = sanitize({
    recordDuration: 10, countdown: 3, presetId: 'classic', audioOffset: 0,
    subtitle: 'Inquadra il QR e scarica il tuo video 360°', bgColor: '#0b0b12', accentColor: '#ff3d7f',
    ...input,
  });
  e.id = id(8);
  e.slug = slugify(e.name);
  e.logoFile = logoFile || null;
  e.createdAt = new Date().toISOString();
  db.data.events.push(e);
  if (!db.data.settings.activeEventId) db.data.settings.activeEventId = e.id;
  db.save();
  bus.emit('config:changed');
  return e;
}

function updateEvent(eventId, input, logoFile) {
  const e = eventById(eventId);
  if (!e) return null;
  Object.assign(e, sanitize(input, e), { updatedAt: new Date().toISOString() });
  if (logoFile) { safeUnlink(e.logoFile); e.logoFile = logoFile; }
  if (input.removeLogo === 'true' || input.removeLogo === true) { safeUnlink(e.logoFile); e.logoFile = null; }
  db.save();
  bus.emit('config:changed');
  return e;
}

function deleteEvent(eventId) {
  const i = db.data.events.findIndex((e) => e.id === eventId);
  if (i < 0) return false;
  db.data.events.splice(i, 1); // i file video restano su disco (backup)
  if (db.data.settings.activeEventId === eventId) db.data.settings.activeEventId = db.data.events[0]?.id || null;
  db.save();
  bus.emit('config:changed');
  return true;
}

function setActive(eventId) {
  if (!eventById(eventId)) return false;
  db.data.settings.activeEventId = eventId;
  db.save();
  bus.emit('config:changed');
  return true;
}

function addAsset(type, name, file, extra = {}) {
  const a = { id: id(8), type, name: String(name || path.basename(file)).slice(0, 80), file, ...extra, createdAt: new Date().toISOString() };
  db.data.assets.push(a);
  db.save();
  bus.emit('config:changed');
  return a;
}

/**
 * Salva il pezzo scelto nel trimmer (stile Instagram Stories) per un brano.
 * Se il brano è quello dell'evento attivo, aggiorna anche l'offset dell'evento.
 */
function setAudioClip(assetId, clipStart, clipLength) {
  const a = assetById(assetId);
  if (!a || a.type !== 'audio') return null;
  const max = Math.max(0, (a.duration || 600) - 1);
  a.clipStart = clamp(clipStart, 0, max, 0);
  a.clipLength = clamp(clipLength, 5, 60, 15);
  for (const e of db.data.events) if (e.audioId === a.id) e.audioOffset = a.clipStart;
  db.save();
  bus.emit('config:changed');
  return a;
}

function deleteAsset(assetId) {
  const i = db.data.assets.findIndex((a) => a.id === assetId);
  if (i < 0) return false;
  const [a] = db.data.assets.splice(i, 1);
  for (const e of db.data.events) {
    if (e.overlayId === a.id) e.overlayId = null;
    if (e.audioId === a.id) e.audioId = null;
  }
  safeUnlink(a.file);
  db.save();
  bus.emit('config:changed');
  return true;
}

const listAssets = (type) => db.data.assets.filter((a) => !type || a.type === type).map(assetPublic);

module.exports = {
  eventById, activeEvent, eventPublic, qrTarget, createEvent, updateEvent, deleteEvent, setActive,
  assetById, addAsset, setAudioClip, deleteAsset, listAssets, assetPublic,
};
