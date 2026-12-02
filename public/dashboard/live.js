/**
 * Pannello "Controllo Live" + "Revisione".
 * - stato fotocamera, pulsante AVVIA (anche con barra spaziatrice)
 * - avanzamento: Countdown → Registrazione → Trasferimento → Montaggio → Pronto
 * - player anteprima con Approva / Scarta / Rimonta
 */
import { $, esc, api, toast, fmtTime, fmtBytes } from '/shared/ui.js';
import { store, subscribe, activeEvent, takesSorted, presetById, estimateDuration } from './store.js';
import { actions } from './actions.js';

const STEPS = ['Countdown', 'Registrazione', 'Trasferimento', 'Montaggio', 'Pronto'];
const STEP_OF = { starting: 0, countdown: 0, recording: 1, uploading: 2, queued: 3, processing: 3, ready: 4, approved: 4, discarded: 4 };
const ACTIVE = ['starting', 'countdown', 'recording', 'uploading'];
const STAGE_LABEL = { normalize: 'Normalizzazione 1080×1920', compose: 'Speed ramp + cornice + audio', thumbnail: 'Anteprima', queued: 'In coda di montaggio' };
const CAM_LABEL = { connecting: 'in attesa di attivazione', ready: 'pronta', countdown: 'countdown', recording: 'sta registrando', uploading: 'invio video', error: 'errore' };

let recTicker = null;
let lastFailedShown = null;

export function init() {
  $('#startBtn').addEventListener('click', start);
  $('#cancelBtn').addEventListener('click', () => actions.cancelRecording());
  $('#approveBtn').addEventListener('click', () => act('approve'));
  $('#discardBtn').addEventListener('click', () => act('discard'));
  $('#rerenderBtn').addEventListener('click', () => act('rerender', { useCurrentSettings: true }));

  document.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' || e.repeat) return;
    if (e.target.closest('input, textarea, select, button, [contenteditable]')) return;
    e.preventDefault();
    start();
  });

  subscribe((kind, payload) => {
    if (['state', 'take', 'cameras', 'connection', 'presets'].includes(kind)) renderLive();
    if (['state', 'take'].includes(kind)) {
      // seleziona automaticamente il video appena pronto
      if (kind === 'take' && payload.take.status === 'ready' && payload.prev?.status !== 'ready') {
        const cur = store.takes.get(store.selectedTakeId);
        if (!cur || cur.status !== 'ready') store.selectedTakeId = payload.take.id;
        toast('🎬 Nuovo video pronto per la revisione', 'ok');
      }
      if (kind === 'take' && payload.take.status === 'failed' && lastFailedShown !== payload.take.id) {
        lastFailedShown = payload.take.id;
        toast(`Ripresa fallita: ${payload.take.error}`, 'err', 6000);
      }
      renderReview();
    }
  });
}

async function start() {
  const btn = $('#startBtn');
  if (btn.disabled) return;
  btn.disabled = true;
  await actions.startRecording();
  renderLive();
}

/* ------------------------------------------------------------ live */

function currentTake() {
  return takesSorted()[0] || null;
}

function renderLive() {
  const ev = activeEvent();
  const preset = presetById(ev?.presetId);
  $('#liveConfig').textContent = ev
    ? `${ev.recordDuration}s · countdown ${ev.countdown}s · ${preset?.name || ''} → ~${estimateDuration(preset, ev.recordDuration).toFixed(1)}s`
    : 'Crea un evento per iniziare';

  // fotocamera
  const cam = store.cameras.find((c) => c.state === 'ready') || store.cameras[0];
  const camCls = !cam ? 'err' : cam.state === 'ready' ? 'ok' : cam.state === 'error' ? 'err' : 'warn';
  const s = cam?.settings;
  $('#cameraBox').innerHTML = `
    <span class="dot ${camCls}"></span>
    <div>
      <div class="cam-state">${cam ? `Fotocamera ${esc(CAM_LABEL[cam.state] || cam.state)}` : 'Nessuna fotocamera connessa'}</div>
      <div class="cam-meta">${cam
        ? `${esc(cam.label)}${s ? ` · ${s.width}×${s.height} @ ${s.fps}fps · ${esc((s.mime || '').split(';')[0])}` : ''}${cam.battery ? ` · 🔋 ${cam.battery.level}%${cam.battery.charging ? '⚡' : ''}` : ''}${cam.error ? ` · ⚠️ ${esc(cam.error)}` : ''}`
        : 'Apri <b>/camera</b> sullo smartphone (vedi tab Dispositivi)'}</div>
    </div>
    ${store.cameras.length > 1 ? `<span class="muted">+${store.cameras.length - 1}</span>` : ''}`;

  const take = currentTake();
  const busy = take && ACTIVE.includes(take.status);
  const btn = $('#startBtn');
  btn.disabled = !store.connected || !ev || busy || !cam || cam.state !== 'ready';
  btn.classList.toggle('busy', !!busy);
  $('.start-label', btn).textContent = busy
    ? ({ starting: 'AVVIO…', countdown: 'COUNTDOWN…', recording: '● REGISTRAZIONE', uploading: 'TRASFERIMENTO…' }[take.status])
    : 'AVVIA REGISTRAZIONE';
  $('#cancelBtn').classList.toggle('hidden', !busy || take.status === 'uploading');

  renderPipeline(take);
}

