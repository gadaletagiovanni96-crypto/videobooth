/**
 * Coda di caricamento su Google Drive (persistente: sopravvive ai riavvii).
 * Stati: queued (In coda) → uploading → done (Caricato) | error (Errore, riprova automatica
 * con attese crescenti) | auth (serve ricollegare Google) | nofolder (manca la cartella).
 */
import { state, takeById, patchTake, liveTake } from './store.js';
import { uploadFile, tokenValid, onAuthChange, AuthError } from './google.js';
import { fileName } from './backup.js';

const MAX_AUTO_ATTEMPTS = 6;
let running = false;

const eventOf = (t) => state.events.find((e) => e.id === t.eventId);

export async function enqueueUpload(id) {
  const t = takeById(id);
  if (!t?.final) return;
  await patchTake(id, { upload: { state: 'queued', progress: 0, attempts: 0, nextAt: 0, error: null } });
  kickUploads();
}

export async function retryUpload(id) {
  const t = takeById(id);
  if (!t) return;
  await patchTake(id, { upload: { ...(t.upload || {}), state: 'queued', attempts: 0, nextAt: 0, error: null } });
  kickUploads();
}

/** Quando l'animatrice cambia/crea la cartella o si ricollega a Google */
export async function requeueBlocked(eventId = null) {
  for (const t of state.takes) {
    if (eventId && t.eventId !== eventId) continue;
    if (['auth', 'nofolder'].includes(t.upload?.state)) await patchTake(t.id, { upload: { ...t.upload, state: 'queued', error: null } });
  }
  kickUploads();
}

function candidates() {
  const now = Date.now();
  return state.takes
    .filter((t) => t.final && (t.upload?.state === 'queued' || (t.upload?.state === 'error' && t.upload.attempts < MAX_AUTO_ATTEMPTS && t.upload.nextAt <= now)))
    .sort((a, b) => (a.approvedAt || a.createdAt) - (b.approvedAt || b.createdAt));
}

export function kickUploads() {
  if (running) return;
  running = true;
  (async () => {
    try {
      for (;;) {
        if (!navigator.onLine) break;
        const t = candidates()[0];
        if (!t) break;
        await uploadOne(t);
      }
    } finally { running = false; }
  })();
}

async function uploadOne(t) {
  const ev = eventOf(t);
  if (!ev?.drive?.folderId) { await patchTake(t.id, { upload: { ...t.upload, state: 'nofolder', error: 'Nessuna cartella Drive per questo evento' } }); return; }
  if (!tokenValid(30)) { await patchTake(t.id, { upload: { ...t.upload, state: 'auth', error: 'Serve ricollegare Google' } }); return; }
  await patchTake(t.id, { upload: { ...t.upload, state: 'uploading', progress: 0, error: null } });
  try {
    const res = await uploadFile({
      blob: t.final, name: fileName(t, 'final'), folderId: ev.drive.folderId,
      onProgress: (p) => liveTake(t.id, { upload: { ...takeById(t.id).upload, progress: p } }),
    });
    await patchTake(t.id, { upload: { state: 'done', progress: 1, fileId: res.id, url: res.webViewLink, doneAt: Date.now(), attempts: (t.upload?.attempts || 0) + 1 } });
  } catch (err) {
    if (err instanceof AuthError) {
      await patchTake(t.id, { upload: { ...takeById(t.id).upload, state: 'auth', error: err.message } });
      return;
    }
    const attempts = (t.upload?.attempts || 0) + 1;
    const wait = Math.min(5 * 60_000, 10_000 * 2 ** (attempts - 1)); // 10s, 20s, 40s… max 5 min
    await patchTake(t.id, { upload: { ...takeById(t.id).upload, state: 'error', error: err.message, attempts, nextAt: Date.now() + wait } });
  }
}

export function initUploads() {
  // all'avvio i caricamenti interrotti ripartono
  for (const t of state.takes) if (t.upload?.state === 'uploading') t.upload.state = 'queued';
  window.addEventListener('online', kickUploads);
  onAuthChange((a) => { if (a.signedIn) requeueBlocked(); });
  setInterval(kickUploads, 10_000);
  kickUploads();
}

export function uploadCounts(eventId = state.activeEventId) {
  const c = { queued: 0, uploading: 0, done: 0, error: 0, auth: 0, nofolder: 0 };
  for (const t of state.takes) if (t.eventId === eventId && t.upload?.state) c[t.upload.state]++;
  return c;
}
