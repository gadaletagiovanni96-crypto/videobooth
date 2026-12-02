'use strict';
/**
 * Preset di Speed Ramping.
 * Ogni segmento è definito su frazioni (0..1) della durata del clip sorgente,
 * così i preset funzionano con qualunque durata di registrazione (5–15 s).
 *   from/to : inizio/fine del segmento sul clip sorgente (frazione)
 *   speed   : 0.5 = slow-mo (dura il doppio), 2 = fast (dura la metà)
 *   reverse : riproduce il segmento al contrario (boomerang)
 * sourceFps (opzionale): riduce gli fps prima degli effetti; per il boomerang
 * dimezza la memoria usata dal filtro `reverse` (che bufferizza i frame in RAM).
 */
const PRESETS = [
  {
    id: 'classic',
    name: 'Classico',
    description: '1x → Slow-Mo 0.5x → Fast 2x',
    segments: [
      { from: 0.0, to: 0.3, speed: 1 },
      { from: 0.3, to: 0.65, speed: 0.5 },
      { from: 0.65, to: 1.0, speed: 2 },
    ],
  },
  {
    id: 'slowmo',
    name: 'Slow-Mo continuo',
    description: 'Tutto il clip a 0.5x',
    segments: [{ from: 0, to: 1, speed: 0.5 }],
  },
  {
    id: 'epic',
    name: 'Epic Ramp',
    description: 'Fast 2x → Slow-Mo 0.4x → Fast 2x',
    segments: [
      { from: 0.0, to: 0.35, speed: 2 },
      { from: 0.35, to: 0.6, speed: 0.4 },
      { from: 0.6, to: 1.0, speed: 2 },
    ],
  },
  {
    id: 'boomerang',
    name: 'Effetto Boomerang',
    description: 'Avanti ↔ indietro ×2 sulla parte centrale',
    sourceFps: 30,
    segments: [
      { from: 0.35, to: 0.65, speed: 1 },
      { from: 0.35, to: 0.65, speed: 1, reverse: true },
      { from: 0.35, to: 0.65, speed: 1 },
      { from: 0.35, to: 0.65, speed: 1, reverse: true },
    ],
  },
  {
    id: 'normal',
    name: 'Nessun effetto',
    description: 'Velocità reale 1x',
    segments: [{ from: 0, to: 1, speed: 1 }],
  },
];

const byId = (id) => PRESETS.find((p) => p.id === id) || PRESETS[0];

module.exports = { PRESETS, byId };
