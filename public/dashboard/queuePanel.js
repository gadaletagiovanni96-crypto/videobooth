/**
 * Pannello "Coda Upload": stato dei caricamenti su Google Drive con "Riprova".
 */
import { $, api, toast, esc, fmtTime } from '/shared/ui.js';
import { store, subscribe } from './store.js';

const LABEL = { queued: 'In coda', uploading: 'Caricamento', uploaded: 'Caricato', error: 'Errore' };
const DOT = { queued: 'warn', uploading: 'warn', uploaded: 'ok', error: 'err' };

export function init() {
  $('#queueBody').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-retry]');
    if (!b) return;
    b.disabled = true;
    try { await api('POST', `/api/takes/${b.dataset.retry}/retry-upload`); toast('Upload rimesso in coda'); } catch (err) { toast(err.message, 'err'); }
  });
  subscribe((kind) => { if (['state', 'take'].includes(kind)) render(); });
}

function render() {
  const rows = [...store.takes.values()]
    .filter((t) => t.drive && t.drive.status !== 'none')
    .sort((a, b) => String(b.drive.queuedAt || b.createdAt).localeCompare(String(a.drive.queuedAt || a.createdAt)));
  const c = { queued: 0, uploading: 0, uploaded: 0, error: 0 };
  rows.forEach((t) => { c[t.drive.status] = (c[t.drive.status] || 0) + 1; });

  $('#queueSummary').textContent = `${c.uploaded} caricati · ${c.queued + c.uploading} in coda · ${c.error} errori`;
  const badge = $('#queueBadge');
  badge.textContent = c.error;
  badge.classList.toggle('hidden', !c.error);

  $('#queueBody').innerHTML = rows.length ? rows.map((t) => {
    const d = t.drive;
    return `<tr>
      <td><div class="qthumb" style="background-image:url('${t.thumbUrl || ''}')"></div></td>
      <td>${esc(t.finalUrl ? decodeURIComponent(t.finalUrl.split('/').pop()) : t.id)}</td>
      <td>${fmtTime(t.createdAt)}</td>
      <td>
        <span class="qstatus"><span class="dot ${DOT[d.status]}"></span>${LABEL[d.status]}${d.status === 'uploading' ? ` ${d.progress || 0}%` : ''}${d.attempts > 1 ? ` · tent. ${d.attempts}` : ''}</span>
        ${d.status === 'uploading' ? `<div class="mini-bar"><div style="width:${d.progress || 0}%"></div></div>` : ''}
        ${d.error ? `<div class="qerr">${esc(d.error)}</div>` : ''}
      </td>
      <td>
        ${d.status === 'error' || (d.status === 'queued' && d.error) ? `<button class="btn small" data-retry="${t.id}">↻ Riprova</button>` : ''}
        ${d.link ? `<a class="btn small ghost" href="${esc(d.link)}" target="_blank" rel="noopener">Apri</a>` : ''}
        ${t.finalUrl ? `<a class="btn small ghost" href="${t.finalUrl}" download>⬇</a>` : ''}
      </td>
    </tr>`;
  }).join('') : '<tr><td colspan="5" class="muted">Nessun video approvato.</td></tr>';
}
