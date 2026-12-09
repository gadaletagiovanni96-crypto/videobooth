/**
 * Google Drive senza chiavi per le animatrici.
 *
 * Il proprietario dell'app crea UNA volta un "Client ID" Google (vedi
 * docs/CONFIGURAZIONE-INIZIALE.md) e lo scrive in config.js.
 * Ogni animatrice poi tocca “Accedi con Google” con il SUO account: l'app crea la
 * cartella dell'evento nel suo Drive, la rende visibile a chi ha il link e ci carica i video.
 *
 * Permesso richiesto: drive.file → l'app vede SOLO i file e le cartelle che crea lei
 * (o che l'animatrice sceglie esplicitamente), non il resto del Drive.
 */
import cfg from '../shared/config.js';

const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const LS_KEY = 'vb-google-token';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

export const configured = () => !!cfg.googleClientId;
export const pickerAvailable = () => !!(cfg.googleClientId && cfg.googleApiKey && cfg.googleProjectNumber);

let token = null; // { access_token, expires_at, account }
try { token = JSON.parse(localStorage.getItem(LS_KEY)); } catch { /* */ }
const listeners = new Set();
export const onAuthChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const notify = () => listeners.forEach((fn) => fn(authInfo()));

export const tokenValid = (marginSec = 60) => !!token && token.expires_at - marginSec * 1000 > Date.now();
export const authInfo = () => ({ signedIn: tokenValid(), account: token?.account || null, expiresAt: token?.expires_at || 0, everSignedIn: !!token });

function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) return resolve();
    const s = document.createElement('script');
    s.src = src; s.async = true; s.onload = resolve;
    s.onerror = () => reject(new Error('Impossibile contattare Google: controlla che l\'hotspot abbia internet'));
    document.head.appendChild(s);
  });
}

let tokenClient = null;
let pending = null;
async function client() {
  if (!configured()) throw new Error('Google non configurato: manca il Client ID (vedi Impostazioni)');
  if (tokenClient) return tokenClient;
  await loadScript('https://accounts.google.com/gsi/client');
  tokenClient = window.google.accounts.oauth2.initTokenClient({
    client_id: cfg.googleClientId,
    scope: SCOPE,
    callback: (resp) => pending?.(resp),
    error_callback: (err) => pending?.({ error: err?.type || 'popup_closed' }),
  });
  return tokenClient;
}

/** Precarica la libreria Google (così il popup di accesso parte subito al tocco) */
export function preload() { if (configured()) client().catch(() => {}); }

/**
 * Accesso / rinnovo del permesso. DEVE essere chiamata dentro un tocco/click
 * (altrimenti il browser blocca la finestrella di Google).
 */
export async function signIn({ switchAccount = false } = {}) {
  const c = await client();
  const resp = await new Promise((resolve) => {
    pending = resolve;
    c.requestAccessToken({ prompt: switchAccount || !token ? 'select_account' : '', hint: token?.account?.email });
  });
  pending = null;
  if (resp.error) throw new Error(resp.error === 'popup_closed' ? 'Accesso annullato' : `Accesso Google non riuscito (${resp.error})`);
  token = { access_token: resp.access_token, expires_at: Date.now() + (Number(resp.expires_in) || 3600) * 1000, account: switchAccount ? null : token?.account };
  try {
    const me = await gfetch(`${API}/about?fields=user(displayName,emailAddress,photoLink)`);
    token.account = { name: me.user?.displayName, email: me.user?.emailAddress, photo: me.user?.photoLink };
  } catch { /* non essenziale */ }
  localStorage.setItem(LS_KEY, JSON.stringify(token));
  notify();
  return authInfo();
}

/** Se il permesso scade entro `minutes`, lo rinnova (da chiamare in un tocco) */
export async function refreshIfNeeded(minutes = 10) {
  if (configured() && token && !tokenValid(minutes * 60)) {
    try { await signIn(); } catch { /* resta da ricollegare */ }
  }
}

export function signOut() {
  if (token?.access_token) window.google?.accounts?.oauth2?.revoke?.(token.access_token, () => {});
  token = null;
  localStorage.removeItem(LS_KEY);
  notify();
}

export class AuthError extends Error {}

async function gfetch(url, opts = {}) {
  if (!tokenValid(5)) throw new AuthError('Accesso Google scaduto: tocca “Ricollega Google”');
  const res = await fetch(url, { ...opts, headers: { Authorization: `Bearer ${token.access_token}`, ...(opts.body && typeof opts.body === 'string' ? { 'Content-Type': 'application/json' } : {}), ...opts.headers } });
  if (res.status === 401) { token.expires_at = 0; localStorage.setItem(LS_KEY, JSON.stringify(token)); notify(); throw new AuthError('Accesso Google scaduto: tocca “Ricollega Google”'); }
  if (!res.ok) {
    let msg = `Errore Google ${res.status}`;
    try { msg = (await res.json()).error?.message || msg; } catch { /* */ }
    const e = new Error(msg); e.status = res.status; throw e;
  }
  return res.status === 204 ? null : res.json();
}

/** Estrae l'ID da un link di cartella Drive (o accetta direttamente l'ID) */
export function parseFolderId(input) {
  const s = String(input || '').trim();
  const m = s.match(/\/folders\/([a-zA-Z0-9_-]{10,})/) || s.match(/[?&]id=([a-zA-Z0-9_-]{10,})/) || s.match(/^([a-zA-Z0-9_-]{20,})$/);
  return m ? m[1] : null;
}

