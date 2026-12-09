/**
 * Collegamento tra i dispositivi (regia ↔ fotocamera ↔ display) con WebRTC peer-to-peer.
 * - I dispositivi si "trovano" tramite relay pubblici (servono pochi KB di internet).
 * - I dati (comandi e video) viaggiano direttamente tra i dispositivi sulla stessa rete
 *   (hotspot): veloce e senza consumare traffico internet.
 * - Tutto è cifrato con la password della stanza contenuta nel QR.
 */
import { joinRoom, getRelaySockets } from '../../vendor/p2p.js';
import cfg, { testMode } from './config.js';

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
export function connect({ room, pass }, role) {
  const config = {
    appId: cfg.appId,
    password: pass,
    identity: 'none', // ogni scheda è un dispositivo distinto
    maxReceiveBytes: 400 * 1024 * 1024, // video grezzi fino a 400 MB
    ...(cfg.relayUrls?.length ? { relayConfig: { urls: cfg.relayUrls, redundancy: Math.min(3, cfg.relayUrls.length) } } : {}),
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

  r.onPeerJoin(({ peerId }) => {
    action('hello').send({ role }, { target: peerId }).catch(() => {});
    peerHandlers.forEach((fn) => fn(peerId, true));
  });
  r.onPeerLeave(({ peerId }) => peerHandlers.forEach((fn) => fn(peerId, false)));
  let lastError = null;
  r.onError((e) => { lastError = e?.message || String(e); console.warn('[p2p]', e); errorHandlers.forEach((fn) => fn(e)); });

  return {
    role,
    raw: r,
    on: (name, fn) => action(name).onMessage((data, ctx) => fn(data, ctx.peerId, ctx)),
    onProgress: (name, fn) => action(name).onReceiveProgress((p, ctx) => fn(p, ctx.peerId, ctx.metadata)),
    send: (name, data, peerId = null) => action(name).send(data, peerId ? { target: peerId } : {}),
    sendBlob: (name, blob, metadata, peerId, onProgress) =>
      action(name).send(blob, { target: peerId, metadata, onProgress: (p) => onProgress?.(p) }),
    onPeer: (fn) => peerHandlers.add(fn),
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
        online: navigator.onLine,
        lastError,
      };
    },
    leave: () => r.leave(),
  };
}
