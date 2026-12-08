[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$dataRoot = if ($env:CONTROL_ROOM_DATA) { $env:CONTROL_ROOM_DATA } else { Join-Path $env:LOCALAPPDATA 'ControlRoom' }
$pidFile = Join-Path $dataRoot 'server.pid'
if (-not (Test-Path -LiteralPath $pidFile)) { throw 'No launcher-owned server PID is recorded. Stop the npm start terminal instead.' }
$serverProcessId = [int](Get-Content -LiteralPath $pidFile)
$processInfo = Get-CimInstance Win32_Process -Filter "ProcessId = $serverProcessId"
$serverPath = Join-Path $PSScriptRoot 'src\server.mjs'
if ($processInfo -and $processInfo.Name -eq 'node.exe' -and $processInfo.CommandLine.Contains($serverPath)) {
    # Verify the exact owned server, then let it stop its provider processes first.
    $port = if ($env:CONTROL_ROOM_PORT) { [int]$env:CONTROL_ROOM_PORT } else { 4317 }
    $url = "http://127.0.0.1:$port"
    $state = Invoke-RestMethod -Uri "$url/api/state" -TimeoutSec 3
    Invoke-RestMethod -Method Post -Uri "$url/api/shutdown" -Headers @{ 'X-Control-Room-Token' = $state.token } -ContentType 'application/json' -Body '{}' -TimeoutSec 3 | Out-Null
    Write-Output 'Control Room stopped. Any running conversation will be marked interrupted on restart.'
} else { throw 'The recorded PID does not identify this Control Room server; no process was stopped.' }
