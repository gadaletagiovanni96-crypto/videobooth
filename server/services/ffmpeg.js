'use strict';
/**
 * Pipeline FFmpeg in 2 stadi:
 *
 *  STADIO 1 – Normalizzazione (mezzanine)
 *    raw (.mp4 iOS / .webm Android, VFR, rotazione nei metadati, risoluzione varia)
 *    → H.264 1080x1920 CFR 60fps, senza audio, qualità quasi-lossless.
 *    Serve a: (a) avere una durata affidabile (le webm di MediaRecorder spesso non
 *    la dichiarano), (b) conservare 60 fps reali così lo slow-mo 0.5x resta fluido
 *    a 30 fps finali, (c) auto-rotazione + crop 9:16 centrato.
 *
 *  STADIO 2 – Montaggio
 *    speed ramping (trim+setpts+reverse+concat) → fps 30 → overlay PNG →
 *    musica tagliata sulla durata finale con fade in/out → MP4 H.264 yuv420p faststart.
 */
const { spawn } = require('child_process');
const cfg = require('../config');

const R = cfg.render;
const n3 = (x) => Number(x).toFixed(3);

/* ------------------------------------------------------------------ utils */

function run(bin, args, { onProgress, expectedDuration } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true });
    let stderr = '';
    let stdoutBuf = '';
    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk;
      const lines = stdoutBuf.split('\n');
      stdoutBuf = lines.pop();
      for (const line of lines) {
        const m = line.match(/^out_time_us=(\d+)/);
        if (m && onProgress && expectedDuration > 0) {
          onProgress(Math.min(1, Number(m[1]) / 1e6 / expectedDuration));
        }
      }
    });
    child.stderr.on('data', (c) => { stderr = (stderr + c).slice(-4000); });
    child.on('error', (err) => reject(new Error(`Impossibile avviare ${bin}: ${err.message}`)));
    child.on('close', (code) => {
      if (code === 0) resolve({ stderr });
      else reject(new Error(`${bin} exit ${code}: ${stderr.trim().split('\n').slice(-6).join(' | ')}`));
    });
  });
}

async function probe(file) {
  return new Promise((resolve, reject) => {
    const child = spawn(cfg.FFPROBE_PATH, [
      '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file,
    ], { windowsHide: true });
    let out = '';
    child.stdout.on('data', (c) => { out += c; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`ffprobe exit ${code}`));
      try {
        const j = JSON.parse(out);
        const v = (j.streams || []).find((s) => s.codec_type === 'video');
        resolve({
          duration: Number(j.format?.duration) || Number(v?.duration) || null,
          width: v?.width, height: v?.height, avgFrameRate: v?.avg_frame_rate, codec: v?.codec_name,
        });
      } catch (e) { reject(e); }
    });
  });
}

async function checkFfmpeg() {
  try {
    const child = spawn(cfg.FFMPEG_PATH, ['-version'], { windowsHide: true });
    let out = '';
    child.stdout.on('data', (c) => { out += c; });
    const code = await new Promise((res) => { child.on('close', res); child.on('error', () => res(-1)); });
    return code === 0 ? out.split('\n')[0] : null;
  } catch { return null; }
}

/* --------------------------------------------------------- stadio 1 */

