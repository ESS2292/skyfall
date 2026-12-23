<#
.SYNOPSIS
  Fails unless the installer, Skyfall.exe and every native helper in desktop\dist carry a valid signature.
#>
$ErrorActionPreference = "Stop"
$dist = Join-Path (Split-Path -Parent $PSScriptRoot) "desktop\dist"
$app = Join-Path $dist "win-unpacked"

$files = @(Get-ChildItem $dist -Filter "Skyfall-Setup-*-x64.exe") +
    @(Get-Item (Join-Path $app "Skyfall.exe")) +
    @(Get-ChildItem (Join-Path $app "resources\native") -Filter "*.exe")
if ($files.Count -lt 5) { throw "Expected the installer, Skyfall.exe and 3 native helpers; found $($files.Count) files." }

$bad = 0
foreach ($f in $files) {
    $sig = Get-AuthenticodeSignature $f.FullName
    Write-Host ("{0,-14} {1}  {2}" -f $sig.Status, $f.Name, $sig.SignerCertificate.Subject)
    if ($sig.Status -ne "Valid") { $bad++ }
}
if ($bad) { throw "$bad of $($files.Count) files do not have a valid signature." }
