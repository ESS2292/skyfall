$ErrorActionPreference = "Stop"
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$uiaExe = Join-Path $root "native\skyfall-uia\skyfall-uia.exe"

if (-not (Test-Path $uiaExe)) {
    Write-Host "Building native Windows UIA helper..."
    & powershell -ExecutionPolicy Bypass -File (Join-Path $root "native\skyfall-uia\build.ps1")
}

Set-Location (Join-Path $root "desktop")
& (Join-Path $root "desktop\node_modules\electron\dist\electron.exe") . @args
