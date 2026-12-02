'use strict';
/**
 * Coda di upload asincrona verso Google Drive, persistente nel DB (sopravvive ai riavvii).
 * - un upload alla volta
 * - retry automatico con backoff esponenziale per errori di rete / 5xx / 429
 * - dopo N tentativi → stato "error" e pulsante "Riprova" in dashboard
 * - al ritorno della connessione internet gli errori di rete ripartono da soli
 */
const path = require('path');
const fs = require('fs');
const db = require('../db');
const bus = require('../bus');
const takes = require('./takes');
const events = require('./events');
const drive = require('./drive');
const { upload: U } = require('../config');

let busy = false;
let timer = null;

function enqueue(takeId) {
  takes.update(takeId, { drive: { status: 'queued', attempts: 0, error: null, progress: 0, nextAttemptAt: null, queuedAt: new Date().toISOString() } });
  kick();
}

function retry(takeId) {
  const t = takes.get(takeId);
  if (!t || !['error', 'queued'].includes(t.drive.status)) return false;
  drive.reset(); // rilegge le credenziali (es. dopo `npm run drive:auth`)
  enqueue(takeId);
  return true;
}

function kick(delay = 0) {
  clearTimeout(timer);
  timer = setTimeout(work, delay);
}

function pickNext() {
  const now = Date.now();
  const pending = db.data.takes.filter((t) => t.drive?.status === 'queued');
  const due = pending
    .filter((t) => !t.drive.nextAttemptAt || Date.parse(t.drive.nextAttemptAt) <= now)
    .sort((a, b) => String(a.drive.queuedAt).localeCompare(String(b.drive.queuedAt)));
  const waitMs = pending.length && !due.length
    ? Math.max(500, Math.min(...pending.map((t) => Date.parse(t.drive.nextAttemptAt) - now)))
    : null;
  return { take: due[0], waitMs };
}

async function work() {
  if (busy) return;
  const { take, waitMs } = pickNext();
  if (!take) { if (waitMs) kick(waitMs); return; }
  busy = true;
  const attempts = (take.drive.attempts || 0) + 1;
  try {
    const event = events.eventById(take.eventId);
    if (!event?.driveFolderId) { const e = new Error('Cartella Google Drive non impostata per l\'evento'); e.permanent = true; throw e; }
    if (!take.finalPath || !fs.existsSync(take.finalPath)) { const e = new Error('File montato non trovato'); e.permanent = true; throw e; }

    takes.update(take.id, { drive: { status: 'uploading', attempts, progress: 0, error: null } });
    let last = 0;
    const res = await drive.uploadFile({
      filePath: take.finalPath,
      name: path.basename(take.finalPath),
      folderId: event.driveFolderId,
      onProgress: (p) => {
        if (Date.now() - last > 400) { last = Date.now(); takes.update(take.id, { drive: { progress: Math.round(p * 100) } }, { persist: false }); }
      },
    });
    takes.update(take.id, { drive: { status: 'uploaded', progress: 100, fileId: res.id, link: res.webViewLink, error: null, uploadedAt: new Date().toISOString(), nextAttemptAt: null } });
    console.log(`[drive] caricato ${res.name} (${res.id})`);
  } catch (err) {
    const retryable = drive.isRetryable(err);
    const msg = err.errors?.[0]?.message || err.message;
    if (retryable && attempts < U.maxAutoAttempts) {
      const delay = U.baseBackoffMs * 2 ** (attempts - 1);
      takes.update(take.id, { drive: { status: 'queued', attempts, error: `${msg} – nuovo tentativo tra ${Math.round(delay / 1000)}s`, nextAttemptAt: new Date(Date.now() + delay).toISOString() } });
    } else {
      takes.update(take.id, { drive: { status: 'error', attempts, error: msg, retryable, nextAttemptAt: null } });
    }
    console.warn(`[drive] upload ${take.id} fallito (tentativo ${attempts}): ${msg}`);
  } finally {
    busy = false;
    kick(50);
  }
}

function init() {
  // upload interrotti da un riavvio → di nuovo in coda
  for (const t of db.data.takes) {
    if (t.drive?.status === 'uploading') t.drive.status = 'queued';
  }
  db.save();
  bus.on('internet:restored', () => {
    for (const t of db.data.takes) {
      if (t.drive?.status === 'error' && t.drive.retryable) enqueue(t.id);
      else if (t.drive?.status === 'queued') t.drive.nextAttemptAt = null;
    }
    kick();
  });
  kick(1000);
}

const summary = () => {
  const c = { queued: 0, uploading: 0, uploaded: 0, error: 0 };
  for (const t of db.data.takes) if (c[t.drive?.status] !== undefined) c[t.drive.status]++;
  return c;
};

module.exports = { init, enqueue, retry, summary };
