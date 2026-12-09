/** Pannello Evento & Drive */
import { $, esc, toast, blobUrl } from '../shared/ui.js';
import { qrSvg } from '../shared/qr.js';
import { idb } from '../shared/idb.js';
import {
  state, subscribe, activeEvent, updateEvent, createEvent, deleteEvent, addAsset, assetById,
} from './store.js';
import * as google from './google.js';
import { requeueBlocked } from './uploads.js';

let filledFor = null;
const saveTimers = {}; // un timer per campo
const form = () => $('#eventForm');

export function initEventPanel() {
  const f = form();
  f.addEventListener('input', (e) => {
    const el = e.target;
    if (!el.name) return;
    if (el.type === 'range') f.querySelector(`output[data-for="${el.name}"]`).textContent = `${el.value}s`;
    clearTimeout(saveTimers[el.name]);
    saveTimers[el.name] = setTimeout(() => save(el), el.type === 'text' ? 400 : 0);
  });
  f.addEventListener('change', (e) => { if (e.target.name) { clearTimeout(saveTimers[e.target.name]); save(e.target); } });

  $('#newEventBtn').addEventListener('click', async () => {
    const name = prompt('Nome del nuovo evento', '');
    if (!name?.trim()) return;
    const cur = activeEvent();
    // copia le impostazioni creative dell'evento attuale, ma non la cartella Drive
    await createEvent({
      name: name.trim(), duration: cur.duration, countdown: cur.countdown, presetId: cur.presetId, overlayAssetId: cur.overlayAssetId,
      musicAssetId: cur.musicAssetId, musicStart: cur.musicStart, bgColor: cur.bgColor, accentColor: cur.accentColor, logoAssetId: cur.logoAssetId,
    });
    toast('Evento creato: ora crea la sua cartella Drive', 'ok');
  });
  $('#deleteEventBtn').addEventListener('click', async () => {
    const ev = activeEvent();
    const n = state.takes.filter((t) => t.eventId === ev.id).length;
    if (!confirm(`Eliminare l'evento “${ev.name}”${n ? ` e i suoi ${n} video salvati su questo dispositivo` : ''}?\n(I video già caricati su Drive restano su Drive.)`)) return;
    await deleteEvent(ev.id);
  });

  $('#logoInput').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const blob = await shrinkImage(file, 800);
      const a = await addAsset({ kind: 'logo', name: file.name, blob });
      await updateEvent(activeEvent().id, { logoAssetId: a.id });
    } catch { toast('Immagine non valida', 'err'); }
  });
  $('#logoRemove').addEventListener('click', () => updateEvent(activeEvent().id, { logoAssetId: null }));

  // --- Google Drive
  $('#signInBtn').addEventListener('click', () => guard(() => google.signIn()));
  $('#switchAccountBtn').addEventListener('click', () => guard(() => google.signIn({ switchAccount: true })));
  $('#signOutBtn').addEventListener('click', () => { if (confirm('Scollegare l\'account Google da questa regia?')) google.signOut(); });
  $('#createFolderBtn').addEventListener('click', () => guard(async () => {
    if (!google.tokenValid(120)) await google.signIn();
    const ev = activeEvent();
    const folder = await google.createEventFolder(folderTitle(ev));
    await setFolder(folder);
  }));
  $('#pickFolderBtn').addEventListener('click', () => guard(async () => {
    const folder = await google.pickFolder();
    if (folder) await setFolder(folder);
  }));
  $('#useFolderBtn').addEventListener('click', () => guard(async () => {
    const id = google.parseFolderId($('#folderLink').value);
    if (!id) throw new Error('Link non valido: deve essere un link a una cartella Drive');
    if (!google.tokenValid(60)) await google.signIn();
    const r = await google.checkFolder(id);
    if (!r.ok) throw new Error(r.reason);
    await setFolder({ ...r, public: true, account: google.authInfo().account?.email });
    $('#folderLink').value = '';
  }));
  $('#changeFolderBtn').addEventListener('click', async () => {
    if (!confirm('Scollegare questa cartella dall\'evento? (La cartella e i video su Drive non vengono cancellati.)')) return;
    await updateEvent(activeEvent().id, { drive: null });
  });
  $('#printQrBtn').addEventListener('click', printQr);
  $('#qrUrlInput').addEventListener('change', (e) => updateEvent(activeEvent().id, { qrUrl: e.target.value.trim() }));

  google.onAuthChange(render);
  subscribe(render);
  render();
}

async function guard(fn) {
  try { await fn(); } catch (err) { if (err.message !== 'Accesso annullato') toast(err.message, 'err', 7000); }
}

async function setFolder(folder) {
  const ev = activeEvent();
  await updateEvent(ev.id, { drive: folder });
  await requeueBlocked(ev.id);
  if (!folder.public) toast('⚠️ Il tuo account non permette di rendere pubblica la cartella: condividila a mano da Drive (“Chiunque abbia il link”).', 'err', 9000);
  else toast(`📁 Cartella pronta: ${folder.name}`, 'ok');
}

const folderTitle = (ev) => `${ev.name} · ${new Date().toLocaleDateString('it-IT')}`;

function save(el) {
  const ev = activeEvent();
  if (!ev) return;
  let v = el.type === 'checkbox' ? el.checked : el.value;
  if (el.type === 'range') v = Number(v);
  if (el.name === 'name') { v = String(v).trim(); if (!v) return; }
  updateEvent(ev.id, { [el.name]: v });
}

