/** Pannelli Grafica & Musica (con trimmer 15s stile Instagram) ed Effetti */
import { $, $$, esc, toast, blobUrl, fmtSec } from '../shared/ui.js';
import { state, subscribe, activeEvent, updateEvent, addAsset, deleteAsset, assetById, updateAsset } from './store.js';
import { mountTrimmer } from './trimmer.js';
import { PRESETS, byId, estimateDuration } from './presets.js';

let trimmer = null;
let trimmerKey = '';

export function initAssetsPanel() {
  $('#overlayInput').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const bmp = await createImageBitmap(file);
      const ratio = bmp.width / bmp.height;
      if (Math.abs(ratio - 9 / 16) > 0.02) toast(`Attenzione: l'immagine è ${bmp.width}×${bmp.height}, non 9:16. Verrà adattata a 1080×1920.`, '', 6000);
      const a = await addAsset({ kind: 'overlay', name: file.name, blob: file });
      await updateEvent(activeEvent().id, { overlayAssetId: a.id });
    } catch { toast('PNG non valido', 'err'); }
  });

  $('#musicInput').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const duration = await audioDuration(file);
      const a = await addAsset({ kind: 'music', name: file.name.replace(/\.[^.]+$/, ''), blob: file, duration });
      await updateEvent(activeEvent().id, { musicAssetId: a.id, musicStart: 0 });
      toast('Brano caricato: scegli il pezzo da 15 secondi', 'ok');
    } catch { toast('Formato audio non supportato da questo browser (usa MP3 o M4A)', 'err'); }
  });

  $('#overlayGrid').addEventListener('click', async (e) => {
    const del = e.target.closest('[data-del]');
    if (del) { e.stopPropagation(); if (confirm('Eliminare questa cornice?')) await deleteAsset(del.dataset.del); return; }
    const b = e.target.closest('[data-id]');
    if (b) await updateEvent(activeEvent().id, { overlayAssetId: b.dataset.id || null });
  });
  $('#musicList').addEventListener('click', async (e) => {
    const del = e.target.closest('[data-del]');
    if (del) { e.stopPropagation(); if (confirm('Eliminare questo brano?')) await deleteAsset(del.dataset.del); return; }
    const rot = e.target.closest('[data-rot]');
    if (rot) { e.stopPropagation(); await updateAsset(rot.dataset.rot, { inRotation: rot.checked }); return; }
    const b = e.target.closest('[data-id]');
    if (!b) return;
    const ev = activeEvent();
    const id = b.dataset.id || null;
    const a = assetById(id);
    if (id !== ev.musicAssetId) await updateEvent(ev.id, { musicAssetId: id, musicStart: a?.start ?? 0 });
  });
  $('#musicMode').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-mode]');
    if (!b) return;
    const ev = activeEvent();
    const random = b.dataset.mode === 'random';
    const patch = { musicRandom: random };
    if (random && !ev.musicAssetId) patch.musicAssetId = state.assets.find((a) => a.kind === 'music')?.id || null;
    await updateEvent(ev.id, patch);
    if (random && state.assets.filter((a) => a.kind === 'music').length < 2) toast('Carica almeno 2 brani per alternarli', '', 5000);
  });
  $('#presetGrid').addEventListener('click', (e) => {
    const b = e.target.closest('[data-preset]');
    if (b) updateEvent(activeEvent().id, { presetId: b.dataset.preset });
  });

  subscribe(render);
  render();
}

function audioDuration(blob) {
  return new Promise((resolve, reject) => {
    const a = new Audio();
    a.preload = 'metadata';
    setTimeout(() => resolve(null), 6000); // la durata vera arriva comunque dal trimmer
    a.onloadedmetadata = () => resolve(Number.isFinite(a.duration) ? a.duration : null);
    a.onerror = reject;
    a.src = blobUrl(blob);
  });
}

function graph(p, rec) {
  return p.segments.map((s) => {
    const out = ((s.to - s.from) * rec) / s.speed;
    const h = Math.max(15, Math.min(100, (s.speed / 2) * 100));
    return `<div class="${s.reverse ? 'rev' : ''}" style="flex:${out.toFixed(2)};height:${h}%" title="${s.speed}x${s.reverse ? ' indietro' : ''}"></div>`;
  }).join('');
}

function render() {
  const ev = activeEvent();
  if (!ev) return;
  const overlays = state.assets.filter((a) => a.kind === 'overlay');
  const music = state.assets.filter((a) => a.kind === 'music');

  $('#overlayGrid').innerHTML = `<button class="asset none ${!ev.overlayAssetId ? 'sel' : ''}" data-id="">Nessuna cornice</button>`
    + overlays.map((a) => `<button class="asset ${ev.overlayAssetId === a.id ? 'sel' : ''}" data-id="${a.id}">
        <img src="${blobUrl(a.blob)}" alt=""><span class="name">${esc(a.name)}</span><span class="del" data-del="${a.id}">✕</span></button>`).join('');

  const random = !!ev.musicRandom;
  $$('#musicMode button').forEach((b) => b.classList.toggle('active', (b.dataset.mode === 'random') === random));
  $('#randomHint').classList.toggle('hidden', !random);
  const startOf = (a) => a.start ?? (ev.musicAssetId === a.id ? ev.musicStart : 0) ?? 0;
  $('#musicList').innerHTML = (random ? '' : `<div class="audio-item ${!ev.musicAssetId ? 'sel' : ''}" data-id="">🔇 Nessuna musica (video muto)</div>`)
    + music.map((a) => `<div class="audio-item ${ev.musicAssetId === a.id ? 'sel' : ''} ${random && a.inRotation === false ? 'off' : ''}" data-id="${a.id}">
        ${random ? `<input type="checkbox" class="rot" data-rot="${a.id}" ${a.inRotation !== false ? 'checked' : ''} title="In rotazione">` : '🎵'} ${esc(a.name)}
        <span class="meta">${a.duration ? fmtSec(a.duration) : ''}${random || ev.musicAssetId === a.id ? ` · da ${fmtSec(startOf(a))}` : ''}</span>
        <span class="del" data-del="${a.id}">✕</span></div>`).join('');

  // trimmer: rimontato solo se cambia brano/evento (così non si interrompe l'ascolto)
  const sel = assetById(ev.musicAssetId);
  const vDur = estimateDuration(byId(ev.presetId), ev.duration);
  const key = sel ? `${ev.id}|${sel.id}` : '';
  if (key !== trimmerKey) {
    trimmer?.destroy();
    trimmer = null;
    trimmerKey = key;
    if (sel) {
      const evId = ev.id;
      trimmer = mountTrimmer($('#trimmer'), {
        asset: sel, start: sel.start ?? ev.musicStart ?? 0, videoDuration: vDur,
        // ogni brano ricorda il suo pezzo (serve per la musica casuale)
        onSave: async (start) => { await updateAsset(sel.id, { start }); await updateEvent(evId, { musicStart: start }); },
      });
    }
  } else trimmer?.setVideoDuration(vDur);

  $('#effectsHint').textContent = `${ev.duration}s registrati`;
  $('#presetGrid').innerHTML = PRESETS.map((p) => `
    <button class="preset ${ev.presetId === p.id ? 'sel' : ''}" data-preset="${p.id}">
      <div class="p-name">${esc(p.name)}</div>
      <div class="p-desc">${esc(p.description)}</div>
      <div class="speed-graph">${graph(p, ev.duration)}</div>
      <div class="p-dur">${ev.duration}s registrati → ${estimateDuration(p, ev.duration).toFixed(1)}s di video</div>
    </button>`).join('');
}
