/** Pannello Live: stato telefono, AVVIA, avanzamento e revisione (Approva / Scarta) */
import { $, $$, esc, toast, blobUrl, fmtTime } from '../shared/ui.js';
import { state, subscribe, activeEvent, eventTakes, takeById, select } from './store.js';
import { startTake, cancelTake, isBusy, connectionType, diagText } from './booth.js';
import { approveTake, discardTake, rerender } from './renderQueue.js';
import { downloadTake } from './backup.js';
import { refreshIfNeeded, configured } from './google.js';
import { PRESETS, byId } from './presets.js';

const IN_FLIGHT = ['starting', 'countdown', 'recording', 'sending', 'receiving', 'waiting', 'received', 'rendering'];
const CAM_STATES = {
  connecting: 'Telefono collegato…',
  idle: 'Telefono collegato: tocca “Attiva fotocamera” sul telefono',
  ready: 'Pronto',
  countdown: 'Countdown…',
  recording: '● Registrazione',
  error: 'Problema con la fotocamera del telefono',
};

let shownTakeId = null;
let netType = '';

export function initLive() {
  $('#rerenderPreset').innerHTML = PRESETS.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('');

  $('#startBtn').addEventListener('click', onStart);
  $('#cancelBtn').addEventListener('click', () => {
    const t = currentTake();
    if (t) cancelTake(t.id);
  });
  $('#approveBtn').addEventListener('click', async () => {
    const t = reviewTarget();
    if (!t) return;
    await refreshIfNeeded(15); // tocco dell'utente: momento giusto per rinnovare l'accesso Google
    await approveTake(t.id);
    const ev = activeEvent();
    if (!configured() || !ev.drive?.folderId) toast('Approvato. Verrà caricato appena colleghi la cartella Drive (Evento & Drive).', '', 5000);
    else toast(`✔ Video #${t.number} approvato: caricamento su Drive`, 'ok');
    nextReview();
  });
  $('#discardBtn').addEventListener('click', async () => {
    const t = reviewTarget();
    if (!t) return;
    await discardTake(t.id);
    toast(`Video #${t.number} scartato`);
    nextReview();
  });
  $('#rerenderBtn').addEventListener('click', async () => {
    const t = reviewTarget();
    if (t?.raw) { await rerender(t.id, $('#rerenderPreset').value); toast('Rifaccio il montaggio…'); }
  });
  $('#otherSongBtn').addEventListener('click', async () => {
    const t = reviewTarget();
    if (t?.raw) { await rerender(t.id, t.presetId, { newMusic: true }); toast('Rifaccio il montaggio con un\'altra canzone…'); }
  });
  $('#downloadBtn').addEventListener('click', () => { const t = reviewTarget(); if (t) downloadTake(t); });
  $('#reviewStrip').addEventListener('click', (e) => { const b = e.target.closest('[data-take]'); if (b) select(b.dataset.take); });

  // Barra spaziatrice = AVVIA (comodo dal computer)
  document.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' || e.repeat || e.target.closest('input, textarea, select, button, video, [tabindex]')) return;
    if (document.body.dataset.tab !== 'live' && innerWidth < 1100) return;
    e.preventDefault();
    if (!$('#startBtn').disabled) onStart();
  });

  setInterval(async () => {
    const cam = state.booth.camera;
    const t = cam ? await connectionType(cam.peerId) : null;
    const label = { lan: 'rete locale', internet: 'via internet', relay: 'via server TURN' }[t] || '';
    if (label !== netType || !cam) { netType = label; render(); }
  }, 4000);
  setInterval(() => { if (currentTake()?.status === 'recording') render(); }, 200);

  subscribe(render);
  render();
}

async function onStart() {
  const btn = $('#startBtn');
  btn.disabled = true;
  try {
    refreshIfNeeded(10); // non bloccante
    await startTake();
  } catch (err) {
    toast(err.message, 'err');
  }
  render();
}

function currentTake() {
  const t = eventTakes()[0];
  if (!t) return null;
  if (IN_FLIGHT.includes(t.status) || t.status === 'failed') return t;
  if (['review', 'approved'].includes(t.status) && Date.now() - (t.renderedAt || 0) < 8000) return t;
  return null;
}

const reviewList = () => eventTakes().filter((t) => t.status === 'review').reverse();

function reviewTarget() {
  const sel = takeById(state.selectedTakeId);
  if (sel && sel.final && sel.eventId === state.activeEventId) return sel;
  return reviewList()[0] || null;
}

function nextReview() {
  const next = reviewList()[0];
  select(next ? next.id : null);
}

