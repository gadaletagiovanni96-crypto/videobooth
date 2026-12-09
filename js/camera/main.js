/**
 * Fotocamera (telefono di qualsiasi animatore, iPhone o Android).
 *  - si collega alla regia aprendo il link del QR (nessuna impostazione da cambiare)
 *  - fotocamera posteriore, verticale 9:16, fps più alto supportato (ideale 60)
 *  - su comando: countdown → registrazione per N secondi → invio diretto alla regia
 *  - i video non ancora confermati dalla regia restano salvati sul telefono e
 *    vengono reinviati automaticamente alla riconnessione
 */
import { connect, parseRoomHash, reloadForVersion } from '../shared/net.js';
import { keepAwake, goFullscreen } from '../shared/wakelock.js';
import { idb } from '../shared/idb.js';
import { $ } from '../shared/ui.js';
import { VERSION } from '../shared/version.js';

const roomInfo = parseRoomHash();
const state = {
  stream: null,
  facing: 'environment',
  settings: null,
  mime: '',
  phase: 'idle', // idle | ready | countdown | recording | uploading | error
  takeId: null,
  recorder: null,
  timers: [],
  cancelled: false,
  battery: null,
  regia: null, // peerId della regia
  sending: false,
};

const show = (sel, on) => $(sel).classList.toggle('hidden', !on);
const msg = (t) => { $('#statusMsg').textContent = t || ''; };

if (!roomInfo) {
  show('#noRoom', true);
  show('#startOverlay', false);
  throw new Error('Link senza stanza');
}

const net = connect(roomInfo, 'camera');
window.__vbNet = net; // per i test automatici e la diagnostica da console
// nuova versione sulla regia: il telefono si aggiorna da solo, ma solo se non sta riprendendo o inviando
net.onNewerVersion((v) => {
  const tryReload = async () => {
    const pending = (await idb.all('pending').catch(() => [])).length;
    if (['idle', 'ready', 'error'].includes(state.phase) && !state.sending && !pending) {
      if (state.stream) try { sessionStorage.setItem('vb-autostart', '1'); } catch { /* */ }
      reloadForVersion(v);
    }
    else setTimeout(tryReload, 5000);
  };
  tryReload();
});

/* ------------------------------------------------------------ regia */

function setConn() {
  const ok = !!state.regia;
  $('#connDot').className = `dot ${ok ? 'ok' : 'err'}`;
  if (ok) { $('#connText').textContent = 'Regia collegata'; return; }
  // diagnostica visibile: aiuta a capire se manca internet o se la regia non si trova
  const d = net.diag();
  let why = '';
  if (!d.online) why = ' · nessuna rete';
  else if (d.relaysTotal && !d.relaysOpen) why = ' · internet assente o bloccato';
  else if (d.peers) {
    const names = { display: 'schermo QR', camera: 'altro telefono', regia: 'regia', '?': 'sconosciuto' };
    why = ` · trovati: ${d.roles.map((r) => names[r] || r).join(', ')}`;
  }
  else why = ` · rete ${d.relaysOpen}/${d.relaysTotal}`;
  $('#connText').textContent = `In attesa della regia…${why}`;
}
setConn();
setInterval(setConn, 2000);
$('#version').textContent = `v${VERSION} · 📋 registro`;
// tocco sulla versione: condivide il registro del collegamento (da mandare a chi fa assistenza)
$('#version').addEventListener('click', async (e) => {
  e.stopPropagation();
  const text = `Registro fotocamera\n${net.logText()}`;
  try { if (navigator.share) { await navigator.share({ title: 'Registro Video Booth', text }); return; } } catch { /* annullato */ }
  try { await navigator.clipboard.writeText(text); msg('📋 Registro copiato'); } catch { prompt('Copia il registro:', text); }
});

// Se la regia manca da più di 20 s (e internet c'è) si rientra nella stanza da zero:
// risolve i casi in cui il collegamento resta "appeso" dopo un'interruzione.
let regiaMissingSince = 0;
setInterval(() => {
  if (state.regia) { regiaMissingSince = 0; return; }
  if (!regiaMissingSince) { regiaMissingSince = Date.now(); return; }
  if (Date.now() - regiaMissingSince > 20000 && net.diag().relaysOpen > 0) {
    regiaMissingSince = Date.now();
    net.rejoin('regia assente da 20 s');
  }
}, 5000);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') setTimeout(() => { if (!state.regia) net.rejoin('pagina tornata in primo piano'); }, 3000);
});
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});

