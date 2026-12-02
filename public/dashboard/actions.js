/**
 * Azioni condivise tra i pannelli (iniettate da dashboard.js per evitare import circolari).
 */
export const actions = {
  startRecording: async () => {},
  cancelRecording: () => {},
  reloadAssets: async () => {},
};
export const setActions = (a) => Object.assign(actions, a);
