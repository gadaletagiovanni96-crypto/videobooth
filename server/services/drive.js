'use strict';
/**
 * Integrazione Google Drive API v3.
 * Modalità supportate (in ordine di priorità):
 *  1. OAuth2 "Desktop app" + refresh token salvato da `npm run drive:auth` (consigliata)
 *  2. Service Account (solo per Shared Drive di Google Workspace: i service account
 *     non hanno quota nel "Il mio Drive" di un utente)
 */
const fs = require('fs');
const { drive: driveApi, auth } = require('@googleapis/drive');
const cfg = require('../config');

const SCOPES = ['https://www.googleapis.com/auth/drive'];
let cached = null;

function readJson(file) {
  try { return file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null; } catch { return null; }
}

function oauthClientFromCredentials() {
  const creds = readJson(cfg.google.credentialsFile);
  const c = creds?.installed || creds?.web;
  if (!c) return null;
  return new auth.OAuth2(c.client_id, c.client_secret, (c.redirect_uris || ['http://127.0.0.1'])[0]);
}

function getClient() {
  if (cached) return cached;
  const token = readJson(cfg.google.tokenFile);
  const oauth = oauthClientFromCredentials();
  if (oauth && token?.refresh_token) {
    oauth.setCredentials(token);
    oauth.on('tokens', (t) => {
      const merged = { ...readJson(cfg.google.tokenFile), ...t };
      fs.writeFileSync(cfg.google.tokenFile, JSON.stringify(merged, null, 2));
    });
    cached = { mode: 'oauth', drive: driveApi({ version: 'v3', auth: oauth }) };
    return cached;
  }
  if (cfg.google.serviceAccountFile && fs.existsSync(cfg.google.serviceAccountFile)) {
    const ga = new auth.GoogleAuth({ keyFile: cfg.google.serviceAccountFile, scopes: SCOPES });
    cached = { mode: 'service-account', drive: driveApi({ version: 'v3', auth: ga }) };
    return cached;
  }
  return null;
}

function status() {
  const c = getClient();
  if (c) return { configured: true, mode: c.mode };
  const hasCreds = !!oauthClientFromCredentials();
  return {
    configured: false,
    mode: null,
    hint: hasCreds ? 'Esegui "npm run drive:auth" per autorizzare l\'account Google'
      : 'Scarica le credenziali OAuth in config/google-oauth-client.json (vedi docs/SETUP-GOOGLE-DRIVE.md)',
  };
}

/** Verifica che la cartella esista e sia scrivibile */
async function checkFolder(folderId) {
  const c = getClient();
  if (!c) throw new Error('Google Drive non configurato');
  const { data } = await c.drive.files.get({
    fileId: folderId,
    fields: 'id,name,mimeType,capabilities(canAddChildren)',
    supportsAllDrives: true,
  });
  if (data.mimeType !== 'application/vnd.google-apps.folder') throw new Error('L\'ID non è una cartella');
  return { id: data.id, name: data.name, writable: !!data.capabilities?.canAddChildren };
}

/** Upload (resumable) con callback di progresso in byte */
async function uploadFile({ filePath, name, folderId, mimeType = 'video/mp4', onProgress }) {
  const c = getClient();
  if (!c) { const e = new Error('Google Drive non configurato'); e.permanent = true; throw e; }
  const size = fs.statSync(filePath).size;
  const { data } = await c.drive.files.create(
    {
      requestBody: { name, parents: [folderId] },
      media: { mimeType, body: fs.createReadStream(filePath) },
      fields: 'id,name,webViewLink',
      supportsAllDrives: true,
    },
    {
      onUploadProgress: (evt) => onProgress && onProgress(Math.min(1, evt.bytesRead / size)),
      timeout: 10 * 60 * 1000,
    },
  );
  return data;
}

const NETWORK_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'EPIPE', 'ECONNABORTED']);

/** Errori per cui ha senso riprovare automaticamente */
function isRetryable(err) {
  if (err.permanent) return false;
  if (NETWORK_CODES.has(err.code) || NETWORK_CODES.has(err.cause?.code)) return true;
  const st = Number(err.status || err.code || err.response?.status);
  if (st === 429 || st >= 500) return true;
  return /network|socket|timeout|fetch failed/i.test(err.message || '');
}

const reset = () => { cached = null; };

module.exports = { SCOPES, getClient, status, checkFolder, uploadFile, isRetryable, reset, oauthClientFromCredentials };