function renderPipeline(take) {
  clearInterval(recTicker);
  const box = $('#pipeline');
  if (!take) { box.innerHTML = ''; return; }
  const failed = take.status === 'failed' || take.status === 'cancelled';
  const idx = failed ? -1 : STEP_OF[take.status] ?? 0;
  const steps = STEPS.map((label, i) => {
    let cls = '';
    if (!failed) cls = i < idx || (i === idx && i === 4) ? 'done' : i === idx ? 'active' : '';
    return `<div class="step ${cls}">${i < idx || (i === 4 && idx === 4) ? '✓ ' : ''}${label}</div>`;
  }).join('');

  let label = '';
  let pct = 0;
  switch (take.status) {
    case 'starting': case 'countdown': label = 'Countdown in corso sul telefono…'; pct = 0; break;
    case 'recording': label = 'Registrazione…'; pct = recordingPct(take); break;
    case 'uploading': label = `Trasferimento dal telefono ${take.transfer ? `· ${fmtBytes(take.transfer.loaded)} / ${fmtBytes(take.transfer.total)}` : ''}`; pct = take.transfer?.progress || 0; break;
    case 'queued': case 'processing': label = `Montaggio · ${STAGE_LABEL[take.stage] || ''}`; pct = take.progress || 0; break;
    case 'ready': label = `Pronto in ${((take.renderMs || 0) / 1000).toFixed(1)}s · in attesa di revisione`; pct = 100; break;
    case 'approved': label = `Approvato · Drive: ${driveLabel(take.drive)}`; pct = 100; break;
    case 'discarded': label = 'Scartato (copia locale conservata)'; pct = 100; break;
    default: label = '';
  }

  box.innerHTML = `
    <div class="steps">${steps}</div>
    ${failed ? `<div class="error-box">⚠️ ${take.status === 'cancelled' ? 'Ripresa annullata' : esc(take.error || 'Errore')}</div>` : `
    <div class="pipeline-label"><span>${esc(label)}</span><span id="pipePct">${Math.round(pct)}%</span></div>
    <div class="bar ${pct >= 100 ? 'ok' : ''}"><div id="pipeFill" style="width:${pct}%"></div></div>`}`;

  if (take.status === 'recording') {
    recTicker = setInterval(() => {
      const p = recordingPct(take);
      const f = $('#pipeFill'); const t = $('#pipePct');
      if (f) f.style.width = `${p}%`;
      if (t) t.textContent = `${Math.round(p)}%`;
    }, 200);
  }
}

function recordingPct(take) {
  if (!take.recordStartedAt) return 0;
  const el = (Date.now() - Date.parse(take.recordStartedAt)) / 1000;
  return Math.min(100, (el / (take.config?.recordDuration || 10)) * 100);
}

export const driveLabel = (d) => ({
  none: '—', queued: 'in coda', uploading: `caricamento ${d?.progress || 0}%`, uploaded: 'caricato ✓', error: 'errore',
}[d?.status] || '—');

/* ------------------------------------------------------------ revisione */

let playerTakeKey = null;

