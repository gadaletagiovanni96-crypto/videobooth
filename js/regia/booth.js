/**
 * Collegamento regia ↔ fotocamera ↔ display.
 *  - riconosce i dispositivi dal messaggio "hello"
 *  - AVVIA: invia il comando alla fotocamera e attende la conferma
 *  - riceve il video grezzo, lo salva e conferma la ricezione (il telefono lo cancella
 *    solo dopo la conferma: se la rete cade, viene reinviato in automatico)
 *  - invia a fotocamera e display i dati dell'evento attivo
 */
import { connect, randomId } from '../shared/net.js';
import { blobToDataUrl } from '../shared/ui.js';
import {
  state, emit, subscribe, activeEvent, assetById, takeById, saveTake, patchTake, liveTake, removeTake, nextTakeNumber,
} from './store.js';

let net = null;
const roles = new Map(); // peerId → 'camera' | 'display'
let onRawCb = () => {};
let lastDisplayKey = '';
let lastConfigKey = '';

const ACTIVE = ['starting', 'countdown', 'recording', 'sending', 'receiving', 'waiting'];

export const isBusy = () => state.takes.some((t) => ['starting', 'countdown', 'recording'].includes(t.status));

function refreshPeers() {
  const cams = [...roles].filter(([, r]) => r === 'camera').map(([p]) => p);
  const cam = state.booth.camera;
  if (cam && !cam.lost && !cams.includes(cam.peerId)) state.booth.camera = null;
  if (!state.booth.camera && cams.length) state.booth.camera = { peerId: cams[cams.length - 1], state: 'connecting' };
  state.booth.displays = [...roles].filter(([, r]) => r === 'display').map(([p]) => p);
  emit();
}

export function startBooth({ onRaw }) {
  onRawCb = onRaw;
  if (net) net.leave();
  roles.clear();
  state.booth = { camera: null, displays: [], phase: 'online' };
  net = connect(state.room, 'regia');
  window.__vbNet = net; // per i test automatici e la diagnostica da console
  net.onNewerVersion((v) => { state.booth.newVersion = v; emit(); });
  net.onError((e) => {
    if (/after exchanging SDP|configure TURN/i.test(e?.message || String(e))) { state.booth.iceFailed = true; emit(); }
  });
  startWatchdog();

  net.on('hello', (d, peerId) => {
    if (!['camera', 'display'].includes(d?.role)) return;
    roles.set(peerId, d.role);
    if (d.role === 'camera') state.booth.iceFailed = false;
    if (d.role === 'camera' && state.booth.camera?.peerId !== peerId) state.booth.camera = { peerId, state: 'connecting' };
    refreshPeers();
    pushTo(peerId, true);
  });

  net.onPeer((peerId, joined) => {
    if (joined) {
      if (state.booth.camera?.peerId === peerId && state.booth.camera.lost) { state.booth.camera.lost = false; emit(); }
      return;
    }
    const wasCam = roles.get(peerId) === 'camera';
    if (wasCam && state.booth.camera?.peerId === peerId) {
      // breve interruzione: aspettiamo 8 s prima di considerare il telefono scollegato
      state.booth.camera.lost = true;
      emit();
      setTimeout(() => {
        if (net.peers().includes(peerId) || state.booth.camera?.peerId !== peerId) return;
        roles.delete(peerId);
        dropCamera(peerId);
        refreshPeers();
      }, 8000);
      return;
    }
    roles.delete(peerId);
    refreshPeers();
  });

  function dropCamera(peerId) {
    if (state.booth.camera?.peerId === peerId) {
      state.booth.camera = null;
      // la ripresa in corso verrà reinviata dal telefono quando si ricollega
      for (const t of state.takes) if (['starting', 'countdown', 'recording', 'sending', 'receiving'].includes(t.status)) {
        patchTake(t.id, { status: t.status === 'starting' ? 'failed' : 'waiting', error: 'Telefono scollegato: il video verrà inviato appena torna online' });
      }
    }
  }

  net.on('status', (s, peerId) => {
    roles.set(peerId, 'camera');
    state.booth.camera = { ...state.booth.camera, ...s, peerId, lastSeen: Date.now(), lost: false };
    const t = takeById(s.takeId || s.doneTakeId);
    if (t && ['starting', 'countdown', 'recording'].includes(t.status)) {
      if (s.state === 'countdown' || s.state === 'recording') liveTake(t.id, { status: s.state, recStartedAt: s.state === 'recording' ? (t.recStartedAt || Date.now()) : null });
      else if (s.doneTakeId) patchTake(t.id, { status: 'sending' });
      else if (s.state === 'error') patchTake(t.id, { status: 'failed', error: s.error || 'Errore sul telefono' });
    }
    emit();
  });

  /* ---- ricezione del video a pezzi (riprende da dove si era interrotto) ---- */
  net.on('raw-begin', (m, peerId) => {
    if (!m?.takeId) return;
    const t = takeById(m.takeId);
    if (t?.raw) { net.send('raw-ack', { takeId: m.takeId }, peerId).catch(() => {}); return; } // già ricevuto
    let inc = incoming.get(m.takeId);
    if (!inc || inc.total !== m.total) {
      inc = { total: m.total, size: m.size, mime: m.mime, settings: m.settings, chunks: new Array(m.total), got: 0, t0: Date.now(), bytes: 0 };
      incoming.set(m.takeId, inc);
    }
    inc.t0 = Date.now(); inc.bytes = 0;
    const missing = [];
    for (let i = 0; i < inc.total; i++) if (!inc.chunks[i]) missing.push(i);
    net.send('raw-have', { takeId: m.takeId, missing }, peerId).catch(() => {});
    if (t) liveTake(t.id, { status: 'receiving', transfer: inc.got / inc.total, speed: 0 });
    if (!missing.length) finishRaw(m.takeId, peerId);
  });

  net.on('raw-chunk', (data, peerId, ctx) => {
    const { takeId, i } = ctx.metadata || {};
    const inc = incoming.get(takeId);
    if (!inc || i == null) return;
    if (!inc.chunks[i]) {
      const bytes = data instanceof Blob ? data : new Blob([data]);
      inc.chunks[i] = bytes;
      inc.got++;
      inc.bytes += bytes.size;
    }
    net.send('chunk-ack', { takeId, i }, peerId).catch(() => {});
    const t = takeById(takeId);
    const secs = (Date.now() - inc.t0) / 1000;
    if (t && !t.raw) liveTake(t.id, { status: 'receiving', transfer: inc.got / inc.total, speed: secs > 0.5 ? inc.bytes / secs : 0 });
    if (inc.got === inc.total) finishRaw(takeId, peerId);
  });

  // compatibilità: versione precedente del telefono (invio in un unico blocco)
  net.onProgress('raw', (p, peerId, meta) => {
    if (!meta?.takeId) return;
    const t = takeById(meta.takeId);
    if (t && !t.raw) liveTake(t.id, { status: 'receiving', transfer: p });
  });
  net.on('raw', async (data, peerId, ctx) => {
    const meta = ctx.metadata || {};
    if (!meta.takeId) return;
    const blob = data instanceof Blob ? data : new Blob([data], { type: meta.mime || 'video/mp4' });
    await storeRaw(meta.takeId, blob, meta.mime, meta.settings, peerId);
  });

  return net;
}

