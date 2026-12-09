# Architettura

```
                         internet (solo pochi KB per "presentarsi" + upload su Drive)
                    ┌──────────────────────────────────────────────────────────┐
                    │  relay Nostr pubblici (segnalazione WebRTC, cifrata)      │
                    │  Google Drive API (upload dei video approvati)            │
                    └───────────▲───────────────────────▲──────────────────────┘
                                │                       │
   ┌─────────────── hotspot del telefono (rete locale) ─┼──────────────────────────┐
   │                            │                       │                          │
   │  📱 camera.html  ◀── WebRTC P2P ──▶  🎛 regia.html ─┘   ◀── WebRTC P2P ──▶  🖥 display.html
   │  getUserMedia 9:16            comandi, stato,      montaggio WebCodecs        QR + logo + nome
   │  MediaRecorder                video grezzo         IndexedDB, coda Drive      (o QR stampato)
   │  coda locale "pending"                                                         │
   └────────────────────────────────────────────────────────────────────────────────┘
```

- **Nessun server**: l'app è un sito statico HTTPS (GitHub Pages / Netlify). HTTPS è indispensabile per
  fotocamera, Wake Lock e WebCodecs, e grazie al certificato pubblico non serve installare nulla sui dispositivi.
- **Collegamento**: [Trystero](https://github.com/dmotz/trystero) (strategia Nostr). I dispositivi si
  "presentano" tramite relay pubblici, poi parlano **direttamente** via WebRTC (DTLS cifrato) sulla rete dell'hotspot.
  Il QR contiene `#<stanza>.<password>`: il frammento `#` non viene mai inviato a nessun server e la password cifra la
  segnalazione.
- **Ruoli**: ogni pagina manda `hello {role}`. La regia invia `cmd` (start/cancel) e `config`/`display`; il telefono
  risponde `cmd-ack`, manda `status` (ogni 10 s e a ogni cambio) e il video `raw` (binario a pezzi, con avanzamento).
  La regia conferma con `raw-ack`: solo allora il telefono cancella la sua copia (`IndexedDB.pending`).
  Se la regia si chiude o la rete cade, il telefono reinvia alla riconnessione.
- **Montaggio** (`js/regia/render.js`, libreria Mediabunny su WebCodecs, accelerazione hardware):
  1. decodifica del grezzo (mp4 H.264 iPhone, mp4/webm Android) con rotazione automatica;
  2. per ogni fotogramma d'uscita a 30 fps si calcola il fotogramma sorgente secondo il preset di speed ramp
     (lo slow-mo usa i fotogrammi reali a 60 fps, il reverse li legge all'indietro a blocchi);
  3. ritaglio "cover" 1080×1920 + cornice PNG su canvas;
  4. musica: decodifica, taglio dal punto scelto nel trimmer, loop se serve, fade in/out 0,5 s (OfflineAudioContext);
  5. MP4 H.264 + AAC (encoder AAC WebAssembly se il browser non ne ha uno), `fast start`.
- **Archivio**: IndexedDB (`events`, `assets`, `takes`, `kv`), più copia automatica su cartella locale
  (File System Access, solo Chrome/Edge desktop).
- **Drive**: Google Identity Services (token client, ambito `drive.file`). La cartella viene creata dall'app nel Drive
  dell'animatrice e resa "chiunque abbia il link". Upload *resumable* con avanzamento, coda persistente con riprova
  automatica (10 s → 5 min) e stato "serve accesso" quando il token (1 ora) scade.

## File

```
index.html            pagina iniziale
regia.html            regia (tablet/computer)
camera.html           fotocamera (telefono)
display.html          schermo QR ospiti
config.js             Client ID Google, relay, TURN (unica cosa da modificare)
css/                  stili
js/shared/            collegamento P2P, IndexedDB, QR, wake lock, utilità
js/camera/main.js     logica telefono
js/display/main.js    logica schermo QR
js/regia/             store, booth (P2P), render, presets, renderQueue, uploads, google, backup, pannelli, trimmer
vendor/               librerie già compilate (Mediabunny, encoder AAC, Trystero, QR)
tools/                solo sviluppo: build delle librerie, server locale, relay di test, test automatico
```

## Sviluppo e test in locale

```bash
cd tools && npm install
node serve.mjs 8090          # http://localhost:8090 (localhost è "sicuro": la fotocamera funziona)
node test-relay.mjs          # relay Nostr locale su ws://localhost:7777
node e2e.mjs                 # regia + telefono + schermo in Chromium, con Drive simulato
```

Aggiungendo `?relay=ws://localhost:7777` agli URL (solo su localhost) le pagine usano il relay locale.
Per ricostruire `vendor/` dopo un aggiornamento delle librerie: `npm run vendor`.
