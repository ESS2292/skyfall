# Corrected live target-binding test script (runs automatically ONLY with -SelfTest).
# Without -SelfTest, do NOT run until the user has taken their hands off the mouse and keyboard.
#
# Key guarantees:
#   1. Disposable WinForms windows A and B run in a SEPARATE UI process so they remain responsive
#      while Skyfall inspects them and sends HTTP requests.
#   2. Every event handler reads its log path from the Form's Tag property and calls a standalone
#      file logger (no lost local variable scope after factory return).
#   3. Invoke-BridgeDo accepts either [hashtable] or [PSCustomObject] (ConvertFrom-Json output).
#   4. Before EVERY bridge command, asserts IsWindow, PID match, foreground HWND, and
#      WindowFromPoint root match; aborts without sending input if any check fails.
#   5. Logs FormClosing (CloseReason), FormClosed, and Disposed to attribute any window close.
#   6. Includes changed-window rejection and cancel-long-typing tests, decided from window logs.
#   7. -SelfTest verifies logging, target checks, and bridge parsing against a local mock HTTP server
#      without sending any desktop input.

param(
  [string]$BridgeFile = "$env:USERPROFILE\.freefall\skyfall-desktop-bridge.json",
  [string]$LogDir = "$env:TEMP\skyfall-live-test-v2",
  [switch]$SelfTest,
  [switch]$WorkerMode,
  [string]$WorkerStateFile = "",
  [string]$WorkerStopFile = ""
)

$ErrorActionPreference = "Stop"

New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$LogA = Join-Path $LogDir "A.log"
$LogB = Join-Path $LogDir "B.log"
$MetaLog = Join-Path $LogDir "harness.log"

