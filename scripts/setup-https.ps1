# Genera un certificato HTTPS locale valido per tutti gli IP LAN del PC (Windows).
# Requisiti: mkcert  ->  winget install FiloSottile.mkcert   (oppure: choco install mkcert)
# Esecuzione:  powershell -ExecutionPolicy Bypass -File scripts\setup-https.ps1
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')

if (-not (Get-Command mkcert -ErrorAction SilentlyContinue)) {
  Write-Error 'mkcert non trovato. Installa con: winget install FiloSottile.mkcert'
}

$ips = Get-NetIPAddress -AddressFamily IPv4 |
  Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.PrefixOrigin -ne 'WellKnown' } |
  Select-Object -ExpandProperty IPAddress

Write-Host 'Installo la CA locale di mkcert (conferma il popup di Windows)...'
mkcert -install

New-Item -ItemType Directory -Force -Path certs | Out-Null
$names = @('localhost', '127.0.0.1', '::1', "$env:COMPUTERNAME.local", 'videobooth.local') + $ips
mkcert -cert-file certs/cert.pem -key-file certs/key.pem @names

$caroot = (mkcert -CAROOT).Trim()
Copy-Item (Join-Path $caroot 'rootCA.pem') certs/rootCA.pem -Force

Write-Host ''
Write-Host "Certificato creato per: $($names -join ' ')" -ForegroundColor Green
foreach ($ip in $ips) { Write-Host "  Sui dispositivi apri: http://$($ip):3000/ca.crt" }
Write-Host 'Ricorda di consentire Node.js nel Firewall di Windows (reti private) per le porte 3000 e 3443.'
