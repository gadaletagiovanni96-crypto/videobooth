/**
 * Pannello "Grafica & Audio": cornici PNG 9:16 e brani MP3 (con trimmer da 15 s).
 */
import { $, api, toast, esc } from '/shared/ui.js';
import { store, subscribe, activeEvent, patchActiveEvent, presetById, estimateDuration } from './store.js';
import { actions } from './actions.js';
import { mountTrimmer } from './audioTrimmer.js';

let trimmer = null;

export function init() {
  $('#overlayFile').addEventListener('change', (e) => upload('overlay', e.target));
  $('#audioFile').addEventListener('change', (e) => upload('audio', e.target));
  subscribe((kind) => { if (['assets', 'state', 'presets'].includes(kind)) render(); });
}

async function upload(type, input) {
  const file = input.files[0];
  if (!file) return;
  const fd = new FormData();
  fd.append('file', file);
  try {
    toast(`Caricamento ${file.name}…`);
    const asset = await api('POST', `/api/assets/${type}`, fd);
    if (asset.warning) toast(asset.warning, 'err', 6000);
    await actions.reloadAssets();
    // come su Instagram: appena caricata, la canzone viene selezionata e si apre il trimmer
    if (activeEvent()) await patchActiveEvent({ [type === 'overlay' ? 'overlayId' : 'audioId']: asset.id });
    toast(type === 'audio' ? '🎵 Brano caricato: scegli il pezzo da 15s' : 'Cornice caricata e selezionata', 'ok');
  } catch (err) { toast(err.message, 'err'); }
  input.value = '';
}

async function select(field, id) {
  try { await patchActiveEvent({ [field]: id || '' }); } catch (err) { toast(err.message, 'err'); }
}

async function remove(id, name) {
  if (!confirm(`Eliminare "${name}"?`)) return;
  try { await api('DELETE', `/api/assets/${id}`); await actions.reloadAssets(); } catch (err) { toast(err.message, 'err'); }
}

function render() {
  const ev = activeEvent();
  const overlays = store.assets.filter((a) => a.type === 'overlay');
  const songs = store.assets.filter((a) => a.type === 'audio');

  $('#overlayList').innerHTML = `
    <button class="asset none ${!ev?.overlayId ? 'sel' : ''}" data-id="">Nessuna cornice</button>
    ${overlays.map((a) => `
      <button class="asset ${ev?.overlayId === a.id ? 'sel' : ''}" data-id="${a.id}" title="${esc(a.name)}">
        <img src="${a.url}" alt="" loading="lazy"><span class="name">${esc(a.name)}</span>
        <span class="del" data-del="${a.id}" title="Elimina">✕</span>
      </button>`).join('')}`;
  $('#overlayList').querySelectorAll('.asset').forEach((b) => b.addEventListener('click', (e) => {
    const del = e.target.closest('[data-del]');
    if (del) { e.stopPropagation(); remove(del.dataset.del, b.title); return; }
    select('overlayId', b.dataset.id);
  }));

  $('#audioList').innerHTML = `
    <div class="audio-item ${!ev?.audioId ? 'sel' : ''}" data-id="">🔇 Nessuna musica (traccia muta)</div>
    ${songs.map((a) => `
      <div class="audio-item ${ev?.audioId === a.id ? 'sel' : ''}" data-id="${a.id}" title="${esc(a.name)}">
        🎵 ${esc(a.name)}
        <span class="meta">${a.duration ? `${Math.floor(a.duration / 60)}:${String(Math.round(a.duration % 60)).padStart(2, '0')}` : ''}
          ${a.clipStart ? ` · pezzo da ${a.clipStart.toFixed(1)}s` : ''}</span>
        <button class="del" data-del="${a.id}" title="Elimina">✕</button>
      </div>`).join('')}`;
  $('#audioList').querySelectorAll('.audio-item').forEach((b) => b.addEventListener('click', (e) => {
    const del = e.target.closest('[data-del]');
    if (del) { e.stopPropagation(); remove(del.dataset.del, b.title); return; }
    select('audioId', b.dataset.id);
  }));

  // trimmer per il brano selezionato
  const song = songs.find((a) => a.id === ev?.audioId);
  const vDur = ev ? estimateDuration(presetById(ev.presetId), ev.recordDuration) : null;
  if (!song) {
    trimmer?.destroy();
    trimmer = null;
  } else if (trimmer?.assetId !== song.id) {
    trimmer?.destroy();
    trimmer = mountTrimmer($('#trimmer'), {
      asset: song,
      start: ev.audioOffset ?? song.clipStart ?? 0,
      videoDuration: vDur,
      onSave: async (clipStart, clipLength) => {
        await api('PUT', `/api/assets/${song.id}/clip`, { clipStart, clipLength });
        await actions.reloadAssets();
      },
    });
  } else {
    trimmer.setVideoDuration(vDur);
  }
}
