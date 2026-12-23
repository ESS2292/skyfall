<#
.SYNOPSIS
  Builds the zero-prereq standalone Windows NSIS installer (Skyfall-Setup-<version>-x64.exe).
.DESCRIPTION
  Stages a self-contained embedded Python 3.12 runtime (with freefall + MCP deps pre-installed),
  compiles both native x64 C# binaries (skyfall-uia.exe & skyfall-native-host.exe), and runs
  electron-builder to produce Skyfall-Setup-<version>-x64.exe requiring ZERO Python, Node, or Git.
#>
param(
    [string]$PythonVersion = "3.12.10",
    [switch]$StageOnly
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$desktopDir = Join-Path $root "desktop"
$brainDir = Join-Path $root "brain"
$stageRoot = Join-Path $desktopDir "build-resources"
$stageNative = Join-Path $stageRoot "native"
$stagePy = Join-Path $stageRoot "python"

Write-Host "`n=== Skyfall Standalone Windows Installer Builder ===" -ForegroundColor Cyan

# 1. Compile native x64 helpers (zero external runtime dependencies)
Write-Host "[1/4] Compiling native C# x64 helpers (skyfall-uia.exe + skyfall-native-host.exe + skyfall-hook.exe)..." -ForegroundColor Yellow
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root "native\skyfall-uia\build.ps1")
if ($LASTEXITCODE -ne 0) { throw "Failed building skyfall-uia.exe" }
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root "native\skyfall-native-host\build.ps1")
if ($LASTEXITCODE -ne 0) { throw "Failed building skyfall-native-host.exe" }
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root "native\skyfall-hook\build.ps1")
if ($LASTEXITCODE -ne 0) { throw "Failed building skyfall-hook.exe" }

if (Test-Path $stageRoot) { Remove-Item -Recurse -Force $stageRoot }
New-Item -ItemType Directory -Force -Path $stageNative | Out-Null
New-Item -ItemType Directory -Force -Path $stagePy | Out-Null

Copy-Item -Force (Join-Path $root "native\skyfall-uia\skyfall-uia.exe") (Join-Path $stageNative "skyfall-uia.exe")
Copy-Item -Force (Join-Path $root "native\skyfall-native-host\skyfall-native-host.exe") (Join-Path $stageNative "skyfall-native-host.exe")
Copy-Item -Force (Join-Path $root "native\skyfall-hook\skyfall-hook.exe") (Join-Path $stageNative "skyfall-hook.exe")

# 2. Stage embedded Python 3.12 runtime + freefall package (zero system Python required!)
Write-Host "[2/4] Staging embedded Python $PythonVersion (win-amd64) + freefall MCP/Brain..." -ForegroundColor Yellow
$embedUrl = "https://www.python.org/ftp/python/$PythonVersion/python-$PythonVersion-embed-amd64.zip"
$embedZip = Join-Path $env:TEMP "python-$PythonVersion-embed-amd64.zip"
if (-not (Test-Path $embedZip)) {
    Invoke-WebRequest -Uri $embedUrl -OutFile $embedZip -UseBasicParsing
}
Expand-Archive -Path $embedZip -DestinationPath $stagePy -Force

# Enable site-packages inside embedded Python ._pth file
$pthFile = Get-ChildItem -Path $stagePy -Filter "python*._pth" | Select-Object -First 1
if (-not $pthFile) { throw "Embedded Python ._pth file not found." }
$pthContent = Get-Content $pthFile.FullName -Raw
$pthContent = $pthContent -replace '#\s*import site', 'import site'
if ($pthContent -notmatch 'Lib\\site-packages') {
    $pthContent = $pthContent.TrimEnd() + "`r`nLib\site-packages`r`n"
}
Set-Content -Path $pthFile.FullName -Value $pthContent -Encoding ASCII

$sitePackages = Join-Path $stagePy "Lib\site-packages"
New-Item -ItemType Directory -Force -Path $sitePackages | Out-Null

$venvPy = Join-Path $brainDir ".venv\Scripts\python.exe"
$hostPy = if (Test-Path $venvPy) { $venvPy } else { (Get-Command python -ErrorAction SilentlyContinue).Source }
if (-not $hostPy) { throw "Host Python 3.11+ is required at build time to populate embedded site-packages." }

