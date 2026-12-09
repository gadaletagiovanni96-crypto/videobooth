# Configurazione iniziale (solo il proprietario, una volta sola)

Le animatrici **non devono configurare niente**: usano il link dell'app e il loro account Google.
Il proprietario deve fare due cose, una volta:

1. **pubblicare l'app** su un indirizzo HTTPS (serve per usare la fotocamera dal browser);
2. creare un **Client ID Google** (gratuito) perché l'app possa chiedere alle animatrici l'accesso al loro Drive.

---

## 1 · Pubblicare l'app (HTTPS gratuito)

L'app è fatta solo di file statici (HTML/JS/CSS): nessun server da gestire.

### Opzione A – GitHub Pages
1. Su GitHub, repository → **Settings → Pages**.
2. *Source*: **Deploy from a branch** → scegli il branch e la cartella **/ (root)** → **Save**.
3. Dopo un minuto l'app è su `https://<tuo-utente>.github.io/<nome-repo>/`.

> GitHub Pages gratuito funziona solo con repository **pubblici** (per quelli privati serve GitHub Pro).
> Il codice non contiene segreti: il Client ID Google è pubblico per natura.

### Opzione B – Netlify / Cloudflare Pages (va bene anche con repository privato)
- **Netlify Drop**: vai su `app.netlify.com/drop` e trascina la cartella del progetto (senza `tools/node_modules`).
- Oppure collega il repository privato da Netlify o Cloudflare Pages (*build command* vuoto, *publish directory* `/`).

Annota l'indirizzo finale, es. `https://videobooth-mario.netlify.app`.

---

## 2 · Client ID Google (10 minuti, gratis)

1. Vai su **console.cloud.google.com** con il tuo account → in alto **Seleziona progetto → Nuovo progetto**
   (es. "Video Booth").
2. **API e servizi → Libreria** → cerca **Google Drive API** → **Abilita**.
   (Facoltativo, per il pulsante "Scegli dal mio Drive": abilita anche **Google Picker API**.)
3. **API e servizi → Schermata consenso OAuth** (o *Google Auth Platform → Branding*):
   - Tipo utente: **Esterno**.
   - Nome app (es. "Video Booth 360"), email di assistenza, email sviluppatore.
   - **Ambiti / Data access**: aggiungi `.../auth/drive.file` (*"Visualizzare e gestire i file di Google Drive che apri
     o crei con questa app"*). È un ambito **non sensibile**: non serve la verifica di Google.
   - **Pubblico / Audience** → **Pubblica app** (stato *In produzione*).
     Se resta "In test" funziona solo per gli account aggiunti come tester e l'accesso scade ogni 7 giorni.
4. **API e servizi → Credenziali → Crea credenziali → ID client OAuth**:
   - Tipo: **Applicazione web**.
   - **Origini JavaScript autorizzate**: l'indirizzo dell'app **senza percorso**, es.
     `https://tuo-utente.github.io` oppure `https://videobooth-mario.netlify.app`.
     (Per provare in locale aggiungi anche `http://localhost:8080`.)
   - Nessun URI di reindirizzamento necessario.
5. Copia l'**ID client** (finisce con `.apps.googleusercontent.com`) e incollalo in `config.js`:

```js
googleClientId: '1234567890-abc...apps.googleusercontent.com',
```

Pubblica di nuovo l'app (commit/push o nuovo upload). Fatto: ogni animatrice ora vede **Accedi con Google**.

> In alternativa, senza modificare i file, puoi incollare il Client ID dalla regia:
> **📱 Dispositivi → Impostazioni avanzate → Google** (vale solo per quel dispositivo).

### Facoltativo: "Scegli dal mio Drive"
Permette alle animatrici di usare una cartella che hanno già. Serve anche:
- **Credenziali → Crea credenziali → Chiave API**, limitata a *Google Picker API* e al referrer HTTP del tuo sito;
- il **numero del progetto** (Dashboard del progetto → *Numero progetto*).

Inseriscili in `config.js` (`googleApiKey`, `googleProjectNumber`).

---

## 3 · (Facoltativo) server TURN

Telefono e regia si parlano direttamente sulla rete dell'hotspot. In casi rari (reti che isolano i dispositivi,
come certi Wi-Fi di hotel/locali) il collegamento diretto non riesce: a quel punto si può aggiungere un server TURN
(es. quelli gratuiti di Metered, Cloudflare Calls, o uno proprio con coturn) in `config.js` → `turnServers`.
Con l'hotspot del telefono di solito **non serve**.

---

## 4 · Verifica

1. Apri l'app sul tablet → **Usa come REGIA** → scheda **📱 Dispositivi → Compatibilità**: deve dire
   *"✅ Montaggio video sul dispositivo: AVC…"*.
2. **Evento & Drive → Accedi con Google → Crea cartella**.
3. Collega un telefono col QR, fai una ripresa di prova, approvala e controlla che compaia nella cartella Drive.

### Requisiti dei dispositivi
- **Regia**: iPad con iPadOS 17 o successivo, tablet Android recente con Chrome, oppure computer con Chrome/Edge/Safari aggiornati
  (serve WebCodecs per montare i video).
- **Fotocamera**: qualsiasi iPhone (iOS 15+) o Android con Chrome.
- **Schermo QR**: qualsiasi browser.
