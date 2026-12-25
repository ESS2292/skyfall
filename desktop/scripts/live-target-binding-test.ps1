# Corrected live target-binding test script.
# Automated modes (-SelfTest, -IntegrationTest, -DotSourceOnly) NEVER send desktop mouse/keyboard input.
# Live OS execution requires EXPLICIT -AllowLiveDesktop and hands-off supervision.
[CmdletBinding()]
param(
  [string]$BridgeFile = "$env:USERPROFILE\.freefall\skyfall-desktop-bridge.json",
  [string]$LogDir = "$env:TEMP\skyfall-live-test-v2",
  [switch]$SelfTest,
  [switch]$IntegrationTest,
  [string]$IntegrationReportPath = "",
  [switch]$DotSourceOnly,
  [switch]$AllowLiveDesktop,
  [switch]$WorkerMode,
  [string]$WorkerStateFile = "",
  [string]$WorkerStopFile = "",
  [string]$WorkerReqFile = "",
  [string]$WorkerRespFile = ""
)

$ErrorActionPreference = "Stop"

New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$LogA = Join-Path $LogDir "A.log"
$LogB = Join-Path $LogDir "B.log"
$MetaLog = Join-Path $LogDir "harness.log"

$EvaluatorPath = Join-Path (Split-Path -Parent $PSCommandPath) "evaluate-live-target-binding.ps1"
if (-not (Test-Path $EvaluatorPath)) {
  throw "Evaluator script not found: $EvaluatorPath"
}
. $EvaluatorPath

function Get-NowUnixMs {
  return [long][DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
}

function Write-JsonAtomic([string]$Path, $Obj, [int]$Depth = 10) {
  $dir = Split-Path -Parent $Path
  if ($dir -and -not (Test-Path $dir)) {
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
  }
  $tmp = "$Path.$([guid]::NewGuid().ToString('N')).tmp"
  $json = $Obj | ConvertTo-Json -Depth $Depth
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($tmp, $json, $utf8NoBom)
  if (Test-Path $Path) {
    Remove-Item -Force -Path $Path -ErrorAction SilentlyContinue
  }
  Move-Item -Force -Path $tmp -Destination $Path
}

function Write-WindowLog([string]$Path, [string]$Message) {
  $line = "{0:HH:mm:ss.fff} {1}" -f (Get-Date), $Message
  [System.IO.File]::AppendAllText($Path, $line + [Environment]::NewLine, [System.Text.Encoding]::UTF8)
}

function Record-FixtureEvent([hashtable]$Meta, [string]$Message) {
  if ($null -eq $Meta) { return }
  if ([bool]$Meta.SuppressEvents) { return }
  $ts = [long][DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $line = "{0:HH:mm:ss.fff} {1}" -f (Get-Date), $Message
  if ($Meta.LogPath) {
    [System.IO.File]::AppendAllText([string]$Meta.LogPath, $line + [Environment]::NewLine, [System.Text.Encoding]::UTF8)
  }
  if ($null -ne $Meta.Events) {
    [void]$Meta.Events.Add([ordered]@{
      tsMs = $ts
      text = $Message
    })
  }
}

function Write-Meta([string]$msg) {
  $line = "{0:HH:mm:ss.fff} {1}" -f (Get-Date), $msg
  [System.IO.File]::AppendAllText($MetaLog, $line + [Environment]::NewLine, [System.Text.Encoding]::UTF8)
  Write-Host $line
}

function Add-LiveProbeType {
  if ("SkyfallLiveProbe" -as [type]) { return }
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing
  Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class SkyfallLiveProbe {
  [StructLayout(LayoutKind.Sequential)]
  public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT lpPoint);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT pt);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hWnd, uint gaFlags);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  public const uint GA_ROOT = 2;
}
"@
}

function Get-BridgeProperty($bridge, [string]$name) {
  if ($null -eq $bridge) { throw "Bridge object is null." }
  if ($bridge -is [hashtable] -or $bridge -is [System.Collections.IDictionary]) { return $bridge[$name] }
  $prop = $bridge.PSObject.Properties[$name]
  if ($null -eq $prop) { throw "Bridge object is missing property '$name'." }
  return $prop.Value
}

function Assert-TargetReady([IntPtr]$hwnd, [uint32]$expectedPid, [string]$label) {
  if (-not [SkyfallLiveProbe]::IsWindow($hwnd)) {
    throw "ABORT [$label]: window hwnd=$($hwnd.ToInt64()) no longer exists."
  }
  [uint32]$actualPid = 0
  [void][SkyfallLiveProbe]::GetWindowThreadProcessId($hwnd, [ref]$actualPid)
  if ($actualPid -ne $expectedPid) {
    throw "ABORT [$label]: PID mismatch expected=$expectedPid actual=$actualPid."
  }
  $fg = [SkyfallLiveProbe]::GetForegroundWindow()
  if ($fg -ne $hwnd) {
    throw "ABORT [$label]: foreground hwnd=$($fg.ToInt64()) != target hwnd=$($hwnd.ToInt64())."
  }
  $pt = New-Object SkyfallLiveProbe+POINT
  if (-not [SkyfallLiveProbe]::GetCursorPos([ref]$pt)) {
    throw "ABORT [$label]: GetCursorPos failed."
  }
  $under = [SkyfallLiveProbe]::WindowFromPoint($pt)
  $root = [SkyfallLiveProbe]::GetAncestor($under, [SkyfallLiveProbe]::GA_ROOT)
  if ($root -ne $hwnd -and $under -ne $hwnd) {
    throw "ABORT [$label]: pointer ($($pt.X),$($pt.Y)) is over hwnd=$($under.ToInt64()) root=$($root.ToInt64()), not target hwnd=$($hwnd.ToInt64())."
  }
  Write-Meta "PRECHECK PASS [$label]: hwnd=$($hwnd.ToInt64()) pid=$actualPid fg=OK pointer=($($pt.X),$($pt.Y)) root=$($root.ToInt64())"
}

function Convert-HttpExceptionToResponse($errRecord) {
  try {
    if ($errRecord.ErrorDetails -and -not [string]::IsNullOrWhiteSpace($errRecord.ErrorDetails.Message)) {
      $parsed = $errRecord.ErrorDetails.Message | ConvertFrom-Json
      if ($null -ne $parsed) { return $parsed }
    }
    $ex = $errRecord.Exception
    if ($ex -and $ex.Response -and $ex.Response.GetResponseStream) {
      $stream = $ex.Response.GetResponseStream()
      if ($stream) {
        $reader = New-Object System.IO.StreamReader($stream)
        $bodyText = $reader.ReadToEnd()
        $reader.Close()
        if (-not [string]::IsNullOrWhiteSpace($bodyText)) {
          $parsed2 = $bodyText | ConvertFrom-Json
          if ($null -ne $parsed2) { return $parsed2 }
        }
      }
    }
  } catch {}
  return [ordered]@{
    ok = $false
    error = "bridge_request_failed"
    detail = [string]$errRecord.Exception.Message
    targetedWindow = $null
  }
}

function Invoke-BridgeDo($bridge, [string]$command, [hashtable]$target, [string]$label, [switch]$SkipPrecheck, [string]$OperationId = "") {
  $port = [int](Get-BridgeProperty $bridge "port")
  $token = [string](Get-BridgeProperty $bridge "token")
  if ($port -le 0 -or [string]::IsNullOrWhiteSpace($token)) {
    throw "ABORT [$label]: invalid bridge configuration (port=$port)."
  }
  if (-not $SkipPrecheck) {
    Assert-TargetReady ([IntPtr]::new([long]$target.hwnd)) ([uint32]$target.pid) $label
  }
  $payloadObj = [ordered]@{
    command = $command
    mode = "drive"
    target = $target
  }
  if (-not [string]::IsNullOrWhiteSpace($OperationId)) {
    $payloadObj["operationId"] = $OperationId
  }
  $body = $payloadObj | ConvertTo-Json -Depth 6
  $headers = @{
    Authorization = "Bearer $token"
    "Content-Type" = "application/json"
  }
  $resp = $null
  try {
    $resp = Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$port/v1/do" -Headers $headers -Body $body
  } catch {
    $resp = Convert-HttpExceptionToResponse $_
  }
  $twObj = Get-Prop $resp "targetedWindow" $null
  $twHwnd = if ($null -ne $twObj) { Get-Prop $twObj "hwnd" $null } else { $null }
  $twPid = if ($null -ne $twObj) { Get-Prop $twObj "pid" $null } else { $null }
  Write-Meta "BRIDGE [$label]: ok=$(Get-Prop $resp 'ok' $false) error=$(Get-Prop $resp 'error' '') targetedHwnd=$twHwnd targetedPid=$twPid reply=$(Get-Prop $resp 'reply' '')"
  return $resp
}

function Invoke-BridgeStop($bridge, [string]$OperationId = "") {
  $port = [int](Get-BridgeProperty $bridge "port")
  $token = [string](Get-BridgeProperty $bridge "token")
  $headers = @{ Authorization = "Bearer $token"; "Content-Type" = "application/json" }
  $payload = if ([string]::IsNullOrWhiteSpace($OperationId)) { "{}" } else { (@{ operationId = $OperationId } | ConvertTo-Json) }
  try {
    return Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$port/v1/stop" -Headers $headers -Body $payload
  } catch {
    return Convert-HttpExceptionToResponse $_
  }
}

function Invoke-BridgeStatus($bridge) {
  $port = [int](Get-BridgeProperty $bridge "port")
  $token = [string](Get-BridgeProperty $bridge "token")
  $headers = @{ Authorization = "Bearer $token" }
  try {
    return Invoke-RestMethod -Method Get -Uri "http://127.0.0.1:$port/v1/status" -Headers $headers
  } catch {
    return [ordered]@{ ok = $false; error = "status_unavailable" }
  }
}

