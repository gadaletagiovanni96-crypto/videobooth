/**
 * Backup locale.
 *  - Sempre: video grezzi e finali restano nel browser (IndexedDB) finché non li elimini.
 *  - Su computer (Chrome/Edge): puoi scegliere una cartella del disco; ogni video
 *    viene copiato lì in automatico (raw/ e finali/).
 *  - Su tablet: pulsante “Scarica” su ogni video e “Scarica tutti” nella Coda.
 */
import { idb } from '../shared/idb.js';
import { downloadBlob } from '../shared/ui.js';
import { state, emit } from './store.js';

export const folderSupported = typeof window.showDirectoryPicker === 'function';
let dir = null;
export const backupState = { name: null, needsPermission: false, error: null };

export async function initBackup() {
  if (!folderSupported) return;
  dir = (await idb.get('kv', 'backupDir').catch(() => null)) || null;
  if (dir) {
    backupState.name = dir.name;
    backupState.needsPermission = (await dir.queryPermission({ mode: 'readwrite' })) !== 'granted';
  }
  emit();
}

export async function chooseFolder() {
  dir = await window.showDirectoryPicker({ id: 'videobooth', mode: 'readwrite' });
  await idb.put('kv', dir, 'backupDir');
  backupState.name = dir.name;
  backupState.needsPermission = false;
  emit();
}

/** Dopo un riavvio il browser chiede di nuovo il permesso (serve un tocco dell'utente) */
export async function regrant() {
  if (!dir) return;
  backupState.needsPermission = (await dir.requestPermission({ mode: 'readwrite' })) !== 'granted';
  emit();
  if (!backupState.needsPermission) for (const t of state.takes) { backupTake(t, 'raw'); backupTake(t, 'final'); }
}

export async function forgetFolder() {
  dir = null;
  await idb.del('kv', 'backupDir');
  backupState.name = null;
  emit();
}

const slug = (s) => String(s || 'evento').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'evento';
const extOf = (mime) => (/webm/.test(mime || '') ? 'webm' : 'mp4');

export function fileName(take, kind) {
  const ev = state.events.find((e) => e.id === take.eventId);
  const n = String(take.number || 0).padStart(3, '0');
  const d = new Date(take.createdAt);
  const hhmm = `${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
  return kind === 'raw' ? `${slug(ev?.name)}_${n}_${hhmm}_raw.${extOf(take.rawMime)}` : `${slug(ev?.name)}_${n}_${hhmm}.mp4`;
}

export async function backupTake(take, kind) {
  const blob = kind === 'raw' ? take?.raw : take?.final;
  if (!dir || !blob || backupState.needsPermission || take.backup?.[kind]) return;
  try {
    const ev = state.events.find((e) => e.id === take.eventId);
    const evDir = await dir.getDirectoryHandle(slug(ev?.name), { create: true });
    const sub = await evDir.getDirectoryHandle(kind === 'raw' ? 'raw' : 'finali', { create: true });
    const fh = await sub.getFileHandle(fileName(take, kind), { create: true });
    const w = await fh.createWritable();
    await w.write(blob);
    await w.close();
    const cur = state.takes.find((t) => t.id === take.id);
    if (cur) { cur.backup = { ...cur.backup, [kind]: true }; await idb.put('takes', cur); }
    backupState.error = null;
  } catch (err) {
    backupState.error = err.message;
    if (err.name === 'NotAllowedError') backupState.needsPermission = true;
  }
  emit();
}

export function downloadTake(take, kind = 'final') {
  const blob = kind === 'raw' ? take.raw : take.final;
  if (blob) downloadBlob(blob, fileName(take, kind));
}
