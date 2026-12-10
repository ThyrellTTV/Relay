[CmdletBinding()]
param([string]$Executable = '')
$ErrorActionPreference = 'Stop'
if (-not $Executable) { $Executable = Join-Path (Split-Path $PSScriptRoot -Parent) 'dist\win-unpacked\Control Room.exe' }
$binary = (Resolve-Path -LiteralPath $Executable).Path
$testRoot = Join-Path $env:TEMP ('control-room-packaged-smoke-' + [guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $testRoot | Out-Null
$previousData = $env:CONTROL_ROOM_DATA
$previousElectron = $env:ELECTRON_RUN_AS_NODE
try {
    $env:CONTROL_ROOM_DATA = $testRoot
    Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
    $process = Start-Process -FilePath $binary -ArgumentList '--smoke-test' -WorkingDirectory (Split-Path $binary -Parent) -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $testRoot 'stdout.log') -RedirectStandardError (Join-Path $testRoot 'stderr.log')
    if (-not $process.WaitForExit(55000)) {
        $owned = Get-CimInstance Win32_Process -Filter "ProcessId = $($process.Id)"
        if ($owned -and $owned.ExecutablePath -eq $binary -and $owned.CommandLine.Contains('--smoke-test')) { Stop-Process -Id $process.Id }
        throw "Desktop self-test timed out. Diagnostics: $testRoot"
    }
    $resultFile = Join-Path $testRoot 'smoke-result.json'
    if (-not (Test-Path -LiteralPath $resultFile)) { throw "Desktop did not write a result. Diagnostics: $testRoot" }
    $result = Get-Content -LiteralPath $resultFile -Raw | ConvertFrom-Json
    if (-not $result.ok) { throw "Desktop self-test failed: $($result.error). Diagnostics: $testRoot" }
    $result | ConvertTo-Json -Depth 4
    Write-Output "Verified executable: $binary"
    Write-Output "Isolated diagnostics: $testRoot"
} finally { $env:CONTROL_ROOM_DATA=$previousData; $env:ELECTRON_RUN_AS_NODE=$previousElectron }
