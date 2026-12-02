# Architettura e flusso dati

## Panoramica

```
                         ┌──────────────── PC operatore (server locale) ────────────────┐
                         │  Node.js  ·  Express (REST + static)  ·  Socket.IO (realtime) │
                         │                                                               │
 📱 /camera  ──WSS──────▶│  realtime.js ──▶ booth.js (orchestratore + watchdog)          │
   (smartphone) ─HTTPS POST video grezzo─▶ routes/api.js ──▶ renderQueue ──▶ FFmpeg     │
                         │                                         │                     │
 🎛 /dashboard ◀─WSS────▶│  bus (EventEmitter) ◀── takes / events / uploadQueue          │
   (PC/laptop)  ─REST───▶│                                         │                     │
                         │                                  uploadQueue ──HTTPS──▶ ☁️ Google Drive
 🖥 /display  ◀──WSS─────│  display:update (logo, nome, QR SVG)                          │
   (iPad)                │                                                               │
                         │  data/db.json · data/assets · data/events/<evento>/{raw,final}│
                         └───────────────────────────────────────────────────────────────┘
                    Tutti i dispositivi sono sulla stessa LAN/router: nessun traffico video
                    passa da internet, tranne l'upload finale (asincrono) verso Drive.
```

Principi:

- **Local-first**: registrazione, trasferimento, montaggio, revisione e backup funzionano senza internet. Solo l'upload su Drive richiede connessione, ed è in una coda persistente con retry.
- **Server unica fonte di verità**: i client sono "viste". Ad ogni (ri)connessione inviano `hello` e ricevono lo stato completo.
- **REST per le mutazioni, Socket.IO per comandi live e notifiche**. I servizi non conoscono Socket.IO: emettono eventi sul `bus`, che `realtime.js` inoltra alle stanze giuste.

## Struttura del progetto

```
videobooth/
├── server/
│   ├── index.js              avvio HTTPS/HTTP, banner con URL LAN
│   ├── app.js                Express: pagine, static, /media, /api, /ca.crt
│   ├── config.js             configurazione (+ .env)
│   ├── db.js                 DB JSON persistente con scrittura atomica
│   ├── bus.js                event bus interno
│   ├── realtime.js           hub Socket.IO (stanze display/camera/dashboard)
│   ├── routes/
│   │   ├── api.js            REST: eventi, asset, takes, upload grezzo, QR, sistema
│   │   └── upload.js         regole multer per gli asset
│   ├── services/
│   │   ├── booth.js          comando avvio → fotocamera (ack), stati, watchdog
│   │   ├── takes.js          modello "ripresa" e transizioni di stato
│   │   ├── events.js         eventi, asset, trimmer audio (clipStart)
│   │   ├── presets.js        preset di speed ramping
│   │   ├── ffmpeg.js         pipeline FFmpeg (normalizzazione + montaggio)
│   │   ├── renderQueue.js    coda di rendering (1 job alla volta)
│   │   ├── drive.js          Google Drive API v3 (OAuth / Service Account)
│   │   ├── uploadQueue.js    coda upload persistente con backoff e "Riprova"
│   │   └── network.js        IP LAN, sonda connettività internet
│   └── utils/                driveFolder (estrazione Folder ID), files
├── public/
│   ├── shared/               base.css, socket.js, wakelock.js, ui.js, nosleep.mp4
│   ├── display/              index.html, display.css, display.js, manifest
│   ├── camera/               index.html, camera.css, camera.js
│   └── dashboard/            index.html, dashboard.css, dashboard.js (entry)
│                             store.js, actions.js, live.js, eventPanel.js,
│                             assetsPanel.js, audioTrimmer.js, effectsPanel.js,
│                             queuePanel.js, devicesPanel.js
├── scripts/                  setup-https.sh/.ps1, drive-auth.js, test-pipeline.js
├── docs/                     questa documentazione
├── certs/                    cert.pem, key.pem, rootCA.pem (generati, non versionati)
├── config/                   credenziali Google (non versionate)
└── data/                     db.json, assets/, events/ (non versionato)
```

Ogni evento ha la propria cartella: `data/events/<slug>-<id>/raw` (grezzi dal telefono), `final` (MP4 montati + JPG anteprima), `tmp` (file intermedi, cancellati dopo il render).

## Ciclo di vita di una ripresa ("take")

