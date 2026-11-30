# Démarre toute la plateforme SANS Docker (Node.js >= 18 requis).
# Usage : powershell -ExecutionPolicy Bypass -File scripts\start-local.ps1
$ErrorActionPreference = 'Stop'
$racine = Split-Path -Parent $PSScriptRoot
$logs = Join-Path $racine 'logs'
New-Item -ItemType Directory -Force $logs | Out-Null

$services = 'soap-dossier', 'grpc-telemetrie', 'rest-portail', 'graphql-dashboard', 'orchestrateur', 'gateway', 'iot-capteur'
foreach ($s in $services) {
  $dir = Join-Path $racine "services\$s"
  if (-not (Test-Path (Join-Path $dir 'node_modules'))) {
    Write-Host "Installation des dépendances de $s..."
    Push-Location $dir; npm install --no-audit --no-fund --loglevel=error; Pop-Location
  }
}

foreach ($s in $services) {
  $dir = Join-Path $racine "services\$s"
  $script = if ($s -eq 'iot-capteur') { 'src\capteur.js' } else { 'src\server.js' }
  if ($s -eq 'iot-capteur' -or $s -eq 'orchestrateur') { Start-Sleep -Seconds 3 }  # attendre gRPC/SOAP
  Start-Process -FilePath node -ArgumentList $script -WorkingDirectory $dir -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $logs "$s.log") -RedirectStandardError (Join-Path $logs "$s.err.log")
  Write-Host "démarré : $s"
}

# Client web (fichiers statiques) servi par un petit serveur Node
Start-Process -FilePath node -ArgumentList 'scripts\serve-client.js' -WorkingDirectory $racine -WindowStyle Hidden `
  -RedirectStandardOutput (Join-Path $logs 'client.log') -RedirectStandardError (Join-Path $logs 'client.err.log')

Start-Sleep -Seconds 4
Write-Host ''
Write-Host 'Client web    : http://localhost:3000'
Write-Host 'API Gateway   : http://localhost:8080   (santé : /health)'
Write-Host 'Swagger (REST): http://localhost:8080/api/portail/docs/'
Write-Host 'WSDL (SOAP)   : http://localhost:8080/soap/dossier?wsdl'
Write-Host 'Journaux      : logs\'
Write-Host 'Arrêt         : scripts\stop-local.ps1'
