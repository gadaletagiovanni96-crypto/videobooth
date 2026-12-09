// Prova completa in locale: regia + telefono (fotocamera finta) + schermo QR,
// con relay Nostr locale e Google Drive simulato.
// Uso (da tools/):  node serve.mjs 8090 & node test-relay.mjs & node e2e.mjs [fakecam.y4m] [cartella-screenshot]
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright'); // Playwright installato globalmente
const here = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.BASE || 'http://localhost:8090/';
const RELAY = process.env.RELAY || 'ws://localhost:7777';
const fakeCam = process.argv[2];
const shots = process.argv[3] || null;
const q = `?relay=${encodeURIComponent(RELAY)}`;

const args = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'];
if (fakeCam) args.push(`--use-file-for-fake-video-capture=${fakeCam}`);
const browser = await chromium.launch({ args });
const log = (...a) => console.log('•', ...a);
const fail = (m) => { console.error('✖', m); process.exitCode = 1; };

/** Attende una condizione sullo stato della regia (valutata in Node su una copia dello stato) */
async function waitState(page, pred, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const s = await page.evaluate(async () => {
      const { state } = await import('./js/regia/store.js');
      return { takes: state.takes.map((t) => ({ status: t.status, upload: t.upload })) };
    });
    if (pred(s)) return s;
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error('timeout in attesa dello stato');
}

/* ---------------------------------------------- Google Drive finto */
const drive = { folders: [], uploads: [] };
async function mockGoogle(ctx) {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': 'Location' };
  await ctx.route(/accounts\.google\.com|apis\.google\.com/, (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: '/* stub */', headers: cors }));
  await ctx.route(/googleapis\.com|upload\.mock/, async (r) => {
    const req = r.request();
    const url = req.url();
    if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
    const json = (o, extra = {}) => r.fulfill({ status: 200, contentType: 'application/json', headers: { ...cors, ...extra }, body: JSON.stringify(o) });
    if (url.includes('/about')) return json({ user: { displayName: 'Animatrice', emailAddress: 'animatrice@example.com' } });
    if (url.includes('/permissions')) return json({ id: 'anyoneWithLink' });
    if (url.includes('/upload/drive/v3/files')) return json({}, { Location: 'https://upload.mock/session/1' });
    if (url.includes('upload.mock')) {
      const size = req.postDataBuffer()?.length || 0;
      drive.uploads.push({ size });
      return json({ id: `FILE${drive.uploads.length}`, webViewLink: `https://drive.google.com/file/d/FILE${drive.uploads.length}/view` });
    }
    if (url.includes('/drive/v3/files') && req.method() === 'POST') {
      const body = JSON.parse(req.postData() || '{}');
      drive.folders.push(body.name);
      return json({ id: 'FOLDER123', name: body.name, webViewLink: 'https://drive.google.com/drive/folders/FOLDER123' });
    }
    return r.fulfill({ status: 404, headers: cors, body: '{}' });
  });
}

/* ---------------------------------------------- regia (tablet) */
const regiaCtx = await browser.newContext({ viewport: { width: 820, height: 1180 }, deviceScaleFactor: 1 });
await mockGoogle(regiaCtx);
await regiaCtx.addInitScript(() => {
  if (sessionStorage.getItem('init')) return;
  sessionStorage.setItem('init', '1');
  localStorage.setItem('vb-config-override', JSON.stringify({ googleClientId: 'test.apps.googleusercontent.com' }));
  localStorage.setItem('vb-google-token', JSON.stringify({ access_token: 'fake', expires_at: Date.now() + 3600e3, account: { email: 'animatrice@example.com' } }));
});
const regia = await regiaCtx.newPage();
regia.on('pageerror', (e) => fail(`regia: ${e.message}`));
regia.on('console', (m) => { if (m.type() === 'error') console.log('  [regia console]', m.text()); });
await regia.goto(`${BASE}regia.html${q}`);
await regia.click('#unlockBtn');
await regia.waitForSelector('#eventSelect option', { state: 'attached' });
const room = await regia.evaluate(async () => (await import('./js/regia/store.js')).state.room);
log('stanza', room.room);
if (shots) await regia.screenshot({ path: `${shots}/1-regia-checklist.png` });

