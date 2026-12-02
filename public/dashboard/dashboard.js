/**
 * Dashboard operatore – entry point.
 * Riceve lo stato via Socket.IO e lo distribuisce ai pannelli (moduli ES).
 */
import { connect, deviceId } from '/shared/socket.js';
import { api, $, $$, toast } from '/shared/ui.js';
import { store, notify, subscribe } from './store.js';
import { setActions } from './actions.js';
import * as live from './live.js';
import * as eventPanel from './eventPanel.js';
import * as assetsPanel from './assetsPanel.js';
import * as effectsPanel from './effectsPanel.js';
import * as queuePanel from './queuePanel.js';
import * as devicesPanel from './devicesPanel.js';

const socket = connect('dashboard', () => ({ deviceId: deviceId('dashboard') }));

socket.on('connect', () => { store.connected = true; notify('connection'); });
socket.on('disconnect', () => { store.connected = false; notify('connection'); });

socket.on('state', (s) => {
  store.snapshot = s;
  store.cameras = s.cameras;
  store.internet = s.internet;
  // unisce le take note (lo snapshot contiene solo le più recenti)
  for (const t of s.takes) store.takes.set(t.id, t);
  notify('state');
});
socket.on('take:update', (t) => {
  const prev = store.takes.get(t.id);
  store.takes.set(t.id, t);
  notify('take', { take: t, prev });
});
socket.on('cameras', (c) => { store.cameras = c; notify('cameras'); });
socket.on('internet', (on) => { store.internet = on; notify('internet'); });

async function reloadAssets() {
  store.assets = await api('GET', '/api/assets');
  notify('assets');
}

/** Avvio/annullamento ripresa via socket (con ack) */
function startRecording() {
  return new Promise((resolve) => {
    socket.timeout(8000).emit('booth:start', {}, (err, res) => {
      if (err) toast('Il server non risponde', 'err');
      else if (!res.ok) toast(res.error, 'err');
      resolve(res);
    });
  });
}
function cancelRecording() {
  socket.emit('booth:cancel', {}, () => {});
}

setActions({ startRecording, cancelRecording, reloadAssets });

/* ---- tabs ---- */
$$('.tabs button').forEach((b) => b.addEventListener('click', () => {
  $$('.tabs button').forEach((x) => x.classList.toggle('active', x === b));
  $$('.tab').forEach((p) => p.classList.toggle('hidden', p.dataset.panel !== b.dataset.tab));
  try { localStorage.setItem('vb-tab', b.dataset.tab); } catch { /* */ }
}));
try { const t = localStorage.getItem('vb-tab'); if (t) $(`.tabs button[data-tab="${t}"]`)?.click(); } catch { /* */ }

/* ---- chips di stato ---- */
function renderChips() {
  const set = (sel, cls, text) => {
    const c = $(sel);
    c.querySelector('.dot').className = `dot ${cls}`;
    c.lastChild.textContent = ` ${text}`;
  };
  set('#chipServer', store.connected ? 'ok' : 'err', store.connected ? 'Server' : 'Server offline');
  const cam = store.cameras.find((c) => c.state === 'ready') || store.cameras[0];
  set('#chipCamera', !cam ? 'err' : cam.state === 'ready' ? 'ok' : 'warn', cam ? `Fotocamera: ${camLabel(cam.state)}` : 'Nessuna fotocamera');
  set('#chipInternet', store.internet ? 'ok' : store.internet === false ? 'err' : '', store.internet === false ? 'Internet offline' : 'Internet');
  const d = store.snapshot?.drive;
  set('#chipDrive', d?.configured ? 'ok' : 'warn', d?.configured ? 'Drive' : 'Drive non configurato');
  $('#chipDrive').title = d?.hint || '';
}

export const camLabel = (s) => ({
  connecting: 'in attesa', ready: 'pronta', countdown: 'countdown', recording: 'registra', uploading: 'invio', error: 'errore',
}[s] || s);

subscribe((kind) => { if (['state', 'cameras', 'internet', 'connection'].includes(kind)) renderChips(); });

/* ---- bootstrap ---- */
for (const m of [live, eventPanel, assetsPanel, effectsPanel, queuePanel, devicesPanel]) m.init();
renderChips();

(async () => {
  store.presets = await api('GET', '/api/presets');
  notify('presets');
  await reloadAssets();
})().catch((e) => toast(e.message, 'err'));