const incoming = new Map(); // takeId → pezzi ricevuti finora
const finishing = new Set();

async function finishRaw(takeId, peerId) {
  const inc = incoming.get(takeId);
  if (!inc || finishing.has(takeId)) return;
  finishing.add(takeId);
  try {
    const blob = new Blob(inc.chunks, { type: inc.mime || 'video/mp4' });
    if (await storeRaw(takeId, blob, inc.mime, inc.settings, peerId)) incoming.delete(takeId);
  } finally { finishing.delete(takeId); }
}

async function storeRaw(takeId, blob, mime, settings, peerId) {
  let t = takeById(takeId);
  if (t?.raw) { net.send('raw-ack', { takeId }, peerId).catch(() => {}); return true; } // doppione
  if (!t) {
    // video registrato mentre la regia era chiusa/scollegata
    const ev = activeEvent();
    t = { id: takeId, eventId: ev.id, number: nextTakeNumber(ev.id), createdAt: Date.now() };
  }
  try {
    await saveTake({
      ...t, status: 'received', raw: blob, rawMime: blob.type || mime, settings: settings || null,
      transfer: 1, error: null, receivedAt: Date.now(),
    });
    net.send('raw-ack', { takeId }, peerId).catch(() => {}); // se si perde, il telefono richiede e riceve di nuovo la conferma
    onRawCb(takeById(takeId));
    return true;
  } catch (err) {
    await patchTake(takeId, { status: 'failed', error: `Spazio insufficiente sul dispositivo regia? ${err.message}` });
    return false;
  }
}

/* Se il telefono (già visto in precedenza) manca da più di 25 s, la regia rientra nella stanza da zero */
let watchdog = null;
let cameraSeen = false;
let cameraMissingSince = 0;
function startWatchdog() {
  clearInterval(watchdog);
  watchdog = setInterval(() => {
    if (state.booth.camera && !state.booth.camera.lost) { cameraSeen = true; cameraMissingSince = 0; return; }
    if (!cameraSeen) return;
    if (!cameraMissingSince) { cameraMissingSince = Date.now(); return; }
    if (Date.now() - cameraMissingSince > 25000 && net.diag().relaysOpen > 0 && !isBusy()) {
      cameraMissingSince = Date.now();
      net.rejoin('telefono assente da 25 s');
    }
  }, 5000);
}
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && net && cameraSeen) setTimeout(() => { if (!state.booth.camera) net.rejoin('regia tornata in primo piano'); }, 3000);
});

