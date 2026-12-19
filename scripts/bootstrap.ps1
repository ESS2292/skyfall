<#
.SYNOPSIS
  One-line Windows bootstrapper for Skyfall for Antigravity.
.EXAMPLE
  irm https://raw.githubusercontent.com/ESS2292/skyfall/main/scripts/bootstrap.ps1 | iex
#>
param(
    [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "Skyfall"),
    [string]$RepoUrl = "https://github.com/ESS2292/skyfall.git",
    [switch]$NoLaunch
)

$ErrorActionPreference = "Stop"

Write-Host "`n=== Skyfall for Antigravity — One-Line Windows Setup ===" -ForegroundColor Cyan

foreach ($cmd in @("git", "python", "node", "npm")) {
    if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) {
        throw "Required prerequisite '$cmd' not found on PATH. Install Python 3.11+, Node.js 20+, and Git for Windows first."
    }
}

if (Test-Path (Join-Path $InstallDir ".git")) {
    Write-Host "Updating existing Skyfall installation in $InstallDir..." -ForegroundColor Yellow
    Push-Location $InstallDir
    try {
        & git pull --ff-only
        if ($LASTEXITCODE -ne 0) { Write-Warning "git pull skipped (local modifications present)." }
    } finally {
        Pop-Location
    }
} else {
    Write-Host "Cloning Skyfall into $InstallDir..." -ForegroundColor Yellow
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $InstallDir) | Out-Null
    & git clone --depth 1 $RepoUrl $InstallDir
    if ($LASTEXITCODE -ne 0) { throw "Failed to clone $RepoUrl." }
}

$installer = Join-Path $InstallDir "scripts\install.ps1"
$installArgs = @("-CreateDesktopShortcut")
if (-not $NoLaunch) { $installArgs += "-Launch" }

& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $installer @installArgs
if ($LASTEXITCODE -ne 0) { throw "Skyfall installer exited with code $LASTEXITCODE." }