function sendStatus(extra = {}) {
  if (!state.regia) return;
  net.send('status', {
    state: state.phase, takeId: state.takeId, settings: state.settings, battery: state.battery,
    label: deviceLabel(), pending: 0, ...extra,
  }, state.regia).catch(() => {});
}

function setPhase(phase, extra) {
  state.phase = phase;
  sendStatus(extra);
}

net.on('hello', (data, peerId) => {
  if (data?.role !== 'regia') return;
  state.regia = peerId;
  setConn();
  sendStatus();
  flushPending();
});
// una breve interruzione (pochi secondi) non viene mostrata come "scollegato"
let regiaLostTimer = null;
net.onPeer((peerId, joined) => {
  if (joined && peerId === state.regia) { clearTimeout(regiaLostTimer); return; }
  if (!joined && peerId === state.regia) {
    clearTimeout(regiaLostTimer);
    regiaLostTimer = setTimeout(() => { if (!net.peers().includes(peerId)) { state.regia = null; setConn(); } }, 8000);
  }
});
net.on('config', (c) => { $('#eventName').textContent = c ? `${c.eventName} · ${c.duration}s` : ''; });

net.on('cmd', (cmd, peerId) => {
  if (cmd.type === 'start') {
    const fail = (error) => net.send('cmd-ack', { takeId: cmd.takeId, ok: false, error }, peerId);
    if (!state.stream) return fail('Fotocamera non ancora attivata sul telefono');
    if (state.phase !== 'ready') return fail(`Fotocamera occupata (${state.phase})`);
    net.send('cmd-ack', { takeId: cmd.takeId, ok: true }, peerId);
    runTake(cmd);
  } else if (cmd.type === 'cancel' && cmd.takeId === state.takeId) {
    cancelTake();
  }
});

net.on('raw-ack', async ({ takeId }) => {
  haveWaiters.get(takeId)?.([]); // la regia lo aveva già: niente da inviare
  await idb.del('pending', takeId).catch(() => {});
  ackWaiters.get(takeId)?.();
});

/* ------------------------------------------------------------ fotocamera */

const deviceLabel = () => {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  return ua.match(/Android[^;]*;\s*([^;)]+)/)?.[1]?.trim() || 'Telefono';
};

function pickMime() {
  const candidates = [
    'video/mp4;codecs=avc1.640028', // H.264: iPhone e Chrome Android recenti
    'video/mp4;codecs=avc1',
    'video/mp4',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ];
  return candidates.find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';
}

async function openCamera() {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('Questo browser non supporta la fotocamera. Usa Safari (iPhone) o Chrome (Android).');
  state.stream?.getTracks().forEach((t) => t.stop());
  // Dimensioni "da sensore" (orizzontali) e NESSUN vincolo di proporzione: il telefono in verticale
  // restituisce da solo un'immagine 1080×1920. Chiedere 9:16 fa ritagliare al browser una striscia
  // dal centro del sensore orizzontale → immagine molto zoomata.
  const base = { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 60, max: 60 } };
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { ...base, facingMode: { exact: state.facing } } });
  } catch (e) {
    if (e.name === 'NotAllowedError') throw new Error('Permesso fotocamera negato: ricarica la pagina e tocca "Consenti".');
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { ...base, facingMode: state.facing } });
  }
  const track = stream.getVideoTracks()[0];
  const caps = track.getCapabilities?.() || {};
  try {
    const maxFps = Math.min(60, caps.frameRate?.max || 30);
    if (maxFps > (track.getSettings().frameRate || 0)) await track.applyConstraints({ ...base, frameRate: { ideal: maxFps } });
  } catch { /* si tiene quanto ottenuto */ }
  // zoom: 1× di partenza; se il telefono ha il grandangolo (0.5×) compare il pulsante
  state.zoomCaps = caps.zoom && caps.zoom.max > caps.zoom.min ? caps.zoom : null;
  if (state.zoomCaps) await setZoom(state.zoom ?? Math.max(state.zoomCaps.min, Math.min(1, state.zoomCaps.max)), track);
  $('#zoomBtn').classList.toggle('hidden', !(state.zoomCaps && state.zoomCaps.min < 1));

  state.stream = stream;
  const video = $('#preview');
  video.srcObject = stream;
  video.style.transform = state.facing === 'user' ? 'scaleX(-1)' : '';
  // dimensioni reali dell'immagine (già ruotata), non quelle del sensore
  await new Promise((r) => { if (video.videoWidth) r(); else { video.onloadedmetadata = r; setTimeout(r, 2000); } });
  const s = track.getSettings();
  const w = video.videoWidth || s.width;
  const h = video.videoHeight || s.height;
  state.mime = pickMime();
  state.settings = { width: w, height: h, fps: Math.round(s.frameRate || 0), mime: state.mime, zoom: state.zoom ?? null };
  $('#camInfo').textContent = `${w}×${h} · ${Math.round(s.frameRate || 0)}fps`;
  msg(w > h ? '⚠️ Immagine orizzontale: tieni il telefono in verticale (blocca la rotazione)' : '');
  track.addEventListener('ended', () => { msg('⚠️ Fotocamera interrotta: tocca lo schermo per riattivarla'); setPhase('error', { error: 'Fotocamera interrotta' }); });
}

