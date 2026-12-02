'use strict';
/**
 * Configurazione centralizzata. Tutti i valori possono essere sovrascritti da .env
 * (caricato automaticamente se presente nella root del progetto).
 */
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
try { process.loadEnvFile(path.join(ROOT, '.env')); } catch { /* .env opzionale */ }

const env = process.env;
const resolve = (p) => (p ? path.resolve(ROOT, p) : null);
const DATA_DIR = resolve(env.DATA_DIR || 'data');

module.exports = {
  ROOT,
  DATA_DIR,
  PUBLIC_DIR: path.join(ROOT, 'public'),
  CERTS_DIR: path.join(ROOT, 'certs'),
  ASSETS_DIR: path.join(DATA_DIR, 'assets'),
  EVENTS_DIR: path.join(DATA_DIR, 'events'),
  DB_FILE: path.join(DATA_DIR, 'db.json'),

  HTTPS_PORT: Number(env.HTTPS_PORT) || 3443,
  HTTP_PORT: Number(env.HTTP_PORT) || 3000,

  FFMPEG_PATH: env.FFMPEG_PATH || 'ffmpeg',
  FFPROBE_PATH: env.FFPROBE_PATH || 'ffprobe',

  google: {
    // OAuth "Desktop app" (consigliato per account Gmail/Workspace personali)
    credentialsFile: resolve(env.GOOGLE_OAUTH_CREDENTIALS || 'config/google-oauth-client.json'),
    tokenFile: resolve(env.GOOGLE_OAUTH_TOKEN || 'config/google-token.json'),
    // Service Account (solo per Shared Drive / Drive condivisi di Workspace)
    serviceAccountFile: resolve(env.GOOGLE_SERVICE_ACCOUNT || ''),
  },

  render: {
    width: 1080,
    height: 1920,
    fps: 30,                 // fps del video finale (social-friendly)
    mezzanineFps: 60,        // fps del file intermedio: preserva lo slow-mo
    crf: Number(env.X264_CRF) || 18,
    preset: env.X264_PRESET || 'veryfast',
    audioFade: Number(env.AUDIO_FADE) || 0.5,
    audioBitrate: '192k',
  },

  upload: {
    maxAutoAttempts: Number(env.DRIVE_MAX_ATTEMPTS) || 5, // tentativi automatici prima di "Errore"
    baseBackoffMs: 5000,
  },

  limits: {
    rawVideoBytes: 800 * 1024 * 1024,
    assetBytes: 50 * 1024 * 1024,
  },
};
