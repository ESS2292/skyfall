# Skyfall for Windows — One-Line Verified Installer
# Usage: irm https://raw.githubusercontent.com/ESS2292/skyfall/main/scripts/install.ps1 | iex
$ErrorActionPreference = "Stop"

$repo = "ESS2292/skyfall"
$apiUrl = "https://api.github.com/repos/$repo/releases/latest"

Write-Host "Fetching latest Skyfall release from GitHub..." -ForegroundColor Cyan
$release = Invoke-RestMethod -Uri $apiUrl -Headers @{ "User-Agent" = "Skyfall-Installer/3.0" }
$tag = $release.tag_name
$setupAsset = $release.assets | Where-Object { $_.name -match '^Skyfall-Setup-.*-x64\.exe$' } | Select-Object -First 1
$sumsAsset = $release.assets | Where-Object { $_.name -eq 'SHA256SUMS.txt' } | Select-Object -First 1

if (-not $setupAsset) {
    throw "Could not find Windows installer asset in release $tag."
}

$tmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("skyfall-install-" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null

try {
    $setupPath = Join-Path $tmpDir $setupAsset.name
    Write-Host "Downloading $($setupAsset.name) ($tag)..." -ForegroundColor Cyan
    Invoke-WebRequest -Uri $setupAsset.browser_download_url -OutFile $setupPath

    if ($sumsAsset) {
        $sumsPath = Join-Path $tmpDir "SHA256SUMS.txt"
        Invoke-WebRequest -Uri $sumsAsset.browser_download_url -OutFile $sumsPath
        $expectedLine = Get-Content $sumsPath | Where-Object { $_ -match [Regex]::Escape($setupAsset.name) } | Select-Object -First 1
        if ($expectedLine) {
            $expectedHash = ($expectedLine -split '\s+')[0].Trim().ToLowerInvariant()
            $actualHash = (Get-FileHash -Path $setupPath -Algorithm SHA256).Hash.ToLowerInvariant()
            if ($expectedHash -ne $actualHash) {
                throw "SHA-256 verification FAILED for $($setupAsset.name). Aborting install."
            }
            Write-Host "SHA-256 checksum verified." -ForegroundColor Green
        }
    }

    Write-Host "Launching Skyfall installer..." -ForegroundColor Cyan
    Start-Process -FilePath $setupPath -Wait
    Write-Host ""
    Write-Host "Skyfall installed!" -ForegroundColor Green
    Write-Host "  - Antigravity plugin auto-wires on first launch."
    Write-Host "  - To connect Claude Code, Cursor, Codex, or Claude Desktop:"
    Write-Host "    Skyfall.exe --connect all" -ForegroundColor Yellow
} finally {
    Remove-Item -Path $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
}
