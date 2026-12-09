# 🎬 Video Booth 360

Video booth 360° che funziona **solo nel browser**: niente app da installare, niente server, niente VPN.
Serve un **hotspot** a cui collegare tutti i dispositivi.

- 🎛 **Regia** su tablet o computer: AVVIA, anteprima, Approva/Scarta, coda di caricamento.
- 📱 **Fotocamera** sul telefono di chiunque (iPhone o Android): si collega inquadrando un QR.
- 🖥 **Schermo QR** per gli ospiti su un secondo dispositivo, **oppure QR stampato**.
- ⚡ Speed ramp (Classico, Slow-Mo, Epic, Boomerang), cornice PNG 9:16, musica con **trimmer da 15 s stile Instagram**.
- ☁️ Caricamento nel **Google Drive dell'animatrice** con il suo account: l'app crea la cartella pubblica da sola,
  senza chiavi API da generare.
- 💾 Tutto salvato sul dispositivo: se cade la rete o si chiude una pagina non si perde nessun video.

## Documentazione

- **[Guida rapida per le animatrici](docs/GUIDA-RAPIDA.md)**: passo passo, dalla preparazione alla fine dell'evento.
- **[Configurazione iniziale](docs/CONFIGURAZIONE-INIZIALE.md)**: solo per il proprietario, una volta
  (pubblicazione HTTPS + Client ID Google).
- **[Architettura](docs/ARCHITETTURA.md)**: come funziona dentro e come provarlo in locale.

## In breve

1. Il proprietario pubblica la cartella su GitHub Pages o Netlify e inserisce il Client ID Google in `config.js`.
2. L'animatrice apre il link sul tablet → **Usa come REGIA** → **Accedi con Google** → **Crea cartella**.
3. Attiva l'hotspot, collega i dispositivi, inquadra con il telefono il QR **Fotocamera** mostrato dalla regia.
4. **AVVIA** → anteprima → **Approva** → il video va su Drive e gli ospiti lo trovano dal QR.
