/**
 * Coda di montaggio: un video alla volta, direttamente sul dispositivo regia
 * (WebCodecs: nessun server, nessun FFmpeg da installare).
 */
import { state, takeById, patchTake, liveTake, activeEvent, assetById } from './store.js';
import { renderTake } from './render.js';
import { byId } from './presets.js';
import { backupTake } from './backup.js';
import { enqueueUpload } from './uploads.js';

let running = false;

export function kickRender() {
  if (running) return;
  running = true;
  (async () => {
    try {
      for (;;) {
        const next = state.takes.filter((t) => t.status === 'received' && t.raw).sort((a, b) => a.createdAt - b.createdAt)[0];
        if (!next) break;
        await renderOne(next.id);
      }
    } finally { running = false; }
  })();
}

/* ---- musica: brano fisso oppure casuale tra quelli in rotazione (nessuna ripetizione finché non sono usciti tutti) ---- */
export const musicPool = () => state.assets.filter((a) => a.kind === 'music' && a.inRotation !== false);

function pickMusic(take, ev) {
  if (take.musicAssetId !== undefined) return assetById(take.musicAssetId); // rifacimento: stesso brano
  if (!ev.musicRandom) return assetById(ev.musicAssetId);
  const pool = musicPool();
  if (!pool.length) return null;
  // brani usati nelle ultime riprese (dallo storico salvato: vale anche dopo un riavvio della regia)
  const recent = state.takes
    .filter((t) => t.eventId === ev.id && t.id !== take.id && t.musicAssetId)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, pool.length - 1)
    .map((t) => t.musicAssetId);
  const fresh = pool.filter((a) => !recent.includes(a.id));
  const from = fresh.length ? fresh : pool;
  return from[Math.floor(Math.random() * from.length)];
}

/** Punto di inizio scelto nel trimmer per quel brano */
const musicStartOf = (music, ev) => (music ? music.start ?? (music.id === ev.musicAssetId ? ev.musicStart : 0) ?? 0 : 0);

async function renderOne(id) {
  const take = takeById(id);
  const ev = state.events.find((e) => e.id === take.eventId) || activeEvent();
  const overlay = assetById(ev.overlayAssetId);
  const music = pickMusic(take, ev);
  const preset = byId(take.presetId || ev.presetId);
  await patchTake(id, { status: 'rendering', progress: 0, error: null, presetId: preset.id, musicAssetId: music?.id || null, musicName: music?.name || null });
  backupTake(takeById(id), 'raw');
  try {
    const out = await renderTake({
      raw: take.raw, preset, overlay: overlay?.blob || null, music: music?.blob || null, musicStart: musicStartOf(music, ev),
      onProgress: (p) => liveTake(id, { progress: p }),
    });
    const auto = !!ev.autoApprove;
    await patchTake(id, {
      status: auto ? 'approved' : 'review', final: out.blob, thumb: out.thumb, outDuration: out.duration,
      sourceDuration: out.sourceDuration, progress: 1, renderedAt: Date.now(),
    });
    if (!state.selectedTakeId || takeById(state.selectedTakeId)?.status !== 'review') state.selectedTakeId = id;
    if (auto) await approveTake(id);
  } catch (err) {
    console.error(err);
    await patchTake(id, { status: 'failed', error: `Montaggio non riuscito: ${err.message || err}` });
  }
}

export async function approveTake(id) {
  const t = await patchTake(id, { status: 'approved', approvedAt: Date.now() });
  backupTake(t, 'final');
  await enqueueUpload(id);
}

export async function discardTake(id) {
  await patchTake(id, { status: 'discarded', final: null, thumb: null, upload: null });
}

/** Rifà il montaggio (es. dopo aver cambiato effetto o musica) */
export async function rerender(id, presetId = null, { newMusic = false } = {}) {
  await patchTake(id, { status: 'received', presetId, final: null, upload: null, ...(newMusic ? { musicAssetId: undefined } : {}) });
  kickRender();
}