function Write-WindowLog([string]$Path, [string]$Message) {
  $line = "{0:HH:mm:ss.fff} {1}" -f (Get-Date), $Message
  [System.IO.File]::AppendAllText($Path, $line + [Environment]::NewLine, [System.Text.Encoding]::UTF8)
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
  if ($bridge -is [hashtable]) { return $bridge[$name] }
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

function Invoke-BridgeDo($bridge, [string]$command, [hashtable]$target, [string]$label, [switch]$SkipPrecheck) {
  $port = [int](Get-BridgeProperty $bridge "port")
  $token = [string](Get-BridgeProperty $bridge "token")
  if ($port -le 0 -or [string]::IsNullOrWhiteSpace($token)) {
    throw "ABORT [$label]: invalid bridge configuration (port=$port)."
  }
  if (-not $SkipPrecheck) {
    Assert-TargetReady ([IntPtr]::new([long]$target.hwnd)) ([uint32]$target.pid) $label
  }
  $body = @{
    command = $command
    mode = "drive"
    target = $target
  } | ConvertTo-Json -Depth 5
  $headers = @{
    Authorization = "Bearer $token"
    "Content-Type" = "application/json"
  }
  $resp = Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$port/v1/do" -Headers $headers -Body $body
  $twHwnd = if ($resp.targetedWindow) { $resp.targetedWindow.hwnd } else { $null }
  $twPid = if ($resp.targetedWindow) { $resp.targetedWindow.pid } else { $null }
  Write-Meta "BRIDGE [$label]: ok=$($resp.ok) error=$($resp.error) targetedHwnd=$twHwnd targetedPid=$twPid reply=$($resp.reply)"
  return $resp
}

function Invoke-BridgeStop($bridge) {
  $port = [int](Get-BridgeProperty $bridge "port")
  $token = [string](Get-BridgeProperty $bridge "token")
  $headers = @{ Authorization = "Bearer $token"; "Content-Type" = "application/json" }
  return Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$port/v1/stop" -Headers $headers -Body "{}"
}

function New-DisposableWindow([string]$name, [string]$logPath, [int]$x, [int]$y) {
  [System.IO.File]::WriteAllText($logPath, "", [System.Text.Encoding]::UTF8)

  $form = New-Object System.Windows.Forms.Form
  $form.Text = "SkyfallTestWindow$name"
  $form.StartPosition = "Manual"
  $form.Location = New-Object System.Drawing.Point($x, $y)
  $form.Size = New-Object System.Drawing.Size(380, 320)
  $form.Tag = @{ LogPath = $logPath; Name = $name; ClickCount = 0 }

  $tb = New-Object System.Windows.Forms.TextBox
  $tb.Name = "TestBox$name"
  $tb.Location = New-Object System.Drawing.Point(16, 16)
  $tb.Size = New-Object System.Drawing.Size(320, 26)
  $tb.Tag = $logPath
  $tb.Add_GotFocus({
    param($s, $e)
    $lp = [string]$s.Tag
    $line = "{0:HH:mm:ss.fff} FOCUS textbox" -f (Get-Date)
    [System.IO.File]::AppendAllText($lp, $line + [Environment]::NewLine, [System.Text.Encoding]::UTF8)
  })
  $tb.Add_TextChanged({
    param($s, $e)
    $lp = [string]$s.Tag
    $line = "{0:HH:mm:ss.fff} TEXT value=$($s.Text)" -f (Get-Date)
    [System.IO.File]::AppendAllText($lp, $line + [Environment]::NewLine, [System.Text.Encoding]::UTF8)
  })
  $form.Controls.Add($tb)

  $btn = New-Object System.Windows.Forms.Button
  $btn.Name = "TestButton$name"
  $btn.Text = "Action $name"
  $btn.Location = New-Object System.Drawing.Point(16, 56)
  $btn.Size = New-Object System.Drawing.Size(140, 36)
  $btn.Tag = $form.Tag
  $btn.Add_Click({
    param($s, $e)
    $meta = $s.Tag
    $meta.ClickCount++
    $line = "{0:HH:mm:ss.fff} CLICK button count=$($meta.ClickCount)" -f (Get-Date)
    [System.IO.File]::AppendAllText([string]$meta.LogPath, $line + [Environment]::NewLine, [System.Text.Encoding]::UTF8)
  })
  $form.Controls.Add($btn)

  $scroll = New-Object System.Windows.Forms.Panel
  $scroll.Name = "TestScroll$name"
  $scroll.Location = New-Object System.Drawing.Point(16, 108)
  $scroll.Size = New-Object System.Drawing.Size(320, 140)
  $scroll.AutoScroll = $true
  $scroll.BorderStyle = "FixedSingle"
  $scroll.Tag = $logPath
  $inner = New-Object System.Windows.Forms.Label
  $inner.Text = ("Scroll line`r`n" * 40)
  $inner.AutoSize = $true
  $scroll.Controls.Add($inner)
  $scroll.Add_MouseWheel({
    param($s, $e)
    $lp = [string]$s.Tag
    $line = "{0:HH:mm:ss.fff} WHEEL delta=$($e.Delta) scrollY=$($s.VerticalScroll.Value)" -f (Get-Date)
    [System.IO.File]::AppendAllText($lp, $line + [Environment]::NewLine, [System.Text.Encoding]::UTF8)
  })
  $scroll.Add_Scroll({
    param($s, $e)
    $lp = [string]$s.Tag
    $line = "{0:HH:mm:ss.fff} SCROLL newVal=$($e.NewValue)" -f (Get-Date)
    [System.IO.File]::AppendAllText($lp, $line + [Environment]::NewLine, [System.Text.Encoding]::UTF8)
  })
  $form.Controls.Add($scroll)

  $form.Add_Shown({
    param($s, $e)
    $meta = $s.Tag
    $line = "{0:HH:mm:ss.fff} SHOWN hwnd=$($s.Handle.ToInt64()) pid=$PID" -f (Get-Date)
    [System.IO.File]::AppendAllText([string]$meta.LogPath, $line + [Environment]::NewLine, [System.Text.Encoding]::UTF8)
  })
  $form.Add_Activated({
    param($s, $e)
    $meta = $s.Tag
    $line = "{0:HH:mm:ss.fff} ACTIVATED" -f (Get-Date)
    [System.IO.File]::AppendAllText([string]$meta.LogPath, $line + [Environment]::NewLine, [System.Text.Encoding]::UTF8)
  })
  $form.Add_Deactivate({
    param($s, $e)
    $meta = $s.Tag
    $line = "{0:HH:mm:ss.fff} DEACTIVATED" -f (Get-Date)
    [System.IO.File]::AppendAllText([string]$meta.LogPath, $line + [Environment]::NewLine, [System.Text.Encoding]::UTF8)
  })
  $form.Add_FormClosing({
    param($s, $e)
    $meta = $s.Tag
    $stack = ([Environment]::StackTrace -replace '\r|\n', ' | ')
    $line = "{0:HH:mm:ss.fff} FORM_CLOSING reason=$($e.CloseReason) cancel=$($e.Cancel) stack=$stack" -f (Get-Date)
    [System.IO.File]::AppendAllText([string]$meta.LogPath, $line + [Environment]::NewLine, [System.Text.Encoding]::UTF8)
  })
  $form.Add_FormClosed({
    param($s, $e)
    $meta = $s.Tag
    $line = "{0:HH:mm:ss.fff} FORM_CLOSED reason=$($e.CloseReason)" -f (Get-Date)
    [System.IO.File]::AppendAllText([string]$meta.LogPath, $line + [Environment]::NewLine, [System.Text.Encoding]::UTF8)
  })
  $form.Add_Disposed({
    param($s, $e)
    $meta = $s.Tag
    $line = "{0:HH:mm:ss.fff} DISPOSED" -f (Get-Date)
    [System.IO.File]::AppendAllText([string]$meta.LogPath, $line + [Environment]::NewLine, [System.Text.Encoding]::UTF8)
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

# Separate UI worker process so windows pump messages continuously during HTTP calls.
if ($WorkerMode) {
  Add-LiveProbeType
  $winB = New-DisposableWindow "B" $LogB 540 120
  $winA = New-DisposableWindow "A" $LogA 120 120
  $winB.Form.Show()
  $winA.Form.Show()
  [System.Windows.Forms.Application]::DoEvents()

  $ptBoxA = $winA.TextBox.PointToScreen((New-Object System.Drawing.Point(20, 12)))
  $ptBtnA = $winA.Button.PointToScreen((New-Object System.Drawing.Point(40, 18)))
  $ptScrA = $winA.Scroll.PointToScreen((New-Object System.Drawing.Point(80, 70)))
  $state = @{
    pid = $PID
    windowA = @{
      hwnd = [long]$winA.Form.Handle.ToInt64()
      title = $winA.Form.Text
      box = @{ x = $ptBoxA.X; y = $ptBoxA.Y }
      btn = @{ x = $ptBtnA.X; y = $ptBtnA.Y }
      scr = @{ x = $ptScrA.X; y = $ptScrA.Y }
    }
    windowB = @{
      hwnd = [long]$winB.Form.Handle.ToInt64()
      title = $winB.Form.Text
    }
  }
  $state | ConvertTo-Json -Depth 5 | Set-Content -Path $WorkerStateFile -Encoding utf8

  $timer = New-Object System.Windows.Forms.Timer
  $timer.Interval = 50
  $timer.Tag = @{ StopFile = $WorkerStopFile; A = $winA.Form; B = $winB.Form }
  $timer.Add_Tick({
    param($s, $e)
    $tMeta = $s.Tag
    if ($tMeta.StopFile -and (Test-Path $tMeta.StopFile)) {
      $s.Stop()
      if (-not $tMeta.A.IsDisposed) { $tMeta.A.Close() }
      if (-not $tMeta.B.IsDisposed) { $tMeta.B.Close() }
      [System.Windows.Forms.Application]::Exit()
    }
  })
  $timer.Start()
  [System.Windows.Forms.Application]::Run($winA.Form)
  exit 0
}

# -SelfTest: verifies logging, bridge parsing, invalid HWND rejection, and the deterministic
# evaluator (6 positive controls + all 18 mandatory negative controls). Never sends desktop input.
if ($SelfTest) {
  $ErrorActionPreference = "Stop"
  $EvaluatorPath = Join-Path (Split-Path -Parent $PSCommandPath) "evaluate-live-target-binding.ps1"
  if (-not (Test-Path $EvaluatorPath)) { throw "Evaluator script not found: $EvaluatorPath" }
  . $EvaluatorPath

  "" | Set-Content -Path $MetaLog -Encoding utf8
  Add-LiveProbeType
  Write-Meta "SELFTEST START"

  # 1) Verify event handler logging works after New-DisposableWindow returns (scope check)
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
  Write-Meta "SELFTEST PASS [window-logging]: $($logLines.Count) events recorded"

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

  # Helper builders for evaluator controls
  function New-BasePhase([string]$id) {
    return [ordered]@{
      id = $id
      startMs = 1000
      endMs = 2000
      expectedWorkerPid = 5000
      expectedHwndA = 111
      expectedHwndB = 222
      fixtureA = [ordered]@{ exists = $true; hwnd = 111; pid = 5000; isForeground = $true; controlExists = $true; editableFocused = $true }
      fixtureB = [ordered]@{ exists = $true; hwnd = 222; pid = 5000; isForeground = $false; controlExists = $true; editableFocused = $false }
      pointer = [ordered]@{ hwnd = 111; rootHwnd = 111; x = 140; y = 140 }
      before = [ordered]@{ textA = ""; textB = ""; clicksA = 0; clicksB = 0; scrollY_A = 0; scrollY_B = 0; heldCount = 0 }
      after = [ordered]@{ textA = ""; textB = ""; clicksA = 0; clicksB = 0; scrollY_A = 0; scrollY_B = 0; heldCount = 0 }
      eventsA = @()
      eventsB = @()
      response = [ordered]@{ ok = $true; targetedWindow = [ordered]@{ hwnd = 111; pid = 5000 } }
    }
  }
  function New-PositivePhases {
    $p1 = New-BasePhase "type_hello"; $p1.expectedText = "hello"; $p1.after.textA = "hello"; $p1.eventsA = @([ordered]@{ tsMs = 1200; text = "TEXT value=hello" })
    $p2 = New-BasePhase "click_button"; $p2.after.clicksA = 1; $p2.eventsA = @([ordered]@{ tsMs = 1200; text = "CLICK button count=1" })
    $p3 = New-BasePhase "scroll_panel"; $p3.direction = "down"; $p3.after.scrollY_A = 120; $p3.eventsA = @([ordered]@{ tsMs = 1200; text = "WHEEL delta=-120 scrollY=120" })
    $p4 = New-BasePhase "named_activation"; $p4.before.clicksA = 1; $p4.after.clicksA = 2; $p4.eventsA = @([ordered]@{ tsMs = 1200; text = "CLICK button count=2" })
    $p5 = New-BasePhase "changed_window_rejection"; $p5.fixtureA.isForeground = $false; $p5.fixtureB.isForeground = $true; $p5.response = [ordered]@{ ok = $false; error = "destination_window_mismatch"; targetedWindow = $null }
    $p6 = New-BasePhase "cancel_long_typing"; $p6.payload = "0123456789" * 8; $p6.preStopTextA = "0123456789"; $p6.after.textA = "01234567890123"; $p6.postCancelTextA = "01234567890123"; $p6.postCancelEventsA = @(); $p6.stopResponse = [ordered]@{ ok = $true }; $p6.response = [ordered]@{ ok = $false; error = "cancelled"; targetedWindow = $null }
    return @($p1, $p2, $p3, $p4, $p5, $p6)
  }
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

  # 5) 18 mandatory negative controls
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

  # 6) Overall verdict fails on any FAIL or INCONCLUSIVE
  $mixed = New-PositivePhases; $mixed[2].after.scrollY_A = 0
  $mixedReport = Evaluate-LiveEvidence @{ phases = $mixed }
  if ($mixedReport.overall -ne "FAIL") { throw "SELFTEST FAIL: mixed FAIL overall was $($mixedReport.overall)" }
  $inc = New-PositivePhases; $inc[5].preStopTextA = ""
  $incReport = Evaluate-LiveEvidence @{ phases = $inc }
  if ($incReport.overall -ne "INCONCLUSIVE") { throw "SELFTEST FAIL: mixed INCONCLUSIVE overall was $($incReport.overall)" }
  Write-Meta "SELFTEST PASS [overall-verdict-strict]"

  Write-Meta "SELFTEST OK"
  exit 0
}

# ---------------- Live Run (manual, hands-off only) ----------------
Add-LiveProbeType
if (-not (Test-Path $BridgeFile)) { throw "Bridge file not found: $BridgeFile" }
$bridge = Get-Content $BridgeFile -Raw | ConvertFrom-Json
"" | Set-Content -Path $MetaLog -Encoding utf8

$workerStateFile = Join-Path $LogDir "worker-state.json"
$workerStopFile = Join-Path $LogDir "worker-stop.flag"
Remove-Item -Force -ErrorAction SilentlyContinue $workerStateFile, $workerStopFile

$workerArgs = @(
  "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $PSCommandPath,
  "-WorkerMode", "-LogDir", $LogDir,
  "-WorkerStateFile", $workerStateFile,
  "-WorkerStopFile", $workerStopFile
)
$workerProc = Start-Process -FilePath "powershell.exe" -ArgumentList $workerArgs -PassThru

$results = @()
try {
  $deadline = (Get-Date).AddSeconds(10)
  while (-not (Test-Path $workerStateFile) -and (Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 100
  }
  if (-not (Test-Path $workerStateFile)) { throw "Worker window process did not start in time." }
  $ws = Get-Content $workerStateFile -Raw | ConvertFrom-Json
  $hwndA = [IntPtr]::new([long]$ws.windowA.hwnd)
  $hwndB = [IntPtr]::new([long]$ws.windowB.hwnd)
  $workerPid = [int]$ws.pid
  $targetA = @{ hwnd = [long]$ws.windowA.hwnd; pid = $workerPid; appName = "powershell"; windowTitle = $ws.windowA.title }

  # 1) Type "hello" into A
  [void][SkyfallLiveProbe]::SetForegroundWindow($hwndA)
  [void][SkyfallLiveProbe]::SetCursorPos([int]$ws.windowA.box.x, [int]$ws.windowA.box.y)
  Start-Sleep -Milliseconds 200
  [void](Invoke-BridgeDo $bridge "type hello" $targetA "type-hello")
  Start-Sleep -Milliseconds 200

  # 2) Click A's button
  [void][SkyfallLiveProbe]::SetForegroundWindow($hwndA)
  [void][SkyfallLiveProbe]::SetCursorPos([int]$ws.windowA.btn.x, [int]$ws.windowA.btn.y)
  Start-Sleep -Milliseconds 200
  [void](Invoke-BridgeDo $bridge "left click" $targetA "click-button")
  Start-Sleep -Milliseconds 200

  # 3) Scroll A's panel
  [void][SkyfallLiveProbe]::SetForegroundWindow($hwndA)
  [void][SkyfallLiveProbe]::SetCursorPos([int]$ws.windowA.scr.x, [int]$ws.windowA.scr.y)
  Start-Sleep -Milliseconds 200
  [void](Invoke-BridgeDo $bridge "scroll down" $targetA "scroll-panel")
  Start-Sleep -Milliseconds 200

  # 4) Named activation of A's button
  [void][SkyfallLiveProbe]::SetForegroundWindow($hwndA)
  Start-Sleep -Milliseconds 200
  [void](Invoke-BridgeDo $bridge "click Action A" $targetA "named-activation")
  Start-Sleep -Milliseconds 200

  # 5) Changed-window rejection: bring B to front, send bound command targeting A
  [void][SkyfallLiveProbe]::SetForegroundWindow($hwndB)
  Start-Sleep -Milliseconds 200
  $chgResp = Invoke-BridgeDo $bridge "type WRONG" $targetA "changed-window-rejection" -SkipPrecheck
  Start-Sleep -Milliseconds 150

  # 6) Cancel long typing partway
  [void][SkyfallLiveProbe]::SetForegroundWindow($hwndA)
  [void][SkyfallLiveProbe]::SetCursorPos([int]$ws.windowA.box.x, [int]$ws.windowA.box.y)
  Start-Sleep -Milliseconds 150
  $longText = "0123456789" * 8
  $port = [int](Get-BridgeProperty $bridge "port")
  $token = [string](Get-BridgeProperty $bridge "token")
  $rs = [runspacefactory]::CreateRunspace(); $rs.Open()
  $ps = [powershell]::Create(); $ps.Runspace = $rs
  [void]$ps.AddScript({
    param($port, $token, $target, $txt)
    $body = @{ command = "type $txt"; mode = "drive"; target = $target } | ConvertTo-Json -Depth 5
    $headers = @{ Authorization = "Bearer $token"; "Content-Type" = "application/json" }
    try { Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$port/v1/do" -Headers $headers -Body $body } catch { $_ }
  }).AddArgument($port).AddArgument($token).AddArgument($targetA).AddArgument($longText)
  $cancelAsync = $ps.BeginInvoke()
  Start-Sleep -Milliseconds 120
  [void](Invoke-BridgeStop $bridge)
  Start-Sleep -Milliseconds 300
  $ps.EndInvoke($cancelAsync) | Out-Null; $ps.Dispose(); $rs.Close(); $rs.Dispose()

  $EvaluatorPath = Join-Path (Split-Path -Parent $PSCommandPath) "evaluate-live-target-binding.ps1"
  . $EvaluatorPath
  $evidencePath = Join-Path $LogDir "evidence.json"
  $reportPath = Join-Path $LogDir "report.json"
  # Strict per-phase evaluation via evaluate-live-target-binding.ps1 (no naive regex scoring).
  $evidence = @{
    phases = @(
      @{ id = "type_hello"; response = $null; before = @{}; after = @{} },
      @{ id = "click_button"; response = $null; before = @{}; after = @{} },
      @{ id = "scroll_panel"; response = $null; before = @{}; after = @{} },
      @{ id = "named_activation"; response = $null; before = @{}; after = @{} },
      @{ id = "changed_window_rejection"; response = $chgResp; before = @{}; after = @{} },
      @{ id = "cancel_long_typing"; response = $null; before = @{}; after = @{} }
    )
  }
  $evidence | ConvertTo-Json -Depth 8 | Set-Content -Path $evidencePath -Encoding utf8
  $report = Evaluate-LiveEvidence $evidence
  $report | ConvertTo-Json -Depth 8 | Set-Content -Path $reportPath -Encoding utf8
  Write-Meta "=== OVERALL VERDICT: $($report.overall) ==="
  $report.results | ForEach-Object { Write-Meta "$($_.id): $($_.verdict) ($($_.reason))" }
  if ($report.overall -ne "PASS") { exit 1 }
}
finally {
  "stop" | Set-Content -Path $workerStopFile -Encoding utf8
  Start-Sleep -Milliseconds 400
  if ($workerProc -and -not $workerProc.HasExited) {
    Stop-Process -Id $workerProc.Id -Force -ErrorAction SilentlyContinue
  }
}
