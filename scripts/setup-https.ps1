# Genera un certificato HTTPS locale valido per tutti gli IP LAN del PC (Windows).
# Requisiti: mkcert  ->  winget install FiloSottile.mkcert   (oppure: choco install mkcert)
# Esecuzione:  powershell -ExecutionPolicy Bypass -File scripts\setup-https.ps1
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')

# Cerca mkcert: PATH, cartella del progetto, cartella di winget (anche se il terminale
# non ha ancora ricaricato il PATH dopo l'installazione)
$mk = (Get-Command mkcert -ErrorAction SilentlyContinue).Source
if (-not $mk) {
  $candidates = @(
    (Join-Path (Get-Location) 'mkcert.exe'),
    (Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Links\mkcert.exe')
  ) + (Get-ChildItem (Join-Path (Get-Location) 'mkcert*.exe') -ErrorAction SilentlyContinue | ForEach-Object FullName) `
    + (Get-ChildItem (Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Packages') -Recurse -Filter 'mkcert*.exe' -ErrorAction SilentlyContinue | ForEach-Object FullName)
  $mk = $candidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
}
if (-not $mk) {
  Write-Host 'mkcert non trovato.' -ForegroundColor Red
  Write-Host '  1) winget install FiloSottile.mkcert   poi CHIUDI e RIAPRI VS Code'
  Write-Host '  2) oppure scarica mkcert-v*-windows-amd64.exe da github.com/FiloSottile/mkcert/releases'
  Write-Host '     e mettilo nella cartella del progetto (accanto a package.json)'
  exit 1
}
Write-Host "Uso mkcert: $mk"
Set-Alias mkcert $mk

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
