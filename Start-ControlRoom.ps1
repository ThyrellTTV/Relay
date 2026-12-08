[CmdletBinding()]
param([switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
$appRoot = $PSScriptRoot
$nodePath = (Get-Command node -ErrorAction Stop).Source
$serverPath = Join-Path $appRoot 'src\server.mjs'
$port = if ($env:CONTROL_ROOM_PORT) { [int]$env:CONTROL_ROOM_PORT } else { 4317 }
$url = "http://127.0.0.1:$port"
$dataRoot = if ($env:CONTROL_ROOM_DATA) { $env:CONTROL_ROOM_DATA } else { Join-Path $env:LOCALAPPDATA 'ControlRoom' }
if (-not (Test-Path -LiteralPath (Join-Path $appRoot 'node_modules'))) {
    throw 'Dependencies are missing. Run npm install in the ControlRoom folder first.'
}
$running = $false
try {
    $health = Invoke-RestMethod -Uri "$url/api/health" -TimeoutSec 2
    $running = $health.ok -and $health.app -eq 'control-room'
} catch {}
if (-not $running) {
    New-Item -ItemType Directory -Path $dataRoot -Force | Out-Null
    $process = Start-Process -FilePath $nodePath -ArgumentList ('"{0}"' -f $serverPath) -WorkingDirectory $appRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $dataRoot 'server.log') -RedirectStandardError (Join-Path $dataRoot 'server-error.log')
    Set-Content -LiteralPath (Join-Path $dataRoot 'server.pid') -Value $process.Id
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        Start-Sleep -Milliseconds 250
        try {
            $health = Invoke-RestMethod -Uri "$url/api/health" -TimeoutSec 1
            if ($health.ok -and $health.app -eq 'control-room') { $running = $true; break }
        } catch {}
        if ($process.HasExited) { break }
    }
    if (-not $running) { throw "Control Room did not start. Check $dataRoot\server-error.log." }
}
Write-Output "Control Room: $url"
if (-not $NoBrowser) { Start-Process $url }
