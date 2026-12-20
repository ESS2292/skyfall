$ErrorActionPreference = "Stop"
$csc = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $csc)) {
    throw "64-bit .NET Framework csc.exe not found at $csc"
}
$fx = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319"
$wpf = "$fx\WPF"
$winmd = "C:\Windows\System32\WinMetadata"
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$src = Join-Path $dir "SkyfallUia.cs"
$out = Join-Path $dir "skyfall-uia.exe"

$refs = @(
    "/reference:$wpf\WindowsBase.dll",
    "/reference:$wpf\UIAutomationTypes.dll",
    "/reference:$wpf\UIAutomationClient.dll",
    "/reference:System.Web.Extensions.dll",
    "/reference:System.Drawing.dll",
    "/reference:$fx\System.Runtime.dll",
    "/reference:$fx\System.Runtime.WindowsRuntime.dll",
    "/reference:$fx\System.Runtime.InteropServices.WindowsRuntime.dll",
    "/reference:$winmd\Windows.Foundation.winmd",
    "/reference:$winmd\Windows.Graphics.winmd",
    "/reference:$winmd\Windows.Media.winmd",
    "/reference:$winmd\Windows.Storage.winmd"
)

& $csc /nologo /target:exe /platform:x64 /optimize+ @refs "/out:$out" $src

if ($LASTEXITCODE -ne 0) {
    throw "csc compilation failed with exit code $LASTEXITCODE"
}
Write-Host "Built $out"
