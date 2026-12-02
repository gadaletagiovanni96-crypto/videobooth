'use strict';
/**
 * Orchestratore della ripresa: riceve il comando dalla dashboard, lo inoltra
 * alla fotocamera (con ack), segue gli stati inviati dal telefono e applica un
 * watchdog se il video grezzo non arriva entro il tempo previsto.
 */
const takes = require('./takes');
const events = require('./events');

let io = null;
const cameras = new Map(); // socket.id → { socketId, deviceId, label, state, takeId, settings, battery, connectedAt }
const watchdogs = new Map();

const init = (_io) => { io = _io; };

const cameraList = () => [...cameras.values()].map(({ socketId, ...c }) => ({ ...c, id: socketId }));
const readyCamera = () => [...cameras.values()].find((c) => c.state === 'ready');

function broadcastCameras() {
  io?.to('dashboard').emit('cameras', cameraList());
}

function registerCamera(socket, info = {}) {
  cameras.set(socket.id, {
    socketId: socket.id,
    deviceId: info.deviceId || socket.id,
    label: info.label || 'Smartphone',
    state: info.state || 'connecting',
    takeId: info.takeId || null,
    settings: info.settings || null,
    battery: info.battery ?? null,
    connectedAt: new Date().toISOString(),
  });
  broadcastCameras();
}

function unregisterCamera(socketId) {
  cameras.delete(socketId);
  broadcastCameras();
}

/** Aggiornamenti di stato inviati dal telefono */
function cameraState(socketId, msg = {}) {
  const cam = cameras.get(socketId);
  if (!cam) return;
  Object.assign(cam, {
    state: msg.state ?? cam.state,
    takeId: msg.takeId ?? null,
    settings: msg.settings ?? cam.settings,
    battery: msg.battery ?? cam.battery,
    error: msg.error ?? null,
  });
  broadcastCameras();

  const take = msg.takeId && takes.get(msg.takeId);
  if (!take || !takes.ACTIVE.includes(take.status)) return;
  const map = { countdown: 'countdown', recording: 'recording', uploading: 'uploading' };
  if (map[msg.state] && take.status !== map[msg.state]) {
    takes.update(take.id, { status: map[msg.state], ...(msg.state === 'recording' ? { recordStartedAt: new Date().toISOString() } : {}) });
  }
  if (msg.state === 'error') {
    fail(take.id, msg.error || 'Errore fotocamera');
  }
}

/** Progresso del trasferimento grezzo (non persistito: solo realtime) */
function uploadProgress(msg = {}) {
  const t = msg.takeId && takes.get(msg.takeId);
  if (!t || !takes.ACTIVE.includes(t.status)) return;
  const progress = msg.total ? Math.round((msg.loaded / msg.total) * 100) : 0;
  takes.update(t.id, { status: 'uploading', transfer: { loaded: msg.loaded, total: msg.total, progress } }, { persist: false });
}

function fail(takeId, error) {
  clearTimeout(watchdogs.get(takeId));
  watchdogs.delete(takeId);
  takes.update(takeId, { status: 'failed', error });
}

/** Comando "AVVIA REGISTRAZIONE" */
async function start() {
  const event = events.activeEvent();
  if (!event) throw new Error('Nessun evento attivo: creane uno nella sezione Evento');
  const busy = takes.activeTake();
  if (busy) throw new Error('C\'è già una ripresa in corso');
  const cam = readyCamera();
  if (!cam) throw new Error(cameras.size ? 'La fotocamera non è pronta' : 'Nessuna fotocamera connessa');

  const take = takes.create(event);
  const payload = { takeId: take.id, countdown: event.countdown, duration: event.recordDuration };
  const socket = io.sockets.sockets.get(cam.socketId);
  let ack;
  try {
    ack = await socket.timeout(4000).emitWithAck('camera:start', payload);
  } catch {
    fail(take.id, 'La fotocamera non ha risposto al comando');
    throw new Error('La fotocamera non ha risposto');
  }
  if (!ack?.ok) {
    fail(take.id, ack?.error || 'Comando rifiutato dalla fotocamera');
    throw new Error(ack?.error || 'Comando rifiutato dalla fotocamera');
  }
  takes.update(take.id, { status: 'countdown', cameraId: cam.deviceId });

  // Watchdog: il telefono deve almeno iniziare l'invio entro countdown + durata + 30s
  const ms = (event.countdown + event.recordDuration + 30) * 1000;
  watchdogs.set(take.id, setTimeout(() => {
    const t = takes.get(take.id);
    if (t && ['starting', 'countdown', 'recording'].includes(t.status)) fail(t.id, 'Timeout: video non ricevuto dalla fotocamera');
  }, ms));
  return take;
}

function cancel() {
  const t = takes.activeTake();
  if (!t) return false;
  io.to('camera').emit('camera:cancel', { takeId: t.id });
  clearTimeout(watchdogs.get(t.id));
  takes.update(t.id, { status: 'cancelled', error: 'Annullata dall\'operatore' });
  return true;
}

function rawReceived(takeId) {
  clearTimeout(watchdogs.get(takeId));
  watchdogs.delete(takeId);
}

module.exports = { init, registerCamera, unregisterCamera, cameraState, uploadProgress, start, cancel, rawReceived, cameraList };