export const logText = () => net?.logText() || '';

/** AVVIA: countdown + registrazione sul telefono */
export async function startTake() {
  const cam = state.booth.camera;
  const ev = activeEvent();
  if (!cam) throw new Error('Nessun telefono collegato');
  if (cam.state !== 'ready') throw new Error(cam.state === 'idle' ? 'Sul telefono tocca “Attiva fotocamera”' : 'Il telefono è occupato');
  if (isBusy()) throw new Error('Ripresa già in corso');
  const take = {
    id: randomId(12), eventId: ev.id, number: nextTakeNumber(ev.id), createdAt: Date.now(), status: 'starting',
    duration: ev.duration, countdown: ev.countdown,
  };
  await saveTake(take);
  const ack = waitFor('cmd-ack', (d) => d.takeId === take.id, 6000);
  await net.send('cmd', { type: 'start', takeId: take.id, countdown: ev.countdown, duration: ev.duration }, cam.peerId);
  try {
    const res = await ack;
    if (!res.ok) throw new Error(res.error || 'Il telefono ha rifiutato il comando');
    if (takeById(take.id)?.status === 'starting') liveTake(take.id, { status: 'countdown' });
  } catch (err) {
    await removeTake(take.id);
    throw err;
  }
  return take;
}

export async function cancelTake(id) {
  const cam = state.booth.camera;
  if (cam) net.send('cmd', { type: 'cancel', takeId: id }, cam.peerId).catch(() => {});
  await removeTake(id);
}

const waiters = new Set();
function waitFor(name, match, ms) {
  return new Promise((resolve, reject) => {
    const w = { name, match, resolve, timer: setTimeout(() => { waiters.delete(w); reject(new Error('Il telefono non risponde')); }, ms) };
    waiters.add(w);
    if (!waitFor.bound?.has(name)) {
      (waitFor.bound ||= new Set()).add(name);
      net.on(name, (d) => waiters.forEach((x) => { if (x.name === name && x.match(d)) { clearTimeout(x.timer); waiters.delete(x); x.resolve(d); } }));
    }
  });
}

/* ------------------------------------------------------------ dati per telefono e display */

async function displayPayload() {
  const ev = activeEvent();
  const logo = assetById(ev.logoAssetId);
  return {
    name: ev.name, subtitle: ev.subtitle, bgColor: ev.bgColor, accentColor: ev.accentColor,
    qrUrl: ev.qrUrl || ev.drive?.url || '', logo: logo ? await blobToDataUrl(logo.blob) : null,
  };
}

async function pushTo(peerId, force = false) {
  if (!net) return;
  const ev = activeEvent();
  if (!ev) return;
  const role = roles.get(peerId);
  if (role === 'camera') net.send('config', { eventName: ev.name, duration: ev.duration }, peerId).catch(() => {});
  if (role === 'display') net.send('display', await displayPayload(), peerId).catch(() => {});
  if (force) { lastDisplayKey = ''; lastConfigKey = ''; }
}

subscribe(async () => {
  const ev = activeEvent();
  if (!net || !ev) return;
  const cfgKey = `${ev.id}|${ev.name}|${ev.duration}`;
  if (cfgKey !== lastConfigKey && state.booth.camera) {
    lastConfigKey = cfgKey;
    net.send('config', { eventName: ev.name, duration: ev.duration }, state.booth.camera.peerId).catch(() => {});
  }
  const dKey = [ev.id, ev.name, ev.subtitle, ev.bgColor, ev.accentColor, ev.qrUrl, ev.drive?.url, ev.logoAssetId, state.booth.displays.join()].join('|');
  if (dKey !== lastDisplayKey && state.booth.displays.length) {
    lastDisplayKey = dKey;
    const payload = await displayPayload();
    state.booth.displays.forEach((p) => net.send('display', payload, p).catch(() => {}));
  }
});

export const connectionType = (peerId) => net?.connectionType(peerId) ?? null;
export const activeStatuses = ACTIVE;

/** Diagnostica collegamento: { relaysOpen, relaysTotal, peers, online, lastError } */
export const diag = () => net?.diag() ?? null;

/** Testo breve per l'utente quando il telefono non risulta collegato */
export function diagText() {
  const d = diag();
  if (!d) return '';
  if (!d.online) return 'Questo dispositivo non ha rete.';
  if (d.relaysTotal && !d.relaysOpen) return `Internet assente o bloccato su questo dispositivo (server di collegamento 0/${d.relaysTotal}).`;
  return `Server di collegamento ${d.relaysOpen}/${d.relaysTotal} · dispositivi trovati: ${d.peers}`;
}
