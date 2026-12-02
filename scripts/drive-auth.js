'use strict';
/**
 * Autorizzazione OAuth2 una-tantum dell'account Google Drive (flusso "loopback").
 *
 *   npm run drive:auth
 *
 * 1. legge config/google-oauth-client.json (client OAuth di tipo "App desktop")
 * 2. apre un server temporaneo su http://127.0.0.1:<porta> e stampa l'URL di consenso
 * 3. dopo il consenso salva il refresh token in config/google-token.json
 * Il server Video Booth usa poi quel token per caricare i video senza ulteriori login.
 */
const fs = require('fs');
const http = require('http');
const { execFile } = require('child_process');
const cfg = require('../server/config');
const { auth } = require('@googleapis/drive');
const { SCOPES } = require('../server/services/drive');

const credsFile = cfg.google.credentialsFile;
if (!fs.existsSync(credsFile)) {
  console.error(`❌ File credenziali non trovato: ${credsFile}\n   Scaricalo dalla Google Cloud Console (vedi docs/SETUP-GOOGLE-DRIVE.md).`);
  process.exit(1);
}
const raw = JSON.parse(fs.readFileSync(credsFile, 'utf8'));
const c = raw.installed || raw.web;
if (!c) { console.error('❌ JSON non valido: serve un client OAuth di tipo "App desktop".'); process.exit(1); }

const server = http.createServer();
server.listen(0, '127.0.0.1', () => {
  const redirect = `http://127.0.0.1:${server.address().port}`;
  const client = new auth.OAuth2(c.client_id, c.client_secret, redirect);
  const url = client.generateAuthUrl({ access_type: 'offline', prompt: 'consent', scope: SCOPES });

  console.log('\nApri questo link nel browser e accedi con l\'account Google proprietario delle cartelle:\n');
  console.log(url, '\n');
  const opener = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  execFile(opener[0], opener[1], () => {});

  server.on('request', async (req, res) => {
    const u = new URL(req.url, redirect);
    const code = u.searchParams.get('code');
    const err = u.searchParams.get('error');
    if (!code && !err) { res.end(); return; }
    if (err) {
      res.end(`Autorizzazione negata: ${err}`);
      console.error('❌ Autorizzazione negata:', err);
      process.exit(1);
    }
    try {
      const { tokens } = await client.getToken(code);
      if (!tokens.refresh_token) throw new Error('Nessun refresh_token ricevuto: revoca l\'accesso su myaccount.google.com/permissions e riprova');
      fs.mkdirSync(require('path').dirname(cfg.google.tokenFile), { recursive: true });
      fs.writeFileSync(cfg.google.tokenFile, JSON.stringify(tokens, null, 2), { mode: 0o600 });
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<h2>✅ Video Booth autorizzato. Puoi chiudere questa scheda.</h2>');
      console.log(`✅ Token salvato in ${cfg.google.tokenFile}. Riavvia il server Video Booth.`);
      setTimeout(() => process.exit(0), 300);
    } catch (e) {
      res.end(`Errore: ${e.message}`);
      console.error('❌', e.message);
      process.exit(1);
    }
  });
});
