#!/usr/bin/env bash
# Genera un certificato HTTPS locale valido per tutti gli IP LAN del PC (macOS / Linux).
# Requisiti: mkcert  (macOS: brew install mkcert nss · Linux: vedi docs/SETUP-HTTPS.md)
set -euo pipefail
cd "$(dirname "$0")/.."

if ! command -v mkcert >/dev/null 2>&1; then
  echo "❌ mkcert non trovato. Installa: brew install mkcert nss  (macOS)  |  vedi docs/SETUP-HTTPS.md" >&2
  exit 1
fi

# IP IPv4 della LAN
if command -v ip >/dev/null 2>&1; then
  IPS=$(ip -4 -o addr show scope global | awk '{print $4}' | cut -d/ -f1)
else
  IPS=$(ifconfig | awk '/inet / && $2 != "127.0.0.1" {print $2}')
fi
HOSTNAME_LOCAL="$(hostname -s 2>/dev/null || hostname).local"

echo "➜ Installo la CA locale di mkcert nel sistema (potrebbe chiedere la password)…"
mkcert -install

mkdir -p certs
# shellcheck disable=SC2086
mkcert -cert-file certs/cert.pem -key-file certs/key.pem \
  localhost 127.0.0.1 ::1 "$HOSTNAME_LOCAL" videobooth.local $IPS

cp "$(mkcert -CAROOT)/rootCA.pem" certs/rootCA.pem

echo
echo "✅ Certificato creato per: localhost $HOSTNAME_LOCAL $IPS"
echo "   Ora avvia il server (npm start) e, su iPad/smartphone, apri:"
for ip in $IPS; do echo "     http://$ip:3000/ca.crt"; done
echo "   per installare la root CA (istruzioni in docs/SETUP-HTTPS.md)."
echo "⚠️  Se l'IP del PC cambia, riesegui questo script (meglio: IP statico/DHCP riservato sul router)."
