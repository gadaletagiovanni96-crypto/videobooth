# HTTPS in rete locale (indispensabile per fotocamera e Wake Lock)

I browser mobile permettono `getUserMedia` (fotocamera) e `navigator.wakeLock` solo in un **contesto sicuro**: `https://` oppure `localhost`. Uno smartphone che apre `http://192.168.1.50:3000/camera` **non** può usare la fotocamera. Per questo serve un certificato HTTPS valido per l'IP LAN del PC, firmato da una CA locale che iPad e smartphone riconoscono.

Si usa **[mkcert](https://github.com/FiloSottile/mkcert)**: crea una CA locale e certificati firmati da essa.

## 0. Prerequisito: IP fisso del PC

Il certificato contiene l'IP del PC. Se il router assegna un IP diverso a ogni evento, il certificato non vale più.
- **Consigliato**: usare un router dedicato al booth e configurare una **prenotazione DHCP** (DHCP reservation) per il MAC del PC (es. `192.168.8.10`).
- In alternativa: rieseguire lo script a ogni cambio di IP (i dispositivi non devono reinstallare la CA, che resta la stessa).

## 1. Installare mkcert

| Sistema | Comando |
|---|---|
| Windows | `winget install FiloSottile.mkcert` (oppure `choco install mkcert`) |
| macOS | `brew install mkcert nss` |
| Linux | `sudo apt install libnss3-tools` e scarica il binario da github.com/FiloSottile/mkcert/releases |

## 2. Generare il certificato

Collega il PC al router dell'evento, poi:

```bash
npm run https:setup
```

Su Windows:

```bash
powershell -ExecutionPolicy Bypass -File scripts\setup-https.ps1
```

Lo script:
1. esegue `mkcert -install` (la CA viene registrata come attendibile sul PC);
2. crea `certs/cert.pem` e `certs/key.pem` validi per `localhost`, `<nomepc>.local` e **tutti gli IP LAN** del PC;
3. copia la CA pubblica in `certs/rootCA.pem`, che il server espone su `http://<IP>:3000/ca.crt`.

Comando manuale equivalente:

```bash
mkcert -install
mkcert -cert-file certs/cert.pem -key-file certs/key.pem localhost 127.0.0.1 ::1 192.168.8.10
cp "$(mkcert -CAROOT)/rootCA.pem" certs/rootCA.pem
```

> ⚠️ `rootCA-key.pem` (nella cartella `mkcert -CAROOT`) è la chiave privata della CA: **non copiarla mai** sui dispositivi e non condividerla.

Avviando `npm start` il server rileva i certificati e si mette in ascolto su:
- `https://<IP>:3443`: interfacce;
- `http://<IP>:3000`: reindirizza a HTTPS e serve `/ca.crt`.

## 3. Installare la CA sui dispositivi (una sola volta per dispositivo)

Dalla dashboard, tab **Dispositivi**, c'è un QR "🔐 Certificato" che punta a `http://<IP>:3000/ca.crt`.

### iPhone / iPad (Safari)
1. Apri `http://<IP>:3000/ca.crt` **con Safari** e conferma "Consenti" per scaricare il profilo.
2. **Impostazioni → Generali → VPN e gestione dispositivi** → profilo "mkcert…" → **Installa**.
3. **Impostazioni → Generali → Info → Impostazioni attendibilità certificati** → attiva l'interruttore per la CA mkcert. *(Passo spesso dimenticato: senza di esso il certificato non è considerato attendibile.)*
4. Apri `https://<IP>:3443/display` (iPad) o `/camera` (iPhone): il lucchetto deve essere senza avvisi.

### Android (Chrome)
1. Apri `http://<IP>:3000/ca.crt` e scarica il file.
2. **Impostazioni → Sicurezza → Altre impostazioni di sicurezza → Installa da memoria dispositivo → Certificato CA** (il percorso varia per produttore; cerca "certificato CA" nelle impostazioni). Conferma l'avviso.
3. Apri `https://<IP>:3443/camera`.

**Soluzione d'emergenza** (solo Android/Chrome, senza installare la CA): apri `chrome://flags/#unsafely-treat-insecure-origin-as-secure`, aggiungi `http://<IP>:3000`, abilita e riavvia Chrome. Poi apri la versione HTTP. Il server reindirizza a HTTPS: per questo caso rinomina temporaneamente la cartella `certs/`.

## 4. Firewall del PC

- **Windows**: al primo avvio di Node.js consenti l'accesso alle **reti private**. Se non è apparso il popup: *Windows Defender Firewall → Consenti app* → `node.exe`, oppure apri le porte TCP 3000 e 3443.
- **macOS**: *Impostazioni di Sistema → Rete → Firewall → Opzioni* → consenti `node`.
- Il profilo di rete del router dell'evento deve essere **Privato**, non Pubblico.
- Molti router hanno l'**isolamento client / AP isolation** sulle reti ospiti: va disattivato, altrimenti i dispositivi non si vedono tra loro.

## 5. Verifica

| Dispositivo | URL | Atteso |
|---|---|---|
| PC | `https://localhost:3443/dashboard` | lucchetto OK |
| iPhone/Android | `https://<IP>:3443/camera` | permesso fotocamera → anteprima |
| iPad | `https://<IP>:3443/display` | QR, nessun avviso |

Consigli per iPad: aggiungi `/display` alla **schermata Home** (Condividi → Aggiungi a Home) per averlo a tutto schermo, attiva **Accesso Guidato** (Impostazioni → Accessibilità) per bloccare l'app e imposta "Blocco automatico: Mai" come ulteriore sicurezza oltre al Wake Lock.
