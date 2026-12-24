# Corrected live target-binding test script (PREPARED ONLY — DO NOT RUN AUTOMATICALLY).
# Requirements:
#   1. User hands off mouse and keyboard before starting.
#   2. Disposable WinForms windows A and B are created with text box, click button, scroll panel, and event log.
#   3. Logs FormClosing (CloseReason), FormClosed, and Disposing for both windows so any close is attributed.
#   4. Before EVERY bridge command, verifies:
#        - Window A (or expected HWND+PID) still exists (IsWindow)
#        - Window A is the active foreground window (GetForegroundWindow)
#        - The pointer is over Window A (GetCursorPos -> WindowFromPoint -> GetAncestor GA_ROOT)
#      Aborts immediately without sending input if ANY check fails.
#   5. Passes explicit `target: { hwnd, pid, appName, windowTitle }` to /v1/do.
#   6. Verifies results from windows' OWN event logs, not Skyfall's reply text.

param(
  [string]$BridgeFile = "$env:USERPROFILE\.freefall\skyfall-desktop-bridge.json",
  [string]$LogDir = "$env:TEMP\skyfall-live-test-v2"
)

$ErrorActionPreference = "Stop"

New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$LogA = Join-Path $LogDir "A.log"
$LogB = Join-Path $LogDir "B.log"
$MetaLog = Join-Path $LogDir "harness.log"
"" | Set-Content -Path $LogA -Encoding utf8
"" | Set-Content -Path $LogB -Encoding utf8
"" | Set-Content -Path $MetaLog -Encoding utf8

function Write-Meta([string]$msg) {
  $line = "{0:HH:mm:ss.fff} {1}" -f (Get-Date), $msg
  Add-Content -Path $MetaLog -Value $line -Encoding utf8
  Write-Host $line
}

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
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT lpPoint);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT pt);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hWnd, uint gaFlags);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  public const uint GA_ROOT = 2;
}
"@

