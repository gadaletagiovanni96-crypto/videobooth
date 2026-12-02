'use strict';
/**
 * Test end-to-end della pipeline FFmpeg senza smartphone.
 * Genera sorgenti sintetiche (webm "Android" 60fps verticale, mp4 "iOS"
 * orizzontale con rotazione nei metadati), una cornice PNG trasparente e un MP3,
 * poi esegue tutti i preset e verifica il risultato con ffprobe.
 *
 *   npm run test:pipeline            -> tutti i preset
 *   npm run test:pipeline -- classic -> solo un preset
 *   PRINT=1 npm run test:pipeline    -> stampa anche i comandi FFmpeg completi
 */
const fs = require('fs');
const path = require('path');
const ff = require('../server/services/ffmpeg');
const { PRESETS } = require('../server/services/presets');
const cfg = require('../server/config');

const OUT = path.join(cfg.DATA_DIR, 'pipeline-test');
fs.mkdirSync(OUT, { recursive: true });
const f = (n) => path.join(OUT, n);
const B = cfg.FFMPEG_PATH;
const q = (a) => a.map((x) => (/[\s;\[\]=,:()]/.test(x) ? JSON.stringify(x) : x)).join(' ');

async function makeFixtures() {
  if (!fs.existsSync(f('android.webm'))) {
    await ff.run(B, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1080x1920:rate=60:duration=8',
      '-c:v', 'libvpx', '-b:v', '6M', '-deadline', 'realtime', '-cpu-used', '8', f('android.webm')]);
  }
  if (!fs.existsSync(f('ios.mp4'))) {
    await ff.run(B, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=1920x1080:rate=30:duration=6',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', f('ios_landscape.mp4')]);
    // Come un iPhone in verticale: frame orizzontali + matrice di rotazione nei metadati
    await ff.run(B, ['-y', '-loglevel', 'error', '-display_rotation', '90', '-i', f('ios_landscape.mp4'), '-c', 'copy', f('ios.mp4')]);
  }
  if (!fs.existsSync(f('frame.png'))) {
    // Cornice: bordo colorato 60px + fascia in basso, interno trasparente
    await ff.run(B, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0xFF3366@1.0:size=1080x1920,format=rgba',
      '-vf', "geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(gt(X,60)*lt(X,1020)*gt(Y,60)*lt(Y,1660),0,255)'",
      '-frames:v', '1', f('frame.png')]);
  }
  if (!fs.existsSync(f('music.mp3'))) {
    await ff.run(B, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=4',
      '-c:a', 'libmp3lame', '-b:a', '128k', f('music.mp3')]);
  }
}

(async () => {
  console.log(await ff.checkFfmpeg());
  await makeFixtures();
  const only = process.argv[2];
  const presets = PRESETS.filter((p) => !only || p.id === only);
  let failed = 0;
  for (const src of ['android.webm', 'ios.mp4']) {
    for (const preset of presets) {
      const name = `${path.parse(src).name}_${preset.id}`;
      const t0 = Date.now();
      if (process.env.PRINT) {
        console.log('\n# STADIO 1\n' + B + ' ' + q(ff.normalizeArgs(f(src), f(name + '_mezz.mp4'))));
        console.log('# STADIO 2\n' + B + ' ' + q(ff.composeArgs({ input: f(name + '_mezz.mp4'), output: f(name + '.mp4'),
          inDuration: 10, preset, overlay: f('frame.png'), audio: f('music.mp3') }).args));
      }
      try {
        const r = await ff.render({
          rawPath: f(src), mezzPath: f(name + '_mezz.mp4'), finalPath: f(name + '.mp4'), thumbPath: f(name + '.jpg'),
          preset, overlay: f('frame.png'), audio: f('music.mp3'), expectedDuration: 8,
        });
        const info = await ff.probe(f(name + '.mp4'));
        const ok = info.width === 1080 && info.height === 1920 && info.avgFrameRate === '30/1'
          && Math.abs(info.duration - r.duration) < 0.15;
        if (!ok) failed++;
        console.log(`${ok ? 'OK  ' : 'FAIL'} ${name.padEnd(22)} src=${r.sourceDuration.toFixed(2)}s → out=${info.duration.toFixed(2)}s (atteso ${r.duration.toFixed(2)}s) ${info.width}x${info.height}@${info.avgFrameRate} ${((Date.now() - t0) / 1000).toFixed(1)}s`);
      } catch (e) {
        failed++;
        console.log(`FAIL ${name}: ${e.message}`);
      }
    }
  }
  console.log(`\nOutput in ${OUT}`);
  process.exit(failed ? 1 : 0);
})();
