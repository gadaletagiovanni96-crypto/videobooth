# 🎥 Video Booth 360 – Local-First

Web app locale per gestire un **Video Booth 360** durante eventi live. Un server Node.js gira sul PC dell'operatore; tre interfacce web, sincronizzate in tempo reale via Socket.IO, girano sui dispositivi collegati allo stesso router.

| Interfaccia | Dispositivo | Funzione |
|---|---|---|
| `/dashboard` | PC operatore | eventi, cornici, musica (con **trimmer 15 s stile Instagram**), preset speed ramp, **AVVIA REGISTRAZIONE**, revisione, coda upload |
| `/camera` | smartphone sul braccio 360 | fotocamera posteriore 9:16 fino a 60 fps, countdown, registrazione e invio automatici |
| `/display` | iPad | logo, nome evento e QR della cartella Google Drive, sempre acceso |

Il video grezzo viaggia solo in LAN (latenza minima). Il montaggio FFmpeg avviene sul PC. Su Google Drive va solo il video finale approvato, tramite una coda asincrona che tollera internet assente o instabile.

## Avvio rapido

Requisiti: **Node.js ≥ 20.12**, **FFmpeg** nel PATH (o `FFMPEG_PATH` in `.env`), **mkcert**.

```bash
npm install
```

```bash
npm run https:setup
```

```bash
npm start
```

Il terminale mostra gli URL LAN, per esempio `https://192.168.8.10:3443/dashboard`. Nella dashboard, tab **Dispositivi**, ci sono i QR per aprire `/camera` e `/display` sui dispositivi e scaricare il certificato.

Per testare la pipeline video senza smartphone:

```bash
npm run test:pipeline
```

## Guide

1. **[Architettura e flusso dati](docs/ARCHITECTURE.md)**: struttura delle cartelle, ciclo di vita di una ripresa, eventi Socket.IO, API REST.
2. **[Pipeline FFmpeg](docs/FFMPEG.md)**: comandi e filtri esatti per normalizzazione, speed ramping, overlay PNG e audio.
3. **[HTTPS locale con mkcert](docs/SETUP-HTTPS.md)**: certificati, installazione della CA su iOS/Android, firewall.
4. **[Google Drive API](docs/SETUP-GOOGLE-DRIVE.md)**: OAuth desktop, cartelle pubbliche, coda e risoluzione problemi.

## Flusso operativo durante l'evento

1. **Prima dell'evento**: crea l'evento (nome, logo, link cartella Drive, durata 5–15 s, countdown), carica cornici PNG 9:16 e brani MP3. Per ogni brano scegli il pezzo da 15 s nel trimmer, poi scegli il preset.
2. **Setup in sala**: router dedicato, PC con IP riservato, `npm start`. Sullo smartphone apri `/camera` e tocca **ATTIVA FOTOCAMERA**. Sull'iPad apri `/display`, tocca per il fullscreen e attiva Accesso Guidato.
3. **Per ogni ospite**: premi **AVVIA REGISTRAZIONE** (o la barra spaziatrice). Lo smartphone fa il countdown, registra, invia il video e il server lo monta (5–10 s). L'anteprima appare in **Revisione** → **Approva e carica su Drive** oppure **Scarta**.
4. Gli ospiti inquadrano il QR sull'iPad e trovano i video nella cartella Drive.

Puoi avviare nuove riprese mentre le precedenti sono in montaggio o in upload. Montaggio e caricamento procedono in coda.

## Struttura

```
server/      backend Express + Socket.IO + servizi (FFmpeg, Drive, code)
public/      frontend modulare (vanilla ES modules, nessun build step)
  shared/    socket, wake lock, ui, stile base
  display/   camera/   dashboard/
scripts/     setup HTTPS (sh/ps1), autorizzazione Drive, test pipeline
docs/        guide
data/        (generata) db.json, asset, video grezzi e montati per evento
```

## Configurazione

Copia `.env.example` in `.env`. Le opzioni principali sono porte, percorso FFmpeg, qualità x264 (`X264_CRF`, `X264_PRESET`), durata del fade audio e credenziali Google.
