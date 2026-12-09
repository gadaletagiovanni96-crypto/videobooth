/**
 * Montaggio video direttamente nel browser della regia (tablet o computer), senza server.
 * Usa WebCodecs (codifica hardware del dispositivo) tramite la libreria Mediabunny.
 *
 *   grezzo (.mp4 iPhone / .mp4 o .webm Android, qualsiasi rotazione e risoluzione)
 *   → ritaglio 9:16 1080×1920 (rotazione automatica)
 *   → speed ramping (ogni fotogramma d'uscita pesca il fotogramma sorgente giusto:
 *     lo slow-mo usa i fotogrammi reali a 60 fps, il reverse li legge all'indietro)
 *   → cornice PNG sovrapposta
 *   → musica dal punto scelto nel trimmer, tagliata sulla durata finale con fade in/out
 *   → MP4 H.264 + AAC, 30 fps, "fast start" (pronto per i social)
 */
import {
  Input, BlobSource, ALL_FORMATS, CanvasSink, Output, Mp4OutputFormat, BufferTarget,
  CanvasSource, AudioBufferSource, Quality, canEncodeVideo, canEncodeAudio,
} from '../../vendor/media.js';

export const W = 1080;
export const H = 1920;
export const FPS = 30;
const SR = 48000;
const FADE = 0.5;
const VIDEO_BITRATE = 10_000_000;
const AUDIO_BITRATE = 192_000;
const REVERSE_CHUNK = 10; // fotogrammi tenuti in memoria alla volta durante il reverse

/* ------------------------------------------------------------ capacità del browser */

let codecsP = null;
export function detectCodecs() {
  codecsP ||= (async () => {
    if (typeof VideoEncoder === 'undefined') {
      throw new Error('Questo browser non può montare i video (WebCodecs assente). Aggiorna iPadOS/iOS o usa Chrome/Edge aggiornati.');
    }
    let video = null;
    for (const c of ['avc', 'hevc', 'vp9']) {
      if (await canEncodeVideo(c, { width: W, height: H, frameRate: FPS, quality: new Quality({ bitrate: VIDEO_BITRATE }) })) { video = c; break; }
    }
    if (!video) throw new Error('Il dispositivo non riesce a codificare video 1080×1920.');
    let audio = null;
    const aacOk = () => canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: SR, quality: new Quality({ bitrate: AUDIO_BITRATE }) });
    if (await aacOk()) audio = 'aac';
    else {
      try { (await import('../../vendor/aac.js')).registerAacEncoder(); if (await aacOk()) audio = 'aac'; } catch { /* */ }
    }
    if (!audio && (await canEncodeAudio('opus', { numberOfChannels: 2, sampleRate: SR }))) audio = 'opus';
    return { video, audio };
  })();
  return codecsP;
}

/* ------------------------------------------------------------ timeline speed ramp */

/**
 * Per ogni fotogramma d'uscita (30 fps) calcola il tempo del fotogramma sorgente.
 * Restituisce { frames: [{ src, seg }], segments, duration }.
 */
export function buildTimeline(preset, srcDur) {
  const segs = preset.segments
    .map((s) => ({ start: s.from * srcDur, end: Math.min(srcDur, s.to * srcDur), speed: s.speed > 0 ? s.speed : 1, reverse: !!s.reverse }))
    .filter((s) => s.end - s.start >= 0.05);
  if (!segs.length) segs.push({ start: 0, end: srcDur, speed: 1, reverse: false });
  let acc = 0;
  for (const s of segs) { s.outStart = acc; s.outLen = (s.end - s.start) / s.speed; acc += s.outLen; }
  const n = Math.max(1, Math.round(acc * FPS));
  const frames = [];
  let si = 0;
  for (let k = 0; k < n; k++) {
    const t = (k + 0.5) / FPS; // centro del fotogramma
    while (si < segs.length - 1 && t >= segs[si].outStart + segs[si].outLen) si++;
    const s = segs[si];
    const local = Math.min(s.outLen, Math.max(0, t - s.outStart)) * s.speed;
    const src = s.reverse ? s.end - local : s.start + local;
    frames.push({ src: Math.min(srcDur - 0.001, Math.max(0, src)), seg: si });
  }
  return { frames, segments: segs, duration: n / FPS };
}

/* ------------------------------------------------------------ audio */

const decodedCache = new WeakMap();
async function decodeMusic(blob) {
  if (!decodedCache.has(blob)) {
    const ctx = new OfflineAudioContext(2, 1, SR);
    decodedCache.set(blob, ctx.decodeAudioData(await blob.arrayBuffer()));
  }
  return decodedCache.get(blob);
}

