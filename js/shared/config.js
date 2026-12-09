// Carica config.js e applica eventuali override locali (solo per test su localhost)
import base from '../../config.js';

const cfg = { ...base };
const qs = new URLSearchParams(location.search);
if (['localhost', '127.0.0.1'].includes(location.hostname) && qs.get('relay')) {
  cfg.relayUrls = [qs.get('relay')];
}
try {
  // Il proprietario può anche incollare il Client ID dalla regia (Impostazioni) senza modificare i file
  const local = JSON.parse(localStorage.getItem('vb-config-override') || '{}');
  for (const k of ['googleClientId', 'googleApiKey', 'googleProjectNumber']) if (!cfg[k] && local[k]) cfg[k] = local[k];
  if (!cfg.turnServers?.length && Array.isArray(local.turnServers)) cfg.turnServers = local.turnServers;
} catch { /* */ }

export default cfg;
export const testMode = qs.has('relay');
