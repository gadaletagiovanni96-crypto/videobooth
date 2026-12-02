/**
 * Fotocamera (smartphone sul braccio 360).
 *  - getUserMedia posteriore, verticale 9:16, fps più alto supportato (ideale 60)
 *  - riceve `camera:start` → countdown → MediaRecorder per N secondi → stop
 *  - invio immediato del grezzo con XHR (progresso inoltrato via socket) e
 *    retry automatico finché il server non conferma la ricezione
 *  - Wake Lock + riconnessione automatica
 */
import { connect, deviceId } from '/shared/socket.js';
import { keepAwake, goFullscreen } from '/shared/wakelock.js';
import { $ } from '/shared/ui.js';

const state = {
  stream: null,
  settings: null,
  mime: null,
  phase: 'connecting', // connecting | ready | countdown | recording | uploading | error
  takeId: null,
  recorder: null,
  timers: [],
  cancelled: false,
  battery: null,
  pending: [], // upload non ancora confermati { takeId, blob }
};

const socket = connect('camera', () => ({
  deviceId: deviceId('camera'),
  label: navigator.userAgent.match(/\(([^;)]+)/)?.[1] || 'Smartphone',
  state: state.stream ? state.phase : 'connecting',
  takeId: state.takeId,
  settings: state.settings,
  battery: state.battery,
}));

/* ------------------------------------------------------------ UI helpers */

const show = (sel, on) => $(sel).classList.toggle('hidden', !on);
const msg = (t) => { $('#statusMsg').textContent = t || ''; };

function setPhase(phase, extra = {}) {
  state.phase = phase;
  socket.emit('camera:state', { state: phase, takeId: state.takeId, settings: state.settings, battery: state.battery, ...extra });
}

socket.on('connect', () => { $('#connDot').className = 'dot ok'; $('#connText').textContent = 'Connesso'; });
socket.on('disconnect', () => { $('#connDot').className = 'dot err'; $('#connText').textContent = 'Riconnessione…'; });
socket.on('connect_error', () => { $('#connDot').className = 'dot err'; $('#connText').textContent = 'Server non raggiungibile'; });
socket.on('camera:config', (c) => { $('#eventName').textContent = c ? `${c.eventName} · ${c.duration}s` : 'Nessun evento attivo'; });

/* ---------------------------------------------------------- fotocamera */

function pickMime() {
  const candidates = [
    'video/mp4;codecs=avc1.640028', // H.264 (Safari iOS, Chrome recenti)
    'video/mp4',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ];
  return candidates.find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';
}

async function openCamera() {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error(window.isSecureContext ? 'Fotocamera non supportata da questo browser'
      : 'Serve HTTPS: apri la pagina con https:// (vedi docs/SETUP-HTTPS.md)');
  }
  const base = {
    // verticale: chiediamo il lato lungo come altezza
    width: { ideal: 1080 },
    height: { ideal: 1920 },
    aspectRatio: { ideal: 9 / 16 },
    frameRate: { ideal: 60, max: 60 },
    resizeMode: 'none',
  };
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { ...base, facingMode: { exact: 'environment' } } });
  } catch {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { ...base, facingMode: 'environment' } });
  }
  const track = stream.getVideoTracks()[0];

  // Porta gli fps al massimo supportato (≤ 60)
  try {
    const caps = track.getCapabilities?.() || {};
    const maxFps = Math.min(60, caps.frameRate?.max || 30);
    await track.applyConstraints({ ...base, frameRate: { ideal: maxFps, min: Math.min(30, maxFps) } });
  } catch { /* alcuni device rifiutano: si tiene quanto ottenuto */ }

  state.stream = stream;
  $('#preview').srcObject = stream;
  updateSettings();
  track.addEventListener('ended', () => { msg('⚠️ Fotocamera interrotta: tocca per riattivare'); setPhase('error', { error: 'Fotocamera interrotta' }); });
}

function updateSettings() {
  const s = state.stream?.getVideoTracks()[0]?.getSettings() || {};
  state.mime = pickMime();
  state.settings = { width: s.width, height: s.height, fps: Math.round(s.frameRate || 0), mime: state.mime };
  $('#camInfo').textContent = `${s.width}×${s.height} @ ${Math.round(s.frameRate || 0)}fps`;
  if (s.width > s.height) msg('⚠️ Immagine orizzontale: blocca la rotazione in verticale (verrà ritagliata al centro)');
}

/* ---------------------------------------------------------- comandi */

socket.on('camera:start', (payload, ack) => {
  if (!state.stream) return ack({ ok: false, error: 'Fotocamera non attiva sul telefono' });
  if (state.phase !== 'ready') return ack({ ok: false, error: `Fotocamera occupata (${state.phase})` });
  if (!window.MediaRecorder) return ack({ ok: false, error: 'MediaRecorder non supportato' });
  ack({ ok: true });
  runTake(payload);
});

socket.on('camera:cancel', ({ takeId }) => {
  if (takeId !== state.takeId) return;
  state.cancelled = true;
  state.timers.forEach(clearTimeout);
  state.timers = [];
  if (state.recorder?.state === 'recording') state.recorder.stop();
  show('#countdown', false); show('#recBadge', false); show('#recBar', false);
  msg('Ripresa annullata');
  state.takeId = null;
  setPhase('ready');
});