async function setZoom(z, track = state.stream?.getVideoTracks()[0]) {
  if (!state.zoomCaps || !track) return;
  const v = Math.max(state.zoomCaps.min, Math.min(state.zoomCaps.max, z));
  try { await track.applyConstraints({ advanced: [{ zoom: v }] }); state.zoom = v; } catch { /* non supportato */ }
  $('#zoomBtn').textContent = v < 1 ? '1×' : '0.5×';
  if (state.settings) state.settings.zoom = v;
}

$('#zoomBtn').addEventListener('click', async (e) => {
  e.stopPropagation();
  if (state.phase !== 'ready') return;
  await setZoom((state.zoom ?? 1) < 1 ? 1 : state.zoomCaps.min);
  sendStatus();
});

// se il telefono viene ruotato, ricalcola dimensioni e avviso
addEventListener('resize', () => {
  const v = $('#preview');
  if (!state.stream || !v.videoWidth) return;
  setTimeout(() => {
    $('#camInfo').textContent = `${v.videoWidth}×${v.videoHeight} · ${state.settings?.fps || ''}fps`;
    if (state.settings) Object.assign(state.settings, { width: v.videoWidth, height: v.videoHeight });
    if (state.phase === 'ready') msg(v.videoWidth > v.videoHeight ? '⚠️ Immagine orizzontale: tieni il telefono in verticale (blocca la rotazione)' : '');
  }, 500);
});

/* ------------------------------------------------------------ ripresa */

const wait = (ms) => new Promise((r) => state.timers.push(setTimeout(r, ms)));

function cancelTake() {
  state.cancelled = true;
  state.timers.forEach(clearTimeout);
  state.timers = [];
  if (state.recorder?.state === 'recording') state.recorder.stop();
  show('#countdown', false); show('#recBadge', false); show('#recBar', false);
  msg('Ripresa annullata');
  state.takeId = null;
  setPhase('ready');
}

