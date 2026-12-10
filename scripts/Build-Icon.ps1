$ErrorActionPreference = 'Stop'
& node (Join-Path $PSScriptRoot 'build-icon.mjs')
if ($LASTEXITCODE -ne 0) { throw 'Relay icon build failed.' }