/** Traccia stereo 48 kHz lunga esattamente `dur` secondi: musica dall'offset, in loop se corta, con fade */
export async function buildAudio(musicBlob, offset, dur) {
  const ctx = new OfflineAudioContext(2, Math.ceil(dur * SR), SR);
  if (musicBlob) {
    const buf = await decodeMusic(musicBlob);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const fade = Math.min(FADE, dur / 4);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, 0);
    g.gain.linearRampToValueAtTime(1, fade);
    g.gain.setValueAtTime(1, Math.max(fade, dur - fade));
    g.gain.linearRampToValueAtTime(0, dur);
    src.connect(g).connect(ctx.destination);
    src.start(0, Math.min(Math.max(0, offset || 0), Math.max(0, buf.duration - 0.05)));
  }
  return ctx.startRendering();
}

/* ------------------------------------------------------------ montaggio */

/**
 * @param {object} o
 *   raw        Blob del video grezzo
 *   preset     preset di speed ramping
 *   overlay    Blob PNG della cornice (opzionale)
 *   music      Blob MP3 (opzionale; se assente traccia muta)
 *   musicStart secondi di inizio del brano (scelti nel trimmer)
 *   onProgress (0..1)
 * @returns {Promise<{ blob, thumb, duration, sourceDuration, codecs }>}
 */
export async function renderTake({ raw, preset, overlay, music, musicStart = 0, onProgress = () => {} }) {
  const codecs = await detectCodecs();
  const input = new Input({ source: new BlobSource(raw), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('Il file ricevuto non contiene video');
    if (!(await track.canDecode())) throw new Error(`Questo dispositivo non sa leggere il video del telefono (${track.codec || 'codec sconosciuto'})`);
    const first = await track.getFirstTimestamp();
    const srcDur = (await track.computeDuration()) - first;
    if (!(srcDur > 0.3)) throw new Error('Video troppo corto o vuoto');

    const { frames, segments, duration } = buildTimeline(preset, srcDur);
    const sink = new CanvasSink(track, { width: W, height: H, fit: 'cover', poolSize: 0 });

    const out = document.createElement('canvas');
    out.width = W; out.height = H;
    const ctx = out.getContext('2d', { alpha: false });
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);
    const overlayImg = overlay ? await createImageBitmap(overlay) : null;

    const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
    const videoSource = new CanvasSource(out, { codec: codecs.video, quality: new Quality({ bitrate: VIDEO_BITRATE }), keyFrameInterval: 1 });
    output.addVideoTrack(videoSource, { frameRate: FPS });
    let audioSource = null;
    if (codecs.audio) {
      audioSource = new AudioBufferSource({ codec: codecs.audio, quality: new Quality({ bitrate: AUDIO_BITRATE }) });
      output.addAudioTrack(audioSource);
    }
    await output.start();

    let k = 0;
    let thumb = null;
    const thumbAt = Math.min(frames.length - 1, FPS); // ~1 s
    const emit = async (canvas) => {
      if (canvas) ctx.drawImage(canvas, 0, 0, W, H);
      if (overlayImg) ctx.drawImage(overlayImg, 0, 0, W, H);
      await videoSource.add(k / FPS, 1 / FPS);
      if (k === thumbAt) thumb = await makeThumb(out);
      k++;
      if (k % 5 === 0) onProgress(0.9 * (k / frames.length));
    };

    // raggruppa i fotogrammi per segmento (avanti: lettura sequenziale; reverse: a blocchi all'indietro)
    for (let si = 0; si < segments.length; si++) {
      const times = frames.filter((f) => f.seg === si).map((f) => f.src + first);
      if (!segments[si].reverse) {
        for await (const wc of sink.canvasesAtTimestamps(times)) await emit(wc?.canvas);
      } else {
        for (let i = 0; i < times.length; i += REVERSE_CHUNK) {
          const chunk = times.slice(i, i + REVERSE_CHUNK); // tempi decrescenti
          const asc = [...chunk].reverse();
          const got = [];
          for await (const wc of sink.canvasesAtTimestamps(asc)) got.push(wc?.canvas);
          for (let j = got.length - 1; j >= 0; j--) await emit(got[j]);
        }
      }
    }

    if (audioSource) await audioSource.add(await buildAudio(music, musicStart, duration));
    onProgress(0.95);
    await output.finalize();
    onProgress(1);
    overlayImg?.close?.();
    return {
      blob: new Blob([output.target.buffer], { type: 'video/mp4' }),
      thumb,
      duration,
      sourceDuration: srcDur,
      codecs,
    };
  } finally {
    input.dispose?.();
  }
}

function makeThumb(src) {
  const c = document.createElement('canvas');
  c.width = 270; c.height = 480;
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  return new Promise((res) => c.toBlob((b) => res(b), 'image/jpeg', 0.8));
}
