'use strict';
/**
 * Hub Socket.IO. Ogni client si presenta con `hello { role }` ed entra nella stanza
 * del proprio ruolo: 'display' | 'camera' | 'dashboard'.
 *
 * Server → client
 *   display:update   (display)    logo, nome evento, QR SVG, colori
 *   state            (dashboard)  snapshot completo
 *   cameras          (dashboard)  elenco fotocamere e loro stato
 *   take:update      (dashboard)  avanzamento ripresa/rendering/upload
 *   internet         (dashboard)  online/offline
 *   camera:config    (camera)     durata/countdown evento attivo
 *   camera:start     (camera)     { takeId, countdown, duration }  → ack { ok }
 *   camera:cancel    (camera)
 * Client → server
 *   hello            { role, deviceId, label, state, takeId }
 *   camera:state     { state, takeId, settings, battery, error }
 *   camera:upload-progress { takeId, loaded, total }
 *   booth:start / booth:cancel (dashboard, con ack)
 */
const QRCode = require('qrcode');
const bus = require('./bus');
const booth = require('./services/booth');
const events = require('./services/events');
const takes = require('./services/takes');
const drive = require('./services/drive');
const uploads = require('./services/uploadQueue');
const network = require('./services/network');
const db = require('./db');

let io;

async function displayPayload() {
  const e = events.activeEvent();
  const pub = events.eventPublic(e);
  const qrUrl = events.qrTarget(e);
  const qrSvg = qrUrl
    ? await QRCode.toString(qrUrl, { type: 'svg', errorCorrectionLevel: 'M', margin: 1, color: { dark: '#000000', light: '#ffffff' } })
    : null;
  return {
    eventId: e?.id || null,
    name: e?.name || 'Video Booth 360',
    logoUrl: pub?.logoUrl || null,
    subtitle: e?.display?.subtitle || '',
    bgColor: e?.display?.bgColor || '#0b0b12',
    accentColor: e?.display?.accentColor || '#ff3d7f',
    qrUrl,
    qrSvg,
  };
}

function cameraConfig() {
  const e = events.activeEvent();
  return e ? { eventName: e.name, countdown: e.countdown, duration: e.recordDuration } : null;
}

function snapshot() {
  return {
    activeEvent: events.eventPublic(events.activeEvent()),
    events: db.data.events.map(events.eventPublic),
    cameras: booth.cameraList(),
    internet: network.isOnline(),
    drive: drive.status(),
    uploads: uploads.summary(),
    takes: takes.list({ eventId: db.data.settings.activeEventId, limit: 60 }),
  };
}

async function pushConfig() {
  io.to('display').emit('display:update', await displayPayload());
  io.to('camera').emit('camera:config', cameraConfig());
  io.to('dashboard').emit('state', snapshot());
}

function init(server) {
  const { Server } = require('socket.io');
  io = new Server(server, {
    pingInterval: 5000,  // rileva rapidamente i telefoni disconnessi
    pingTimeout: 8000,
    maxHttpBufferSize: 1e6,
  });
  booth.init(io);

  io.on('connection', (socket) => {
    socket.on('hello', async (info = {}, ack) => {
      const role = ['display', 'camera', 'dashboard'].includes(info.role) ? info.role : 'dashboard';
      socket.data.role = role;
      socket.join(role);
      if (role === 'camera') {
        booth.registerCamera(socket, info);
        socket.emit('camera:config', cameraConfig());
      } else if (role === 'display') {
        socket.emit('display:update', await displayPayload());
      } else {
        socket.emit('state', snapshot());
      }
      if (typeof ack === 'function') ack({ ok: true, serverTime: Date.now() });
    });

    socket.on('camera:state', (msg) => booth.cameraState(socket.id, msg));
    socket.on('camera:upload-progress', (msg) => booth.uploadProgress(msg));

    socket.on('booth:start', async (_payload, ack) => {
      try {
        const take = await booth.start();
        ack?.({ ok: true, takeId: take.id });
      } catch (err) {
        ack?.({ ok: false, error: err.message });
      }
    });
    socket.on('booth:cancel', (_p, ack) => ack?.({ ok: booth.cancel() }));

    socket.on('disconnect', () => {
      if (socket.data.role === 'camera') booth.unregisterCamera(socket.id);
    });
  });

  bus.on('take:update', (t) => io.to('dashboard').emit('take:update', t));
  bus.on('config:changed', () => pushConfig().catch((e) => console.error('[realtime]', e)));
  bus.on('internet', (online) => io.to('dashboard').emit('internet', online));
  return io;
}

module.exports = { init, snapshot, displayPayload, pushConfig };
