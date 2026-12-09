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

async function renderOne(id) {
  const take = takeById(id);
  const ev = state.events.find((e) => e.id === take.eventId) || activeEvent();
  const overlay = assetById(ev.overlayAssetId);
  const music = assetById(ev.musicAssetId);
  const preset = byId(take.presetId || ev.presetId);
  await patchTake(id, { status: 'rendering', progress: 0, error: null, presetId: preset.id });
  backupTake(takeById(id), 'raw');
  try {
    const out = await renderTake({
      raw: take.raw, preset, overlay: overlay?.blob || null, music: music?.blob || null, musicStart: ev.musicStart || 0,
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
export async function rerender(id, presetId = null) {
  await patchTake(id, { status: 'received', presetId, final: null, upload: null });
  kickRender();
}
