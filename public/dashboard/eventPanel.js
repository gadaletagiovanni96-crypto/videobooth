/**
 * Pannello "Evento": creazione/modifica/selezione dell'evento attivo.
 */
import { $, api, toast, esc } from '/shared/ui.js';
import { store, subscribe, activeEvent } from './store.js';

let mode = 'edit';      // 'edit' | 'new'
let dirty = false;      // non sovrascrivere il form mentre l'operatore scrive
let lastEventKey = null;

export function init() {
  const form = $('#eventForm');
  form.addEventListener('input', (e) => {
    dirty = true;
    if (e.target.name === 'recordDuration') $('#durOut').textContent = e.target.value;
    if (e.target.name === 'countdown') $('#cdOut').textContent = e.target.value;
  });
  form.addEventListener('submit', save);

  $('#newEventBtn').addEventListener('click', () => {
    mode = 'new';
    dirty = true;
    form.reset();
    $('#durOut').textContent = 10; $('#cdOut').textContent = 3;
    $('#logoPreview').classList.add('hidden');
    $('#removeLogoWrap').classList.add('hidden');
    $('#folderInfo').textContent = '';
    $('#saveEventBtn').textContent = 'Crea evento';
    form.name.focus();
  });

  $('#deleteEventBtn').addEventListener('click', async () => {
    const e = activeEvent();
    if (!e || !confirm(`Eliminare l'evento "${e.name}"? I video su disco NON vengono cancellati.`)) return;
    try { await api('DELETE', `/api/events/${e.id}`); toast('Evento eliminato'); } catch (err) { toast(err.message, 'err'); }
  });

  $('#checkDriveBtn').addEventListener('click', async () => {
    const info = $('#folderInfo');
    info.textContent = 'Verifica in corso…';
    try {
      const r = await api('POST', '/api/drive/check', { url: form.driveFolderUrl.value });
      info.innerHTML = `✅ Cartella <b>${esc(r.name)}</b> (ID ${esc(r.folderId)}) ${r.writable ? '· scrivibile' : '· ⚠️ NON scrivibile con questo account'}`;
    } catch (err) {
      info.textContent = `⚠️ ${err.message}`;
    }
  });

  $('#activeEventSelect').addEventListener('change', async (e) => {
    try {
      await api('POST', `/api/events/${e.target.value}/activate`);
      dirty = false; mode = 'edit';
    } catch (err) { toast(err.message, 'err'); }
  });

  subscribe((kind) => { if (kind === 'state') render(); });
}

function render() {
  const s = store.snapshot;
  const ev = s.activeEvent;
  const sel = $('#activeEventSelect');
  sel.innerHTML = s.events.length
    ? s.events.map((e) => `<option value="${e.id}" ${e.id === ev?.id ? 'selected' : ''}>${esc(e.name)}</option>`).join('')
    : '<option>— nessun evento —</option>';
  $('#deleteEventBtn').classList.toggle('hidden', !ev);

  if (!ev && mode !== 'new') { $('#newEventBtn').click(); return; }

  // ricarica il form solo se cambia evento o non ci sono modifiche in corso
  const key = ev ? `${ev.id}:${ev.updatedAt || ev.createdAt}` : null;
  const sameEvent = !!lastEventKey && lastEventKey.split(':')[0] === ev.id;
  if (mode === 'new' || (dirty && sameEvent)) return;
  lastEventKey = key;
  fill(ev);
}

function fill(ev) {
  const f = $('#eventForm');
  mode = 'edit';
  dirty = false;
  $('#saveEventBtn').textContent = 'Salva evento';
  f.name.value = ev.name || '';
  f.driveFolderUrl.value = ev.driveFolderUrl || '';
  f.recordDuration.value = ev.recordDuration; $('#durOut').textContent = ev.recordDuration;
  f.countdown.value = ev.countdown; $('#cdOut').textContent = ev.countdown;
  f.subtitle.value = ev.display?.subtitle || '';
  f.bgColor.value = ev.display?.bgColor || '#0b0b12';
  f.accentColor.value = ev.display?.accentColor || '#ff3d7f';
  f.qrUrlOverride.value = ev.qrUrlOverride || '';
  f.logo.value = '';
  f.removeLogo.checked = false;
  const img = $('#logoPreview');
  img.classList.toggle('hidden', !ev.logoUrl);
  $('#removeLogoWrap').classList.toggle('hidden', !ev.logoUrl);
  if (ev.logoUrl) img.src = ev.logoUrl;
  $('#folderInfo').innerHTML = ev.driveFolderId
    ? `Folder ID: <code>${esc(ev.driveFolderId)}</code>`
    : (ev.driveFolderUrl ? '⚠️ Impossibile estrarre l\'ID dal link' : 'Nessuna cartella: il QR non verrà mostrato');
}

async function save(e) {
  e.preventDefault();
  const f = e.target;
  const fd = new FormData(f);
  if (!f.logo.files.length) fd.delete('logo');
  if (!f.removeLogo.checked) fd.delete('removeLogo');
  try {
    if (mode === 'new') {
      const created = await api('POST', '/api/events', fd);
      await api('POST', `/api/events/${created.id}/activate`);
      toast(`Evento "${created.name}" creato e attivato`, 'ok');
    } else {
      await api('PUT', `/api/events/${activeEvent().id}`, fd);
      toast('Evento salvato', 'ok');
    }
    mode = 'edit';
    dirty = false;
    lastEventKey = null;
  } catch (err) { toast(err.message, 'err'); }
}
