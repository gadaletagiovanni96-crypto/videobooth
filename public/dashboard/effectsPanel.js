/**
 * Pannello "Effetti": scelta del preset di Speed Ramping con grafico velocità.
 */
import { $, toast, esc } from '/shared/ui.js';
import { store, subscribe, activeEvent, patchActiveEvent, estimateDuration } from './store.js';

export function init() {
  subscribe((kind) => { if (['presets', 'state'].includes(kind)) render(); });
}

function graph(p, recDur) {
  // larghezza = durata nel video finale, altezza = velocità (0.25x … 2x)
  return p.segments.map((s) => {
    const out = ((s.to - s.from) * recDur) / s.speed;
    const h = Math.max(15, Math.min(100, (s.speed / 2) * 100));
    return `<div class="${s.reverse ? 'rev' : ''}" style="flex:${out.toFixed(2)};height:${h}%" title="${s.speed}x${s.reverse ? ' reverse' : ''}"></div>`;
  }).join('');
}

function render() {
  const ev = activeEvent();
  const rec = ev?.recordDuration || 10;
  $('#presetList').innerHTML = store.presets.map((p) => `
    <button class="preset ${ev?.presetId === p.id ? 'sel' : ''}" data-id="${p.id}">
      <div class="p-name">${esc(p.name)}</div>
      <div class="p-desc">${esc(p.description)}</div>
      <div class="speed-graph">${graph(p, rec)}</div>
      <div class="p-dur">${rec}s registrati → ${estimateDuration(p, rec).toFixed(1)}s di video</div>
    </button>`).join('');
  $('#presetList').querySelectorAll('.preset').forEach((b) => b.addEventListener('click', async () => {
    try { await patchActiveEvent({ presetId: b.dataset.id }); } catch (e) { toast(e.message, 'err'); }
  }));
}