$verParts = $PythonVersion.Split(".")
$targetPyMinor = "$($verParts[0]).$($verParts[1])"
$wheelTmp = Join-Path $env:TEMP "skyfall-build-wheels-$PID"
if (Test-Path $wheelTmp) { Remove-Item -Recurse -Force $wheelTmp }
New-Item -ItemType Directory -Force -Path $wheelTmp | Out-Null
try {
    # 1) Build pure-Python freefall wheel locally, then 2) resolve exact binary wheels matching embedded $PythonVersion ABI
    # (prevents cp313/cp314 host Python from installing mismatched .pyd binaries into embedded Python 3.12!)
    & $hostPy -m pip wheel --no-deps --wheel-dir $wheelTmp $brainDir
    if ($LASTEXITCODE -ne 0) { throw "Failed building freefall wheel." }
    $freefallWheel = (Get-ChildItem -Path $wheelTmp -Filter "freefall-*.whl" | Select-Object -First 1).FullName
    & $hostPy -m pip install `
        --target $sitePackages `
        --python-version $targetPyMinor `
        --platform win_amd64 `
        --only-binary=:all: `
        --upgrade `
        $freefallWheel
    if ($LASTEXITCODE -ne 0) { throw "Failed installing freefall into embedded Python site-packages." }
} finally {
    if (Test-Path $wheelTmp) { Remove-Item -Recurse -Force $wheelTmp -ErrorAction SilentlyContinue }
}

# Precompile .pyc bytecode inside embedded Python so first cold MCP launch never stalls compiling hundreds of modules
$embedPyExe = Join-Path $stagePy "python.exe"
& $embedPyExe -m compileall -q $sitePackages | Out-Null

# Smoke-test the self-contained embedded Python imports freefall.mcp AND loads bundled panel.html cleanly!
$smokeOut = & $embedPyExe -c "import freefall, freefall.mcp as m; html = m._load_panel_html(); assert len(html) > 100000; print('EMBED_OK', freefall.__file__, 'panel_bytes=' + str(len(html)))"
if ($LASTEXITCODE -ne 0 -or $smokeOut -notmatch 'EMBED_OK') {
    throw "Embedded Python smoke check failed: $smokeOut"
}
Write-Host "  Verified: $smokeOut" -ForegroundColor Green

if ($StageOnly) {
    Write-Host "StageOnly complete at $stageRoot" -ForegroundColor Green
    exit 0
}

# 3. Install electron-builder & build NSIS Windows installer
Write-Host "[3/4] Installing desktop dependencies & packaging NSIS installer..." -ForegroundColor Yellow
Push-Location $desktopDir
try {
    $electronDll = Join-Path $desktopDir "node_modules\electron\dist\d3dcompiler_47.dll"
    $electronLocked = $false
    if (Test-Path $electronDll) {
        try {
            $fs = [System.IO.File]::Open($electronDll, 'Open', 'ReadWrite', 'None')
            $fs.Close()
        } catch {
            $electronLocked = $true
        }
    }
    $ebBin = Join-Path $desktopDir "node_modules\.bin\electron-builder.cmd"
    if ($electronLocked -and (Test-Path $ebBin) -and -not $env:CI) {
        Write-Host "  Live Electron runtime is open and dependencies are present; skipping npm ci..." -ForegroundColor DarkYellow
    } else {
        & npm.cmd ci --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { throw "npm ci failed in desktop/" }
    }
    & npm.cmd run dist:win
    if ($LASTEXITCODE -ne 0) { throw "electron-builder NSIS build failed." }
} finally {
    Pop-Location
}

Write-Host "[4/4] Installer artifacts built in desktop\dist\:" -ForegroundColor Green
Get-ChildItem (Join-Path $desktopDir "dist") -Filter "*.exe" | ForEach-Object {
    $hash = (Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower()
    Write-Host "  $($_.Name) ($([Math]::Round($_.Length / 1MB, 1)) MB) SHA256=$hash"
}
