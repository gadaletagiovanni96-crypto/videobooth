'use strict';
/**
 * "Take" = una singola ripresa dell'ospite, dal comando di avvio fino all'upload su Drive.
 *
 * status:  starting → countdown → recording → uploading (trasferimento dal telefono)
 *          → queued → processing → ready (in attesa di revisione)
 *          → approved | discarded            (oppure failed / cancelled)
 * drive.status: none → queued → uploading → uploaded | error
 */
const db = require('../db');
const bus = require('../bus');
const { id, mediaUrl } = require('../utils/files');

const ACTIVE = ['starting', 'countdown', 'recording', 'uploading'];

const all = () => db.data.takes;
const get = (takeId) => all().find((t) => t.id === takeId);

function toPublic(t) {
  if (!t) return null;
  const { rawPath, mezzPath, finalPath, thumbPath, ...rest } = t;
  return {
    ...rest,
    rawUrl: mediaUrl(rawPath),
    finalUrl: t.finalPath && ['ready', 'approved', 'discarded'].includes(t.status) ? mediaUrl(finalPath) : null,
    thumbUrl: t.thumbPath && t.status !== 'processing' ? mediaUrl(thumbPath) : null,
  };
}

function create(event) {
  const take = {
    id: id(8),
    eventId: event.id,
    status: 'starting',
    progress: 0,
    stage: null,
    error: null,
    // snapshot della configurazione al momento dello scatto
    config: {
      recordDuration: event.recordDuration,
      countdown: event.countdown,
      presetId: event.presetId,
      overlayId: event.overlayId || null,
      audioId: event.audioId || null,
      audioOffset: event.audioOffset || 0,
    },
    drive: { status: 'none', attempts: 0, error: null, fileId: null, link: null, progress: 0 },
    createdAt: new Date().toISOString(),
  };
  all().push(take);
  db.save();
  bus.emit('take:update', toPublic(take));
  return take;
}

function update(takeId, patch, { persist = true } = {}) {
  const t = get(takeId);
  if (!t) return null;
  if (patch.drive) patch = { ...patch, drive: { ...t.drive, ...patch.drive } };
  Object.assign(t, patch, { updatedAt: new Date().toISOString() });
  if (persist) db.save();
  bus.emit('take:update', toPublic(t));
  return t;
}

function list({ eventId, limit = 100 } = {}) {
  return all()
    .filter((t) => !eventId || t.eventId === eventId)
    .slice(-limit)
    .reverse()
    .map(toPublic);
}

const activeTake = () => all().find((t) => ACTIVE.includes(t.status));

module.exports = { get, create, update, list, toPublic, activeTake, ACTIVE };
