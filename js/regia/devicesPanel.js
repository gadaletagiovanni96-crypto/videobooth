/** Pannello Dispositivi: QR per collegare telefono e schermo, compatibilità, impostazioni avanzate */
import { $, esc, toast, blobToDataUrl, downloadBlob } from '../shared/ui.js';
import { qrSvg } from '../shared/qr.js';
import { roomLink } from '../shared/net.js';
import { persistStorage } from '../shared/idb.js';
import cfg from '../shared/config.js';
import { state, subscribe, activeEvent, newRoom, createEvent, addAsset, assetById, updateAsset } from './store.js';
import { connectionType, diagText, diag, logText } from './booth.js';
import { detectCodecs } from './render.js';
import { folderSupported } from './backup.js';

const links = () => ({
  camera: roomLink('camera.html', state.room),
  display: roomLink('display.html', state.room),
});
let lastRoomKey = '';

export function initDevicesPanel({ onNewRoom }) {
  document.addEventListener('click', async (e) => {
    const copy = e.target.closest('[data-copy]');
    const share = e.target.closest('[data-share]');
    if (copy) {
      try { await navigator.clipboard.writeText(links()[copy.dataset.copy]); toast('Link copiato', 'ok'); } catch { prompt('Copia il link:', links()[copy.dataset.copy]); }
    }
    if (share) {
      const url = links()[share.dataset.share];
      const title = share.dataset.share === 'camera' ? 'Video Booth · Fotocamera' : 'Video Booth · Schermo QR';
      if (navigator.share) navigator.share({ title, url }).catch(() => {});
      else { try { await navigator.clipboard.writeText(url); toast('Link copiato (condivisione non disponibile)'); } catch { prompt('Link:', url); } }
    }
  });

  $('#newRoomBtn').addEventListener('click', async () => {
    if (!confirm('Generare un nuovo codice? Telefono e schermo dovranno inquadrare di nuovo i QR.')) return;
    await newRoom();
    onNewRoom();
  });

  // impostazioni del proprietario salvate solo su questo dispositivo
  let local = {};
  try { local = JSON.parse(localStorage.getItem('vb-config-override') || '{}'); } catch { /* */ }
  $('#cfgClientId').value = local.googleClientId || cfg.googleClientId || '';
  $('#cfgApiKey').value = local.googleApiKey || cfg.googleApiKey || '';
  $('#cfgProject').value = local.googleProjectNumber || cfg.googleProjectNumber || '';
  $('#cfgTurn').value = local.turnServers ? JSON.stringify(local.turnServers) : '';
  $('#saveCfgBtn').addEventListener('click', () => {
    const next = {
      googleClientId: $('#cfgClientId').value.trim(), googleApiKey: $('#cfgApiKey').value.trim(), googleProjectNumber: $('#cfgProject').value.trim(),
    };
    const turn = $('#cfgTurn').value.trim();
    if (turn) { try { next.turnServers = JSON.parse(turn); } catch { toast('JSON TURN non valido', 'err'); return; } }
    localStorage.setItem('vb-config-override', JSON.stringify(next));
    location.reload();
  });

  $('#copyLogBtn').addEventListener('click', async () => {
    const text = `Registro regia\n${logText()}`;
    try { if (navigator.share && matchMedia('(pointer: coarse)').matches) { await navigator.share({ title: 'Registro Video Booth', text }); return; } } catch { /* */ }
    try { await navigator.clipboard.writeText(text); toast('Registro copiato: incollalo nella chat di assistenza', 'ok'); } catch { prompt('Copia il registro:', text); }
  });
  $('#exportBtn').addEventListener('click', exportEvent);
  $('#importInput').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (f) { try { await importEvent(f); } catch (err) { toast(`Importazione non riuscita: ${err.message}`, 'err'); } }
  });

  subscribe(render);
  render();
  setInterval(renderConn, 4000);
  renderCompat();
}

function render() {
  const key = `${state.room.room}.${state.room.pass}`;
  if (key !== lastRoomKey) {
    lastRoomKey = key;
    const l = links();
    $('#qrCamera').innerHTML = qrSvg(l.camera, { margin: 1 });
    $('#qrDisplay').innerHTML = qrSvg(l.display, { margin: 1 });
  }
  renderConn();
}

