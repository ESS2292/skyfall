$ErrorActionPreference = "Stop"
$csc = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $csc)) {
    throw "64-bit .NET Framework 4.x csc.exe not found at $csc"
}
$src = Join-Path $PSScriptRoot "SkyfallHook.cs"
$out = Join-Path $PSScriptRoot "skyfall-hook.exe"

& $csc /nologo /target:exe /platform:x64 /optimize+ /out:$out $src
if ($LASTEXITCODE -ne 0) {
    throw "SkyfallHook compilation failed with exit code $LASTEXITCODE"
}
Write-Host "Built $out"
