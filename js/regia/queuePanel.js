/** Pannello Coda: tutti i video dell'evento, stato di caricamento su Drive, Riprova, backup */
import { $, esc, toast, blobUrl, fmtTime, fmtBytes } from '../shared/ui.js';
import { storageInfo } from '../shared/idb.js';
import { state, subscribe, eventTakes, takeById, removeTake, patchTake, select } from './store.js';
import { retryUpload, uploadCounts } from './uploads.js';
import { rerender } from './renderQueue.js';
import { downloadTake, folderSupported, backupState, chooseFolder, forgetFolder } from './backup.js';

const STATUS = {
  starting: '⏳ Avvio', countdown: '⏳ Countdown', recording: '🔴 Ripresa', sending: '📶 Invio', receiving: '📶 Ricezione',
  waiting: '⏸ Attesa telefono', received: '⏳ In coda montaggio', rendering: '⚙️ Montaggio', review: '👀 Da approvare',
  approved: '✔ Approvato', discarded: '✖ Scartato', failed: '⚠️ Errore',
};

export function initQueuePanel() {
  $('#queueBody').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const t = takeById(b.dataset.id);
    if (!t) return;
    switch (b.dataset.act) {
      case 'retry': await retryUpload(t.id); break;
      case 'rerender': await rerender(t.id, t.presetId); break;
      case 'download': downloadTake(t); break;
      case 'raw': downloadTake(t, 'raw'); break;
      case 'view': select(t.id); document.querySelector('[data-tab="live"]').click(); break;
      case 'del':
        if (confirm(`Eliminare il video #${t.number} da questo dispositivo?${t.upload?.state === 'done' ? ' (La copia su Drive resta.)' : ''}`)) await removeTake(t.id);
        break;
      default:
    }
  });
  $('#retryAllBtn').addEventListener('click', async () => {
    const list = eventTakes().filter((t) => ['error', 'auth', 'nofolder'].includes(t.upload?.state));
    for (const t of list) await retryUpload(t.id);
    toast(list.length ? `${list.length} video rimessi in coda` : 'Nessun errore da riprovare');
  });
  $('#downloadAllBtn').addEventListener('click', async () => {
    const list = eventTakes().filter((t) => t.final && t.status !== 'discarded');
    if (!list.length) return toast('Nessun video finale');
    toast(`Scarico ${list.length} video… (il browser potrebbe chiedere di consentire più download)`);
    for (const t of list.reverse()) { downloadTake(t); await new Promise((r) => setTimeout(r, 700)); }
  });
  $('#freeSpaceBtn').addEventListener('click', async () => {
    const takes = state.takes;
    const discarded = takes.filter((t) => t.status === 'discarded');
    const uploaded = takes.filter((t) => t.upload?.state === 'done' && (t.raw || t.final));
    if (!discarded.length && !uploaded.length) return toast('Niente da liberare: mantengo i video non ancora caricati');
    if (!confirm(`Libera spazio su questo dispositivo:\n• ${uploaded.length} video già caricati su Drive (restano su Drive)\n• ${discarded.length} video scartati\n\nI video non ancora caricati NON vengono toccati. Procedere?`)) return;
    for (const t of discarded) await removeTake(t.id, { silent: true });
    for (const t of uploaded) await patchTake(t.id, { raw: null, final: null, freed: true });
    toast('Spazio liberato', 'ok');
    renderStorage();
  });

  $('#chooseBackupBtn').addEventListener('click', async () => { try { await chooseFolder(); toast('Backup attivo: i nuovi video verranno copiati nella cartella', 'ok'); } catch { /* annullato */ } });
  $('#forgetBackupBtn').addEventListener('click', forgetFolder);

  subscribe(render);
  render();
  renderStorage();
  setInterval(renderStorage, 30_000);
}

async function renderStorage() {
  const s = await storageInfo();
  $('#storageHint').textContent = s?.quota ? `Spazio usato dall'app su questo dispositivo: ${fmtBytes(s.used)} di ${fmtBytes(s.quota)} disponibili.` : '';
}

function uploadCell(t) {
  const u = t.upload;
  if (t.status === 'discarded') return '<span class="muted">—</span>';
  if (!u) return t.status === 'review' ? '<span class="muted">dopo l\'approvazione</span>' : '<span class="muted">—</span>';
  switch (u.state) {
    case 'queued': return '⏳ In coda';
    case 'uploading': return `<div class="qstatus">⬆ ${Math.round((u.progress || 0) * 100)}%<div class="mini-bar"><div style="width:${Math.round((u.progress || 0) * 100)}%"></div></div></div>`;
    case 'done': return `✅ Caricato${u.url ? ` <a class="qlink" href="${esc(u.url)}" target="_blank" rel="noopener">apri</a>` : ''}`;
    case 'auth': return '🔑 Serve accesso Google';
    case 'nofolder': return '📁 Manca cartella Drive';
    case 'error': return `<div>❌ Errore <button class="btn small" data-act="retry" data-id="${t.id}">Riprova</button></div><div class="qerr">${esc(u.error || '')}${u.attempts < 6 ? ' · riprovo da solo' : ''}</div>`;
    default: return esc(u.state);
  }
}

function render() {
  const takes = eventTakes();
  const c = uploadCounts();
  $('#queueSummary').textContent = `${takes.length} video · ${c.done} caricati · ${c.queued + c.uploading} in coda${c.error ? ` · ${c.error} errori` : ''}`;
  const problems = c.error + c.auth + c.nofolder;
  $('#queueBadge').textContent = problems;
  $('#queueBadge').classList.toggle('hidden', !problems);

  $('#queueBody').innerHTML = takes.map((t) => `<tr>
    <td><div class="qthumb" style="background-image:url(${t.thumb ? blobUrl(t.thumb) : ''})"></div></td>
    <td>${t.number}</td>
    <td>${fmtTime(new Date(t.createdAt).toISOString())}</td>
    <td>${STATUS[t.status] || esc(t.status)}${t.status === 'rendering' ? ` ${Math.round((t.progress || 0) * 100)}%` : ''}${t.error && t.status === 'failed' ? `<div class="qerr">${esc(t.error)}</div>` : ''}</td>
    <td>${uploadCell(t)}</td>
    <td class="row-inline">
      ${t.final ? `<button class="btn small ghost" data-act="view" data-id="${t.id}" title="Guarda">👁</button><button class="btn small ghost" data-act="download" data-id="${t.id}" title="Scarica finale">⬇</button>` : ''}
      ${t.raw ? `<button class="btn small ghost" data-act="raw" data-id="${t.id}" title="Scarica grezzo">RAW</button>` : ''}
      ${t.status === 'failed' && t.raw ? `<button class="btn small" data-act="rerender" data-id="${t.id}">Rifai</button>` : ''}
      ${t.freed ? '<span class="muted">liberato</span>' : ''}
      <button class="btn small ghost" data-act="del" data-id="${t.id}" title="Elimina">🗑</button>
    </td></tr>`).join('') || '<tr><td colspan="6" class="muted">Ancora nessun video per questo evento.</td></tr>';

  $('#backupFolderBox').classList.toggle('hidden', !folderSupported);
  $('#backupName').textContent = backupState.name ? `📂 ${backupState.name}${backupState.error ? ` · ⚠️ ${backupState.error}` : ''}` : 'nessuna';
  $('#forgetBackupBtn').classList.toggle('hidden', !backupState.name);
}