function normalizeArgs(input, output) {
  const { width: W, height: H, mezzanineFps } = R;
  return [
    '-y', '-hide_banner', '-nostats', '-loglevel', 'error', '-progress', 'pipe:1',
    '-fflags', '+genpts',
    '-i', input,
    '-map', '0:v:0', '-an', '-sn', '-dn',
    '-vf', `scale=${W}:${H}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W}:${H},setsar=1,fps=${mezzanineFps}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '12', '-pix_fmt', 'yuv420p',
    output,
  ];
}

/* --------------------------------------------------------- stadio 2 */

/**
 * Costruisce il filtergraph dello speed ramping.
 * Restituisce { graph, outLabel, duration } dove duration è la durata finale esatta.
 */
function buildSpeedRamp(preset, inDuration, inLabel = '0:v') {
  const segs = preset.segments
    .map((s) => ({
      start: Math.max(0, s.from * inDuration),
      end: Math.min(inDuration, s.to * inDuration),
      speed: s.speed > 0 ? s.speed : 1,
      reverse: !!s.reverse,
    }))
    .filter((s) => s.end - s.start >= 0.05);
  if (!segs.length) segs.push({ start: 0, end: inDuration, speed: 1, reverse: false });

  const parts = [];
  const pre = preset.sourceFps ? `fps=${preset.sourceFps},` : '';
  const n = segs.length;
  parts.push(`[${inLabel}]${pre}${n > 1 ? `split=${n}${segs.map((_, i) => `[s${i}]`).join('')}` : 'null[s0]'}`);

  let duration = 0;
  segs.forEach((s, i) => {
    const chain = [`trim=start=${n3(s.start)}:end=${n3(s.end)}`, 'setpts=PTS-STARTPTS'];
    if (s.reverse) chain.push('reverse');
    if (s.speed !== 1) chain.push(`setpts=(PTS-STARTPTS)/${s.speed}`);
    else if (s.reverse) chain.push('setpts=PTS-STARTPTS');
    parts.push(`[s${i}]${chain.join(',')}[v${i}]`);
    duration += (s.end - s.start) / s.speed;
  });

  if (n > 1) parts.push(`${segs.map((_, i) => `[v${i}]`).join('')}concat=n=${n}:v=1:a=0[ramp]`);
  else parts.push('[v0]null[ramp]');

  return { graph: parts.join(';\n'), outLabel: 'ramp', duration };
}

/**
 * Argomenti completi dello stadio 2.
 * @param {object} o
 *   input       mezzanine mp4
 *   output      mp4 finale
 *   inDuration  durata (s) del mezzanine
 *   preset      preset di speed ramping
 *   overlay     path PNG 9:16 (opzionale)
 *   audio       path MP3 (opzionale) – se assente viene inserita una traccia muta
 *   audioOffset secondi da saltare all'inizio del brano
 */
function composeArgs(o) {
  const { width: W, height: H, fps, crf, preset: x264preset, audioFade, audioBitrate } = R;
  const ramp = buildSpeedRamp(o.preset, o.inDuration);
  const D = ramp.duration;
  const fade = Math.min(audioFade, D / 4);

  const args = ['-y', '-hide_banner', '-nostats', '-loglevel', 'error', '-progress', 'pipe:1'];
  args.push('-i', o.input); // [0] video
  let idx = 1;
  let ovIdx = null;
  if (o.overlay) { args.push('-loop', '1', '-framerate', String(fps), '-i', o.overlay); ovIdx = idx++; }
  let auIdx;
  if (o.audio) {
    args.push('-stream_loop', '-1');                     // loop se il brano è più corto del video
    if (o.audioOffset > 0) args.push('-ss', n3(o.audioOffset));
    args.push('-i', o.audio);
  } else {
    args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000');
  }
  auIdx = idx++;

  const g = [ramp.graph];
  g.push(`[ramp]fps=${fps},format=yuv420p[base]`);
  if (ovIdx !== null) {
    g.push(`[${ovIdx}:v]scale=${W}:${H},format=rgba[ovl]`);
    g.push('[base][ovl]overlay=0:0:shortest=1:format=auto,format=yuv420p[vout]');
  } else {
    g.push('[base]null[vout]');
  }
  const afade = o.audio
    ? `,afade=t=in:st=0:d=${n3(fade)},afade=t=out:st=${n3(D - fade)}:d=${n3(fade)}`
    : '';
  g.push(`[${auIdx}:a]atrim=0:${n3(D)},asetpts=N/SR/TB,aformat=sample_rates=48000:channel_layouts=stereo${afade}[aout]`);

  args.push(
    '-filter_complex', g.join(';\n'),
    '-map', '[vout]', '-map', '[aout]',
    '-t', n3(D),
    '-c:v', 'libx264', '-preset', x264preset, '-crf', String(crf),
    '-profile:v', 'high', '-level:v', '4.2', '-pix_fmt', 'yuv420p', '-r', String(fps),
    '-c:a', 'aac', '-b:a', audioBitrate, '-ar', '48000', '-ac', '2',
    '-movflags', '+faststart',
    o.output,
  );
  return { args, duration: D };
}

function thumbnailArgs(input, output, at) {
  return ['-y', '-hide_banner', '-loglevel', 'error', '-ss', n3(at), '-i', input,
    '-frames:v', '1', '-vf', 'scale=360:-2', '-q:v', '4', output];
}

/**
 * Pipeline completa. onProgress(0..1, stage)
 */
async function render({ rawPath, mezzPath, finalPath, thumbPath, preset, overlay, audio, audioOffset, expectedDuration, onProgress }) {
  const p = onProgress || (() => {});
  // Stadio 1 (peso 30%)
  p(0, 'normalize');
  await run(cfg.FFMPEG_PATH, normalizeArgs(rawPath, mezzPath), {
    expectedDuration: expectedDuration || 10,
    onProgress: (x) => p(x * 0.3, 'normalize'),
  });
  const info = await probe(mezzPath);
  if (!info.duration || info.duration < 0.3) throw new Error('Video sorgente vuoto o troppo corto');

  // Stadio 2 (peso 65%)
  const { args, duration } = composeArgs({
    input: mezzPath, output: finalPath, inDuration: info.duration, preset, overlay, audio, audioOffset,
  });
  p(0.3, 'compose');
  await run(cfg.FFMPEG_PATH, args, { expectedDuration: duration, onProgress: (x) => p(0.3 + x * 0.65, 'compose') });

  // Thumbnail (5%)
  p(0.95, 'thumbnail');
  try { await run(cfg.FFMPEG_PATH, thumbnailArgs(finalPath, thumbPath, Math.min(1, duration / 2))); } catch { /* opzionale */ }
  p(1, 'done');
  return { duration, sourceDuration: info.duration, source: info };
}

module.exports = { run, probe, checkFfmpeg, normalizeArgs, buildSpeedRamp, composeArgs, thumbnailArgs, render };