async function runTake({ takeId, countdown, duration }) {
  state.takeId = takeId;
  state.cancelled = false;
  msg('');
  if (countdown > 0) {
    setPhase('countdown');
    show('#countdown', true);
    for (let i = countdown; i > 0; i--) {
      const n = $('#countNum');
      n.textContent = i;
      n.style.animation = 'none'; void n.offsetWidth; n.style.animation = '';
      navigator.vibrate?.(80);
      await wait(1000);
      if (state.cancelled) return;
    }
    show('#countdown', false);
  }

  const chunks = [];
  const opts = { videoBitsPerSecond: 8_000_000, videoKeyFrameIntervalDuration: 1000 };
  if (state.mime) opts.mimeType = state.mime;
  const rec = new MediaRecorder(state.stream, opts);
  state.recorder = rec;
  rec.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
  const stopped = new Promise((r) => { rec.onstop = r; });
  rec.start(1000);
  setPhase('recording');
  show('#recBadge', true); show('#recBar', true);
  const t0 = performance.now();
  const tick = setInterval(() => {
    const el = (performance.now() - t0) / 1000;
    $('#recLeft').textContent = Math.max(0, Math.ceil(duration - el));
    $('#recFill').style.width = `${Math.min(100, (el / duration) * 100)}%`;
  }, 100);
  await wait(duration * 1000);
  clearInterval(tick);
  if (rec.state === 'recording') rec.stop();
  await stopped;
  show('#recBadge', false); show('#recBar', false);
  if (state.cancelled) return;
  navigator.vibrate?.([60, 60, 60]);

  const mime = (rec.mimeType || state.mime || 'video/webm').split(';')[0];
  const blob = new Blob(chunks, { type: mime });
  await idb.put('pending', { id: takeId, blob, mime, settings: state.settings, createdAt: Date.now() }).catch(() => {});
  state.takeId = null;
  setPhase('ready', { doneTakeId: takeId }); // il telefono è subito pronto per la ripresa successiva
  flushPending();
}

/* ------------------------------------------------------------ invio alla regia */

/* Invio a pezzi da 256 KB con conferma di ogni pezzo: se il collegamento cade,
   alla riconnessione la regia dice quali pezzi le mancano e si riparte da lì. */
// pochi dati in viaggio alla volta: un canale intasato fa cadere il collegamento
const CHUNK = 128 * 1024;
const WINDOW = 4; // pezzi in viaggio contemporaneamente
const haveWaiters = new Map();
let xfer = null;
net.on('raw-have', (m) => haveWaiters.get(m?.takeId)?.(m.missing || []));
net.on('chunk-ack', (m) => { if (xfer && m?.takeId === xfer.takeId) xfer.ack(m.i); });

async function sendRaw(item, onProgress) {
  const peer = state.regia;
  const total = Math.max(1, Math.ceil(item.blob.size / CHUNK));
  const missing = await new Promise((resolve, reject) => {
    const t = setTimeout(() => { haveWaiters.delete(item.id); reject(new Error('La regia non risponde')); }, 15000);
    haveWaiters.set(item.id, (m) => { clearTimeout(t); haveWaiters.delete(item.id); resolve(m); });
    net.send('raw-begin', { takeId: item.id, total, size: item.blob.size, mime: item.mime, settings: item.settings }, peer)
      .catch((e) => { clearTimeout(t); haveWaiters.delete(item.id); reject(e); });
  });
  let done = total - missing.length;
  const t0 = Date.now();
  let sentBytes = 0;
  onProgress(done / total, 0);
  if (!missing.length) return;
  await new Promise((resolve, reject) => {
    const queue = [...missing];
    const acked = new Set();
    let inflight = 0;
    let lastAck = Date.now();
    let over = false;
    const finish = (err) => {
      if (over) return;
      over = true;
      clearInterval(watch);
      xfer = null;
      err ? reject(err) : resolve();
    };
    const watch = setInterval(() => {
      if (state.regia !== peer) finish(new Error('Regia scollegata'));
      else if (Date.now() - lastAck > 20000) finish(new Error('Nessuna conferma dalla regia'));
    }, 1000);
    const pump = () => {
      while (!over && inflight < WINDOW && queue.length) {
        const i = queue.shift();
        inflight++;
        const part = item.blob.slice(i * CHUNK, (i + 1) * CHUNK);
        sentBytes += part.size;
        net.sendBlob('raw-chunk', part, { takeId: item.id, i }, peer).catch(() => finish(new Error('Invio interrotto')));
      }
    };
    xfer = {
      takeId: item.id,
      ack(i) {
        if (over || acked.has(i)) return;
        acked.add(i);
        inflight--;
        done++;
        lastAck = Date.now();
        onProgress(done / total, sentBytes / Math.max(0.5, (Date.now() - t0) / 1000));
        if (done >= total) finish(); else pump();
      },
    };
    pump();
  });
}

const ackWaiters = new Map();
const waitAck = (takeId, ms) => new Promise((resolve) => {
  const t = setTimeout(() => { ackWaiters.delete(takeId); resolve(false); }, ms);
  ackWaiters.set(takeId, () => { clearTimeout(t); ackWaiters.delete(takeId); resolve(true); });
});