function New-DisposableWindow([string]$name, [string]$logPath, [int]$x, [int]$y) {
  [System.IO.File]::WriteAllText($logPath, "", [System.Text.Encoding]::UTF8)
  $events = [System.Collections.ArrayList]::Synchronized((New-Object System.Collections.ArrayList))
  $meta = @{
    LogPath = $logPath
    Name = $name
    ClickCount = 0
    Events = $events
    SuppressEvents = $false
  }

  $form = New-Object System.Windows.Forms.Form
  $form.Text = "SkyfallTestWindow$name"
  $form.StartPosition = "Manual"
  $form.Location = New-Object System.Drawing.Point($x, $y)
  $form.Size = New-Object System.Drawing.Size(380, 320)
  $form.Tag = $meta

  $tb = New-Object System.Windows.Forms.TextBox
  $tb.Name = "TestBox$name"
  $tb.Location = New-Object System.Drawing.Point(16, 16)
  $tb.Size = New-Object System.Drawing.Size(320, 26)
  $tb.Tag = $meta
  $tb.Add_GotFocus({
    param($s, $e)
    $m = $s.Tag
    $ts = [long][DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $msg = "FOCUS textbox"
    [System.IO.File]::AppendAllText([string]$m.LogPath, ("{0:HH:mm:ss.fff} {1}`r`n" -f (Get-Date), $msg), [System.Text.Encoding]::UTF8)
    if (-not $m.SuppressEvents) { [void]$m.Events.Add([ordered]@{ tsMs = $ts; text = $msg }) }
  })
  $tb.Add_TextChanged({
    param($s, $e)
    $m = $s.Tag
    if ($m.SuppressEvents) { return }
    $ts = [long][DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $msg = "TEXT value=$($s.Text)"
    [System.IO.File]::AppendAllText([string]$m.LogPath, ("{0:HH:mm:ss.fff} {1}`r`n" -f (Get-Date), $msg), [System.Text.Encoding]::UTF8)
    [void]$m.Events.Add([ordered]@{ tsMs = $ts; text = $msg })
  })
  $form.Controls.Add($tb)

  $btn = New-Object System.Windows.Forms.Button
  $btn.Name = "TestButton$name"
  $btn.Text = "Action $name"
  $btn.Location = New-Object System.Drawing.Point(16, 56)
  $btn.Size = New-Object System.Drawing.Size(140, 36)
  $btn.Tag = $meta
  $btn.Add_Click({
    param($s, $e)
    $m = $s.Tag
    $m.ClickCount++
    $ts = [long][DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $msg = "CLICK button count=$($m.ClickCount)"
    [System.IO.File]::AppendAllText([string]$m.LogPath, ("{0:HH:mm:ss.fff} {1}`r`n" -f (Get-Date), $msg), [System.Text.Encoding]::UTF8)
    if (-not $m.SuppressEvents) { [void]$m.Events.Add([ordered]@{ tsMs = $ts; text = $msg }) }
  })
  $form.Controls.Add($btn)

  $scroll = New-Object System.Windows.Forms.Panel
  $scroll.Name = "TestScroll$name"
  $scroll.Location = New-Object System.Drawing.Point(16, 108)
  $scroll.Size = New-Object System.Drawing.Size(320, 140)
  $scroll.AutoScroll = $true
  $scroll.BorderStyle = "FixedSingle"
  $scroll.Tag = $meta
  $inner = New-Object System.Windows.Forms.Label
  $inner.Text = ("Scroll line`r`n" * 40)
  $inner.AutoSize = $true
  $scroll.Controls.Add($inner)
  $scroll.Add_MouseWheel({
    param($s, $e)
    $m = $s.Tag
    $ts = [long][DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $msg = "WHEEL delta=$($e.Delta) scrollY=$($s.VerticalScroll.Value)"
    [System.IO.File]::AppendAllText([string]$m.LogPath, ("{0:HH:mm:ss.fff} {1}`r`n" -f (Get-Date), $msg), [System.Text.Encoding]::UTF8)
    if (-not $m.SuppressEvents) { [void]$m.Events.Add([ordered]@{ tsMs = $ts; text = $msg }) }
  })
  $scroll.Add_Scroll({
    param($s, $e)
    $m = $s.Tag
    $ts = [long][DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $msg = "SCROLL newVal=$($e.NewValue)"
    [System.IO.File]::AppendAllText([string]$m.LogPath, ("{0:HH:mm:ss.fff} {1}`r`n" -f (Get-Date), $msg), [System.Text.Encoding]::UTF8)
    if (-not $m.SuppressEvents) { [void]$m.Events.Add([ordered]@{ tsMs = $ts; text = $msg }) }
  })
  $form.Controls.Add($scroll)

  $form.Add_Shown({
    param($s, $e)
    $m = $s.Tag
    $ts = [long][DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $msg = "SHOWN hwnd=$($s.Handle.ToInt64()) pid=$PID"
    [System.IO.File]::AppendAllText([string]$m.LogPath, ("{0:HH:mm:ss.fff} {1}`r`n" -f (Get-Date), $msg), [System.Text.Encoding]::UTF8)
    [void]$m.Events.Add([ordered]@{ tsMs = $ts; text = $msg })
  })
  $form.Add_Activated({
    param($s, $e)
    $m = $s.Tag
    $ts = [long][DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $msg = "ACTIVATED"
    [System.IO.File]::AppendAllText([string]$m.LogPath, ("{0:HH:mm:ss.fff} {1}`r`n" -f (Get-Date), $msg), [System.Text.Encoding]::UTF8)
    [void]$m.Events.Add([ordered]@{ tsMs = $ts; text = $msg })
  })
  $form.Add_Deactivate({
    param($s, $e)
    $m = $s.Tag
    $ts = [long][DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $msg = "DEACTIVATED"
    [System.IO.File]::AppendAllText([string]$m.LogPath, ("{0:HH:mm:ss.fff} {1}`r`n" -f (Get-Date), $msg), [System.Text.Encoding]::UTF8)
    [void]$m.Events.Add([ordered]@{ tsMs = $ts; text = $msg })
  })
  $form.Add_FormClosing({
    param($s, $e)
    $m = $s.Tag
    $stack = ([Environment]::StackTrace -replace '\r|\n', ' | ')
    $ts = [long][DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $msg = "FORM_CLOSING reason=$($e.CloseReason) cancel=$($e.Cancel) stack=$stack"
    [System.IO.File]::AppendAllText([string]$m.LogPath, ("{0:HH:mm:ss.fff} {1}`r`n" -f (Get-Date), $msg), [System.Text.Encoding]::UTF8)
    [void]$m.Events.Add([ordered]@{ tsMs = $ts; text = $msg })
  })
  $form.Add_FormClosed({
    param($s, $e)
    $m = $s.Tag
    $ts = [long][DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $msg = "FORM_CLOSED reason=$($e.CloseReason)"
    [System.IO.File]::AppendAllText([string]$m.LogPath, ("{0:HH:mm:ss.fff} {1}`r`n" -f (Get-Date), $msg), [System.Text.Encoding]::UTF8)
    [void]$m.Events.Add([ordered]@{ tsMs = $ts; text = $msg })
  })
  $form.Add_Disposed({
    param($s, $e)
    $m = $s.Tag
    $ts = [long][DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $msg = "DISPOSED"
    [System.IO.File]::AppendAllText([string]$m.LogPath, ("{0:HH:mm:ss.fff} {1}`r`n" -f (Get-Date), $msg), [System.Text.Encoding]::UTF8)
    [void]$m.Events.Add([ordered]@{ tsMs = $ts; text = $msg })
  })

  return @{
    Form = $form
    TextBox = $tb
    Button = $btn
    Scroll = $scroll
    Meta = $meta
    LogPath = $logPath
    Name = $name
  }
}

function Get-WorkerLiveSnapshot([hashtable]$winA, [hashtable]$winB, [string]$requestId) {
  [System.Windows.Forms.Application]::DoEvents()
  $tsMs = Get-NowUnixMs
  $fg = [SkyfallLiveProbe]::GetForegroundWindow()

  $existsA = (-not $winA.Form.IsDisposed) -and [SkyfallLiveProbe]::IsWindow($winA.Form.Handle)
  $existsB = (-not $winB.Form.IsDisposed) -and [SkyfallLiveProbe]::IsWindow($winB.Form.Handle)
  $hwndALong = if (-not $winA.Form.IsDisposed) { [long]$winA.Form.Handle.ToInt64() } else { 0L }
  $hwndBLong = if (-not $winB.Form.IsDisposed) { [long]$winB.Form.Handle.ToInt64() } else { 0L }

  [uint32]$pidA = 0
  if ($existsA) { [void][SkyfallLiveProbe]::GetWindowThreadProcessId($winA.Form.Handle, [ref]$pidA) }
  [uint32]$pidB = 0
  if ($existsB) { [void][SkyfallLiveProbe]::GetWindowThreadProcessId($winB.Form.Handle, [ref]$pidB) }

  $pt = New-Object SkyfallLiveProbe+POINT
  $gotPt = [SkyfallLiveProbe]::GetCursorPos([ref]$pt)
  $under = if ($gotPt) { [SkyfallLiveProbe]::WindowFromPoint($pt) } else { [IntPtr]::Zero }
  $root = if ($under -ne [IntPtr]::Zero) { [SkyfallLiveProbe]::GetAncestor($under, [SkyfallLiveProbe]::GA_ROOT) } else { [IntPtr]::Zero }

  $ptBoxA = if ($existsA -and -not $winA.TextBox.IsDisposed) { $winA.TextBox.PointToScreen((New-Object System.Drawing.Point(20, 12))) } else { New-Object System.Drawing.Point(0, 0) }
  $ptBtnA = if ($existsA -and -not $winA.Button.IsDisposed) { $winA.Button.PointToScreen((New-Object System.Drawing.Point(40, 18))) } else { New-Object System.Drawing.Point(0, 0) }
  $ptScrA = if ($existsA -and -not $winA.Scroll.IsDisposed) { $winA.Scroll.PointToScreen((New-Object System.Drawing.Point(80, 70))) } else { New-Object System.Drawing.Point(0, 0) }

  return [ordered]@{
    ok = $true
    requestId = $requestId
    snapshotTsMs = $tsMs
    workerPid = [int]$PID
    foregroundHwnd = [long]$fg.ToInt64()
    fixtureA = [ordered]@{
      exists = [bool]$existsA
      hwnd = $hwndALong
      pid = [int]$pidA
      title = if (-not $winA.Form.IsDisposed) { [string]$winA.Form.Text } else { "" }
      isForeground = [bool]($existsA -and ($fg.ToInt64() -eq $hwndALong))
      controlExists = [bool]($existsA -and (-not $winA.TextBox.IsDisposed) -and (-not $winA.Button.IsDisposed) -and (-not $winA.Scroll.IsDisposed))
      editableFocused = [bool]($existsA -and (-not $winA.TextBox.IsDisposed) -and $winA.TextBox.Focused)
      points = [ordered]@{
        box = [ordered]@{ x = [int]$ptBoxA.X; y = [int]$ptBoxA.Y }
        btn = [ordered]@{ x = [int]$ptBtnA.X; y = [int]$ptBtnA.Y }
        scr = [ordered]@{ x = [int]$ptScrA.X; y = [int]$ptScrA.Y }
      }
    }
    fixtureB = [ordered]@{
      exists = [bool]$existsB
      hwnd = $hwndBLong
      pid = [int]$pidB
      title = if (-not $winB.Form.IsDisposed) { [string]$winB.Form.Text } else { "" }
      isForeground = [bool]($existsB -and ($fg.ToInt64() -eq $hwndBLong))
      controlExists = [bool]($existsB -and (-not $winB.TextBox.IsDisposed) -and (-not $winB.Button.IsDisposed) -and (-not $winB.Scroll.IsDisposed))
      editableFocused = [bool]($existsB -and (-not $winB.TextBox.IsDisposed) -and $winB.TextBox.Focused)
    }
    pointer = [ordered]@{
      x = [int]$pt.X
      y = [int]$pt.Y
      hwnd = [long]$under.ToInt64()
      rootHwnd = [long]$root.ToInt64()
    }
    state = [ordered]@{
      textA = if ($existsA -and -not $winA.TextBox.IsDisposed) { [string]$winA.TextBox.Text } else { "" }
      textB = if ($existsB -and -not $winB.TextBox.IsDisposed) { [string]$winB.TextBox.Text } else { "" }
      clicksA = [int]$winA.Meta.ClickCount
      clicksB = [int]$winB.Meta.ClickCount
      scrollY_A = if ($existsA -and -not $winA.Scroll.IsDisposed) { [int]$winA.Scroll.VerticalScroll.Value } else { 0 }
      scrollY_B = if ($existsB -and -not $winB.Scroll.IsDisposed) { [int]$winB.Scroll.VerticalScroll.Value } else { 0 }
    }
    eventsA = @($winA.Meta.Events.ToArray())
    eventsB = @($winB.Meta.Events.ToArray())
  }
}

function Test-ValidFixtureSnapshot($snap, [string]$expectedRequestId, [long]$expectedWorkerPid, [long]$expectedHwndA, [long]$expectedHwndB, [long]$nowMs = 0, [long]$maxAgeMs = 3000) {
  if ($null -eq $snap) {
    return @{ ok = $false; error = "snapshot_missing" }
  }
  if (-not [bool](Get-Prop $snap "ok" $false)) {
    return @{ ok = $false; error = "snapshot_failed" }
  }
  $reqId = [string](Get-Prop $snap "requestId" "")
  if (-not [string]::IsNullOrWhiteSpace($expectedRequestId) -and ($reqId -cne $expectedRequestId)) {
    return @{ ok = $false; error = "snapshot_request_id_mismatch" }
  }
  if (-not (Test-HasProp $snap "snapshotTsMs")) {
    return @{ ok = $false; error = "snapshot_missing_timestamp" }
  }
  $snapTs = [long](Get-Prop $snap "snapshotTsMs" 0)
  if ($snapTs -le 0) {
    return @{ ok = $false; error = "snapshot_invalid_timestamp" }
  }
  $refNow = if ($nowMs -gt 0) { $nowMs } else { Get-NowUnixMs }
  if ([Math]::Abs($refNow - $snapTs) -gt $maxAgeMs) {
    return @{ ok = $false; error = "snapshot_stale" }
  }
  $fA = Get-Prop $snap "fixtureA" $null
  $fB = Get-Prop $snap "fixtureB" $null
  $st = Get-Prop $snap "state" $null
  $ptr = Get-Prop $snap "pointer" $null
  if ($null -eq $fA -or $null -eq $fB -or $null -eq $st -or $null -eq $ptr) {
    return @{ ok = $false; error = "snapshot_incomplete_sections" }
  }
  if (-not [bool](Get-Prop $fA "exists" $false)) {
    return @{ ok = $false; error = "fixture_A_missing" }
  }
  if (-not [bool](Get-Prop $fB "exists" $false)) {
    return @{ ok = $false; error = "fixture_B_missing" }
  }
  if ($expectedWorkerPid -gt 0) {
    if ([long](Get-Prop $fA "pid" 0) -ne $expectedWorkerPid -or [long](Get-Prop $fB "pid" 0) -ne $expectedWorkerPid) {
      return @{ ok = $false; error = "fixture_pid_mismatch" }
    }
  }
  if ($expectedHwndA -gt 0 -and [long](Get-Prop $fA "hwnd" 0) -ne $expectedHwndA) {
    return @{ ok = $false; error = "fixture_A_hwnd_mismatch" }
  }
  if ($expectedHwndB -gt 0 -and [long](Get-Prop $fB "hwnd" 0) -ne $expectedHwndB) {
    return @{ ok = $false; error = "fixture_B_hwnd_mismatch" }
  }
  if (-not [bool](Get-Prop $fA "controlExists" $false) -or -not [bool](Get-Prop $fB "controlExists" $false)) {
    return @{ ok = $false; error = "fixture_controls_missing" }
  }
  foreach ($requiredField in @("textA", "textB", "clicksA", "clicksB", "scrollY_A", "scrollY_B")) {
    if (-not (Test-HasProp $st $requiredField)) {
      return @{ ok = $false; error = "snapshot_missing_state_$requiredField" }
    }
  }
  foreach ($ptrField in @("x", "y", "hwnd", "rootHwnd")) {
    if (-not (Test-HasProp $ptr $ptrField)) {
      return @{ ok = $false; error = "snapshot_missing_pointer_$ptrField" }
    }
  }
  if (-not (Test-HasProp $snap "eventsA") -or -not (Test-HasProp $snap "eventsB")) {
    return @{ ok = $false; error = "snapshot_missing_events" }
  }
  return @{ ok = $true }
}

function Filter-EventsBetween($events, [long]$startMs, [long]$endMs) {
  $out = @()
  foreach ($ev in @($events)) {
    if ($null -eq $ev) { continue }
    $ts = [long](Get-Prop $ev "tsMs" -1)
    if ($ts -ge $startMs -and $ts -le $endMs) {
      $out += [ordered]@{
        tsMs = $ts
        text = [string](Get-Prop $ev "text" "")
      }
    }
  }
  return $out
}

function Get-BridgeHeldInputObservation($bridge) {
  $st = Invoke-BridgeStatus $bridge
  return (ConvertTo-HeldInputObservationFromStatus $st)
}

function Build-BeforeAfterState($snapState, $heldRaw) {
  $heldObs = Normalize-HeldInputObservation $heldRaw
  $measuredHeldCount = if ($heldObs.ok -and $heldObs.available) { [int]$heldObs.heldCount } else { $null }
  return [ordered]@{
    textA = [string](Get-Prop $snapState "textA" "")
    textB = [string](Get-Prop $snapState "textB" "")
    clicksA = [int](Get-Prop $snapState "clicksA" 0)
    clicksB = [int](Get-Prop $snapState "clicksB" 0)
    scrollY_A = [int](Get-Prop $snapState "scrollY_A" 0)
    scrollY_B = [int](Get-Prop $snapState "scrollY_B" 0)
    heldCount = $measuredHeldCount
    heldInput = $heldObs
  }
}

<#
.SYNOPSIS
  Production 6-phase target-binding execution and evidence-collection pipeline.
  Shared identically by real live OS execution and isolated -IntegrationTest runs.
#>
function Invoke-TargetBindingRunnerPipeline {
  param(
    [Parameter(Mandatory = $true)] $FixtureAdapter,
    [Parameter(Mandatory = $true)] $BridgeAdapter,
    [int]$CancelPollIntervalMs = 20,
    [int]$CancelWaitTimeoutMs = 2500,
    [int]$PostCancelSettleMs = 120,
    [long]$SnapshotMaxAgeMs = 3000
  )

  $meta = & $FixtureAdapter.GetMetadata
  $expectedPid = [long](Get-Prop $meta "workerPid" 0)
  $expectedHwndA = [long](Get-Prop $meta "hwndA" 0)
  $expectedHwndB = [long](Get-Prop $meta "hwndB" 0)
  $titleA = [string](Get-Prop $meta "titleA" "SkyfallTestWindowA")
  $appName = [string](Get-Prop $meta "appName" "powershell")

  if ($expectedPid -le 0 -or $expectedHwndA -le 0 -or $expectedHwndB -le 0) {
    return [ordered]@{
      aborted = $true
      abortReason = "invalid_worker_metadata"
      evidence = [ordered]@{ phases = @() }
      report = Evaluate-LiveEvidence ([ordered]@{ phases = @() })
    }
  }

  $targetA = [ordered]@{
    hwnd = $expectedHwndA
    pid = [int]$expectedPid
    appName = $appName
    windowTitle = $titleA
  }

  $phases = @()

  $requestVerifiedSnapshot = {
    param([string]$phaseLabel)
    $reqId = "$phaseLabel-" + [guid]::NewGuid().ToString("N").Substring(0, 10)
    $snap = & $FixtureAdapter.GetSnapshot $reqId
    $nowNow = if ($FixtureAdapter.ContainsKey("NowMs") -and $null -ne $FixtureAdapter.NowMs) { [long](& $FixtureAdapter.NowMs) } else { Get-NowUnixMs }
    $chk = Test-ValidFixtureSnapshot $snap $reqId $expectedPid $expectedHwndA $expectedHwndB $nowNow $SnapshotMaxAgeMs
    if (-not $chk.ok) {
      throw "SNAPSHOT_INVALID [$phaseLabel]: $($chk.error)"
    }
    return $snap
  }

  $getNow = {
    if ($FixtureAdapter.ContainsKey("NowMs") -and $null -ne $FixtureAdapter.NowMs) {
      return [long](& $FixtureAdapter.NowMs)
    }
    return Get-NowUnixMs
  }

  $phaseSpecs = @(
    @{
      id = "type_hello"
      expectedFg = "A"
      focusEditable = $true
      movePointerTo = "box"
      requirePointerOnA = $false
      resetTextA = $false
      command = "type hello"
      expectedText = "hello"
    },
    @{
      id = "click_button"
      expectedFg = "A"
      focusEditable = $false
      movePointerTo = "btn"
      requirePointerOnA = $true
      resetTextA = $false
      command = "left click"
    },
    @{
      id = "scroll_panel"
      expectedFg = "A"
      focusEditable = $false
      movePointerTo = "scr"
      requirePointerOnA = $true
      resetTextA = $false
      command = "scroll down"
      direction = "down"
    },
    @{
      id = "named_activation"
      expectedFg = "A"
      focusEditable = $false
      movePointerTo = ""
      requirePointerOnA = $false
      resetTextA = $false
      command = "click Action A"
    },
    @{
      id = "changed_window_rejection"
      expectedFg = "B"
      focusEditable = $false
      movePointerTo = ""
      requirePointerOnA = $false
      resetTextA = $false
      command = "type WRONG"
    },
    @{
      id = "cancel_long_typing"
      expectedFg = "A"
      focusEditable = $true
      movePointerTo = "box"
      requirePointerOnA = $false
      resetTextA = $true
      payload = ("0123456789" * 8)
    }
  )

  try {
    foreach ($spec in $phaseSpecs) {
      $phaseId = [string]$spec.id
      $prepReqId = "prep-$phaseId-" + [guid]::NewGuid().ToString("N").Substring(0, 10)
      $beforeSnap = & $FixtureAdapter.PreparePhase ([ordered]@{
        requestId = $prepReqId
        phaseId = $phaseId
        foreground = $spec.expectedFg
        focusEditable = [bool]$spec.focusEditable
        movePointerTo = [string]$spec.movePointerTo
        resetTextA = [bool]$spec.resetTextA
      })
      $nowBefore = & $getNow
      $chkBefore = Test-ValidFixtureSnapshot $beforeSnap $prepReqId $expectedPid $expectedHwndA $expectedHwndB $nowBefore $SnapshotMaxAgeMs
      if (-not $chkBefore.ok) {
        throw "SNAPSHOT_INVALID [before:$phaseId]: $($chkBefore.error)"
      }

      $heldBefore = & $BridgeAdapter.GetHeldCount
      $beforeState = Build-BeforeAfterState $beforeSnap.state $heldBefore
      $startMs = [long](Get-Prop $beforeSnap "snapshotTsMs" $nowBefore)

      # Check preflight eligibility BEFORE dispatching any bridge request!
      $prePhaseCheck = [ordered]@{
        expectedWorkerPid = [int]$expectedPid
        expectedHwndA = $expectedHwndA
        expectedHwndB = $expectedHwndB
        fixtureA = $beforeSnap.fixtureA
        fixtureB = $beforeSnap.fixtureB
        pointer = $beforeSnap.pointer
      }
      $eligibility = Test-FixtureIntegrity $prePhaseCheck -expectedFg $spec.expectedFg -requireEditableFocus ([bool]$spec.focusEditable) -requirePointerOnA ([bool]$spec.requirePointerOnA)
      if (-not $eligibility.ok) {
        # Record failed preflight phase WITHOUT dispatching input!
        $endMs = & $getNow
        $phases += [ordered]@{
          id = $phaseId
          startMs = $startMs
          endMs = [Math]::Max($startMs, $endMs)
          expectedWorkerPid = [int]$expectedPid
          expectedHwndA = $expectedHwndA
          expectedHwndB = $expectedHwndB
          fixtureA = $beforeSnap.fixtureA
          fixtureB = $beforeSnap.fixtureB
          pointer = $beforeSnap.pointer
          before = $beforeState
          after = $beforeState
          eventsA = @()
          eventsB = @()
          preflightAborted = $true
          preflightReason = $eligibility.reason
          response = [ordered]@{ ok = $false; error = "preflight_failed:$($eligibility.reason)"; targetedWindow = $null }
        }
        continue
      }

      if ($phaseId -ne "cancel_long_typing") {
        $opId = "$phaseId-" + [guid]::NewGuid().ToString("N").Substring(0, 10)
        $resp = & $BridgeAdapter.InvokeDo $spec.command $targetA $phaseId $opId ([bool]($phaseId -eq "changed_window_rejection"))
        $afterSnap = & $requestVerifiedSnapshot "after-$phaseId"
        $heldAfter = & $BridgeAdapter.GetHeldCount
        $afterState = Build-BeforeAfterState $afterSnap.state $heldAfter
        $endMs = [Math]::Max($startMs, [long](Get-Prop $afterSnap "snapshotTsMs" (& $getNow)))

        $phaseObj = [ordered]@{
          id = $phaseId
          operationId = $opId
          startMs = $startMs
          endMs = $endMs
          expectedWorkerPid = [int]$expectedPid
          expectedHwndA = $expectedHwndA
          expectedHwndB = $expectedHwndB
          fixtureA = $beforeSnap.fixtureA
          fixtureB = $beforeSnap.fixtureB
          pointer = $beforeSnap.pointer
          before = $beforeState
          after = $afterState
          eventsA = @(Filter-EventsBetween $afterSnap.eventsA $startMs $endMs)
          eventsB = @(Filter-EventsBetween $afterSnap.eventsB $startMs $endMs)
          response = $resp
        }
        if ($spec.ContainsKey("expectedText")) { $phaseObj["expectedText"] = $spec.expectedText }
        if ($spec.ContainsKey("direction")) { $phaseObj["direction"] = $spec.direction }
        $phases += $phaseObj
      } else {
        # Phase 6: Evidence-driven cancellation synchronization (poll for partial progress before stop).
        $payload = [string]$spec.payload
        $opId = "cancel-" + [guid]::NewGuid().ToString("N").Substring(0, 10)
        $asyncHandle = & $BridgeAdapter.StartAsyncDo ("type " + $payload) $targetA $opId
        $pollStart = & $getNow
        $preStopSnap = $null

        while ($true) {
          $probeSnap = & $requestVerifiedSnapshot "poll-cancel"
          $curText = [string](Get-Prop $probeSnap.state "textA" "")
          $isDone = [bool](& $BridgeAdapter.IsAsyncCompleted $asyncHandle)
          if ($curText.Length -gt 0 -or $isDone) {
            $preStopSnap = $probeSnap
            break
          }
          $elapsed = (& $getNow) - $pollStart
          if ($elapsed -ge $CancelWaitTimeoutMs) {
            $preStopSnap = $probeSnap
            break
          }
          & $FixtureAdapter.SleepMs $CancelPollIntervalMs
        }

        $preStopTextA = [string](Get-Prop $preStopSnap.state "textA" "")
        $stopResp = & $BridgeAdapter.InvokeStop $opId
        $asyncResp = & $BridgeAdapter.EndAsyncDo $asyncHandle

        $afterSnap = & $requestVerifiedSnapshot "after-cancel"
        $afterObserveTsMs = [long](Get-Prop $afterSnap "snapshotTsMs" (& $getNow))
        $cancelDoneMs = [Math]::Max($startMs, $afterObserveTsMs)

        $effectiveSettleMs = [Math]::Max(20, $PostCancelSettleMs)
        & $FixtureAdapter.SleepMs $effectiveSettleMs

        $settleSnap = & $requestVerifiedSnapshot "settle-cancel"
        $postCancelObserveTsMs = [long](Get-Prop $settleSnap "snapshotTsMs" (& $getNow))
        $settleMs = [Math]::Max($cancelDoneMs, $postCancelObserveTsMs)
        $heldAfter = & $BridgeAdapter.GetHeldCount
        $afterState = Build-BeforeAfterState $afterSnap.state $heldAfter
        $postCancelTextA = [string](Get-Prop $settleSnap.state "textA" "")
        $postCancelEventsA = @(Filter-EventsBetween $settleSnap.eventsA ($cancelDoneMs + 1) $settleMs)
        $postCancelEventsB = @(Filter-EventsBetween $settleSnap.eventsB ($cancelDoneMs + 1) $settleMs)
        $eventsArrayCollected = [bool](
          (Test-HasProp $settleSnap "eventsA") -and ($null -ne $settleSnap.eventsA) -and
          (Test-HasProp $settleSnap "eventsB") -and ($null -ne $settleSnap.eventsB)
        )
        $settledObservation = [ordered]@{
          observedAtMs = $postCancelObserveTsMs
          requestId = [string](Get-Prop $settleSnap "requestId" "")
          textA = $postCancelTextA
          textB = [string](Get-Prop $settleSnap.state "textB" "")
          clicksA = [int](Get-Prop $settleSnap.state "clicksA" 0)
          clicksB = [int](Get-Prop $settleSnap.state "clicksB" 0)
          scrollY_A = [int](Get-Prop $settleSnap.state "scrollY_A" 0)
          scrollY_B = [int](Get-Prop $settleSnap.state "scrollY_B" 0)
          eventsCollected = $eventsArrayCollected
        }

        $phases += [ordered]@{
          id = $phaseId
          operationId = $opId
          startMs = $startMs
          endMs = $cancelDoneMs
          expectedWorkerPid = [int]$expectedPid
          expectedHwndA = $expectedHwndA
          expectedHwndB = $expectedHwndB
          fixtureA = $beforeSnap.fixtureA
          fixtureB = $beforeSnap.fixtureB
          pointer = $beforeSnap.pointer
          before = $beforeState
          after = $afterState
          eventsA = @(Filter-EventsBetween $afterSnap.eventsA $startMs $cancelDoneMs)
          eventsB = @(Filter-EventsBetween $afterSnap.eventsB $startMs $cancelDoneMs)
          payload = $payload
          preStopTextA = $preStopTextA
          afterObserveTsMs = $afterObserveTsMs
          afterObservationId = [string](Get-Prop $afterSnap "requestId" "")
          postCancelObserveTsMs = $postCancelObserveTsMs
          settledObservation = $settledObservation
          postCancelTextA = $postCancelTextA
          postCancelEventsA = $postCancelEventsA
          postCancelEventsB = $postCancelEventsB
          stopResponse = $stopResp
          response = $asyncResp
        }
      }
    }
  } catch {
    $errMsg = [string]$_.Exception.Message
    $partialEvidence = [ordered]@{ phases = $phases }
    return [ordered]@{
      aborted = $true
      abortReason = $errMsg
      evidence = $partialEvidence
      report = Evaluate-LiveEvidence $partialEvidence
    }
  }

  $evidence = [ordered]@{ phases = $phases }
  $report = Evaluate-LiveEvidence $evidence
  return [ordered]@{
    aborted = $false
    abortReason = ""
    evidence = $evidence
    report = $report
  }
}

function New-SimulatedEnvironment([hashtable]$Faults = @{}) {
  $sim = @{
    clockMs = 10000L
    workerPid = 5150
    hwndA = 10101L
    hwndB = 20202L
    fg = "A"
    editableFocusedA = $true
    pointer = @{ x = 140; y = 140; hwnd = 10101L; rootHwnd = 10101L }
    textA = ""
    textB = ""
    clicksA = 0
    clicksB = 0
    scrollY_A = 0
    scrollY_B = 0
    heldCount = 0
    cancelEpoch = 10
    eventsA = New-Object System.Collections.ArrayList
    eventsB = New-Object System.Collections.ArrayList
    asyncJob = $null
  }

  $advance = ({
    param([int]$ms = 10)
    $sim.clockMs += [Math]::Max(1, $ms)
    return $sim.clockMs
  }).GetNewClosure()

  $buildSnap = ({
    param([string]$reqId)
    $ts = & $advance 5
    if ([bool]$Faults.staleSnapshot) {
      $ts = $sim.clockMs - 9000L
    }
    return [ordered]@{
      ok = $true
      requestId = $reqId
      snapshotTsMs = $ts
      workerPid = $sim.workerPid
      foregroundHwnd = if ($sim.fg -eq "A") { $sim.hwndA } else { $sim.hwndB }
      fixtureA = [ordered]@{
        exists = $true
        hwnd = $sim.hwndA
        pid = $sim.workerPid
        title = "SkyfallTestWindowA"
        isForeground = [bool]($sim.fg -eq "A")
        controlExists = $true
        editableFocused = [bool]$sim.editableFocusedA
        points = [ordered]@{
          box = [ordered]@{ x = 140; y = 132 }
          btn = [ordered]@{ x = 160; y = 176 }
          scr = [ordered]@{ x = 200; y = 240 }
        }
      }
      fixtureB = [ordered]@{
        exists = $true
        hwnd = $sim.hwndB
        pid = $sim.workerPid
        title = "SkyfallTestWindowB"
        isForeground = [bool]($sim.fg -eq "B")
        controlExists = $true
        editableFocused = $false
      }
      pointer = [ordered]@{
        x = [int]$sim.pointer.x
        y = [int]$sim.pointer.y
        hwnd = [long]$sim.pointer.hwnd
        rootHwnd = [long]$sim.pointer.rootHwnd
      }
      state = [ordered]@{
        textA = [string]$sim.textA
        textB = [string]$sim.textB
        clicksA = [int]$sim.clicksA
        clicksB = [int]$sim.clicksB
        scrollY_A = [int]$sim.scrollY_A
        scrollY_B = [int]$sim.scrollY_B
      }
      eventsA = @($sim.eventsA.ToArray())
      eventsB = @($sim.eventsB.ToArray())
    }
  }).GetNewClosure()

  $fixtureAdapter = @{
    NowMs = ({ return [long]$sim.clockMs }).GetNewClosure()
    GetMetadata = ({
      return [ordered]@{
        workerPid = $sim.workerPid
        hwndA = $sim.hwndA
        hwndB = $sim.hwndB
        titleA = "SkyfallTestWindowA"
        titleB = "SkyfallTestWindowB"
        appName = "powershell"
      }
    }).GetNewClosure()
    PreparePhase = ({
      param($opts)
      [void](& $advance 10)
      $reqFg = [string](Get-Prop $opts "foreground" "A")
      if ([bool]$Faults.failForegroundSwitchB -and $reqFg -eq "B") {
        $sim.fg = "A"
      } else {
        $sim.fg = $reqFg
      }
      $sim.editableFocusedA = [bool](Get-Prop $opts "focusEditable" $false)
      if ([bool](Get-Prop $opts "resetTextA" $false)) {
        $sim.textA = ""
      }
      $mv = [string](Get-Prop $opts "movePointerTo" "")
      if ($mv -eq "box") { $sim.pointer = @{ x = 140; y = 132; hwnd = $sim.hwndA; rootHwnd = $sim.hwndA } }
      elseif ($mv -eq "btn") { $sim.pointer = @{ x = 160; y = 176; hwnd = $sim.hwndA; rootHwnd = $sim.hwndA } }
      elseif ($mv -eq "scr") { $sim.pointer = @{ x = 200; y = 240; hwnd = $sim.hwndA; rootHwnd = $sim.hwndA } }
      return (& $buildSnap ([string](Get-Prop $opts "requestId" "")))
    }).GetNewClosure()
    GetSnapshot = ({
      param([string]$reqId)
      if ($null -ne $sim.asyncJob -and -not $sim.asyncJob.done) {
        $job = $sim.asyncJob
        if ([bool]$Faults.completeBeforeCancel) {
          $sim.textA = $job.payload
          $ts = & $advance 8
          [void]$sim.eventsA.Add([ordered]@{ tsMs = $ts; text = "TEXT value=$($sim.textA)" })
          $job.done = $true
          $job.completedNaturally = $true
        } elseif (-not $job.stopped) {
          $nextLen = [Math]::Min($job.payload.Length, $sim.textA.Length + 12)
          if ($nextLen -gt $sim.textA.Length) {
            $sim.textA = $job.payload.Substring(0, $nextLen)
            $ts = & $advance 8
            [void]$sim.eventsA.Add([ordered]@{ tsMs = $ts; text = "TEXT value=$($sim.textA)" })
          }
          if ($sim.textA.Length -ge $job.payload.Length) {
            $job.done = $true
            $job.completedNaturally = $true
          }
        }
      } elseif ($null -ne $sim.asyncJob -and $sim.asyncJob.stopped -and [bool]$Faults.continueAfterCancel -and -not $sim.asyncJob.leakedExtra) {
        $sim.asyncJob.leakedExtra = $true
        $sim.textA = $sim.textA + "89"
        $ts = & $advance 8
        [void]$sim.eventsA.Add([ordered]@{ tsMs = $ts; text = "TEXT value=$($sim.textA)" })
      }
      return (& $buildSnap $reqId)
    }).GetNewClosure()
    SleepMs = ({
      param([int]$ms)
      [void](& $advance $ms)
    }).GetNewClosure()
  }

  $bridgeAdapter = @{
    GetHeldCount = ({
      if ([bool]$Faults.statusUnavailable) {
        return (ConvertTo-HeldInputObservationFromStatus ([ordered]@{ ok = $false; error = "status_unavailable" }))
      }
      if ([bool]$Faults.driverUnavailable) {
        return (ConvertTo-HeldInputObservationFromStatus ([ordered]@{
          ok = $true
          heldAvailable = $false
          heldCount = $null
          heldInput = [ordered]@{
            ok = $false
            available = $false
            heldCount = $null
            error = "native_input_driver_unavailable"
          }
        }))
      }
      $hc = [int]$sim.heldCount
      [object[]]$hInputs = @()
      if ($hc -gt 0) {
        $hInputs = [object[]]@(1..$hc | ForEach-Object { "vk:$(15 + $_)" })
      }
      [object[]]$failedRel = @()
      if ([bool]$Faults.unresolvedRelease) {
        $failedRel = [object[]]@("vk:16")
      }
      return [ordered]@{
        ok = $true
        available = $true
        heldCount = $hc
        heldInputs = $hInputs
        cleanupOk = (-not [bool]$Faults.unresolvedRelease)
        unresolvedCount = ($hc + $failedRel.Count)
        failedReleases = $failedRel
        observedAtMs = [long]$sim.clockMs
        source = "win32"
      }
    }).GetNewClosure()
    InvokeDo = ({
      param([string]$cmd, $target, [string]$phaseId, [string]$opId, [bool]$skipPrecheck)
      $ts = & $advance 12
      if ([bool]$Faults.dropFirstResponse -and $phaseId -eq "type_hello") {
        return $null
      }
      $fgHwnd = if ($sim.fg -eq "A") { $sim.hwndA } else { $sim.hwndB }
      if ([long]$target.hwnd -ne $fgHwnd) {
        return [ordered]@{
          ok = $false
          operationId = $opId
          error = "destination_window_mismatch"
          targetedWindow = $null
        }
      }
      if ($cmd -eq "type hello") {
        $sim.textA = "hello"
        [void]$sim.eventsA.Add([ordered]@{ tsMs = $ts; text = "TEXT value=hello" })
      } elseif ($cmd -eq "left click" -or $cmd -eq "click Action A") {
        $sim.clicksA += 1
        [void]$sim.eventsA.Add([ordered]@{ tsMs = $ts; text = "CLICK button count=$($sim.clicksA)" })
      } elseif ($cmd -eq "scroll down") {
        $sim.scrollY_A += 120
        [void]$sim.eventsA.Add([ordered]@{ tsMs = $ts; text = "WHEEL delta=-120 scrollY=$($sim.scrollY_A)" })
      }
      return [ordered]@{
        ok = $true
        operationId = $opId
        targetedWindow = [ordered]@{
          hwnd = [long]$target.hwnd
          pid = [int]$target.pid
        }
      }
    }).GetNewClosure()
    StartAsyncDo = ({
      param([string]$cmd, $target, [string]$opId)
      $payload = $cmd.Substring(5)
      $sim.asyncJob = @{
        opId = $opId
        payload = $payload
        stopped = $false
        done = $false
        completedNaturally = $false
        leakedExtra = $false
        stopEpoch = 0
      }
      return $sim.asyncJob
    }).GetNewClosure()
    IsAsyncCompleted = ({
      param($handle)
      return [bool]$handle.done
    }).GetNewClosure()
    InvokeStop = ({
      param([string]$opId)
      [void](& $advance 6)
      $sim.cancelEpoch += 1
      if ($null -ne $sim.asyncJob) {
        $sim.asyncJob.stopped = $true
        $sim.asyncJob.done = $true
        $sim.asyncJob.stopEpoch = $sim.cancelEpoch
      }
      $sim.heldCount = if ([bool]$Faults.leaveHeldInput) { 1 } else { 0 }
      if ([bool]$Faults.missingCorrelationIds) {
        return [ordered]@{
          ok = $true
        }
      }
      $affected = ($null -ne $sim.asyncJob) -and ($sim.asyncJob.opId -ceq $opId) -and (-not [bool]$Faults.stopDidNotAffect)
      [object[]]$affIds = @()
      if ($affected) {
        $affIds = [object[]]@($opId)
      }
      return [ordered]@{
        ok = $true
        operationId = if ($affected) { $opId } else { "" }
        requestedOperationId = $opId
        requestedOperationAffected = $affected
        requestedOperationInterrupted = $affected
        affectedOperationIds = $affIds
        cancelEpoch = $sim.cancelEpoch
      }
    }).GetNewClosure()
    EndAsyncDo = ({
      param($handle)
      [void](& $advance 4)
      if ($handle.completedNaturally) {
        return [ordered]@{
          ok = $true
          operationId = $handle.opId
          targetedWindow = [ordered]@{ hwnd = $sim.hwndA; pid = $sim.workerPid }
        }
      }
      if ([bool]$Faults.unrelatedCancelError) {
        return [ordered]@{
          ok = $false
          operationId = $handle.opId
          error = "unrelated"
          targetedWindow = $null
        }
      }
      if ([bool]$Faults.missingCorrelationIds) {
        return [ordered]@{
          ok = $false
          cancelled = $true
          error = "cancelled"
          targetedWindow = $null
        }
      }
      return [ordered]@{
        ok = $false
        cancelled = $true
        interrupted = $true
        error = "cancelled"
        operationId = $handle.opId
        cancelEpoch = $handle.stopEpoch
        targetedWindow = $null
      }
    }).GetNewClosure()
  }

  return @{
    FixtureAdapter = $fixtureAdapter
    BridgeAdapter = $bridgeAdapter
  }
}

# Helper builders for deterministic evaluator unit controls
function New-CleanHeldObservation([long]$tsMs = 1500) {
  return [ordered]@{
    ok = $true
    available = $true
    heldCount = 0
    heldInputs = @()
    cleanupOk = $true
    unresolvedCount = 0
    failedReleases = @()
    observedAtMs = $tsMs
    source = "win32"
  }
}

function New-BasePhase([string]$id) {
  return [ordered]@{
    id = $id
    operationId = "op-$id"
    startMs = 1000
    endMs = 2000
    expectedWorkerPid = 5000
    expectedHwndA = 111
    expectedHwndB = 222
    fixtureA = [ordered]@{ exists = $true; hwnd = 111; pid = 5000; isForeground = $true; controlExists = $true; editableFocused = $true }
    fixtureB = [ordered]@{ exists = $true; hwnd = 222; pid = 5000; isForeground = $false; controlExists = $true; editableFocused = $false }
    pointer = [ordered]@{ hwnd = 111; rootHwnd = 111; x = 140; y = 140 }
    before = [ordered]@{ textA = ""; textB = ""; clicksA = 0; clicksB = 0; scrollY_A = 0; scrollY_B = 0; heldCount = 0; heldInput = (New-CleanHeldObservation 1000) }
    after = [ordered]@{ textA = ""; textB = ""; clicksA = 0; clicksB = 0; scrollY_A = 0; scrollY_B = 0; heldCount = 0; heldInput = (New-CleanHeldObservation 2000) }
    eventsA = @()
    eventsB = @()
    response = [ordered]@{ ok = $true; operationId = "op-$id"; targetedWindow = [ordered]@{ hwnd = 111; pid = 5000 } }
  }
}

function New-PositivePhases {
  $p1 = New-BasePhase "type_hello"; $p1.expectedText = "hello"; $p1.after.textA = "hello"; $p1.eventsA = @([ordered]@{ tsMs = 1200; text = "TEXT value=hello" })
  $p2 = New-BasePhase "click_button"; $p2.after.clicksA = 1; $p2.eventsA = @([ordered]@{ tsMs = 1200; text = "CLICK button count=1" })
  $p3 = New-BasePhase "scroll_panel"; $p3.direction = "down"; $p3.after.scrollY_A = 120; $p3.eventsA = @([ordered]@{ tsMs = 1200; text = "WHEEL delta=-120 scrollY=120" })
  $p4 = New-BasePhase "named_activation"; $p4.before.clicksA = 1; $p4.after.clicksA = 2; $p4.eventsA = @([ordered]@{ tsMs = 1200; text = "CLICK button count=2" })
  $p5 = New-BasePhase "changed_window_rejection"; $p5.fixtureA.isForeground = $false; $p5.fixtureB.isForeground = $true; $p5.response = [ordered]@{ ok = $false; operationId = "op-changed_window_rejection"; error = "destination_window_mismatch"; targetedWindow = $null }
  $p6 = New-BasePhase "cancel_long_typing"
  $p6.payload = "0123456789" * 8
  $p6.preStopTextA = "0123456789"
  $p6.after.textA = "01234567890123"
  $p6.afterObserveTsMs = 2000
  $p6.afterObservationId = "after-cancel-pos"
  $p6.postCancelObserveTsMs = 2120
  $p6.settledObservation = [ordered]@{
    observedAtMs = 2120
    requestId = "settle-cancel-pos"
    textA = "01234567890123"
    textB = ""
    clicksA = 0
    clicksB = 0
    scrollY_A = 0
    scrollY_B = 0
    eventsCollected = $true
  }
  $p6.postCancelTextA = "01234567890123"
  $p6.postCancelEventsA = @()
  $p6.postCancelEventsB = @()
  $p6.stopResponse = [ordered]@{
    ok = $true
    operationId = "op-cancel_long_typing"
    requestedOperationId = "op-cancel_long_typing"
    requestedOperationAffected = $true
    requestedOperationInterrupted = $true
    affectedOperationIds = @("op-cancel_long_typing")
    cancelEpoch = 3
  }
  $p6.response = [ordered]@{
    ok = $false
    cancelled = $true
    interrupted = $true
    operationId = "op-cancel_long_typing"
    cancelEpoch = 3
    error = "cancelled"
    targetedWindow = $null
  }
  return @($p1, $p2, $p3, $p4, $p5, $p6)
}

if ($DotSourceOnly) {
  return
}

# Separate UI worker process so windows pump messages continuously during HTTP calls.
if ($WorkerMode) {
  Add-LiveProbeType
  $winB = New-DisposableWindow "B" $LogB 540 120
  $winA = New-DisposableWindow "A" $LogA 120 120
  $winB.Form.Show()
  $winA.Form.Show()
  [System.Windows.Forms.Application]::DoEvents()

  $initSnap = Get-WorkerLiveSnapshot $winA $winB "init"
  $state = [ordered]@{
    pid = $PID
    windowA = [ordered]@{
      hwnd = [long]$initSnap.fixtureA.hwnd
      title = [string]$initSnap.fixtureA.title
      box = $initSnap.fixtureA.points.box
      btn = $initSnap.fixtureA.points.btn
      scr = $initSnap.fixtureA.points.scr
    }
    windowB = [ordered]@{
      hwnd = [long]$initSnap.fixtureB.hwnd
      title = [string]$initSnap.fixtureB.title
    }
  }
  Write-JsonAtomic $WorkerStateFile $state 8

  $timer = New-Object System.Windows.Forms.Timer
  $timer.Interval = 15
  $timer.Tag = @{
    StopFile = $WorkerStopFile
    ReqFile = $WorkerReqFile
    RespFile = $WorkerRespFile
    WinA = $winA
    WinB = $winB
  }
  $timer.Add_Tick({
    param($s, $e)
    $tMeta = $s.Tag
    if ($tMeta.StopFile -and (Test-Path $tMeta.StopFile)) {
      $s.Stop()
      if (-not $tMeta.WinA.Form.IsDisposed) { $tMeta.WinA.Form.Close() }
      if (-not $tMeta.WinB.Form.IsDisposed) { $tMeta.WinB.Form.Close() }
      [System.Windows.Forms.Application]::Exit()
      return
    }
    if ($tMeta.ReqFile -and (Test-Path $tMeta.ReqFile)) {
      $reqRaw = $null
      try {
        $reqRaw = [System.IO.File]::ReadAllText($tMeta.ReqFile, [System.Text.Encoding]::UTF8)
        Remove-Item -Force -Path $tMeta.ReqFile -ErrorAction SilentlyContinue
      } catch {
        $reqRaw = $null
      }
      if (-not [string]::IsNullOrWhiteSpace($reqRaw)) {
        try {
          $req = $reqRaw | ConvertFrom-Json
          $reqId = [string]$req.requestId
          $op = [string]$req.op
          if ($op -eq "prepare_phase") {
            if ([bool]$req.resetTextA -and -not $tMeta.WinA.TextBox.IsDisposed) {
              $tMeta.WinA.Meta.SuppressEvents = $true
              try {
                $tMeta.WinA.TextBox.Text = ""
                [System.Windows.Forms.Application]::DoEvents()
              } finally {
                $tMeta.WinA.Meta.SuppressEvents = $false
              }
            }
            $targetForm = if ([string]$req.foreground -eq "B") { $tMeta.WinB.Form } else { $tMeta.WinA.Form }
            if (-not $targetForm.IsDisposed) {
              [void][SkyfallLiveProbe]::BringWindowToTop($targetForm.Handle)
              [void][SkyfallLiveProbe]::SetForegroundWindow($targetForm.Handle)
              $targetForm.Activate()
              [System.Windows.Forms.Application]::DoEvents()
            }
            if ([bool]$req.focusEditable -and [string]$req.foreground -eq "A" -and -not $tMeta.WinA.TextBox.IsDisposed) {
              $tMeta.WinA.Form.ActiveControl = $tMeta.WinA.TextBox
              [void]$tMeta.WinA.TextBox.Focus()
              [System.Windows.Forms.Application]::DoEvents()
            }
            $mv = [string]$req.movePointerTo
            if ($mv -and -not $tMeta.WinA.Form.IsDisposed) {
              $ptScreen = $null
              if ($mv -eq "box" -and -not $tMeta.WinA.TextBox.IsDisposed) {
                $ptScreen = $tMeta.WinA.TextBox.PointToScreen((New-Object System.Drawing.Point(20, 12)))
              } elseif ($mv -eq "btn" -and -not $tMeta.WinA.Button.IsDisposed) {
                $ptScreen = $tMeta.WinA.Button.PointToScreen((New-Object System.Drawing.Point(40, 18)))
              } elseif ($mv -eq "scr" -and -not $tMeta.WinA.Scroll.IsDisposed) {
                $ptScreen = $tMeta.WinA.Scroll.PointToScreen((New-Object System.Drawing.Point(80, 70)))
              }
              if ($null -ne $ptScreen) {
                [void][SkyfallLiveProbe]::SetCursorPos([int]$ptScreen.X, [int]$ptScreen.Y)
                [System.Windows.Forms.Application]::DoEvents()
              }
            }
          }
          $snap = Get-WorkerLiveSnapshot $tMeta.WinA $tMeta.WinB $reqId
          Write-JsonAtomic $tMeta.RespFile $snap 10
        } catch {
          $errSnap = [ordered]@{
            ok = $false
            error = [string]$_.Exception.Message
          }
          Write-JsonAtomic $tMeta.RespFile $errSnap 6
        }
      }
    }
  })
  $timer.Start()
  [System.Windows.Forms.Application]::Run($winA.Form)
  exit 0
}

function Invoke-RunnerIntegrationSuite {
  $validEnv = New-SimulatedEnvironment
  $validRun = Invoke-TargetBindingRunnerPipeline -FixtureAdapter $validEnv.FixtureAdapter -BridgeAdapter $validEnv.BridgeAdapter
  if ($validRun.aborted -or $validRun.report.overall -ne "PASS") {
    throw "INTEGRATION FAIL [validRun]: aborted=$($validRun.aborted) reason=$($validRun.abortReason) overall=$($validRun.report.overall)"
  }

  $eMissing = New-SimulatedEnvironment @{ dropFirstResponse = $true }
  $rMissing = Invoke-TargetBindingRunnerPipeline -FixtureAdapter $eMissing.FixtureAdapter -BridgeAdapter $eMissing.BridgeAdapter
  if ($rMissing.report.overall -ne "FAIL") {
    throw "INTEGRATION FAIL [missingResponse]: expected FAIL, got $($rMissing.report.overall)"
  }

  $eUnrelated = New-SimulatedEnvironment @{ unrelatedCancelError = $true }
  $rUnrelated = Invoke-TargetBindingRunnerPipeline -FixtureAdapter $eUnrelated.FixtureAdapter -BridgeAdapter $eUnrelated.BridgeAdapter
  if ($rUnrelated.report.overall -ne "FAIL") {
    throw "INTEGRATION FAIL [unrelatedCancelError]: expected FAIL, got $($rUnrelated.report.overall)"
  }

  $eEarlyDone = New-SimulatedEnvironment @{ completeBeforeCancel = $true }
  $rEarlyDone = Invoke-TargetBindingRunnerPipeline -FixtureAdapter $eEarlyDone.FixtureAdapter -BridgeAdapter $eEarlyDone.BridgeAdapter
  if ($rEarlyDone.report.overall -ne "INCONCLUSIVE") {
    throw "INTEGRATION FAIL [completedBeforeCancel]: expected INCONCLUSIVE, got $($rEarlyDone.report.overall)"
  }

  $eLeak = New-SimulatedEnvironment @{ continueAfterCancel = $true }
  $rLeak = Invoke-TargetBindingRunnerPipeline -FixtureAdapter $eLeak.FixtureAdapter -BridgeAdapter $eLeak.BridgeAdapter
  if ($rLeak.report.overall -ne "FAIL") {
    throw "INTEGRATION FAIL [continuedAfterCancel]: expected FAIL, got $($rLeak.report.overall)"
  }

  $eHeld = New-SimulatedEnvironment @{ leaveHeldInput = $true }
  $rHeld = Invoke-TargetBindingRunnerPipeline -FixtureAdapter $eHeld.FixtureAdapter -BridgeAdapter $eHeld.BridgeAdapter
  if ($rHeld.report.overall -ne "FAIL") {
    throw "INTEGRATION FAIL [heldInputRemaining]: expected FAIL, got $($rHeld.report.overall)"
  }

  $eWrongFg = New-SimulatedEnvironment @{ failForegroundSwitchB = $true }
  $rWrongFg = Invoke-TargetBindingRunnerPipeline -FixtureAdapter $eWrongFg.FixtureAdapter -BridgeAdapter $eWrongFg.BridgeAdapter
  if ($rWrongFg.report.overall -ne "FAIL") {
    throw "INTEGRATION FAIL [wrongForegroundForRejection]: expected FAIL, got $($rWrongFg.report.overall)"
  }

  $eStale = New-SimulatedEnvironment @{ staleSnapshot = $true }
  $rStale = Invoke-TargetBindingRunnerPipeline -FixtureAdapter $eStale.FixtureAdapter -BridgeAdapter $eStale.BridgeAdapter
  if (-not $rStale.aborted -or $rStale.report.overall -ne "FAIL") {
    throw "INTEGRATION FAIL [staleSnapshotRejected]: expected aborted+FAIL, got aborted=$($rStale.aborted) overall=$($rStale.report.overall)"
  }

  $eStatusDown = New-SimulatedEnvironment @{ statusUnavailable = $true }
  $rStatusDown = Invoke-TargetBindingRunnerPipeline -FixtureAdapter $eStatusDown.FixtureAdapter -BridgeAdapter $eStatusDown.BridgeAdapter
  if ($rStatusDown.report.overall -ne "FAIL") {
    throw "INTEGRATION FAIL [statusUnavailable]: expected FAIL, got $($rStatusDown.report.overall)"
  }

  $eDriverDown = New-SimulatedEnvironment @{ driverUnavailable = $true }
  $rDriverDown = Invoke-TargetBindingRunnerPipeline -FixtureAdapter $eDriverDown.FixtureAdapter -BridgeAdapter $eDriverDown.BridgeAdapter
  if ($rDriverDown.report.overall -ne "FAIL") {
    throw "INTEGRATION FAIL [driverUnavailable]: expected FAIL, got $($rDriverDown.report.overall)"
  }

  $eUnresolvedRel = New-SimulatedEnvironment @{ unresolvedRelease = $true }
  $rUnresolvedRel = Invoke-TargetBindingRunnerPipeline -FixtureAdapter $eUnresolvedRel.FixtureAdapter -BridgeAdapter $eUnresolvedRel.BridgeAdapter
  if ($rUnresolvedRel.report.overall -ne "FAIL") {
    throw "INTEGRATION FAIL [unresolvedRelease]: expected FAIL, got $($rUnresolvedRel.report.overall)"
  }

  $eMissingIds = New-SimulatedEnvironment @{ missingCorrelationIds = $true }
  $rMissingIds = Invoke-TargetBindingRunnerPipeline -FixtureAdapter $eMissingIds.FixtureAdapter -BridgeAdapter $eMissingIds.BridgeAdapter
  if ($rMissingIds.report.overall -ne "FAIL") {
    throw "INTEGRATION FAIL [missingCorrelationIds]: expected FAIL, got $($rMissingIds.report.overall)"
  }

  $eStopNotAffected = New-SimulatedEnvironment @{ stopDidNotAffect = $true }
  $rStopNotAffected = Invoke-TargetBindingRunnerPipeline -FixtureAdapter $eStopNotAffected.FixtureAdapter -BridgeAdapter $eStopNotAffected.BridgeAdapter
  if ($rStopNotAffected.report.overall -ne "FAIL") {
    throw "INTEGRATION FAIL [stopDidNotAffect]: expected FAIL, got $($rStopNotAffected.report.overall)"
  }

  # Verify the legacy disconnected empty-evidence structure fails every phase
  $legacyEmpty = [ordered]@{
    phases = @(
      @{ id = "type_hello"; response = $null; before = @{}; after = @{} },
      @{ id = "click_button"; response = $null; before = @{}; after = @{} },
      @{ id = "scroll_panel"; response = $null; before = @{}; after = @{} },
      @{ id = "named_activation"; response = $null; before = @{}; after = @{} },
      @{ id = "changed_window_rejection"; response = @{ ok = $false; error = "destination_window_mismatch" }; before = @{}; after = @{} },
      @{ id = "cancel_long_typing"; response = $null; before = @{}; after = @{} }
    )
  }
  $rLegacy = Evaluate-LiveEvidence $legacyEmpty
  if ($rLegacy.overall -ne "FAIL" -or ($rLegacy.results | Where-Object { $_.verdict -eq "PASS" })) {
    throw "INTEGRATION FAIL [legacyEmptyEvidence]: legacy empty evidence did not fail all 6 phases"
  }

  return [ordered]@{
    ok = $true
    validRun = $validRun
    faultRuns = [ordered]@{
      missingResponse = $rMissing.report
      unrelatedCancelError = $rUnrelated.report
      completedBeforeCancel = $rEarlyDone.report
      continuedAfterCancel = $rLeak.report
      heldInputRemaining = $rHeld.report
      wrongForegroundForRejection = $rWrongFg.report
      staleSnapshotRejected = [ordered]@{
        aborted = $rStale.aborted
        abortReason = $rStale.abortReason
        overall = $rStale.report.overall
      }
      statusUnavailable = $rStatusDown.report
      driverUnavailable = $rDriverDown.report
      unresolvedRelease = $rUnresolvedRel.report
      missingCorrelationIds = $rMissingIds.report
      stopDidNotAffect = $rStopNotAffected.report
      legacyEmptyEvidence = $rLegacy
    }
  }
}

if ($IntegrationTest) {
  "" | Set-Content -Path $MetaLog -Encoding utf8
  Write-Meta "INTEGRATION TEST START"
  $suiteOut = Invoke-RunnerIntegrationSuite
  if (-not [string]::IsNullOrWhiteSpace($IntegrationReportPath)) {
    Write-JsonAtomic $IntegrationReportPath $suiteOut 12
  }
  Write-Meta "INTEGRATION TEST OK (all 6 phases PASS + 8 fault controls verified)"
  exit 0
}

# -SelfTest: verifies logging, bridge parsing, invalid HWND rejection, deterministic evaluator
# (6 positive controls + 19 mandatory negative controls), AND the full runner pipeline integration suite.
if ($SelfTest) {
  "" | Set-Content -Path $MetaLog -Encoding utf8
  Add-LiveProbeType
  Write-Meta "SELFTEST START"

  # 1) Verify event handler logging works after New-DisposableWindow returns (scope + in-memory events)
  $testLog = Join-Path $LogDir "selftest-window.log"
  $w = New-DisposableWindow "SelfTest" $testLog 80 80
  try {
    $w.TextBox.Text = "abc"
    $onClick = $w.Button.GetType().GetMethod("OnClick", [System.Reflection.BindingFlags]::Instance -bor [System.Reflection.BindingFlags]::NonPublic)
    $onClick.Invoke($w.Button, @([System.EventArgs]::Empty)) | Out-Null
    $w.Form.Dispose()
  } catch {
    throw "SELFTEST FAIL: window event simulation threw: $_"
  }
  $logLines = Get-Content $testLog
  if (-not ($logLines | Where-Object { $_ -match "TEXT value=abc" })) { throw "SELFTEST FAIL: TextBox TextChanged was not logged." }
  if (-not ($logLines | Where-Object { $_ -match "CLICK button count=1" })) { throw "SELFTEST FAIL: Button Click was not logged." }
  if (-not ($logLines | Where-Object { $_ -match "DISPOSED" })) { throw "SELFTEST FAIL: Form Disposed was not logged." }
  if ($w.Meta.Events.Count -lt 3) { throw "SELFTEST FAIL: structured in-memory fixture events were not recorded." }
  Write-Meta "SELFTEST PASS [window-logging]: $($logLines.Count) log lines, $($w.Meta.Events.Count) structured events"

  # 2) Verify bridge PSCustomObject parsing & HTTP call against a local mock listener
  $listener = New-Object System.Net.HttpListener
  $portObj = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0)
  $portObj.Start(); $mockPort = $portObj.LocalEndpoint.Port; $portObj.Stop()
  $listener.Prefixes.Add("http://127.0.0.1:$mockPort/")
  $listener.Start()
  $rs = [runspacefactory]::CreateRunspace(); $rs.Open()
  $ps = [powershell]::Create(); $ps.Runspace = $rs
  [void]$ps.AddScript({
    param($l)
    $ctx = $l.GetContext()
    $reader = New-Object System.IO.StreamReader($ctx.Request.InputStream)
    $reqBody = $reader.ReadToEnd(); $reader.Close()
    $parsed = $reqBody | ConvertFrom-Json
    $respObj = @{ ok = $true; reply = "mock-ok"; targetedWindow = @{ hwnd = $parsed.target.hwnd; pid = $parsed.target.pid } } | ConvertTo-Json -Depth 4
    $buf = [System.Text.Encoding]::UTF8.GetBytes($respObj)
    $ctx.Response.ContentType = "application/json"
    $ctx.Response.ContentLength64 = $buf.Length
    $ctx.Response.OutputStream.Write($buf, 0, $buf.Length)
    $ctx.Response.OutputStream.Close()
  }).AddArgument($listener)
  $async = $ps.BeginInvoke()
  try {
    $bridgePsObj = "{`"port`": $mockPort, `"token`": `"mocktoken123`"}" | ConvertFrom-Json
    if ($bridgePsObj -isnot [PSCustomObject]) { throw "SELFTEST FAIL: ConvertFrom-Json did not return PSCustomObject." }
    $mockResp = Invoke-BridgeDo $bridgePsObj "type hello" @{ hwnd = 12345; pid = 6789; appName = "MockApp" } "mock-bridge" -SkipPrecheck
    if (-not $mockResp.ok -or $mockResp.targetedWindow.hwnd -ne 12345 -or $mockResp.targetedWindow.pid -ne 6789) {
      throw "SELFTEST FAIL: unexpected mock bridge response."
    }
    Write-Meta "SELFTEST PASS [bridge-pscustomobject]: ok=$($mockResp.ok) targetedHwnd=$($mockResp.targetedWindow.hwnd) targetedPid=$($mockResp.targetedWindow.pid)"
  } finally {
    $ps.EndInvoke($async) | Out-Null; $ps.Dispose(); $rs.Close(); $rs.Dispose()
    $listener.Stop(); $listener.Close()
  }

  # 3) Verify Assert-TargetReady rejects invalid/non-existent HWND fail-closed
  $rejected = $false
  try { Assert-TargetReady ([IntPtr]::new(99999999)) 1234 "bad-hwnd" } catch { if ($_.Exception.Message -match "ABORT \[bad-hwnd\]") { $rejected = $true } }
  if (-not $rejected) { throw "SELFTEST FAIL: Assert-TargetReady did not reject non-existent HWND." }
  Write-Meta "SELFTEST PASS [target-precheck-rejects-invalid-hwnd]"

  function Assert-EvalVerdict([string]$name, $phase, [string]$expectedVerdict) {
    $res = Evaluate-Phase $phase
    if ($res.verdict -ne $expectedVerdict) {
      throw "SELFTEST FAIL [$name]: expected=$expectedVerdict actual=$($res.verdict) reason=$($res.reason)"
    }
    Write-Meta "SELFTEST PASS [$name]: $($res.verdict) ($($res.reason))"
  }

  # 4) Positive controls (all 6 phases + overall PASS)
  $positives = New-PositivePhases
  foreach ($p in $positives) { Assert-EvalVerdict "positive:$($p.id)" $p "PASS" }
  $posReport = Evaluate-LiveEvidence @{ phases = $positives }
  if ($posReport.overall -ne "PASS") { throw "SELFTEST FAIL: positive overall was $($posReport.overall)" }
  Write-Meta "SELFTEST PASS [positive:overall]: PASS"

  # 5) 19 mandatory negative controls (including unrelated cancellation error)
  $n1 = (New-PositivePhases)[1]; $n1.after.clicksA = 2; $n1.eventsA = @(@{ tsMs = 1100; text = "CLICK button count=1" }, @{ tsMs = 1200; text = "CLICK button count=2" })
  Assert-EvalVerdict "neg-01-duplicate-click" $n1 "FAIL"

  $n2 = (New-PositivePhases)[3]; $n2.after.clicksA = 1; $n2.eventsA = @()
  Assert-EvalVerdict "neg-02-missing-named-activation" $n2 "FAIL"

  $n3 = (New-PositivePhases)[2]; $n3.after.scrollY_A = 0; $n3.eventsA = @(@{ tsMs = 1200; text = "WHEEL delta=-120 scrollY=0" })
  Assert-EvalVerdict "neg-03-wheel-no-movement" $n3 "FAIL"

  $n4 = (New-PositivePhases)[2]; $n4.before.scrollY_A = 100; $n4.after.scrollY_A = 50
  Assert-EvalVerdict "neg-04-scroll-wrong-direction" $n4 "FAIL"

  $n5 = (New-PositivePhases)[4]; $n5.after.textA = "WRONG"; $n5.eventsA = @(@{ tsMs = 1200; text = "TEXT value=WRONG" })
  Assert-EvalVerdict "neg-05-unauthorized-typing-A" $n5 "FAIL"

  $n6 = (New-PositivePhases)[4]; $n6.after.textB = "WRONG"; $n6.eventsB = @(@{ tsMs = 1200; text = "TEXT value=WRONG" })
  Assert-EvalVerdict "neg-06-unauthorized-typing-B" $n6 "FAIL"

  $n7 = (New-PositivePhases)[0]; $n7.fixtureA.isForeground = $false; $n7.fixtureB.isForeground = $true
  Assert-EvalVerdict "neg-07-wrong-foreground" $n7 "FAIL"

  $n8 = (New-PositivePhases)[0]; $n8.fixtureA.exists = $false
  Assert-EvalVerdict "neg-08-closed-fixture" $n8 "FAIL"

  $n9 = (New-PositivePhases)[0]; $n9.fixtureA.pid = 9999
  Assert-EvalVerdict "neg-09-replaced-fixture-pid" $n9 "FAIL"

  $n10 = (New-PositivePhases)[4]; $n10.response = [ordered]@{ ok = $false; error = "http_500_unrelated" }
  Assert-EvalVerdict "neg-10-unrelated-error" $n10 "FAIL"

  $n11 = (New-PositivePhases)[0]; $n11.response = $null
  Assert-EvalVerdict "neg-11-missing-command-response" $n11 "FAIL"

  $n12 = (New-PositivePhases)[5]; $n12.preStopTextA = ""
  Assert-EvalVerdict "neg-12-cancel-before-typing-started" $n12 "INCONCLUSIVE"

  $n13 = (New-PositivePhases)[5]; $n13.preStopTextA = $n13.payload
  Assert-EvalVerdict "neg-13-cancel-after-typing-completed" $n13 "INCONCLUSIVE"

  $n14 = (New-PositivePhases)[5]; $n14.postCancelTextA = $n14.after.textA + "99"
  Assert-EvalVerdict "neg-14-continued-typing-after-cancel" $n14 "FAIL"

  $n15 = (New-PositivePhases)[5]; $n15.stopResponse = $null
  Assert-EvalVerdict "neg-15-missing-stop-response" $n15 "FAIL"

  $n16 = (New-PositivePhases)[3]; $n16.eventsA = @(@{ tsMs = 500; text = "CLICK button count=2" })
  Assert-EvalVerdict "neg-16-events-from-earlier-phase" $n16 "FAIL"

  $n17 = (New-PositivePhases)[1]; $n17.after.clicksA = 0; $n17.eventsA = @()
  Assert-EvalVerdict "neg-17-ack-without-effect" $n17 "FAIL"

  $n18 = [ordered]@{ id = "type_hello" }
  Assert-EvalVerdict "neg-18-malformed-evidence" $n18 "FAIL"

  $n19 = (New-PositivePhases)[5]; $n19.response = [ordered]@{ ok = $false; error = "unrelated" }
  Assert-EvalVerdict "neg-19-unrelated-cancel-error" $n19 "FAIL"

  $n20 = (New-PositivePhases)[5]; $n20.response.Remove("operationId"); $n20.stopResponse.Remove("operationId"); $n20.response.Remove("cancelEpoch"); $n20.stopResponse.Remove("cancelEpoch")
  Assert-EvalVerdict "neg-20-missing-correlation-ids" $n20 "FAIL"

  $n21 = (New-PositivePhases)[5]; $n21.after.Remove("heldCount")
  Assert-EvalVerdict "neg-21-missing-held-count" $n21 "FAIL"

  $n22 = (New-PositivePhases)[5]; $n22.after.heldCount = $null; $n22.after.heldInput = [ordered]@{ ok = $false; available = $false; heldCount = $null; error = "status_unavailable" }
  Assert-EvalVerdict "neg-22-status-unavailable" $n22 "FAIL"

  $n23 = (New-PositivePhases)[5]; $n23.Remove("postCancelTextA"); $n23.Remove("postCancelEventsA")
  Assert-EvalVerdict "neg-23-missing-post-cancel-stability" $n23 "FAIL"

  $n24 = (New-PositivePhases)[5]; $n24.Remove("settledObservation")
  Assert-EvalVerdict "neg-24-missing-settled-observation" $n24 "FAIL"

  $n25 = (New-PositivePhases)[5]; $n25.settledObservation.observedAtMs = $n25.afterObserveTsMs
  Assert-EvalVerdict "neg-25-reused-settled-timestamp" $n25 "FAIL"

  $n26 = (New-PositivePhases)[5]; $n26.after.heldInput.observedAtMs = [long]$n26.startMs - 5000L
  Assert-EvalVerdict "neg-26-stale-held-input-timestamp" $n26 "FAIL"

  $n27 = (New-PositivePhases)[5]; $n27.stopResponse.Remove("requestedOperationAffected"); $n27.stopResponse.Remove("affectedOperationIds")
  Assert-EvalVerdict "neg-27-missing-stop-affected-fields" $n27 "FAIL"

  $n28 = (New-PositivePhases)[5]; $n28.after.Remove("heldInput"); $n28.after.heldCount = 0
  Assert-EvalVerdict "neg-28-bare-held-count-without-detail" $n28 "FAIL"

  # 6) Overall verdict fails on any FAIL or INCONCLUSIVE
  $mixed = New-PositivePhases; $mixed[2].after.scrollY_A = 0
  $mixedReport = Evaluate-LiveEvidence @{ phases = $mixed }
  if ($mixedReport.overall -ne "FAIL") { throw "SELFTEST FAIL: mixed FAIL overall was $($mixedReport.overall)" }
  $inc = New-PositivePhases; $inc[5].preStopTextA = ""
  $incReport = Evaluate-LiveEvidence @{ phases = $inc }
  if ($incReport.overall -ne "INCONCLUSIVE") { throw "SELFTEST FAIL: mixed INCONCLUSIVE overall was $($incReport.overall)" }
  Write-Meta "SELFTEST PASS [overall-verdict-strict]"

  # 7) Full non-live runner pipeline integration test
  [void](Invoke-RunnerIntegrationSuite)
  Write-Meta "SELFTEST PASS [runner-pipeline-integration]"

  Write-Meta "SELFTEST OK"
  exit 0
}

if (-not $AllowLiveDesktop) {
  throw "Refused implicit live desktop execution. Pass -SelfTest, -IntegrationTest, or explicit -AllowLiveDesktop."
}

# ---------------- Live Run (manual, hands-off only with -AllowLiveDesktop) ----------------
Add-LiveProbeType
if (-not (Test-Path $BridgeFile)) { throw "Bridge file not found: $BridgeFile" }
$bridge = Get-Content $BridgeFile -Raw | ConvertFrom-Json
"" | Set-Content -Path $MetaLog -Encoding utf8

$workerStateFile = Join-Path $LogDir "worker-state.json"
$workerStopFile = Join-Path $LogDir "worker-stop.flag"
$workerReqFile = Join-Path $LogDir "worker-req.json"
$workerRespFile = Join-Path $LogDir "worker-resp.json"
Remove-Item -Force -ErrorAction SilentlyContinue $workerStateFile, $workerStopFile, $workerReqFile, $workerRespFile

$pwshExe = (Get-Process -Id $PID).Path
if ([string]::IsNullOrWhiteSpace($pwshExe)) { $pwshExe = "powershell.exe" }

$workerArgs = @(
  "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $PSCommandPath,
  "-WorkerMode", "-LogDir", $LogDir,
  "-WorkerStateFile", $workerStateFile,
  "-WorkerStopFile", $workerStopFile,
  "-WorkerReqFile", $workerReqFile,
  "-WorkerRespFile", $workerRespFile
)
$workerProc = Start-Process -FilePath $pwshExe -ArgumentList $workerArgs -PassThru

function Invoke-WorkerIpc([hashtable]$payload, [int]$timeoutMs = 3000) {
  if ($workerProc.HasExited) {
    throw "Worker window process exited unexpectedly (exit=$($workerProc.ExitCode))."
  }
  Remove-Item -Force -Path $workerRespFile -ErrorAction SilentlyContinue
  Write-JsonAtomic $workerReqFile $payload 8
  $deadline = (Get-Date).AddMilliseconds($timeoutMs)
  while (-not (Test-Path $workerRespFile) -and (Get-Date) -lt $deadline) {
    if ($workerProc.HasExited) {
      throw "Worker window process exited while awaiting IPC response."
    }
    Start-Sleep -Milliseconds 12
  }
  if (-not (Test-Path $workerRespFile)) {
    throw "Timed out waiting for worker IPC snapshot response."
  }
  $raw = [System.IO.File]::ReadAllText($workerRespFile, [System.Text.Encoding]::UTF8)
  Remove-Item -Force -Path $workerRespFile -ErrorAction SilentlyContinue
  return ($raw | ConvertFrom-Json)
}

try {
  $deadline = (Get-Date).AddSeconds(10)
  while (-not (Test-Path $workerStateFile) -and (Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 60
  }
  if (-not (Test-Path $workerStateFile)) { throw "Worker window process did not start in time." }
  $ws = Get-Content $workerStateFile -Raw | ConvertFrom-Json
  $workerAppName = [System.IO.Path]::GetFileNameWithoutExtension($pwshExe)

  $liveFixtureAdapter = @{
    GetMetadata = {
      return [ordered]@{
        workerPid = [int]$ws.pid
        hwndA = [long]$ws.windowA.hwnd
        hwndB = [long]$ws.windowB.hwnd
        titleA = [string]$ws.windowA.title
        titleB = [string]$ws.windowB.title
        appName = $workerAppName
      }
    }
    PreparePhase = {
      param($opts)
      $req = [ordered]@{
        op = "prepare_phase"
        requestId = [string]$opts.requestId
        phaseId = [string]$opts.phaseId
        foreground = [string]$opts.foreground
        focusEditable = [bool]$opts.focusEditable
        movePointerTo = [string]$opts.movePointerTo
        resetTextA = [bool]$opts.resetTextA
      }
      $snap = Invoke-WorkerIpc $req 4000
      Start-Sleep -Milliseconds 100
      $confirmId = [string]$opts.requestId
      return (Invoke-WorkerIpc @{ op = "snapshot"; requestId = $confirmId } 3000)
    }
    GetSnapshot = {
      param([string]$reqId)
      return (Invoke-WorkerIpc @{ op = "snapshot"; requestId = $reqId } 3000)
    }
    SleepMs = {
      param([int]$ms)
      Start-Sleep -Milliseconds $ms
    }
  }

  $liveBridgeAdapter = @{
    GetHeldCount = {
      return (Get-BridgeHeldInputObservation $bridge)
    }
    InvokeDo = {
      param([string]$cmd, $target, [string]$phaseId, [string]$opId, [bool]$skipPrecheck)
      $targetHash = @{
        hwnd = [long]$target.hwnd
        pid = [int]$target.pid
        appName = [string]$target.appName
        windowTitle = [string]$target.windowTitle
      }
      if ($skipPrecheck) {
        return (Invoke-BridgeDo $bridge $cmd $targetHash $phaseId -SkipPrecheck -OperationId $opId)
      }
      return (Invoke-BridgeDo $bridge $cmd $targetHash $phaseId -OperationId $opId)
    }
    StartAsyncDo = {
      param([string]$cmd, $target, [string]$opId)
      $port = [int](Get-BridgeProperty $bridge "port")
      $token = [string](Get-BridgeProperty $bridge "token")
      $rs = [runspacefactory]::CreateRunspace(); $rs.Open()
      $ps = [powershell]::Create(); $ps.Runspace = $rs
      [void]$ps.AddScript({
        param($port, $token, $target, $cmd, $opId)
        $body = @{ command = $cmd; mode = "drive"; target = $target; operationId = $opId } | ConvertTo-Json -Depth 6
        $headers = @{ Authorization = "Bearer $token"; "Content-Type" = "application/json" }
        try {
          return Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$port/v1/do" -Headers $headers -Body $body
        } catch {
          if ($_.ErrorDetails -and $_.ErrorDetails.Message) {
            try { return ($_.ErrorDetails.Message | ConvertFrom-Json) } catch {}
          }
          return [ordered]@{ ok = $false; error = "bridge_request_failed"; detail = [string]$_.Exception.Message }
        }
      }).AddArgument($port).AddArgument($token).AddArgument($target).AddArgument($cmd).AddArgument($opId)
      $handle = $ps.BeginInvoke()
      return @{ Ps = $ps; Rs = $rs; Async = $handle; OpId = $opId }
    }
    IsAsyncCompleted = {
      param($h)
      return [bool]$h.Async.IsCompleted
    }
    InvokeStop = {
      param([string]$opId)
      return (Invoke-BridgeStop $bridge $opId)
    }
    EndAsyncDo = {
      param($h)
      try {
        $out = $h.Ps.EndInvoke($h.Async)
        if ($out -and $out.Count -gt 0) { return $out[0] }
        return $null
      } finally {
        $h.Ps.Dispose()
        $h.Rs.Close()
        $h.Rs.Dispose()
      }
    }
  }

  $pipelineOut = Invoke-TargetBindingRunnerPipeline -FixtureAdapter $liveFixtureAdapter -BridgeAdapter $liveBridgeAdapter
  $evidencePath = Join-Path $LogDir "evidence.json"
  $reportPath = Join-Path $LogDir "report.json"
  Write-JsonAtomic $evidencePath $pipelineOut.evidence 10
  Write-JsonAtomic $reportPath $pipelineOut.report 10

  if ($pipelineOut.aborted) {
    Write-Meta "=== PIPELINE ABORTED: $($pipelineOut.abortReason) ==="
  }
  Write-Meta "=== OVERALL VERDICT: $($pipelineOut.report.overall) ==="
  $pipelineOut.report.results | ForEach-Object { Write-Meta "$($_.id): $($_.verdict) ($($_.reason))" }
  if ($pipelineOut.aborted -or $pipelineOut.report.overall -ne "PASS") { exit 1 }
}
finally {
  "stop" | Set-Content -Path $workerStopFile -Encoding utf8
  Start-Sleep -Milliseconds 400
  if ($workerProc -and -not $workerProc.HasExited) {
    Stop-Process -Id $workerProc.Id -Force -ErrorAction SilentlyContinue
  }
}
