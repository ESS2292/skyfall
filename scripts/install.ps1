<#
.SYNOPSIS
  One-command Windows installer for Skyfall for Antigravity.
.DESCRIPTION
  1. Creates brain/.venv and installs the local Skyfall Python MCP + Brain package.
  2. Installs Skyfall Desktop (Electron + koffi) dependencies.
  3. Compiles native/skyfall-uia/skyfall-uia.exe (Deep UIA + WinRT OCR Lane 1.5).
  4. Installs the Skyfall Antigravity plugin into ~/.gemini/config/plugins/skyfall
     wired directly to brain/.venv/Scripts/python.exe.
  5. Validates the installed plugin with `agy plugin validate --strict` if `agy` is on PATH.
#>
param(
    [switch]$SkipPluginInstall,
    [switch]$CreateDesktopShortcut,
    [switch]$Launch
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$brainDir = Join-Path $root "brain"
$desktopDir = Join-Path $root "desktop"
$nativeDir = Join-Path $root "native\skyfall-uia"
$pluginSrc = Join-Path $root "plugin"

Write-Host "`n=== Skyfall for Antigravity Installer ===" -ForegroundColor Cyan

# 1. Python venv + freefall MCP/brain package
$venvDir = Join-Path $brainDir ".venv"
$venvPy = Join-Path $venvDir "Scripts\python.exe"
if (-not (Test-Path $venvPy)) {
    Write-Host "[1/5] Creating Python virtual environment in brain/.venv..." -ForegroundColor Yellow
    & python -m venv $venvDir
    if ($LASTEXITCODE -ne 0) { throw "Failed to create Python virtual environment. Ensure Python 3.11+ is on PATH." }
}
Write-Host "[1/5] Installing Skyfall Python MCP server & Brain dependencies..." -ForegroundColor Yellow
& $venvPy -m pip install --upgrade pip --quiet
& $venvPy -m pip install -e $brainDir --quiet
if ($LASTEXITCODE -ne 0) { throw "pip install failed for brain/." }

# 2. Desktop Node/Electron dependencies
Write-Host "[2/5] Installing Skyfall Desktop dependencies..." -ForegroundColor Yellow
Push-Location $desktopDir
try {
    if (Test-Path (Join-Path $desktopDir "package-lock.json")) {
        & npm ci
    } else {
        & npm install
    }
    if ($LASTEXITCODE -ne 0) { throw "npm install failed in desktop/." }
} finally {
    Pop-Location
}

# 3. Build native Windows Deep UIA + WinRT OCR helper & zero-dependency Native Messaging host
Write-Host "[3/5] Compiling native Windows UIA + WinRT OCR & Native Messaging helpers..." -ForegroundColor Yellow
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $nativeDir "build.ps1")
if ($LASTEXITCODE -ne 0) { throw "Failed to compile native/skyfall-uia/skyfall-uia.exe." }
$nmBuild = Join-Path $root "native\skyfall-native-host\build.ps1"
if (Test-Path $nmBuild) {
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $nmBuild
    if ($LASTEXITCODE -ne 0) { throw "Failed to compile native/skyfall-native-host/skyfall-native-host.exe." }
}

# 4. Install Antigravity plugin bundle wired to this repo's .venv python
if (-not $SkipPluginInstall) {
    $pluginDst = Join-Path $env:USERPROFILE ".gemini\config\plugins\skyfall"
    Write-Host "[4/5] Installing Antigravity plugin to $pluginDst..." -ForegroundColor Yellow
    New-Item -ItemType Directory -Force -Path (Join-Path $pluginDst "assets") | Out-Null
    New-Item -ItemType Directory -Force -Path (Join-Path $pluginDst "rules") | Out-Null
    New-Item -ItemType Directory -Force -Path (Join-Path $pluginDst "skills\skyfall") | Out-Null

    Copy-Item -Force (Join-Path $pluginSrc "plugin.json") (Join-Path $pluginDst "plugin.json")
    Copy-Item -Force (Join-Path $pluginSrc "README.md") (Join-Path $pluginDst "README.md")
    Copy-Item -Force (Join-Path $pluginSrc "assets\logo.svg") (Join-Path $pluginDst "assets\logo.svg")
    Copy-Item -Force (Join-Path $pluginSrc "rules\AGENTS.md") (Join-Path $pluginDst "rules\AGENTS.md")
    Copy-Item -Force (Join-Path $pluginSrc "skills\skyfall\SKILL.md") (Join-Path $pluginDst "skills\skyfall\SKILL.md")

    $mcpConfig = [ordered]@{
        mcpServers = [ordered]@{
            "skyfall-desktop" = [ordered]@{
                command = $venvPy
                args    = @("-m", "freefall", "mcp")
                env     = [ordered]@{ PYTHONUNBUFFERED = "1" }
            }
        }
    }
    $mcpConfig | ConvertTo-Json -Depth 5 | Set-Content -Path (Join-Path $pluginDst "mcp_config.json") -Encoding UTF8

    if (Get-Command agy -ErrorAction SilentlyContinue) {
        Write-Host "[5/5] Validating Antigravity plugin (--strict)..." -ForegroundColor Yellow
        & agy plugin validate $pluginDst --strict
        if ($LASTEXITCODE -ne 0) { Write-Warning "agy plugin validate reported warnings/errors." }
    } else {
        Write-Host "[5/5] Antigravity CLI (agy) not found on PATH; skipped CLI validation." -ForegroundColor DarkGray
    }
}

if ($CreateDesktopShortcut) {
    $wsh = New-Object -ComObject WScript.Shell
    $desktopPath = [Environment]::GetFolderPath("Desktop")
    $lnk = $wsh.CreateShortcut((Join-Path $desktopPath "Skyfall.lnk"))
    $lnk.TargetPath = "powershell.exe"
    $lnk.Arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$root\scripts\start-skyfall.ps1`""
    $lnk.WorkingDirectory = $root
    $lnk.Description = "Skyfall for Antigravity"
    $lnk.Save()
    Write-Host "Created Desktop shortcut: Skyfall.lnk" -ForegroundColor Green
}

Write-Host "`nSkyfall installation complete!" -ForegroundColor Green
Write-Host "  Start Desktop Engine : .\scripts\start-skyfall.ps1"
Write-Host "  Browser Companion    : Load unpacked folder '$root\extension' in chrome://extensions"
Write-Host "                         (Zero-Config Native Messaging auto-registers on launch)"

if ($Launch) {
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root "scripts\start-skyfall.ps1")
}