function render() {
  const ev = activeEvent();
  if (!ev) return;
  const cam = state.booth.camera;
  const busy = isBusy();

  // --- telefono
  const camState = cam?.state || null;
  $('#camDot').className = `dot ${!cam ? 'err' : camState === 'ready' || busy ? 'ok' : 'warn'}`;
  $('#camState').textContent = cam ? (cam.lost ? '⚠️ Collegamento interrotto, riconnessione…' : CAM_STATES[camState] || camState) : 'Nessun telefono collegato';
  const meta = [];
  if (cam?.label) meta.push(cam.label);
  if (cam?.settings?.width) meta.push(`${cam.settings.width}×${cam.settings.height} · ${cam.settings.fps}fps`);
  if (cam?.battery) meta.push(`🔋 ${cam.battery.level}%${cam.battery.charging ? '⚡' : ''}`);
  if (cam?.pending) meta.push(`📦 ${cam.pending} video da inviare`);
  if (cam && netType) meta.push(netType);
  $('#camMeta').textContent = cam ? meta.join(' · ') : `Apri “Dispositivi” e inquadra il QR “Fotocamera” con il telefono. ${diagText()}`;

  // --- AVVIA
  const preset = byId(ev.presetId);
  const ready = cam && camState === 'ready' && !busy;
  $('#startBtn').disabled = !ready;
  $('#startBtn').classList.toggle('busy', busy);
  $('#startLabel').textContent = busy ? 'IN CORSO…' : 'AVVIA';
  $('#startSub').textContent = `${ev.duration}s · countdown ${ev.countdown}s · ${preset.name}${ev.musicRandom ? ' · 🔀 musica casuale' : ''}`;

  // --- avanzamento
  const t = currentTake();
  $('#pipeline').classList.toggle('hidden', !t);
  $('#cancelBtn').classList.toggle('hidden', !(t && ['starting', 'countdown', 'recording'].includes(t.status)));
  if (t) renderPipeline(t);

  // --- revisione
  const rt = reviewTarget();
  const list = reviewList();
  $('#reviewCount').textContent = list.length ? `${list.length} da approvare` : '';
  if ((rt?.id || null) !== shownTakeId || (rt && $('#player').dataset.blob !== String(rt.renderedAt))) {
    shownTakeId = rt?.id || null;
    const player = $('#player');
    if (rt?.final) {
      player.src = blobUrl(rt.final);
      player.dataset.blob = String(rt.renderedAt);
      player.play().catch(() => {});
    } else { player.removeAttribute('src'); player.load(); player.dataset.blob = ''; }
  }
  $('#playerEmpty').classList.toggle('hidden', !!rt?.final);
  const isReview = rt?.status === 'review';
  $('#approveBtn').disabled = !isReview;
  $('#discardBtn').disabled = !isReview;
  $('#rerenderBtn').disabled = !rt?.raw || rt.status === 'rendering';
  $('#downloadBtn').disabled = !rt?.final;
  $('#otherSongBtn').classList.toggle('hidden', !(ev.musicRandom && rt?.raw && isReview));
  if (rt) $('#rerenderPreset').value = rt.presetId || ev.presetId;
  $('#reviewInfo').innerHTML = rt
    ? `<b>Video #${rt.number}</b> · ${fmtTime(new Date(rt.createdAt).toISOString())}<br>
       ${esc(byId(rt.presetId).name)} · ${rt.outDuration ? rt.outDuration.toFixed(1) : '–'}s
       ${rt.musicName ? `<br>🎵 ${esc(rt.musicName)}` : ''}
       ${rt.status === 'approved' ? '<br>✔ Approvato' : ''}${rt.status === 'discarded' ? '<br>✖ Scartato' : ''}`
    : '<span class="muted">Nessun video da rivedere.</span>';
  $('#reviewStrip').innerHTML = list.map((x) => `<button class="thumb ${x.id === rt?.id ? 'sel' : ''}" data-take="${x.id}" style="background-image:url(${x.thumb ? blobUrl(x.thumb) : ''})"><span class="tag">#${x.number}</span></button>`).join('');
}

function renderPipeline(t) {
  const order = ['countdown', 'recording', 'transfer', 'rendering', 'review'];
  const stepOf = {
    starting: 'countdown', countdown: 'countdown', recording: 'recording', sending: 'transfer', receiving: 'transfer',
    waiting: 'transfer', received: 'rendering', rendering: 'rendering', review: 'review', approved: 'review', failed: t.raw ? 'rendering' : 'transfer',
  };
  const cur = stepOf[t.status];
  const idx = order.indexOf(cur);
  $$('#pipeline .step').forEach((el, i) => {
    el.className = `step ${i < idx || (['review', 'approved'].includes(t.status) && i === idx) ? 'done' : i === idx ? (t.status === 'failed' ? 'fail' : 'active') : ''}`;
  });
  let label = '';
  let pct = null;
  switch (t.status) {
    case 'starting': label = 'Invio comando al telefono…'; break;
    case 'countdown': label = 'Countdown sul telefono'; break;
    case 'recording': {
      const el = t.recStartedAt ? (Date.now() - t.recStartedAt) / 1000 : 0;
      label = `Registrazione · ${Math.max(0, Math.ceil((t.duration || 0) - el))}s`;
      pct = t.duration ? Math.min(1, el / t.duration) : 0;
      break;
    }
    case 'sending': label = 'Il telefono sta inviando il video…'; pct = 0; break;
    case 'receiving': label = `Ricezione video dal telefono${t.speed ? ` · ${(t.speed / 1e6).toFixed(1)} MB/s` : ''}`; pct = t.transfer || 0; break;
    case 'waiting': label = 'In attesa che il telefono si ricolleghi'; break;
    case 'received': label = 'In coda per il montaggio'; pct = 0; break;
    case 'rendering': label = 'Montaggio (effetto, cornice, musica)'; pct = t.progress || 0; break;
    case 'review': label = 'Pronto: guarda l\'anteprima e approva'; pct = 1; break;
    case 'approved': label = 'Approvato'; pct = 1; break;
    case 'failed': label = 'Errore'; break;
    default: label = t.status;
  }
  $('#pipeLabel').textContent = `Video #${t.number} · ${label}`;
  $('#pipePct').textContent = pct == null ? '' : `${Math.round(pct * 100)}%`;
  $('#pipeFill').style.width = `${Math.round((pct ?? 0) * 100)}%`;
  $('#pipeError').classList.toggle('hidden', !t.error);
  $('#pipeError').textContent = t.error || '';
}