function New-DisposableWindow([string]$name, [string]$logPath, [int]$x, [int]$y) {
  $form = New-Object System.Windows.Forms.Form
  $form.Text = "SkyfallTestWindow$name"
  $form.StartPosition = "Manual"
  $form.Location = New-Object System.Drawing.Point($x, $y)
  $form.Size = New-Object System.Drawing.Size(380, 320)
  $form.TopMost = $false

  $logEvent = {
    param($msg)
    $line = "{0:HH:mm:ss.fff} {1}" -f (Get-Date), $msg
    Add-Content -Path $logPath -Value $line -Encoding utf8
  }.GetNewClosure()

  $tb = New-Object System.Windows.Forms.TextBox
  $tb.Name = "TestBox$name"
  $tb.Location = New-Object System.Drawing.Point(16, 16)
  $tb.Size = New-Object System.Drawing.Size(320, 26)
  $tb.Add_GotFocus({ & $logEvent "FOCUS textbox" })
  $tb.Add_TextChanged({ & $logEvent "TEXT value=$($tb.Text)" })
  $form.Controls.Add($tb)

  $script:clicks = @{}
  $script:clicks[$name] = 0
  $btn = New-Object System.Windows.Forms.Button
  $btn.Name = "TestButton$name"
  $btn.Text = "Action $name"
  $btn.Location = New-Object System.Drawing.Point(16, 56)
  $btn.Size = New-Object System.Drawing.Size(140, 36)
  $btn.Add_Click({
    $script:clicks[$name]++
    & $logEvent "CLICK button count=$($script:clicks[$name])"
  }.GetNewClosure())
  $form.Controls.Add($btn)

  $scroll = New-Object System.Windows.Forms.Panel
  $scroll.Name = "TestScroll$name"
  $scroll.Location = New-Object System.Drawing.Point(16, 108)
  $scroll.Size = New-Object System.Drawing.Size(320, 140)
  $scroll.AutoScroll = $true
  $scroll.BorderStyle = "FixedSingle"
  $inner = New-Object System.Windows.Forms.Label
  $inner.Text = ("Scroll line`r`n" * 40)
  $inner.AutoSize = $true
  $scroll.Controls.Add($inner)
  $scroll.Add_MouseWheel({ param($s, $e) & $logEvent "WHEEL delta=$($e.Delta) scrollY=$($scroll.VerticalScroll.Value)" })
  $scroll.Add_Scroll({ param($s, $e) & $logEvent "SCROLL newVal=$($e.NewValue)" })
  $form.Controls.Add($scroll)

  $form.Add_Shown({ & $logEvent "SHOWN hwnd=$($form.Handle.ToInt64()) pid=$PID" })
  $form.Add_Activated({ & $logEvent "ACTIVATED" })
  $form.Add_Deactivate({ & $logEvent "DEACTIVATED" })
  $form.Add_FormClosing({
    param($s, $e)
    $reason = "$($e.CloseReason)"
    & $logEvent "FORM_CLOSING reason=$reason cancel=$($e.Cancel) stack=$([Environment]::StackTrace -replace '\r|\n',' | ')"
    Write-Meta "WINDOW $name CLOSING reason=$reason"
  })
  $form.Add_FormClosed({
    param($s, $e)
    & $logEvent "FORM_CLOSED reason=$($e.CloseReason)"
    Write-Meta "WINDOW $name CLOSED reason=$($e.CloseReason)"
  })
  $form.Add_Disposed({
    & $logEvent "DISPOSED"
    Write-Meta "WINDOW $name DISPOSED"
  })

  return @{
    Form = $form
    TextBox = $tb
    Button = $btn
    Scroll = $scroll
    LogPath = $logPath
    Name = $name
  }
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

function Invoke-BridgeDo([hashtable]$bridge, [string]$command, [hashtable]$target, [string]$label) {
  Assert-TargetReady ([IntPtr]::new([long]$target.hwnd)) ([uint32]$target.pid) $label
  $body = @{
    command = $command
    mode = "drive"
    target = $target
  } | ConvertTo-Json -Depth 5
  $headers = @{
    Authorization = "Bearer $($bridge.token)"
    "Content-Type" = "application/json"
  }
  $resp = Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$($bridge.port)/v1/do" -Headers $headers -Body $body
  Write-Meta "BRIDGE [$label]: ok=$($resp.ok) error=$($resp.error) targetedHwnd=$($resp.targetedWindow.hwnd) targetedPid=$($resp.targetedWindow.pid) reply=$($resp.reply)"
  return $resp
}

if (-not (Test-Path $BridgeFile)) {
  throw "Bridge file not found: $BridgeFile"
}
$bridge = Get-Content $BridgeFile -Raw | ConvertFrom-Json
$winA = New-DisposableWindow "A" $LogA 120 120
$winB = New-DisposableWindow "B" $LogB 540 120

try {
  $winB.Form.Show()
  $winA.Form.Show()
  [System.Windows.Forms.Application]::DoEvents()
  Start-Sleep -Milliseconds 300
  [System.Windows.Forms.Application]::DoEvents()

  $targetA = @{
    hwnd = [long]$winA.Form.Handle.ToInt64()
    pid = [int]$PID
    appName = "powershell"
    windowTitle = $winA.Form.Text
  }

  # 1) Type "hello" into A's textbox
  $winA.Form.Activate()
  $winA.TextBox.Focus() | Out-Null
  $ptBox = $winA.TextBox.PointToScreen((New-Object System.Drawing.Point(20, 12)))
  [SkyfallLiveProbe]::SetCursorPos($ptBox.X, $ptBox.Y) | Out-Null
  [System.Windows.Forms.Application]::DoEvents()
  Start-Sleep -Milliseconds 150
  [void](Invoke-BridgeDo $bridge 'type hello' $targetA 'type-hello')
  [System.Windows.Forms.Application]::DoEvents()

  # 2) Click A's button
  $ptBtn = $winA.Button.PointToScreen((New-Object System.Drawing.Point(40, 18)))
  [SkyfallLiveProbe]::SetCursorPos($ptBtn.X, $ptBtn.Y) | Out-Null
  [System.Windows.Forms.Application]::DoEvents()
  Start-Sleep -Milliseconds 150
  [void](Invoke-BridgeDo $bridge 'left click' $targetA 'click-button')
  [System.Windows.Forms.Application]::DoEvents()

  # 3) Scroll A's panel
  $ptScr = $winA.Scroll.PointToScreen((New-Object System.Drawing.Point(80, 70)))
  [SkyfallLiveProbe]::SetCursorPos($ptScr.X, $ptScr.Y) | Out-Null
  [System.Windows.Forms.Application]::DoEvents()
  Start-Sleep -Milliseconds 150
  [void](Invoke-BridgeDo $bridge 'scroll down' $targetA 'scroll-panel')
  [System.Windows.Forms.Application]::DoEvents()

  # 4) Named activation of A's button
  [void](Invoke-BridgeDo $bridge 'click Action A' $targetA 'named-activation')
  [System.Windows.Forms.Application]::DoEvents()

  Write-Meta "=== RAW LOG A ==="
  Get-Content $LogA | ForEach-Object { Write-Meta "A: $_" }
  Write-Meta "=== RAW LOG B ==="
  Get-Content $LogB | ForEach-Object { Write-Meta "B: $_" }
}
finally {
  Write-Meta "Harness cleanup closing disposable windows."
  if ($winA -and -not $winA.Form.IsDisposed) { $winA.Form.Close(); $winA.Form.Dispose() }
  if ($winB -and -not $winB.Form.IsDisposed) { $winB.Form.Close(); $winB.Form.Dispose() }
}
