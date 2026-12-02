/**
 * Pannello "Dispositivi": URL LAN con QR per aprire /camera e /display sui dispositivi,
 * download della root CA (HTTPS) e diagnostica di sistema.
 */
import { $, api, esc } from '/shared/ui.js';
import { store, subscribe } from './store.js';

let system = null;

export function init() {
  load();
  setInterval(load, 20000);
  subscribe((kind) => { if (['cameras', 'state'].includes(kind)) render(); });
}

async function load() {
  try { system = await api('GET', '/api/system'); render(); } catch { /* server offline */ }
}

const qr = (text) => `/api/qr?text=${encodeURIComponent(text)}`;

function render() {
  if (!system) return;
  const base = system.urls[0]?.base;
  const card = (title, url) => `
    <div class="dev"><b>${title}</b><img src="${qr(url)}" alt="QR ${title}"><a href="${esc(url)}" target="_blank">${esc(url)}</a></div>`;

  $('#devicesBox').innerHTML = `
    <h3>Apri le interfacce sui dispositivi</h3>
    ${base ? `<div class="dev-grid">
      ${card('📱 Fotocamera', `${base}/camera`)}
      ${card('🖥 Display iPad', `${base}/display`)}
      ${card('🎛 Dashboard', `${base}/dashboard`)}
      ${system.caUrl ? card('🔐 Certificato (1ª volta)', system.caUrl) : ''}
    </div>` : '<p class="hint">Nessuna interfaccia di rete LAN trovata.</p>'}
    ${system.urls.length > 1 ? `<p class="hint">Altri indirizzi: ${system.urls.slice(1).map((u) => `${esc(u.name)} ${esc(u.base)}`).join(' · ')}</p>` : ''}

    <h3>Fotocamere connesse</h3>
    ${store.cameras.length ? store.cameras.map((c) => `<div class="hint">• ${esc(c.label)} (${esc(c.deviceId)}) – ${esc(c.state)}${c.settings ? ` – ${c.settings.width}×${c.settings.height}@${c.settings.fps}` : ''}</div>`).join('') : '<p class="hint">Nessuna.</p>'}

    <h3>Sistema</h3>
    <div class="sys-list">
      <div>${system.https ? '✅ HTTPS attivo' : '⚠️ HTTPS non attivo – la fotocamera su smartphone non funzionerà (npm run https:setup)'}</div>
      <div>${system.ffmpeg ? `✅ ${esc(system.ffmpeg)}` : '❌ FFmpeg non trovato'}</div>
      <div>${system.drive.configured ? `✅ Google Drive (${esc(system.drive.mode)})` : `⚠️ ${esc(system.drive.hint)}`}</div>
      <div>Render: ${system.render.busy ? 'in corso' : 'libero'} · in coda ${system.render.pending}</div>
    </div>`;
}
