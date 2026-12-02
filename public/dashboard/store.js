/**
 * Stato client della dashboard + pub/sub minimale.
 * I moduli si iscrivono con subscribe(fn) e ricevono il "tipo" di cambiamento:
 * 'state' | 'take' | 'cameras' | 'internet' | 'assets' | 'presets' | 'connection'
 */
const listeners = new Set();

export const store = {
  connected: false,
  snapshot: null,          // ultimo `state` dal server
  takes: new Map(),        // id → take
  cameras: [],
  internet: null,
  presets: [],
  assets: [],
  selectedTakeId: null,
};

export const subscribe = (fn) => listeners.add(fn);
export const notify = (kind, payload) => listeners.forEach((fn) => fn(kind, payload));

export const activeEvent = () => store.snapshot?.activeEvent || null;

export const takesSorted = () => [...store.takes.values()]
  .filter((t) => !activeEvent() || t.eventId === activeEvent().id)
  .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

/** Durata finale stimata di un preset per una data durata di registrazione */
export function estimateDuration(preset, recordDuration) {
  if (!preset) return recordDuration;
  return preset.segments.reduce((s, g) => s + ((g.to - g.from) * recordDuration) / g.speed, 0);
}

export const presetById = (id) => store.presets.find((p) => p.id === id);

/** Aggiorna l'evento attivo (PUT parziale) */
export async function patchActiveEvent(fields) {
  const e = activeEvent();
  if (!e) throw new Error('Nessun evento attivo');
  const res = await fetch(`/api/events/${e.id}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(fields),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Errore salvataggio');
  return data;
}