const wait = (ms) => new Promise((r) => state.timers.push(setTimeout(r, ms)));

async function runTake({ takeId, countdown, duration }) {
  state.takeId = takeId;
  state.cancelled = false;
  msg('');

  // Countdown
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

  // Registrazione
  const chunks = [];
  const rec = new MediaRecorder(state.stream, { ...(state.mime ? { mimeType: state.mime } : {}), videoBitsPerSecond: 16_000_000 });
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

  const blob = new Blob(chunks, { type: (rec.mimeType || state.mime || 'video/webm').split(';')[0] });
  state.pending.push({ takeId, blob });
  await flushUploads();
}

/* ---------------------------------------------------------- upload */

function uploadOnce(item) {
  return new Promise((resolve, reject) => {
    const fd = new FormData();
    const ext = item.blob.type.includes('mp4') ? 'mp4' : 'webm';
    fd.append('settings', JSON.stringify(state.settings));
    fd.append('video', item.blob, `take-${item.takeId}.${ext}`);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/takes/${item.takeId}/raw`);
    xhr.timeout = 5 * 60 * 1000;
    let last = 0;
    xhr.upload.onprogress = (e) => {
      const pct = e.total ? (e.loaded / e.total) * 100 : 0;
      $('#uploadFill').style.width = `${pct}%`;
      $('#uploadLabel').textContent = `Invio al server… ${Math.round(pct)}%`;
      if (Date.now() - last > 200) { last = Date.now(); socket.emit('camera:upload-progress', { takeId: item.takeId, loaded: e.loaded, total: e.total }); }
    };
    xhr.onload = () => {
      if (xhr.status === 200) return resolve();
      let body = {}; try { body = JSON.parse(xhr.responseText); } catch { /* */ }
      if (xhr.status === 409 && body.alreadyReceived) return resolve();
      const err = new Error(body.error || `HTTP ${xhr.status}`);
      err.permanent = xhr.status === 404 || (xhr.status === 409);
      reject(err);
    };
    xhr.onerror = () => reject(new Error('Rete non disponibile'));
    xhr.ontimeout = () => reject(new Error('Timeout invio'));
    xhr.send(fd);
  });
}

let flushing = false;
async function flushUploads() {
  if (flushing) return;
  flushing = true;
  setPhase('uploading');
  show('#uploadBox', true);
  while (state.pending.length) {
    const item = state.pending[0];
    let attempt = 0;
    for (;;) {
      try {
        $('#uploadFill').style.width = '0%';
        await uploadOnce(item);
        break;
      } catch (err) {
        if (err.permanent) { msg(`Invio rifiutato: ${err.message}`); break; }
        attempt++;
        const delay = Math.min(15000, 1000 * 2 ** attempt);
        $('#uploadLabel').textContent = `⚠️ ${err.message} – nuovo tentativo tra ${Math.round(delay / 1000)}s`;
        await new Promise((r) => setTimeout(r, delay));
      }
    }
    state.pending.shift();
  }
  show('#uploadBox', false);
  flushing = false;
  state.takeId = null;
  msg('✅ Video inviato · pronto per la prossima ripresa');
  setTimeout(() => { if (state.phase === 'ready') msg(''); }, 4000);
  setPhase('ready');
}

window.addEventListener('beforeunload', (e) => { if (state.pending.length) { e.preventDefault(); e.returnValue = ''; } });

/* ---------------------------------------------------------- avvio */

async function initBattery() {
  try {
    const b = await navigator.getBattery?.();
    if (!b) return;
    const upd = () => {
      state.battery = { level: Math.round(b.level * 100), charging: b.charging };
      $('#battery').textContent = `🔋 ${state.battery.level}%${b.charging ? '⚡' : ''}`;
      socket.emit('camera:state', { state: state.phase, takeId: state.takeId, battery: state.battery });
    };
    b.addEventListener('levelchange', upd); b.addEventListener('chargingchange', upd); upd();
  } catch { /* Battery API non disponibile su iOS */ }
}

$('#startBtn').addEventListener('click', async () => {
  $('#startErr').textContent = '';
  try {
    await goFullscreen();
    try { await screen.orientation?.lock?.('portrait'); } catch { /* solo Android in fullscreen */ }
    await openCamera();
    keepAwake();
    $('#startOverlay').classList.add('hidden');
    setPhase('ready');
    initBattery();
  } catch (err) {
    $('#startErr').textContent = err.message || String(err);
  }
});

// Se la fotocamera si interrompe (es. app in background) un tocco la riattiva
document.addEventListener('click', async () => {
  if (state.phase === 'error' && $('#startOverlay').classList.contains('hidden')) {
    try { await openCamera(); setPhase('ready'); msg(''); } catch (e) { msg(e.message); }
  }
});
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'visible' || !state.stream) return;
  const live = state.stream.getVideoTracks()[0]?.readyState === 'live';
  if (!live && ['ready', 'error'].includes(state.phase)) {
    try { await openCamera(); setPhase('ready'); msg(''); } catch (e) { msg(e.message); }
  }
});
