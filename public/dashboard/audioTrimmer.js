/**
 * Trimmer audio stile Instagram Stories.
 *
 * - La finestra da 15 s resta fissa al centro; si trascina la forma d'onda
 *   sotto di essa (mouse, touch o trackpad) per scegliere il pezzo del brano.
 * - Barra panoramica sotto: posizione del pezzo nell'intero brano (click = salto).
 * - ▶ Ascolta: riproduce in loop solo il pezzo scelto, con fade-in/out come nel video finale.
 * - Linea tratteggiata: dove finirà il video con il preset attuale (se più corto di 15 s).
 * - "Usa questo pezzo" salva l'inizio sul brano e sull'evento (audioOffset → FFmpeg -ss).
 *
 * Tastiera (con il trimmer a fuoco): ←/→ sposta di 0.5 s (Shift = 5 s), Spazio = play/stop.
 */
import { esc, toast } from '/shared/ui.js';

export const CLIP_SECONDS = 15;
const PEAKS_PER_SEC = 40;
const FADE = 0.5;

const fmt = (t) => {
  t = Math.max(0, t);
  const m = Math.floor(t / 60);
  const s = (t - m * 60).toFixed(1).padStart(4, '0');
  return `${m}:${s}`;
};

const cache = new Map(); // url → { buffer, peaks }
let ctx = null;
const audioCtx = () => (ctx ||= new (window.AudioContext || window.webkitAudioContext)());

async function loadAudio(url) {
  if (cache.has(url)) return cache.get(url);
  const buf = await (await fetch(url)).arrayBuffer();
  const buffer = await audioCtx().decodeAudioData(buf);
  // picchi (max assoluto) a PEAKS_PER_SEC campioni al secondo, su tutti i canali
  const n = Math.ceil(buffer.duration * PEAKS_PER_SEC);
  const peaks = new Float32Array(n);
  const step = buffer.sampleRate / PEAKS_PER_SEC;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < n; i++) {
      let max = 0;
      const end = Math.min(data.length, Math.floor((i + 1) * step));
      for (let j = Math.floor(i * step); j < end; j += 8) { const v = Math.abs(data[j]); if (v > max) max = v; }
      if (max > peaks[i]) peaks[i] = max;
    }
  }
  let top = 0;
  for (const p of peaks) if (p > top) top = p;
  if (top > 0) for (let i = 0; i < n; i++) peaks[i] /= top;
  const entry = { buffer, peaks };
  cache.set(url, entry);
  return entry;
}

/**
 * Monta il trimmer nel container.
 * @param {HTMLElement} el
 * @param {object} opts { asset, start, videoDuration, onSave(start) }
 * @returns {{ destroy(), setVideoDuration(d) }}
 */