function fill(ev) {
  const f = form();
  for (const el of f.querySelectorAll('[name]')) {
    if (el.type === 'checkbox') el.checked = !!ev[el.name];
    else el.value = ev[el.name] ?? '';
    if (el.type === 'range') f.querySelector(`output[data-for="${el.name}"]`).textContent = `${el.value}s`;
  }
  $('#qrUrlInput').value = ev.qrUrl || '';
}

function render() {
  const ev = activeEvent();
  if (!ev) return;
  if (filledFor !== ev.id) { filledFor = ev.id; fill(ev); }

  const logo = assetById(ev.logoAssetId);
  $('#logoPreview').classList.toggle('hidden', !logo);
  $('#logoRemove').classList.toggle('hidden', !logo);
  if (logo) $('#logoPreview').src = blobUrl(logo.blob);

  const configured = google.configured();
  const auth = google.authInfo();
  $('#driveNotConfigured').classList.toggle('hidden', configured);
  $('#driveSignedOut').classList.toggle('hidden', !configured || auth.signedIn || !!(auth.everSignedIn && ev.drive));
  $('#driveSignedIn').classList.toggle('hidden', !configured || !(auth.signedIn || (auth.everSignedIn && ev.drive)));
  $('#driveAccount').textContent = auth.account?.email ? `👤 ${auth.account.email}${auth.signedIn ? '' : ' (da ricollegare)'}` : '';
  $('#pickFolderBtn').classList.toggle('hidden', !google.pickerAvailable());
  $('#createFolderName').textContent = folderTitle(ev);

  const d = ev.drive;
  $('#folderNone').classList.toggle('hidden', !!d);
  $('#folderSet').classList.toggle('hidden', !d);
  if (d) {
    $('#folderName').textContent = `📁 ${d.name}`;
    $('#folderOpen').href = d.url;
    $('#folderPublic').innerHTML = (d.public ? '🌍 Visibile a chiunque abbia il link' : '⚠️ Non pubblica: condividila da Drive')
      + (d.account ? ` · account ${esc(d.account)}` : '')
      + (d.account && auth.account?.email && d.account !== auth.account.email ? '<br>⚠️ Sei collegato con un altro account: i caricamenti falliranno' : '');
    const url = ev.qrUrl || d.url;
    if ($('#folderQr').dataset.url !== url) { $('#folderQr').innerHTML = qrSvg(url, { margin: 1 }); $('#folderQr').dataset.url = url; }
  }
}

/* ------------------------------------------------------------ stampa QR ospiti */

async function printQr() {
  const ev = activeEvent();
  const url = ev.qrUrl || ev.drive?.url;
  if (!url) { toast('Prima crea la cartella Drive', 'err'); return; }
  const logo = assetById(ev.logoAssetId);
  const logoUrl = logo ? await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(logo.blob); }) : '';
  const w = window.open('', '_blank');
  if (!w) { toast('Il browser ha bloccato la finestra di stampa', 'err'); return; }
  w.document.write(`<!doctype html><html lang="it"><head><meta charset="utf-8"><title>QR ${esc(ev.name)}</title>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style>
    @page { size: A4 portrait; margin: 14mm; }
    body { font-family: system-ui, -apple-system, sans-serif; text-align: center; color: #111; margin: 0; }
    .sheet { display: flex; flex-direction: column; align-items: center; gap: 8mm; padding-top: 6mm; }
    img.logo { max-height: 35mm; max-width: 120mm; object-fit: contain; }
    h1 { font-size: 30pt; margin: 0; }
    h2 { font-size: 15pt; margin: 0; font-weight: 500; color: #444; }
    .qr { width: 120mm; border: 3mm solid ${esc(ev.accentColor || '#ff3d7f')}; border-radius: 8mm; padding: 5mm; }
    .qr svg { width: 100%; height: auto; display: block; }
    p { font-size: 15pt; margin: 0; }
    small { color: #777; word-break: break-all; }
    .noprint { margin-top: 10mm; }
    @media print { .noprint { display: none; } }
  </style></head><body><div class="sheet">
    ${logoUrl ? `<img class="logo" src="${logoUrl}" alt="">` : ''}
    <h1>${esc(ev.name)}</h1>${ev.subtitle ? `<h2>${esc(ev.subtitle)}</h2>` : ''}
    <div class="qr">${qrSvg(url, { margin: 1 })}</div>
    <p>📱 Inquadra il QR con la fotocamera<br><b>e scarica il tuo video 360°</b></p>
    <p style="font-size:11pt;color:#555">I video compaiono pochi minuti dopo la ripresa</p>
    <small>${esc(url)}</small>
    <button class="noprint" onclick="print()" style="font-size:16pt;padding:10px 24px">🖨 Stampa</button>
  </div><script>setTimeout(() => print(), 400);<\/script></body></html>`);
  w.document.close();
  idb.put('kv', true, 'printedQr').catch(() => {});
}

/** Riduce le immagini grandi (il logo viaggia verso lo schermo QR) */
async function shrinkImage(file, max) {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  if (k === 1 && file.size < 400_000) return file;
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((r) => c.toBlob(r, 'image/png'));
}