```
dashboard            server                         camera                  FFmpeg / Drive
   │ booth:start ──────▶ crea take (starting)
   │                     camera:start {takeId,countdown,duration} ──▶ ack {ok}
   │◀── take:update (countdown)                     countdown 3-2-1
   │                     ◀── camera:state recording ── MediaRecorder.start()
   │◀── take:update (recording)                     … durata impostata …
   │                                                MediaRecorder.stop()
   │                     ◀── camera:state uploading
   │                     ◀── camera:upload-progress (XHR progress)
   │◀── take:update (uploading %)
   │                     ◀── POST /api/takes/:id/raw (multipart)
   │                     salva raw → renderQueue.add ──────────────────────────▶ stadio 1 + 2
   │◀── take:update (processing %, stage) ◀─────────── -progress pipe:1 ───────
   │◀── take:update (ready, finalUrl, thumbUrl)
   │ player anteprima
   │ POST /approve ─────▶ status approved, drive.status queued ──────────────▶ files.create
   │◀── take:update (drive uploading % → uploaded | error)
   │ POST /retry-upload (se errore)
```

Stati `take.status`: `starting → countdown → recording → uploading → queued → processing → ready → approved | discarded` (oppure `failed`, `cancelled`).
Stati `take.drive.status`: `none → queued → uploading → uploaded | error`.

### Robustezza

| Problema | Gestione |
|---|---|
| Wi-Fi del telefono cade durante la ripresa | La registrazione continua in locale sul telefono; l'upload HTTP riprova con backoff (1→15 s) finché il server conferma. Socket.IO si riconnette e `hello` ripristina lo stato. |
| Il telefono non risponde al comando | `emitWithAck` con timeout 4 s → take `failed` e messaggio in dashboard. |
| Il video non arriva | Watchdog: countdown + durata + 30 s → `failed`. Se il video arriva dopo, viene comunque accettato e montato. |
| Upload doppio (retry dopo risposta persa) | Il server risponde `409 alreadyReceived` e il telefono lo considera riuscito. |
| Internet assente | Upload in coda; retry automatico con backoff esponenziale (5 s, 10 s, 20 s…); dopo N tentativi → "Errore" + pulsante **Riprova**; al ritorno della rete (sonda DNS ogni 15 s) gli errori di rete ripartono da soli. |
| Riavvio del server | `db.json` persistente: render interrotti e upload "in caricamento" vengono rimessi in coda. |
| Schermo in standby | Screen Wake Lock API + fallback video muto in loop; riacquisito a ogni `visibilitychange`/tocco. |

## Eventi Socket.IO

| Direzione | Evento | Payload |
|---|---|---|
| client → server | `hello` | `{ role: 'display'|'camera'|'dashboard', deviceId, label, state, takeId, settings, battery }` |
| camera → server | `camera:state` | `{ state: 'ready'|'countdown'|'recording'|'uploading'|'error', takeId, settings, battery, error }` |
| camera → server | `camera:upload-progress` | `{ takeId, loaded, total }` |
| dashboard → server | `booth:start` / `booth:cancel` | ack `{ ok, takeId | error }` |
| server → camera | `camera:start` | `{ takeId, countdown, duration }` → ack `{ ok, error }` |
| server → camera | `camera:cancel`, `camera:config` | |
| server → display | `display:update` | `{ name, logoUrl, subtitle, bgColor, accentColor, qrUrl, qrSvg }` |
| server → dashboard | `state`, `take:update`, `cameras`, `internet` | |

## API REST principali

| Metodo | Path | Uso |
|---|---|---|
| GET | `/api/state` · `/api/system` · `/api/presets` | snapshot, diagnostica, preset |
| POST/PUT/DELETE | `/api/events[/:id]` | CRUD evento (multipart, campo `logo`) |
| POST | `/api/events/:id/activate` | imposta evento attivo |
| POST | `/api/drive/check` | `{url}` → estrae Folder ID e verifica permessi |
| POST/DELETE | `/api/assets/overlay|audio` · `/api/assets/:id` | cornici PNG e MP3 |
| PUT | `/api/assets/:id/clip` | `{clipStart, clipLength}` trimmer audio |
| POST | `/api/takes/:id/raw` | upload grezzo dal telefono (campo `video`) |
| POST | `/api/takes/:id/approve|discard|retry-upload|rerender` | revisione e coda |
| GET | `/api/qr?text=` | QR SVG |
| GET | `/media/events/…`, `/media/assets/…` | file (con Range per il player) |
