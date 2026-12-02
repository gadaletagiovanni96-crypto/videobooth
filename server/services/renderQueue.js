'use strict';
/**
 * Coda di rendering FFmpeg: un job alla volta (FFmpeg usa già tutti i core),
 * così le riprese successive possono continuare mentre si monta la precedente.
 */
const path = require('path');
const fs = require('fs');
const takes = require('./takes');
const events = require('./events');
const presets = require('./presets');
const ff = require('./ffmpeg');
const { eventDirs, safeUnlink } = require('../utils/files');

const queue = [];
let busy = false;

function add(takeId) {
  if (!queue.includes(takeId)) queue.push(takeId);
  takes.update(takeId, { status: 'queued', progress: 0, stage: 'queued', error: null });
  setImmediate(next);
}

async function next() {
  if (busy || !queue.length) return;
  busy = true;
  const takeId = queue.shift();
  try {
    await processTake(takeId);
  } catch (err) {
    console.error(`[render] take ${takeId} fallito:`, err.message);
    takes.update(takeId, { status: 'failed', error: err.message, stage: null });
  } finally {
    busy = false;
    setImmediate(next);
  }
}

async function processTake(takeId) {
  const take = takes.get(takeId);
  if (!take) return;
  const event = events.eventById(take.eventId);
  if (!event) throw new Error('Evento non trovato');
  if (!take.rawPath || !fs.existsSync(take.rawPath)) throw new Error('File grezzo mancante');

  const dirs = eventDirs(event);
  const base = path.parse(take.rawPath).name.replace(/_raw$/, '');
  const mezzPath = path.join(dirs.tmp, `${base}_mezz.mp4`);
  const finalPath = path.join(dirs.final, `${base}.mp4`);
  const thumbPath = path.join(dirs.final, `${base}.jpg`);

  const overlay = events.assetById(take.config.overlayId);
  const audio = events.assetById(take.config.audioId);
  takes.update(takeId, { status: 'processing', progress: 0, stage: 'normalize' });

  let lastEmit = 0;
  const t0 = Date.now();
  const result = await ff.render({
    rawPath: take.rawPath,
    mezzPath,
    finalPath,
    thumbPath,
    preset: presets.byId(take.config.presetId),
    overlay: overlay?.file && fs.existsSync(overlay.file) ? overlay.file : null,
    audio: audio?.file && fs.existsSync(audio.file) ? audio.file : null,
    audioOffset: take.config.audioOffset,
    expectedDuration: take.config.recordDuration,
    onProgress: (p, stage) => {
      const now = Date.now();
      if (now - lastEmit > 250 || p === 1) {
        lastEmit = now;
        takes.update(takeId, { progress: Math.round(p * 100), stage }, { persist: false });
      }
    },
  });
  safeUnlink(mezzPath);
  takes.update(takeId, {
    status: 'ready', progress: 100, stage: null, finalPath, thumbPath,
    duration: Number(result.duration.toFixed(2)), renderMs: Date.now() - t0,
  });
  console.log(`[render] take ${takeId} pronto in ${((Date.now() - t0) / 1000).toFixed(1)}s → ${finalPath}`);
}

/** Al riavvio del server rimette in coda i job interrotti */
function resume(allTakes) {
  for (const t of allTakes) {
    if (['queued', 'processing'].includes(t.status) && t.rawPath) add(t.id);
  }
}

module.exports = { add, resume, stats: () => ({ pending: queue.length, busy }) };