function renderReview() {
  const all = takesSorted();
  const pending = all.filter((t) => t.status === 'ready');
  $('#reviewCount').textContent = pending.length ? `${pending.length} da approvare` : '';

  let sel = store.takes.get(store.selectedTakeId);
  if (!sel || sel.eventId !== activeEvent()?.id) {
    sel = pending[pending.length - 1] || all.find((t) => t.finalUrl) || null;
    store.selectedTakeId = sel?.id || null;
  }

  // player: aggiorna la sorgente solo se cambia take o versione del file
  const key = sel?.finalUrl ? `${sel.id}:${sel.updatedAt && sel.status === 'ready' ? sel.renderMs : ''}` : null;
  const player = $('#player');
  if (key !== playerTakeKey) {
    playerTakeKey = key;
    if (sel?.finalUrl) {
      player.src = `${sel.finalUrl}?v=${encodeURIComponent(sel.renderMs || '')}`;
      player.poster = sel.thumbUrl || '';
      player.play().catch(() => {});
    } else {
      player.removeAttribute('src');
      player.load();
    }
  }
  $('#playerEmpty').classList.toggle('hidden', !!sel?.finalUrl);

  const p = sel && presetById(sel.config?.presetId);
  $('#reviewInfo').innerHTML = sel ? `
    <b>${fmtTime(sel.createdAt)}</b> · ${esc(statusLabel(sel.status))}<br>
    ${esc(p?.name || '')}${sel.duration ? ` · ${sel.duration}s` : ''}${sel.rawSize ? ` · grezzo ${fmtBytes(sel.rawSize)}` : ''}
    ${sel.cameraSettings ? `<br>Sorgente ${sel.cameraSettings.width}×${sel.cameraSettings.height} @ ${sel.cameraSettings.fps}fps` : ''}
    ${sel.status === 'approved' ? `<br>Drive: ${esc(driveLabel(sel.drive))}${sel.drive?.link ? ` · <a href="${esc(sel.drive.link)}" target="_blank" rel="noopener">apri</a>` : ''}` : ''}
    ${sel.error ? `<br><span class="qerr">${esc(sel.error)}</span>` : ''}` : 'Nessun video da revisionare';

  const ready = sel?.status === 'ready';
  $('#approveBtn').disabled = !ready;
  $('#discardBtn').disabled = !(ready || sel?.status === 'failed');
  $('#rerenderBtn').disabled = !(sel && sel.rawUrl && ['ready', 'failed', 'discarded'].includes(sel.status));

  // miniature: da approvare + ultime 6
  const strip = [...pending, ...all.filter((t) => t.status !== 'ready' && t.thumbUrl).slice(0, 6)];
  $('#reviewStrip').innerHTML = strip.map((t) => `
    <button class="thumb ${t.id === sel?.id ? 'sel' : ''}" data-id="${t.id}" title="${fmtTime(t.createdAt)}"
      style="background-image:url('${t.thumbUrl || ''}')"><span class="tag">${t.status === 'ready' ? 'DA OK' : t.status === 'approved' ? '✓' : t.status === 'discarded' ? '✗' : ''}</span></button>`).join('');
  $('#reviewStrip').querySelectorAll('.thumb').forEach((b) => b.addEventListener('click', () => {
    store.selectedTakeId = b.dataset.id;
    renderReview();
  }));
}

const statusLabel = (s) => ({
  starting: 'avvio', countdown: 'countdown', recording: 'registrazione', uploading: 'trasferimento', queued: 'in coda montaggio',
  processing: 'montaggio', ready: 'da revisionare', approved: 'approvato', discarded: 'scartato', failed: 'errore', cancelled: 'annullato',
}[s] || s);

async function act(what, body) {
  const id = store.selectedTakeId;
  if (!id) return;
  if (what === 'discard' && !confirm('Scartare questo video? (la copia locale resta su disco)')) return;
  try {
    await api('POST', `/api/takes/${id}/${what}`, body);
    if (what === 'approve') toast('Video approvato: in coda per Google Drive', 'ok');
    if (what === 'rerender') toast('Nuovo montaggio avviato');
    if (what !== 'rerender') {
      const next = takesSorted().filter((t) => t.status === 'ready' && t.id !== id).pop();
      if (next) store.selectedTakeId = next.id;
    }
  } catch (e) { toast(e.message, 'err'); }
}