// Evento + Drive
await regia.click('[data-tab="event"]');
await regia.fill('[name="name"]', 'Festa di Giulia');
await regia.waitForTimeout(600);
await regia.click('#createFolderBtn');
await regia.waitForSelector('#folderSet:not(.hidden)');
log('cartella Drive creata:', drive.folders[0]);
if (shots) await regia.screenshot({ path: `${shots}/2-regia-evento.png`, fullPage: true });

// Grafica e musica
await regia.click('[data-tab="assets"]');
await regia.setInputFiles('#overlayInput', path.join(here, 'fixtures/frame.png'));
await regia.setInputFiles('#musicInput', path.join(here, 'fixtures/song.mp3'));
await regia.waitForSelector('.trim-canvas-wrap');
await regia.waitForTimeout(800);
await regia.click('.b-fwd');
await regia.click('.b-save');
await regia.waitForTimeout(300);
if (shots) await regia.screenshot({ path: `${shots}/3-regia-grafica.png`, fullPage: true });
// seconda canzone + modalità casuale
await regia.setInputFiles('#musicInput', path.join(here, 'fixtures/song.mp3'));
await regia.waitForTimeout(500);
await regia.click('#musicMode [data-mode="random"]');
await regia.waitForTimeout(300);
if (shots) await regia.screenshot({ path: `${shots}/3b-regia-musica-casuale.png`, fullPage: true });
await regia.click('[data-tab="effects"]');
await regia.click('[data-preset="wave"]');

// Durata minima per un test veloce
await regia.click('[data-tab="event"]');
await regia.$eval('[name="duration"]', (el) => { el.value = 5; el.dispatchEvent(new Event('input', { bubbles: true })); });
await regia.$eval('[name="countdown"]', (el) => { el.value = 1; el.dispatchEvent(new Event('input', { bubbles: true })); });

/* ---------------------------------------------- telefono + schermo */
const link = (page) => `${BASE}${page}${q}#${room.room}.${room.pass}`;
const camCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
const cam = await camCtx.newPage();
cam.on('pageerror', (e) => fail(`camera: ${e.message}`));
await cam.goto(link('camera.html'));
await cam.click('#startBtn');
await cam.waitForFunction(() => document.querySelector('#connText').textContent.includes('Regia collegata'), null, { timeout: 30000 });
log('telefono collegato:', await cam.textContent('#camInfo'));

const dispCtx = await browser.newContext({ viewport: { width: 1180, height: 820 }, deviceScaleFactor: 1 });
const disp = await dispCtx.newPage();
disp.on('pageerror', (e) => fail(`display: ${e.message}`));
await disp.goto(link('display.html'));
await disp.waitForFunction(() => document.querySelector('#eventName').textContent === 'Festa di Giulia' && document.querySelector('#qr svg'), null, { timeout: 30000 });
log('schermo QR aggiornato');

