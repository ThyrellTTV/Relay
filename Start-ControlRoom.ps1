[CmdletBinding()]
param([switch]$Web, [switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
if ($Web) {
    & (Join-Path $PSScriptRoot 'Start-ControlRoom-Web.ps1') -NoBrowser:$NoBrowser
    exit $LASTEXITCODE
}
$candidates = @(
    (Join-Path $env:LOCALAPPDATA 'Programs\Relay\Control Room.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\Control Room\Control Room.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\control-room\Control Room.exe'),
    (Join-Path $PSScriptRoot 'dist\win-unpacked\Control Room.exe')
)
$binary = $candidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
$previousElectron = $env:ELECTRON_RUN_AS_NODE
try {
    Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
    if ($binary) {
        # A visible window is intentional: this launcher opens the desktop app.
        Start-Process -FilePath $binary -WorkingDirectory (Split-Path $binary -Parent)
    } else {
        $electron = Join-Path $PSScriptRoot 'node_modules\electron\dist\electron.exe'
        if (-not (Test-Path -LiteralPath $electron)) { throw 'Install Relay using the installer, or run npm install and npm start from this folder.' }
        Start-Process -FilePath $electron -ArgumentList ('"{0}"' -f $PSScriptRoot) -WorkingDirectory $PSScriptRoot
    }
} finally { $env:ELECTRON_RUN_AS_NODE = $previousElectron }
