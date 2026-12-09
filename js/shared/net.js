/**
 * Collegamento tra i dispositivi (regia ↔ fotocamera ↔ display) con WebRTC peer-to-peer.
 * - I dispositivi si "trovano" tramite relay pubblici (servono pochi KB di internet).
 * - I dati (comandi e video) viaggiano direttamente tra i dispositivi sulla stessa rete
 *   (hotspot): veloce e senza consumare traffico internet.
 * - Tutto è cifrato con la password della stanza contenuta nel QR.
 */
import { joinRoom, getRelaySockets } from '../../vendor/p2p.js';
import cfg, { testMode } from './config.js';
import { VERSION } from './version.js';

/** Link della stanza: <pagina>#<roomId>.<password> */
export function parseRoomHash() {
  const [room, pass] = decodeURIComponent(location.hash.slice(1)).split('.');
  return room && pass ? { room, pass } : null;
}

export function roomLink(page, { room, pass }) {
  const url = new URL(page, location.href);
  url.search = testMode ? location.search : '';
  url.hash = `${room}.${pass}`;
  return url.toString();
}

export function randomId(len = 10) {
  const abc = 'abcdefghijkmnpqrstuvwxyz23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return [...bytes].map((b) => abc[b % abc.length]).join('');
}

/**
 * Entra nella stanza. Restituisce un piccolo wrapper con:
 *  on(name, fn)  /  send(name, data, peerId?)  /  sendBlob(blob, meta, peerId, onProgress)
 *  onPeer(fn(peerId, joined))  /  peers()  /  connectionType(peerId)
 */
// Relay usati se config.js non ne indica (o se il browser ha in memoria un config.js vecchio):
// tutti i dispositivi DEVONO usare la stessa lista, altrimenti non si trovano.
const DEFAULT_RELAYS = [
  'wss://relay.damus.io',
  'wss://nos.lol',
  'wss://relay.primal.net',
  'wss://relay.snort.social',
  'wss://relay.nostr.net',
  'wss://nostr.mom',
];

export function connect({ room, pass }, role) {
  const relayUrls = cfg.relayUrls?.length ? cfg.relayUrls : DEFAULT_RELAYS;
  const config = {
    appId: cfg.appId,
    password: pass,
    identity: 'none', // ogni scheda è un dispositivo distinto
    maxReceiveBytes: 400 * 1024 * 1024, // video grezzi fino a 400 MB
    relayConfig: { urls: relayUrls, redundancy: relayUrls.length },
    ...(cfg.turnServers?.length ? { turnConfig: cfg.turnServers } : {}),
  };
  const r = joinRoom(config, `vb-${room}`);
  const actions = new Map();
  const action = (name) => {
    if (!actions.has(name)) actions.set(name, r.makeAction(name));
    return actions.get(name);
  };
  const peerHandlers = new Set();
  const errorHandlers = new Set();

  // più ascoltatori per lo stesso messaggio (Trystero ne accetta uno solo per azione)
  const handlers = new Map();
  const on = (name, fn) => {
    if (!handlers.has(name)) {
      handlers.set(name, new Set());
      action(name).onMessage((data, ctx) => handlers.get(name).forEach((h) => { try { h(data, ctx.peerId, ctx); } catch (e) { console.error(e); } }));
    }
    handlers.get(name).add(fn);
  };

  // Presentazione ("hello"): il primo messaggio può andare perso se il canale non è ancora
  // pronto, quindi lo ripetiamo ogni 2 s finché l'altro dispositivo non si è presentato a sua volta.
  const roles = new Map(); // peerId → ruolo dichiarato
  const sendHello = (peerId, reply = false) => action('hello').send({ role, reply, v: VERSION }, { target: peerId }).catch(() => {});
  const versionHandlers = new Set();
  on('hello', (d, peerId) => {
    roles.set(peerId, d?.role);
    if (!d?.reply) sendHello(peerId, true);
    // un altro dispositivo ha una versione più nuova dell'app: avvisa la pagina
    if (d?.v && String(d.v).localeCompare(VERSION, undefined, { numeric: true }) > 0) versionHandlers.forEach((fn) => fn(d.v));
  });
  // ogni 2 s: ripete il saluto a chi non ha risposto e manda un piccolo "battito" a tutti,
  // così Wi-Fi e hotspot non mettono in pausa il collegamento per inattività
  const helloTimer = setInterval(() => {
    for (const p of Object.keys(r.getPeers())) {
      if (!roles.has(p)) sendHello(p);
      else action('ka').send(1, { target: p }).catch(() => {});
    }
  }, 2000);
  on('ka', () => {});
  let drops = 0;

  r.onPeerJoin(({ peerId }) => {
    sendHello(peerId);
    peerHandlers.forEach((fn) => fn(peerId, true));
  });
  r.onPeerLeave(({ peerId }) => { drops++; roles.delete(peerId); peerHandlers.forEach((fn) => fn(peerId, false)); });
  let lastError = null;
  r.onError((e) => { lastError = e?.message || String(e); console.warn('[p2p]', e); errorHandlers.forEach((fn) => fn(e)); });

  return {
    role,
    raw: r,
    on,
    onProgress: (name, fn) => action(name).onReceiveProgress((p, ctx) => fn(p, ctx.peerId, ctx.metadata)),
    send: (name, data, peerId = null) => action(name).send(data, peerId ? { target: peerId } : {}),
    sendBlob: (name, blob, metadata, peerId, onProgress) =>
      action(name).send(blob, { target: peerId, metadata, onProgress: (p) => onProgress?.(p) }),
    onPeer: (fn) => peerHandlers.add(fn),
    /** fn(versione) quando un dispositivo collegato usa una versione più recente dell'app */
    onNewerVersion: (fn) => versionHandlers.add(fn),
    onError: (fn) => errorHandlers.add(fn),
    peers: () => Object.keys(r.getPeers()),
    /** 'lan' (diretta sulla rete locale), 'internet', 'relay' (TURN) oppure null */
    async connectionType(peerId) {
      const pc = r.getPeers()[peerId]?.connection;
      if (!pc) return null;
      try {
        const stats = await pc.getStats();
        let pair = null;
        stats.forEach((s) => { if (s.type === 'candidate-pair' && s.state === 'succeeded' && (s.nominated || s.selected)) pair = s; });
        if (!pair) return null;
        const local = stats.get(pair.localCandidateId);
        const remote = stats.get(pair.remoteCandidateId);
        if (local?.candidateType === 'relay' || remote?.candidateType === 'relay') return 'relay';
        if (local?.candidateType === 'srflx' || remote?.candidateType === 'srflx') return 'internet';
        return 'lan';
      } catch { return null; }
    },
    /** Diagnostica: server di collegamento (relay) aperti e dispositivi trovati */
    diag() {
      let socks = [];
      try { socks = Object.values(getRelaySockets() || {}); } catch { /* */ }
      return {
        relaysOpen: socks.filter((s) => s.readyState === 1).length,
        relaysTotal: socks.length,
        peers: Object.keys(r.getPeers()).length,
        roles: Object.keys(r.getPeers()).map((p) => roles.get(p) || '?'),
        online: navigator.onLine,
        lastError,
        drops,
      };
    },
    leave: () => { clearInterval(helloTimer); r.leave(); },
  };
}

/** Ricarica la pagina per prendere la nuova versione (al massimo una volta per versione) */
export function reloadForVersion(v) {
  try {
    if (sessionStorage.getItem('vb-reloaded-for') === v) return false;
    sessionStorage.setItem('vb-reloaded-for', v);
  } catch { return false; }
  location.reload();
  return true;
}
