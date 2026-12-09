/**
 * Stato della regia: eventi, grafiche/musica, riprese.
 * Tutto è salvato nel browser (IndexedDB), quindi sopravvive a chiusure e riavvii
 * della pagina e funziona anche senza internet.
 */
import { idb } from '../shared/idb.js';
import { randomId } from '../shared/net.js';

const listeners = new Set();
let scheduled = false;

export const state = {
  events: [],
  assets: [],
  takes: [],
  activeEventId: null,
  room: null, // { room, pass }
  booth: { camera: null, displays: [], phase: 'offline' }, // aggiornato da booth.js
  selectedTakeId: null,
};

/** Notifica i pannelli (raggruppando gli aggiornamenti nello stesso frame) */
export function emit() {
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(() => { scheduled = false; listeners.forEach((fn) => fn(state)); });
}
export const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

export const DEFAULT_EVENT = {
  name: 'Nuovo evento',
  subtitle: '',
  bgColor: '#0b0b12',
  accentColor: '#ff3d7f',
  logoAssetId: null,
  duration: 8,
  countdown: 3,
  presetId: 'wave',
  overlayAssetId: null,
  musicAssetId: null,
  musicStart: 0,
  musicRandom: false, // true = brano casuale tra quelli "in rotazione" a ogni ripresa
  autoApprove: false,
  drive: null, // { folderId, url, name, account }
  qrUrl: '',
};

export const activeEvent = () => state.events.find((e) => e.id === state.activeEventId) || null;
export const assetById = (id) => (id ? state.assets.find((a) => a.id === id) || null : null);
export const takeById = (id) => state.takes.find((t) => t.id === id) || null;
export const eventTakes = (eventId = state.activeEventId) =>
  state.takes.filter((t) => t.eventId === eventId).sort((a, b) => b.createdAt - a.createdAt);

export async function loadAll() {
  const [events, assets, takes, activeEventId, room] = await Promise.all([
    idb.all('events'), idb.all('assets'), idb.all('takes'), idb.get('kv', 'activeEventId'), idb.get('kv', 'room'),
  ]);
  state.events = events.sort((a, b) => b.createdAt - a.createdAt);
  state.assets = assets.sort((a, b) => b.createdAt - a.createdAt);
  state.takes = takes;
  state.room = room || { room: randomId(10), pass: randomId(16) };
  if (!room) await idb.put('kv', state.room, 'room');
  if (!state.events.length) await createEvent({ name: 'Il mio evento' });
  state.activeEventId = state.events.some((e) => e.id === activeEventId) ? activeEventId : state.events[0].id;
  // riprese interrotte da un riavvio della pagina
  for (const t of state.takes) {
    if (['starting', 'countdown', 'recording', 'receiving'].includes(t.status) && !t.raw) await removeTake(t.id, { silent: true });
    else if (t.status === 'rendering') await saveTake({ ...t, status: 'received' });
    if (t.upload?.state === 'uploading') await saveTake({ ...takeById(t.id), upload: { ...t.upload, state: 'queued', progress: 0 } });
  }
  emit();
}

/* ------------------------------------------------------------ eventi */

export async function createEvent(data = {}) {
  const ev = { ...DEFAULT_EVENT, ...data, id: randomId(8), createdAt: Date.now() };
  await idb.put('events', ev);
  state.events.unshift(ev);
  await setActiveEvent(ev.id);
  return ev;
}

export async function updateEvent(id, patch) {
  const i = state.events.findIndex((e) => e.id === id);
  if (i < 0) return null;
  // prima la memoria (sincrono: modifiche ravvicinate non si sovrascrivono), poi il disco
  const ev = { ...state.events[i], ...patch };
  state.events[i] = ev;
  emit();
  await idb.put('events', ev);
  return ev;
}

export async function deleteEvent(id) {
  await idb.del('events', id);
  state.events = state.events.filter((e) => e.id !== id);
  for (const t of state.takes.filter((x) => x.eventId === id)) await removeTake(t.id, { silent: true });
  if (!state.events.length) await createEvent({ name: 'Il mio evento' });
  else if (state.activeEventId === id) await setActiveEvent(state.events[0].id);
  emit();
}

export async function setActiveEvent(id) {
  state.activeEventId = id;
  await idb.put('kv', id, 'activeEventId');
  emit();
}

/* ------------------------------------------------------------ grafiche e musica */

export async function addAsset({ kind, name, blob, duration = null }) {
  const a = { id: randomId(8), kind, name, blob, duration, createdAt: Date.now() };
  await idb.put('assets', a);
  state.assets.unshift(a);
  emit();
  return a;
}

export async function updateAsset(id, patch) {
  const i = state.assets.findIndex((a) => a.id === id);
  if (i < 0) return null;
  const a = { ...state.assets[i], ...patch };
  state.assets[i] = a;
  emit();
  await idb.put('assets', a);
  return a;
}

export async function deleteAsset(id) {
  await idb.del('assets', id);
  state.assets = state.assets.filter((a) => a.id !== id);
  for (const ev of state.events) {
    const patch = {};
    if (ev.overlayAssetId === id) patch.overlayAssetId = null;
    if (ev.musicAssetId === id) patch.musicAssetId = null;
    if (ev.logoAssetId === id) patch.logoAssetId = null;
    if (Object.keys(patch).length) await updateEvent(ev.id, patch);
  }
  emit();
}

/* ------------------------------------------------------------ riprese */

export async function saveTake(take) {
  const i = state.takes.findIndex((t) => t.id === take.id);
  if (i < 0) state.takes.push(take); else state.takes[i] = take;
  emit();
  await idb.put('takes', take);
  return take;
}

/** Aggiorna una ripresa (rilegge la versione più recente per evitare sovrascritture) */
export async function patchTake(id, patch) {
  const cur = takeById(id);
  if (!cur) return null;
  return saveTake({ ...cur, ...(typeof patch === 'function' ? patch(cur) : patch) });
}

/** Aggiornamento solo in memoria (es. percentuali di avanzamento), senza scrivere su disco */
export function liveTake(id, patch) {
  const t = takeById(id);
  if (!t) return;
  Object.assign(t, patch);
  emit();
}

export async function removeTake(id, { silent = false } = {}) {
  await idb.del('takes', id);
  state.takes = state.takes.filter((t) => t.id !== id);
  if (state.selectedTakeId === id) state.selectedTakeId = null;
  if (!silent) emit();
}

export function nextTakeNumber(eventId) {
  return state.takes.filter((t) => t.eventId === eventId).reduce((m, t) => Math.max(m, t.number || 0), 0) + 1;
}

export async function newRoom() {
  state.room = { room: randomId(10), pass: randomId(16) };
  await idb.put('kv', state.room, 'room');
  emit();
}

export function select(id) {
  state.selectedTakeId = id;
  emit();
}
