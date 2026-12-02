# Configurare Google Drive API

Il server carica i video approvati nella cartella Drive dell'evento. Il QR mostrato sull'iPad punta a quella cartella, condivisa pubblicamente in sola lettura.

Due modalità:

| | OAuth "App desktop" (**consigliata**) | Service Account |
|---|---|---|
| Account | Gmail personale o Google Workspace | solo **Shared Drive** di Google Workspace |
| Spazio usato | quello dell'account | quello dello Shared Drive |
| Setup | una volta: `npm run drive:auth` | file JSON della chiave |

> I Service Account **non hanno spazio di archiviazione proprio** e non possono caricare file nel "Il mio Drive" di un utente (errore `storageQuotaExceeded`). Con un account Gmail normale usa OAuth.

## A. OAuth (consigliato)

### 1. Progetto Google Cloud e API
1. Vai su https://console.cloud.google.com/ → crea un progetto (es. "VideoBooth").
2. **API e servizi → Libreria** → cerca **Google Drive API** → **Abilita**.

### 2. Schermata di consenso OAuth
1. **API e servizi → Schermata di consenso OAuth** (o "Google Auth Platform → Branding").
2. Tipo utente: **Esterno** (Gmail) oppure **Interno** (Workspace).
3. Compila nome app ed email; nei **Test users / Destinatari** aggiungi l'account Google che possiede le cartelle.
4. **Importante, pubblicazione**: un'app esterna in stato **"Testing" fa scadere il refresh token dopo 7 giorni**. Per un uso continuativo premi **"Pubblica app" (In production)**. Per uso personale non serve la verifica Google: al login vedrai l'avviso "App non verificata" → *Avanzate → Vai a VideoBooth (non sicura)*.

### 3. Credenziali
1. **API e servizi → Credenziali → Crea credenziali → ID client OAuth**.
2. Tipo applicazione: **App desktop**.
3. **Scarica JSON** e salvalo come `config/google-oauth-client.json`.

### 4. Autorizzazione (una volta)
Sul PC dell'operatore, con internet:

```bash
npm run drive:auth
```

Si apre il browser: accedi con l'account proprietario delle cartelle e accetta. Il token viene salvato in `config/google-token.json`. Poi riavvia il server: in dashboard il chip **Drive** diventa verde.

Lo scope richiesto è `https://www.googleapis.com/auth/drive`. Lo scope ristretto `drive.file` non basta, perché non permette di scrivere in cartelle create a mano dall'utente nell'interfaccia di Drive.

> `config/*.json` è escluso da git: non condividere mai questi file.

## B. Service Account (solo Shared Drive)
1. Google Cloud → **IAM e amministrazione → Account di servizio → Crea**. Poi **Chiavi → Aggiungi chiave → JSON**.
2. Salva il file come `config/service-account.json` e in `.env` imposta `GOOGLE_SERVICE_ACCOUNT=config/service-account.json`.
3. Nello **Shared Drive** aggiungi l'email del service account (`…@….iam.gserviceaccount.com`) come **Gestore contenuti**.
4. Crea la cartella dell'evento dentro lo Shared Drive.

## Preparare la cartella di un evento

1. Su drive.google.com crea una cartella (es. `Gala 2026 – Video 360`).
2. **Condividi → Accesso generale → "Chiunque abbia il link" → Visualizzatore**. I video caricati ereditano questa condivisione e gli ospiti li vedono dal QR senza login.
3. Copia il link (`https://drive.google.com/drive/folders/1AbC…?usp=sharing`).
4. Dashboard → tab **Evento** → incolla in "Link cartella Google Drive" → **Verifica**. Il server estrae il Folder ID e controlla che la cartella esista e sia scrivibile dall'account autorizzato.

Formati di link accettati: `/drive/folders/<ID>`, `/drive/u/0/folders/<ID>`, `open?id=<ID>`, oppure l'ID da solo.

## Funzionamento della coda

- I video **approvati** entrano in coda: un upload alla volta, con progresso in dashboard.
- Errori di rete, 429 e 5xx → retry automatico con backoff (5 s, 10 s, 20 s, 40 s…, `DRIVE_MAX_ATTEMPTS` tentativi), poi stato **Errore** con pulsante **↻ Riprova**.
- Quando internet torna (sonda ogni 15 s), gli upload in errore per motivi di rete ripartono da soli.
- La coda è salvata in `data/db.json`: sopravvive a un riavvio del PC.
- I file restano **sempre** anche in locale: `data/events/<evento>/raw` (grezzo) e `final` (montato).

## Problemi comuni

| Errore | Causa / soluzione |
|---|---|
| `invalid_grant` | token scaduto (app in "Testing" da più di 7 giorni) o revocato → pubblica l'app e riesegui `npm run drive:auth` |
| `File not found: <ID>` | ID errato, oppure l'account autorizzato non ha accesso alla cartella |
| `storageQuotaExceeded` | Service Account su "Il mio Drive" → usa OAuth o uno Shared Drive |
| `Insufficient Permission` | token creato con uno scope diverso → elimina `config/google-token.json` e riesegui `drive:auth` |
| Nessun `refresh_token` | l'account aveva già autorizzato l'app → revoca su https://myaccount.google.com/permissions e riprova |