/* ---------------------------------------------- ripresa */
await regia.click('[data-tab="live"]');
await regia.waitForSelector('#startBtn:not([disabled])', { timeout: 20000 });
if (shots) await regia.screenshot({ path: `${shots}/4-regia-pronta.png` });
const t0 = Date.now();
await regia.click('#startBtn');
await cam.waitForSelector('#recBadge:not(.hidden)', { timeout: 10000 });
if (shots) await cam.screenshot({ path: `${shots}/5-telefono-rec.png` });
log('registrazione in corso');
await waitState(regia, (s) => s.takes.some((t) => t.status === 'review' || t.status === 'failed'), 120000);
const take = await regia.evaluate(async () => {
  const { state } = await import('./js/regia/store.js');
  const t = state.takes[0];
  return { cmdDur: t.duration, status: t.status, error: t.error, raw: t.raw?.size, final: t.final?.size, dur: t.outDuration, src: t.sourceDuration };
});
log('ripresa →', JSON.stringify(take), `in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
if (take.status !== 'review') fail('montaggio non riuscito');
if (shots) await regia.screenshot({ path: `${shots}/6-regia-anteprima.png` });

await regia.click('#approveBtn');
await waitState(regia, (s) => ['done', 'error'].includes(s.takes[0].upload?.state), 30000);
const up = await regia.evaluate(async () => (await import('./js/regia/store.js')).state.takes[0].upload);
log('caricamento →', up.state, up.error || '', `(${drive.uploads[0]?.size} byte ricevuti dal Drive finto)`);
if (up.state !== 'done') fail('upload non riuscito');
await regia.click('[data-tab="queue"]');
if (shots) await regia.screenshot({ path: `${shots}/7-regia-coda.png`, fullPage: true });
if (shots) await disp.screenshot({ path: `${shots}/8-schermo.png` });

// Il telefono rientra nella stanza (come dopo una caduta): deve ricollegarsi da solo
await regia.click('[data-tab="live"]');
await cam.evaluate(() => window.__vbNet.rejoin('test'));
const tRe = Date.now();
await cam.waitForFunction(() => document.querySelector('#connText').textContent.includes('Regia collegata'), null, { timeout: 40000 });
await regia.waitForSelector('#startBtn:not([disabled])', { timeout: 40000 });
await cam.waitForFunction(() => /riconnessione forzata[\s\S]*presentato .* = regia/.test(window.__vbNet.logText()), null, { timeout: 40000 });
log(`riconnessione dopo rejoin del telefono: ${((Date.now() - tRe) / 1000).toFixed(1)}s`);
log('registro telefono (ultime righe):\n   ' + (await cam.evaluate(() => window.__vbNet.logText())).split('\n').slice(-6).join('\n   '));

// La regia si chiude durante una ripresa: il telefono tiene il video e lo reinvia alla riapertura
await regia.click('[data-tab="live"]');
await regia.waitForSelector('#startBtn:not([disabled])', { timeout: 20000 });
await regia.click('#startBtn');
await cam.waitForSelector('#recBadge:not(.hidden)', { timeout: 10000 });
await regia.close();
log('regia chiusa durante la registrazione');
await cam.waitForFunction(() => /in attesa di invio/.test(document.querySelector('#pendingNote').textContent), null, { timeout: 30000 });
log('telefono:', await cam.textContent('#pendingNote'));
const regia2 = await regiaCtx.newPage();
regia2.on('pageerror', (e) => fail(`regia2: ${e.message}`));
await regia2.goto(`${BASE}regia.html${q}`);
await regia2.click('#unlockBtn');
const s2 = await waitState(regia2, (s) => s.takes.filter((t) => ['review', 'failed'].includes(t.status)).length >= 1 && s.takes.length >= 2, 120000);
log('dopo la riapertura:', s2.takes.map((t) => `${t.status}/${t.upload?.state || '-'}`).join(', '));
const songs = await regia2.evaluate(async () => (await import('./js/regia/store.js')).state.takes.map((t) => t.musicAssetId));
log('canzoni usate:', songs.join(', '));
if (new Set(songs).size < 2) fail('la musica casuale ha ripetuto lo stesso brano');
const left = await cam.evaluate(async () => (await (await import('./js/shared/idb.js')).idb.all('pending')).length);
log('video ancora in attesa sul telefono:', left);
if (left !== 0) fail('il telefono non ha svuotato la coda');
if (shots) await regia2.screenshot({ path: `${shots}/9-regia-riaperta.png` });

await browser.close();
console.log(process.exitCode ? '\nTEST FALLITO' : '\nTEST OK');