async function flushPending() {
  if (state.sending) return;
  state.sending = true;
  try {
    for (;;) {
      const pending = (await idb.all('pending').catch(() => [])).sort((a, b) => a.createdAt - b.createdAt);
      updatePendingNote(pending.length);
      if (!pending.length || !state.regia) break;
      const item = pending[0];
      show('#uploadBox', true);
      $('#uploadFill').style.width = '0%';
      $('#uploadLabel').textContent = `Invio alla regia… ${pending.length > 1 ? `(${pending.length} in coda)` : ''}`;
      sendStatus({ sending: item.id, pending: pending.length });
      const ackP = waitAck(item.id, 120_000);
      try {
        await sendRaw(item, (p, bps) => {
          $('#uploadFill').style.width = `${Math.round(p * 100)}%`;
          $('#uploadLabel').textContent = `Invio alla regia… ${Math.round(p * 100)}%${bps ? ` · ${(bps / 1e6).toFixed(1)} MB/s` : ''}`;
        });
      } catch {
        $('#uploadLabel').textContent = '⚠️ Collegamento interrotto: riprendo da dove ero appena la regia torna';
        await new Promise((r) => setTimeout(r, 3000));
        continue;
      }
      $('#uploadLabel').textContent = 'Conferma dalla regia…';
      if (!(await ackP)) { await new Promise((r) => setTimeout(r, 2000)); continue; }
    }
  } finally {
    state.sending = false;
    const left = (await idb.all('pending').catch(() => [])).length;
    show('#uploadBox', left > 0 && !!state.regia);
    if (!left && state.phase === 'ready') { msg('✅ Video inviato · pronto'); setTimeout(() => { if (state.phase === 'ready') msg(''); }, 3000); }
    sendStatus({ pending: left });
  }
}

function updatePendingNote(n) {
  $('#pendingNote').textContent = n ? `📦 ${n} video salvati su questo telefono in attesa di invio` : '';
}
idb.all('pending').then((p) => updatePendingNote(p.length)).catch(() => {});

/* ------------------------------------------------------------ avvio */

async function initBattery() {
  try {
    const b = await navigator.getBattery?.();
    if (!b) return;
    const upd = () => {
      state.battery = { level: Math.round(b.level * 100), charging: b.charging };
      $('#battery').textContent = `🔋 ${state.battery.level}%${b.charging ? '⚡' : ''}`;
      sendStatus();
    };
    b.addEventListener('levelchange', upd); b.addEventListener('chargingchange', upd); upd();
  } catch { /* iPhone: non disponibile */ }
}

$('#startBtn').addEventListener('click', async () => {
  $('#startErr').textContent = '';
  try {
    await goFullscreen();
    try { await screen.orientation?.lock?.('portrait'); } catch { /* solo Android */ }
    await openCamera();
    keepAwake();
    $('#startOverlay').classList.add('hidden');
    show('#flipBtn', true);
    setPhase('ready');
    initBattery();
    flushPending();
  } catch (err) {
    $('#startErr').textContent = err.message || String(err);
  }
});

$('#flipBtn').addEventListener('click', async (e) => {
  e.stopPropagation();
  if (state.phase !== 'ready') return;
  state.facing = state.facing === 'environment' ? 'user' : 'environment';
  try { await openCamera(); sendStatus(); } catch (err) { msg(err.message); }
});

async function reviveCamera() {
  try { await openCamera(); setPhase('ready'); } catch (e) { msg(e.message); }
}
document.addEventListener('click', () => {
  if (state.phase === 'error' && $('#startOverlay').classList.contains('hidden')) reviveCamera();
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !state.stream) return;
  const live = state.stream.getVideoTracks()[0]?.readyState === 'live';
  if (!live && ['ready', 'error'].includes(state.phase)) reviveCamera();
});
setInterval(sendStatus, 3000); // battito: la regia vede sempre lo stato aggiornato

// dopo un aggiornamento automatico riattiva da sola la fotocamera (se il browser lo consente)
try {
  if (sessionStorage.getItem('vb-autostart')) { sessionStorage.removeItem('vb-autostart'); $('#startBtn').click(); }
} catch { /* */ }
