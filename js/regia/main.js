/**
 * Regia (tablet o computer): avvio, schede, indicatori, checklist iniziale.
 */
import { $, $$, esc, toast } from '../shared/ui.js';
import { persistStorage, idb } from '../shared/idb.js';
import { keepAwake } from '../shared/wakelock.js';
import { state, subscribe, loadAll, activeEvent, setActiveEvent } from './store.js';
import { startBooth } from './booth.js';
import { kickRender } from './renderQueue.js';
import { initUploads, uploadCounts } from './uploads.js';
import { initBackup, backupState, regrant } from './backup.js';
import * as google from './google.js';
import { VERSION } from '../shared/version.js';
import { initLive } from './live.js';
import { initEventPanel } from './eventPanel.js';
import { initAssetsPanel } from './assetsPanel.js';
import { initQueuePanel } from './queuePanel.js';
import { initDevicesPanel } from './devicesPanel.js';

const WIDE = matchMedia('(min-width: 1100px)');
let printedQr = false;

function setTab(tab) {
  if (tab === 'live' && WIDE.matches) tab = 'event';
  document.body.dataset.tab = tab;
  $$('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  try { sessionStorage.setItem('vb-tab', tab); } catch { /* */ }
  if (!WIDE.matches) scrollTo({ top: 0 });
}

function renderTop() {
  const ev = activeEvent();
  if (!ev) return;
  const sel = $('#eventSelect');
  const opts = state.events.map((e) => `<option value="${e.id}">${esc(e.name)}</option>`).join('');
  if (sel.dataset.opts !== opts) { sel.innerHTML = opts; sel.dataset.opts = opts; }
  sel.value = ev.id;

  const cam = state.booth.camera;
  const chip = (id, cls, text) => { $(`#${id} .dot`).className = `dot ${cls}`; $(`#${id} span:last-child`).textContent = text; };
  chip('chipCam', !cam ? 'err' : cam.state === 'ready' || cam.state === 'countdown' || cam.state === 'recording' ? 'ok' : 'warn',
    !cam ? 'Telefono assente' : cam.state === 'idle' || cam.state === 'connecting' ? 'Telefono: attiva fotocamera' : 'Telefono');
  chip('chipDisplay', state.booth.displays.length ? 'ok' : '', state.booth.displays.length ? 'Schermo QR' : 'Schermo QR —');
  const auth = google.authInfo();
  const c = uploadCounts();
  const pendingUp = c.queued + c.uploading + c.error + c.auth + c.nofolder;
  chip('chipGoogle', !google.configured() ? '' : !ev.drive ? 'warn' : !auth.signedIn ? 'err' : c.error ? 'warn' : 'ok',
    !google.configured() ? 'Drive non configurato' : !ev.drive ? 'Drive: manca cartella' : pendingUp ? `Drive: ${pendingUp} in coda` : 'Drive');
  chip('chipNet', navigator.onLine ? 'ok' : 'err', navigator.onLine ? 'Internet' : 'Offline');

  const needAuth = c.auth > 0 || (auth.everSignedIn && !auth.signedIn && !!ev.drive);
  $('#authBanner').classList.toggle('hidden', !google.configured() || !needAuth);
  $('#iceBanner').classList.toggle('hidden', !state.booth?.iceFailed);
  $('#updateBanner').classList.toggle('hidden', !state.booth.newVersion || state.takes.some((t) => ['countdown', 'recording', 'receiving', 'rendering'].includes(t.status)));
  $('#backupBanner').classList.toggle('hidden', !(backupState.name && backupState.needsPermission));
  renderChecklist(ev, cam, auth);
}

function renderChecklist(ev, cam, auth) {
  const items = [
    { done: !google.configured() || auth.signedIn || (auth.everSignedIn && !!ev.drive), text: 'Accedi con il tuo account Google', tab: 'event', target: '#driveCard', optional: !google.configured() },
    { done: !!ev.drive, text: 'Crea la cartella Drive dell\'evento', tab: 'event', target: '#driveCard', optional: !google.configured() },
    { done: !!cam, text: 'Collega il telefono: inquadra il QR “Fotocamera”', tab: 'devices', target: '#qrCamera' },
    { done: cam && cam.state !== 'idle' && cam.state !== 'connecting', text: 'Sul telefono tocca “Attiva fotocamera”', tab: null },
    { done: state.booth.displays.length > 0 || printedQr, text: 'Schermo QR ospiti collegato oppure QR stampato', tab: 'devices', target: '#qrDisplay' },
    { done: !!(ev.overlayAssetId || ev.musicAssetId), text: 'Facoltativo: cornice e musica', tab: 'assets', target: '[data-pane="assets"]', optional: true },
  ];
  const required = items.filter((i) => !i.optional);
  let hidden = false;
  try { hidden = sessionStorage.getItem('vb-hide-checklist') === '1'; } catch { /* */ }
  $('#checklist').classList.toggle('hidden', hidden || required.every((i) => i.done));
  $('#checkItems').innerHTML = items.map((i) => `<li class="${i.done ? 'done' : ''}"><span class="ic">${i.done ? '✅' : i.optional ? '▫️' : '⬜'}</span><span>${esc(i.text)}</span>
    ${!i.done && i.tab ? `<button class="btn small go" data-goto="${i.tab}" data-target='${i.target || ''}'>Vai</button>` : ''}</li>`).join('');
}

// collegato subito (prima del caricamento dati) così il primo tocco funziona sempre
$('#unlockBtn').addEventListener('click', () => {
  keepAwake();
  $('#unlock').remove();
});

$('#tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) setTab(b.dataset.tab); });

async function boot() {
  persistStorage();
  await loadAll();
  printedQr = !!(await idb.get('kv', 'printedQr').catch(() => false));
  await initBackup();

  startBooth({ onRaw: () => kickRender() });
  initLive();
  initEventPanel();
  initAssetsPanel();
  initQueuePanel();
  initDevicesPanel({ onNewRoom: () => startBooth({ onRaw: () => kickRender() }) });
  initUploads();
  kickRender(); // riprende i montaggi rimasti in sospeso
  google.preload();

  subscribe(renderTop);
  google.onAuthChange(renderTop);
  addEventListener('online', renderTop);
  addEventListener('offline', renderTop);
  renderTop();
  $('.brand .muted').textContent = `Regia · v${VERSION}`;

  document.addEventListener('click', (e) => {
    const g = e.target.closest('[data-goto]');
    if (!g) return;
    setTab(g.dataset.goto);
    // porta in vista il riquadro giusto e lo evidenzia (su schermi larghi la scheda è già aperta a destra)
    const el = g.dataset.target && document.querySelector(g.dataset.target);
    const card = el?.closest('.card, .dev') || el;
    if (card) {
      requestAnimationFrame(() => card.scrollIntoView({ behavior: 'smooth', block: 'center' }));
      card.classList.remove('flash'); void card.offsetWidth; card.classList.add('flash');
    }
  });
  let initial = 'live';
  try { initial = sessionStorage.getItem('vb-tab') || 'live'; } catch { /* */ }
  setTab(initial);
  WIDE.addEventListener('change', () => setTab(document.body.dataset.tab));

  $('#eventSelect').addEventListener('change', (e) => setActiveEvent(e.target.value));
  $('#hideChecklist').addEventListener('click', () => { try { sessionStorage.setItem('vb-hide-checklist', '1'); } catch { /* */ } renderTop(); });
  $('#iceBannerBtn').addEventListener('click', () => { if (state.booth) state.booth.iceFailed = false; $('#iceBanner').classList.add('hidden'); });
  {
    const ua = navigator.userAgent;
    const bad = /OPR\/|Opera/.test(ua) ? 'Opera' : navigator.brave ? 'Brave' : null;
    if (bad) { $('#browserName').textContent = bad; $('#browserBanner').classList.remove('hidden'); }
  }
  $('#authBannerBtn').addEventListener('click', async () => { try { await google.signIn(); toast('Google ricollegato: riprendo i caricamenti', 'ok'); } catch (err) { toast(err.message, 'err'); } });
  $('#backupBannerBtn').addEventListener('click', regrant);

  const topbar = document.querySelector('.topbar');
  new ResizeObserver(() => document.documentElement.style.setProperty('--topbar-h', `${topbar.offsetHeight}px`)).observe(topbar);

  addEventListener('beforeunload', (e) => {
    const busy = state.takes.some((t) => ['countdown', 'recording', 'sending', 'receiving', 'received', 'rendering'].includes(t.status) || t.upload?.state === 'uploading');
    if (busy) { e.preventDefault(); e.returnValue = ''; }
  });

  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
}

boot().catch((err) => {
  console.error(err);
  document.body.insertAdjacentHTML('afterbegin', `<div class="banner">❌ Avvio non riuscito: ${esc(err.message)}. Prova a ricaricare la pagina.</div>`);
});
