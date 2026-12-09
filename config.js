/**
 * ⚙️ CONFIGURAZIONE DELL'APP (la modifica solo il proprietario, una volta sola).
 * Vedi docs/CONFIGURAZIONE-INIZIALE.md per sapere come ottenere i valori Google.
 * Questi valori NON sono segreti: è normale che siano visibili nel sito.
 */
export default {
  // Identificativo univoco dell'app per le connessioni tra dispositivi (non cambiarlo dopo l'uso)
  appId: 'videobooth360.gadaleta',

  // Google OAuth "ID client" di tipo "Applicazione web" (termina con .apps.googleusercontent.com)
  googleClientId: '1054187965568-ddp9lqsdpdnk8jshl6jljm8jlb17p0lg.apps.googleusercontent.com',

  // Facoltativi: servono solo per il pulsante "Scegli una cartella Drive esistente" (Google Picker)
  googleApiKey: '',
  googleProjectNumber: '',

  // Relay Nostr pubblici usati per far "trovare" i dispositivi tra loro (pochi messaggi cifrati,
  // nessun video passa da qui). Relay grandi e stabili; basta che almeno uno funzioni.
  relayUrls: [
    'wss://relay.damus.io',
    'wss://nos.lol',
    'wss://relay.primal.net',
    'wss://relay.snort.social',
    'wss://relay.nostr.net',
    'wss://nostr.mom',
  ],

  // Facoltativo: server TURN se telefono e regia non riescono a collegarsi direttamente
  // es. [{ urls: 'turn:global.relay.metered.ca:80', username: '…', credential: '…' }]
  turnServers: [],
};
