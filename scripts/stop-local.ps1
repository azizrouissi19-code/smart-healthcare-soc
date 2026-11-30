# Arrête uniquement les processus Node de la plateforme :
#  - ceux qui écoutent sur un port de la plateforme ET exécutent src/server.js ou serve-client.js
#  - le simulateur de capteurs (capteur.js)
$ports = 3000, 8001, 8002, 8003, 8004, 8080, 50051
$pidsPorts = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
  Where-Object { $ports -contains $_.LocalPort } | Select-Object -ExpandProperty OwningProcess -Unique)

$cibles = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object {
  $cl = [string]$_.CommandLine
  ($cl -match 'capteur\.js') -or
  (($pidsPorts -contains $_.ProcessId) -and ($cl -match 'src[\\/]server\.js|serve-client\.js'))
}
foreach ($p in $cibles) {
  Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
  Write-Host "arrêté : PID $($p.ProcessId)  $($p.CommandLine)"
}
if (-not $cibles) { Write-Host 'Aucun processus de la plateforme en cours.' }
