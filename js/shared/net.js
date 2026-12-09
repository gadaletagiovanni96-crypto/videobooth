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
  // registro eventi di collegamento (per la diagnostica: "Copia registro")
  const logBuf = [];
  const t0 = Date.now();
  const L = (msg) => {
    const line = `${new Date().toLocaleTimeString('it-IT')} +${((Date.now() - t0) / 1000).toFixed(0)}s ${msg}`;
    logBuf.push(line);
    if (logBuf.length > 300) logBuf.shift();
  };
  L(`avvio ${role} v${VERSION} · ${navigator.userAgent.replace(/\s+/g, ' ').slice(0, 160)}`);

  let r = null;
  let actions = new Map();
  const action = (name) => {
    if (!actions.has(name)) actions.set(name, r.makeAction(name));
    return actions.get(name);
  };
  const peerHandlers = new Set();
  const errorHandlers = new Set();
  const handlers = new Map(); // più ascoltatori per lo stesso messaggio (Trystero ne accetta uno per azione)
  const progressHandlers = new Map();
  const bindMessage = (name) => action(name).onMessage((data, ctx) => handlers.get(name)?.forEach((h) => { try { h(data, ctx.peerId, ctx); } catch (e) { console.error(e); } }));
  const on = (name, fn) => {
    if (!handlers.has(name)) { handlers.set(name, new Set()); if (r) bindMessage(name); }
    handlers.get(name).add(fn);
  };
  const onProgress = (name, fn) => {
    progressHandlers.set(name, fn);
    if (r) action(name).onReceiveProgress((p, ctx) => fn(p, ctx.peerId, ctx.metadata));
  };

  const roles = new Map(); // peerId → ruolo dichiarato
  const versionHandlers = new Set();
  let drops = 0;
  let rejoins = 0;
  let lastError = null;
  const sendHello = (peerId, reply = false) => action('hello').send({ role, reply, v: VERSION }, { target: peerId }).catch(() => {});

  /** Entra (o rientra) nella stanza e ricollega tutti gli ascoltatori */
  function join() {
    r = joinRoom(config, `vb-${room}`);
    actions = new Map();
    for (const name of handlers.keys()) bindMessage(name);
    for (const [name, fn] of progressHandlers) action(name).onReceiveProgress((p, ctx) => fn(p, ctx.peerId, ctx.metadata));
    r.onPeerJoin(({ peerId }) => {
      L(`dispositivo entrato ${peerId.slice(0, 6)}`);
      watchIce(peerId);
      sendHello(peerId);
      peerHandlers.forEach((fn) => fn(peerId, true));
    });
    r.onPeerLeave(({ peerId }) => {
      drops++;
      L(`dispositivo uscito ${peerId.slice(0, 6)} (${roles.get(peerId) || '?'})`);
      roles.delete(peerId);
      peerHandlers.forEach((fn) => fn(peerId, false));
    });
    r.onError((e) => { lastError = e?.message || String(e); L(`errore: ${lastError}`); console.warn('[p2p]', e); errorHandlers.forEach((fn) => fn(e)); });
  }

  function watchIce(peerId) {
    const pc = r.getPeers()[peerId]?.connection;
    if (!pc || pc.__vbWatched) return;
    pc.__vbWatched = true;
    const f = () => L(`ICE ${peerId.slice(0, 6)}: ${pc.iceConnectionState}/${pc.connectionState}`);
    pc.addEventListener('iceconnectionstatechange', f);
    pc.addEventListener('connectionstatechange', f);
  }

  // Presentazione ("hello"): il primo messaggio può andare perso se il canale non è ancora
  // pronto, quindi lo ripetiamo ogni 2 s finché l'altro dispositivo non si è presentato a sua volta.
  on('hello', (d, peerId) => {
    if (!roles.has(peerId)) L(`presentato ${peerId.slice(0, 6)} = ${d?.role} v${d?.v || '?'}`);
    roles.set(peerId, d?.role);
    if (!d?.reply) sendHello(peerId, true);
    // un altro dispositivo ha una versione più nuova dell'app: avvisa la pagina
    if (d?.v && String(d.v).localeCompare(VERSION, undefined, { numeric: true }) > 0) versionHandlers.forEach((fn) => fn(d.v));
  });
  on('ka', () => {});
  join();

  // ogni 2 s: ripete il saluto a chi non ha risposto e manda un piccolo "battito" a tutti,
  // così Wi-Fi e hotspot non mettono in pausa il collegamento per inattività
  let lastRelays = -1;
  const helloTimer = setInterval(() => {
    for (const p of Object.keys(r.getPeers())) {
      if (!roles.has(p)) sendHello(p);
      else action('ka').send(1, { target: p }).catch(() => {});
    }
    let open = 0;
    try { open = Object.values(getRelaySockets() || {}).filter((x) => x.readyState === 1).length; } catch { /* */ }
    if (open !== lastRelays) { L(`server di collegamento aperti: ${open}`); lastRelays = open; }
  }, 2000);
  document.addEventListener('visibilitychange', () => L(`pagina ${document.visibilityState === 'visible' ? 'in primo piano' : 'in secondo piano / schermo spento'}`));
  addEventListener('online', () => L('rete: online'));
  addEventListener('offline', () => L('rete: offline'));

  /** Esce e rientra nella stanza: riparte da zero la ricerca degli altri dispositivi */
  let rejoining = false;
  async function rejoin(reason) {
    if (rejoining) return;
    rejoining = true;
    rejoins++;
    L(`riconnessione forzata: ${reason}`);
    const old = r;
    for (const p of Object.keys(old.getPeers())) { roles.delete(p); peerHandlers.forEach((fn) => fn(p, false)); }
    try { await old.leave(); } catch { /* */ }
    await new Promise((res) => setTimeout(res, 1500)); // lascia chiudere del tutto la stanza precedente
    roles.clear();
    join();
    rejoining = false;
  }

  return {
    role,
    get raw() { return r; },
    on,
    onProgress,
    rejoin,
    logText: () => logBuf.join('\n'),
    log: L,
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
        rejoins,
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