export function mountTrimmer(el, { asset, start = 0, videoDuration = null, onSave }) {
  let offset = start;
  let duration = asset.duration || 0;
  let peaks = null;
  let buffer = null;
  let playing = null; // { src, gain, t0 }
  let raf = null;
  let vDur = videoDuration;

  el.classList.remove('hidden');
  el.tabIndex = 0;
  el.innerHTML = `
    <div class="trim-head">
      <span class="trim-title">✂️ ${esc(asset.name)}</span>
      <span class="muted">Trascina la forma d'onda per scegliere ${CLIP_SECONDS}s</span>
    </div>
    <div class="trim-canvas-wrap"><canvas></canvas><div class="trim-window"></div></div>
    <div class="trim-overview"><div></div></div>
    <div class="trim-times">
      <span>Inizio <b class="t-start">0:00.0</b></span>
      <span class="t-video"></span>
      <span>Fine <b class="t-end">0:15.0</b> / <span class="t-total">–</span></span>
    </div>
    <div class="trim-actions">
      <button type="button" class="btn small b-back">« 5s</button>
      <button type="button" class="btn small b-play">▶ Ascolta</button>
      <button type="button" class="btn small b-fwd">5s »</button>
      <span class="spacer"></span>
      <button type="button" class="btn small ghost b-reset">Dall'inizio</button>
      <button type="button" class="btn primary small b-save">✔ Usa questo pezzo</button>
    </div>`;

  const wrap = el.querySelector('.trim-canvas-wrap');
  const canvas = el.querySelector('canvas');
  const win = el.querySelector('.trim-window');
  const overview = el.querySelector('.trim-overview');
  const q = (s) => el.querySelector(s);

  const clipLen = () => Math.min(CLIP_SECONDS, duration || CLIP_SECONDS);
  const maxOffset = () => Math.max(0, duration - clipLen());
  const clamp = (v) => Math.min(maxOffset(), Math.max(0, v));

  // geometria: la finestra occupa il 50% centrale del canvas
  function geom() {
    const w = canvas.clientWidth;
    const winW = w * 0.5;
    const pps = winW / clipLen();          // pixel per secondo
    const winX = (w - winW) / 2;
    return { w, h: canvas.clientHeight, winW, winX, pps };
  }

  function draw() {
    const dpr = window.devicePixelRatio || 1;
    const { w, h, winX, winW, pps } = geom();
    if (canvas.width !== Math.round(w * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    win.style.left = `${winX}px`;
    win.style.width = `${winW}px`;

    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#ff3d7f';
    if (!peaks) {
      g.fillStyle = '#ffffff55'; g.font = '13px system-ui'; g.textAlign = 'center';
      g.fillText('Caricamento forma d\'onda…', w / 2, h / 2 + 4);
    } else {
      // barre stile Instagram: 3px ogni 5px
      const barW = 3, gap = 2;
      const tAtX = (x) => offset + (x - winX) / pps;
      for (let x = 0; x < w; x += barW + gap) {
        const t = tAtX(x);
        if (t < 0 || t > duration) continue;
        const i = Math.floor(t * PEAKS_PER_SEC);
        const v = Math.max(0.06, peaks[i] || 0);
        const bh = v * (h - 22);
        const inside = x >= winX && x + barW <= winX + winW;
        g.fillStyle = inside ? '#ffffff' : '#ffffff40';
        g.beginPath();
        if (g.roundRect) g.roundRect(x, (h - bh) / 2, barW, bh, 1.5);
        else g.rect(x, (h - bh) / 2, barW, bh);
        g.fill();
      }
      // fine del video stimata
      if (vDur && vDur < clipLen()) {
        const x = winX + vDur * pps;
        g.strokeStyle = accent; g.setLineDash([4, 4]); g.lineWidth = 2;
        g.beginPath(); g.moveTo(x, 6); g.lineTo(x, h - 6); g.stroke(); g.setLineDash([]);
      }
      // testina di riproduzione
      if (playing) {
        const el2 = (audioCtx().currentTime - playing.t0) % clipLen();
        const x = winX + el2 * pps;
        g.fillStyle = accent;
        g.fillRect(x - 1, 4, 2, h - 8);
      }
    }
    // testi
    q('.t-start').textContent = fmt(offset);
    q('.t-end').textContent = fmt(offset + clipLen());
    q('.t-total').textContent = duration ? fmt(duration) : '–';
    q('.t-video').textContent = vDur ? `video ≈ ${vDur.toFixed(1)}s${vDur > clipLen() ? ' (la musica prosegue oltre il pezzo)' : ''}` : '';
    const bar = overview.firstElementChild;
    bar.style.left = `${duration ? (offset / duration) * 100 : 0}%`;
    bar.style.width = `${duration ? Math.max(1.5, (clipLen() / duration) * 100) : 100}%`;
  }

  function setOffset(v, { restart = true } = {}) {
    offset = clamp(v);
    draw();
    if (restart && playing) play();
  }

  /* ---- riproduzione del pezzo con fade come nel video finale ---- */
  function stop() {
    if (!playing) return;
    try { playing.src.stop(); } catch { /* */ }
    playing = null;
    cancelAnimationFrame(raf);
    q('.b-play').textContent = '▶ Ascolta';
    draw();
  }
  function play() {
    if (!buffer) return;
    stop();
    const ac = audioCtx();
    ac.resume();
    const len = clipLen();
    const src = ac.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    src.loopStart = offset;
    src.loopEnd = offset + len;
    const gain = ac.createGain();
    // fade in/out ripetuti ad ogni giro del loop
    const t0 = ac.currentTime + 0.05;
    for (let k = 0; k < 8; k++) {
      const s = t0 + k * len;
      gain.gain.setValueAtTime(0, s);
      gain.gain.linearRampToValueAtTime(1, s + FADE);
      gain.gain.setValueAtTime(1, s + len - FADE);
      gain.gain.linearRampToValueAtTime(0, s + len);
    }
    src.connect(gain).connect(ac.destination);
    src.start(t0, offset);
    src.stop(t0 + len * 8);
    src.onended = () => { if (playing?.src === src) stop(); };
    playing = { src, t0 };
    q('.b-play').textContent = '⏸ Stop';
    const loop = () => { draw(); raf = requestAnimationFrame(loop); };
    loop();
  }

  /* ---- interazione ---- */
  let drag = null;
  wrap.addEventListener('pointerdown', (e) => {
    drag = { x: e.clientX, start: offset };
    wrap.setPointerCapture(e.pointerId);
    wrap.classList.add('dragging');
  });
  wrap.addEventListener('pointermove', (e) => {
    if (!drag) return;
    setOffset(drag.start - (e.clientX - drag.x) / geom().pps, { restart: false });
  });
  const endDrag = () => { if (drag) { drag = null; wrap.classList.remove('dragging'); if (playing) play(); } };
  wrap.addEventListener('pointerup', endDrag);
  wrap.addEventListener('pointercancel', endDrag);
  wrap.addEventListener('wheel', (e) => {
    e.preventDefault();
    setOffset(offset + (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) / geom().pps);
  }, { passive: false });
  overview.addEventListener('click', (e) => {
    const r = overview.getBoundingClientRect();
    setOffset(((e.clientX - r.left) / r.width) * duration - clipLen() / 2);
  });
  el.addEventListener('keydown', (e) => {
    if (e.target !== el) return;
    if (e.key === 'ArrowLeft') { e.preventDefault(); setOffset(offset - (e.shiftKey ? 5 : 0.5)); }
    if (e.key === 'ArrowRight') { e.preventDefault(); setOffset(offset + (e.shiftKey ? 5 : 0.5)); }
    if (e.code === 'Space') { e.preventDefault(); e.stopPropagation(); playing ? stop() : play(); }
  });
  q('.b-back').addEventListener('click', () => setOffset(offset - 5));
  q('.b-fwd').addEventListener('click', () => setOffset(offset + 5));
  q('.b-reset').addEventListener('click', () => setOffset(0));
  q('.b-play').addEventListener('click', () => (playing ? stop() : play()));
  q('.b-save').addEventListener('click', async () => {
    try {
      await onSave?.(Number(offset.toFixed(2)), clipLen());
      toast(`🎵 Pezzo salvato: ${fmt(offset)} → ${fmt(offset + clipLen())}`, 'ok');
    } catch (err) { toast(err.message, 'err'); }
  });

  const ro = new ResizeObserver(() => draw());
  ro.observe(wrap);
  draw();

  loadAudio(asset.url).then((a) => {
    buffer = a.buffer;
    peaks = a.peaks;
    duration = a.buffer.duration;
    offset = clamp(offset);
    draw();
  }).catch(() => toast('Impossibile decodificare il brano nel browser', 'err'));

  return {
    destroy() { stop(); ro.disconnect(); el.innerHTML = ''; el.classList.add('hidden'); },
    setVideoDuration(d) { vDur = d; draw(); },
    get assetId() { return asset.id; },
  };
}
