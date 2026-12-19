$ErrorActionPreference = "Stop"

$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$src = Join-Path $dir "SkyfallNativeHost.cs"
$out = Join-Path $dir "skyfall-native-host.exe"

$csc = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $csc)) {
    throw "csc.exe not found at $csc (.NET Framework 4.x required)"
}
$fx = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319"

& $csc /nologo /optimize+ /platform:x64 /target:exe /out:$out `
    /reference:"$fx\System.Web.Extensions.dll" `
    $src

if ($LASTEXITCODE -ne 0) {
    throw "Compilation failed with exit code $LASTEXITCODE"
}

Write-Host "Built $out"