const CONN = { lan: '📶 rete locale (veloce)', internet: '🌐 via internet (più lento)', relay: '🛰 via server TURN' };
async function renderConn() {
  const cam = state.booth.camera;
  const camType = cam ? await connectionType(cam.peerId) : null;
  const d = diag();
  const dropsTxt = d?.drops || d?.rejoins ? `<br><span class="hint">Interruzioni dall'avvio: ${d.drops} · riconnessioni: ${d.rejoins}</span>` : '';
  $('#devCamera').innerHTML = cam ? `<span class="dot ${cam.lost ? 'warn' : 'ok'}"></span> ${cam.lost ? 'Riconnessione…' : 'Collegato'}${cam.label ? ` · ${esc(cam.label)}` : ''}${camType ? `<br>${CONN[camType]}` : ''}${dropsTxt}` : `<span class="dot err"></span> Non collegato<br><span class="hint">${esc(diagText())}</span>`;
  const n = state.booth.displays.length;
  const dType = n ? await connectionType(state.booth.displays[0]) : null;
  $('#devDisplay').innerHTML = n ? `<span class="dot ok"></span> ${n} schermo${n > 1 ? 'i' : ''} collegat${n > 1 ? 'i' : 'o'}${dType ? `<br>${CONN[dType]}` : ''}` : '<span class="dot err"></span> Nessuno (facoltativo)';
}

async function renderCompat() {
  const items = [];
  try {
    const c = await detectCodecs();
    items.push(`✅ Montaggio video sul dispositivo: ${c.video.toUpperCase()}${c.audio ? ` + ${c.audio.toUpperCase()}` : ' (⚠️ senza audio)'}`);
    if (c.video !== 'avc') items.push('⚠️ H.264 non disponibile: i video potrebbero non aprirsi su tutti i telefoni. Aggiorna il sistema o usa Chrome/Edge.');
  } catch (err) { items.push(`❌ ${esc(err.message)}`); }
  items.push('wakeLock' in navigator ? '✅ Schermo sempre acceso' : '⚠️ Blocco schermo non gestito: disattiva lo standby nelle impostazioni');
  items.push((await persistStorage()) ? '✅ Archivio protetto dalla pulizia automatica del browser' : 'ℹ️ Archivio del browser non “persistente”: carica su Drive o scarica i video a fine evento');
  items.push(folderSupported ? '✅ Backup automatico in una cartella del computer disponibile (Coda)' : 'ℹ️ Backup in cartella non disponibile su questo dispositivo: usa “Scarica” dalla Coda');
  $('#compatList').innerHTML = items.map((x) => `<li>${x}</li>`).join('');
}

/* ------------------------------------------------------------ esporta / importa */

async function exportEvent() {
  const ev = activeEvent();
  const ids = [...new Set([ev.overlayAssetId, ev.musicAssetId, ev.logoAssetId,
    ...(ev.musicRandom ? state.assets.filter((a) => a.kind === 'music' && a.inRotation !== false).map((a) => a.id) : [])].filter(Boolean))];
  const assets = [];
  for (const id of ids) {
    const a = assetById(id);
    if (a) assets.push({ id: a.id, kind: a.kind, name: a.name, duration: a.duration, start: a.start, inRotation: a.inRotation, data: await blobToDataUrl(a.blob) });
  }
  const { id, createdAt, drive, ...data } = ev;
  const json = JSON.stringify({ app: 'videobooth', version: 1, event: data, assets });
  downloadBlob(new Blob([json], { type: 'application/json' }), `evento-${(ev.name || 'evento').replace(/[^\w-]+/g, '_')}.json`);
}

async function importEvent(file) {
  const j = JSON.parse(await file.text());
  if (j.app !== 'videobooth' || !j.event) throw new Error('file non riconosciuto');
  const map = {};
  for (const a of j.assets || []) {
    const blob = await (await fetch(a.data)).blob();
    const added = await addAsset({ kind: a.kind, name: a.name, blob, duration: a.duration });
    if (a.start != null || a.inRotation === false) await updateAsset(added.id, { start: a.start, inRotation: a.inRotation });
    map[a.id] = added.id;
  }
  const ev = await createEvent({
    ...j.event, drive: null,
    overlayAssetId: map[j.event.overlayAssetId] || null, musicAssetId: map[j.event.musicAssetId] || null, logoAssetId: map[j.event.logoAssetId] || null,
  });
  toast(`Evento “${ev.name}” importato: ora crea la sua cartella Drive`, 'ok', 6000);
}