const folderUrl = (id) => `https://drive.google.com/drive/folders/${id}`;

/** Rende la cartella visibile a chiunque abbia il link (solo lettura) */
async function makePublic(id) {
  try {
    await gfetch(`${API}/files/${id}/permissions?supportsAllDrives=true`, { method: 'POST', body: JSON.stringify({ role: 'reader', type: 'anyone' }) });
    return true;
  } catch (err) {
    if (err instanceof AuthError) throw err;
    return false; // es. account aziendale che vieta i link pubblici
  }
}

/** Crea la cartella dell'evento nel Drive dell'animatrice e la rende pubblica */
export async function createEventFolder(name) {
  const f = await gfetch(`${API}/files?fields=id,name,webViewLink`, { method: 'POST', body: JSON.stringify({ name, mimeType: FOLDER_MIME }) });
  const isPublic = await makePublic(f.id);
  return { folderId: f.id, name: f.name, url: f.webViewLink || folderUrl(f.id), public: isPublic, account: token.account?.email || null };
}

/** Verifica che l'app possa scrivere nella cartella (solo quelle create o scelte dall'app) */
export async function checkFolder(id) {
  try {
    const f = await gfetch(`${API}/files/${id}?fields=id,name,mimeType,trashed,webViewLink,capabilities(canAddChildren)&supportsAllDrives=true`);
    if (f.mimeType !== FOLDER_MIME) return { ok: false, reason: 'Il link non è una cartella' };
    if (f.trashed) return { ok: false, reason: 'La cartella è nel cestino' };
    if (f.capabilities && f.capabilities.canAddChildren === false) return { ok: false, reason: 'Non hai il permesso di aggiungere file a questa cartella' };
    return { ok: true, folderId: f.id, name: f.name, url: f.webViewLink || folderUrl(f.id) };
  } catch (err) {
    if (err instanceof AuthError) throw err;
    if (err.status === 404) return { ok: false, reason: 'L\'app può usare solo cartelle create da lei o scelte con “Scegli dal mio Drive” (oppure è di un altro account Google)' };
    return { ok: false, reason: err.message };
  }
}

/** Selettore di Google Drive (opzionale: richiede API key e numero progetto in config.js) */
export async function pickFolder() {
  if (!pickerAvailable()) throw new Error('Selettore Drive non configurato');
  if (!tokenValid(120)) await signIn();
  await loadScript('https://apis.google.com/js/api.js');
  await new Promise((r) => window.gapi.load('picker', r));
  const gp = window.google.picker;
  const picked = await new Promise((resolve) => {
    const view = new gp.DocsView(gp.ViewId.FOLDERS).setIncludeFolders(true).setSelectFolderEnabled(true).setMimeTypes(FOLDER_MIME);
    new gp.PickerBuilder()
      .addView(view)
      .setOAuthToken(token.access_token)
      .setDeveloperKey(cfg.googleApiKey)
      .setAppId(cfg.googleProjectNumber)
      .setTitle('Scegli la cartella dove caricare i video')
      .setCallback((d) => {
        if (d.action === gp.Action.PICKED) resolve(d.docs[0]);
        else if (d.action === gp.Action.CANCEL) resolve(null);
      })
      .build()
      .setVisible(true);
  });
  if (!picked) return null;
  const isPublic = await makePublic(picked.id);
  return { folderId: picked.id, name: picked.name, url: picked.url || folderUrl(picked.id), public: isPublic, account: token.account?.email || null };
}

/** Caricamento "resumable" con avanzamento. Restituisce { id, webViewLink } */
export async function uploadFile({ blob, name, folderId, onProgress }) {
  if (!tokenValid(30)) throw new AuthError('Accesso Google scaduto: tocca “Ricollega Google”');
  const init = await fetch(`${UPLOAD}?uploadType=resumable&supportsAllDrives=true&fields=id,webViewLink`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token.access_token}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': blob.type || 'video/mp4',
      'X-Upload-Content-Length': String(blob.size),
    },
    body: JSON.stringify({ name, parents: [folderId], mimeType: blob.type || 'video/mp4' }),
  });
  if (init.status === 401) { token.expires_at = 0; notify(); throw new AuthError('Accesso Google scaduto: tocca “Ricollega Google”'); }
  if (init.status === 404) throw new Error('Cartella Drive non trovata o non accessibile con questo account');
  if (!init.ok) {
    let msg = `Errore Google ${init.status}`;
    try { msg = (await init.json()).error?.message || msg; } catch { /* */ }
    throw new Error(msg);
  }
  const location = init.headers.get('Location');
  if (!location) throw new Error('Risposta di Google inattesa (manca l\'indirizzo di caricamento)');
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', location);
    xhr.setRequestHeader('Content-Type', blob.type || 'video/mp4');
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded / e.total); };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) { try { resolve(JSON.parse(xhr.responseText)); } catch { resolve({}); } }
      else if (xhr.status === 401) reject(new AuthError('Accesso Google scaduto'));
      else reject(new Error(`Caricamento non riuscito (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error('Rete assente o instabile'));
    xhr.ontimeout = () => reject(new Error('Tempo scaduto'));
    xhr.send(blob);
  });
}
