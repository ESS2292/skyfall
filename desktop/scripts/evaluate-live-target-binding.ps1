<#
.SYNOPSIS
  Deterministic, independently callable result evaluator for Skyfall live target-binding tests.
.DESCRIPTION
  Evaluates structured per-phase fixture evidence (events, before/after state, foreground/PID checks,
  bridge responses, stop responses, held-input availability, post-cancellation stability) and returns
  PASS, FAIL, or INCONCLUSIVE per check and overall.
  Can be dot-sourced (for Evaluate-LiveEvidence / Evaluate-Phase) or executed with -EvidencePath.
#>
[CmdletBinding()]
param(
  [string]$EvidencePath = "",
  [string]$OutputJsonPath = ""
)

$script:ALLOWED_DESTINATION_ERRORS = @(
  "destination_window_mismatch",
  "destination_pid_mismatch",
  "destination_app_mismatch",
  "destination_tab_mismatch",
  "destination_document_mismatch",
  "destination_element_mismatch",
  "missing_destination_evidence",
  "pointer_recipient_mismatch",
  "pointer_recipient_unknown",
  "pointer_moved"
)

# Authoritative active-execution cancellation error codes emitted by Skyfall production bridge,
# executor, and text-composer cancellation paths.
$script:ALLOWED_CANCELLATION_ERRORS = @(
  "cancelled",
  "interrupted",
  "interrupted_while_composing",
  "aborted",
  "cancelled_epoch"
)

function Get-Prop($obj, [string]$name, $default = $null) {
  if ($null -eq $obj) { return $default }
  if ($obj -is [hashtable] -or $obj -is [System.Collections.IDictionary]) {
    if ($obj.Contains($name)) { return $obj[$name] }
    return $default
  }
  $p = $obj.PSObject.Properties[$name]
  if ($null -ne $p) { return $p.Value }
  return $default
}

function Get-RawProp($obj, [string]$name, $default = $null) {
  if ($null -eq $obj) { return ,$default }
  if ($obj -is [hashtable] -or $obj -is [System.Collections.IDictionary]) {
    if ($obj.Contains($name)) { return ,$obj[$name] }
    return ,$default
  }
  $p = $obj.PSObject.Properties[$name]
  if ($null -ne $p) { return ,$p.Value }
  return ,$default
}

function Test-HasProp($obj, [string]$name) {
  if ($null -eq $obj) { return $false }
  if ($obj -is [hashtable] -or $obj -is [System.Collections.IDictionary]) {
    return $obj.Contains($name)
  }
  return ($null -ne $obj.PSObject.Properties[$name])
}

function Test-StrictNonNegativeInt($val) {
  if ($null -eq $val) { return $false }
  if ($val -is [bool]) { return $false }
  if ($val -is [int] -or $val -is [long] -or $val -is [int16] -or $val -is [byte]) {
    return ([long]$val -ge 0)
  }
  return $false
}

function Test-StrictPositiveInt($val) {
  if ($null -eq $val) { return $false }
  if ($val -is [bool]) { return $false }
  if ($val -is [int] -or $val -is [long] -or $val -is [int16] -or $val -is [byte]) {
    return ([long]$val -gt 0)
  }
  return $false
}

function Test-IsListValue($val) {
  if ($null -eq $val) { return $false }
  if ($val -is [string] -or $val -is [bool] -or $val -is [ValueType]) { return $false }
  if ($val -is [hashtable] -or $val -is [System.Collections.IDictionary] -or $val -is [pscustomobject]) { return $false }
  return ($val -is [array] -or $val -is [System.Collections.IList])
}

function ConvertTo-HeldInputObservationFromStatus($st) {
  $nowMs = [long][DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  if ($null -eq $st) {
    return [ordered]@{
      ok = $false
      available = $false
      heldCount = $null
      heldInputs = $null
      cleanupOk = $false
      unresolvedCount = $null
      observedAtMs = $nowMs
      source = "unavailable"
      error = "empty_status_response"
    }
  }
  if ($st -is [string] -or $st -is [bool] -or $st -is [ValueType]) {
    return [ordered]@{
      ok = $false
      available = $false
      heldCount = $null
      heldInputs = $null
      cleanupOk = $false
      unresolvedCount = $null
      observedAtMs = $nowMs
      source = "unavailable"
      error = "malformed_status_response"
    }
  }
  if (Test-HasProp $st "ok") {
    $topOk = Get-Prop $st "ok" $null
    if (-not ($topOk -is [bool] -and $topOk -eq $true)) {
      return [ordered]@{
        ok = $false
        available = $false
        heldCount = $null
        heldInputs = $null
        cleanupOk = $false
        unresolvedCount = $null
        observedAtMs = $nowMs
        source = "unavailable"
        error = [string](Get-Prop $st "error" "status_failed")
      }
    }
  }

  $hi = Get-Prop $st "heldInput" (Get-Prop $st "heldInputState" $null)
  if ($null -ne $hi) {
    $hiOk = Get-Prop $hi "ok" $null
    $hiAvail = Get-Prop $hi "available" $null
    if (-not ($hiOk -is [bool] -and $hiOk -eq $true -and $hiAvail -is [bool] -and $hiAvail -eq $true)) {
      return [ordered]@{
        ok = $false
        available = $false
        heldCount = $null
        heldInputs = $null
        cleanupOk = $false
        unresolvedCount = $null
        observedAtMs = $nowMs
        source = [string](Get-Prop $hi "source" "unavailable")
        error = [string](Get-Prop $hi "error" "held_input_unavailable")
      }
    }
    $hcRaw = Get-Prop $hi "heldCount" $null
    if (-not (Test-StrictNonNegativeInt $hcRaw)) {
      return [ordered]@{
        ok = $false
        available = $false
        heldCount = $null
        heldInputs = $null
        cleanupOk = $false
        unresolvedCount = $null
        observedAtMs = $nowMs
        source = [string](Get-Prop $hi "source" "win32")
        error = "invalid_held_count"
      }
    }
    $hc = [int]$hcRaw
    $hList = @()
    if (Test-HasProp $hi "heldInputs") {
      $rawList = Get-RawProp $hi "heldInputs" $null
      if (-not (Test-IsListValue $rawList)) {
        return [ordered]@{
          ok = $false
          available = $false
          heldCount = $null
          heldInputs = $null
          cleanupOk = $false
          unresolvedCount = $null
          observedAtMs = $nowMs
          source = [string](Get-Prop $hi "source" "win32")
          error = "invalid_held_inputs_list"
        }
      }
      $hList = @($rawList)
      if ($hList.Count -ne $hc) {
        return [ordered]@{
          ok = $false
          available = $true
          heldCount = $hc
          heldInputs = $hList
          cleanupOk = $false
          unresolvedCount = $hList.Count
          observedAtMs = $nowMs
          source = [string](Get-Prop $hi "source" "win32")
          error = "contradictory_held_inputs_count"
        }
      }
    }
    $cleanupOk = $true
    if (Test-HasProp $hi "cleanupOk") {
      $cVal = Get-Prop $hi "cleanupOk" $null
      $cleanupOk = ($cVal -is [bool] -and $cVal -eq $true)
    }
    $unres = if (Test-HasProp $hi "unresolvedCount") { Get-Prop $hi "unresolvedCount" $null } else { $hc }
    [object[]]$failedRel = @()
    if (Test-HasProp $hi "failedReleases") {
      $rawF = Get-RawProp $hi "failedReleases" $null
      if (Test-IsListValue $rawF) { $failedRel = [object[]]@($rawF) }
    }
    return [ordered]@{
      ok = $true
      available = $true
      heldCount = $hc
      heldInputs = $hList
      cleanupOk = $cleanupOk
      unresolvedCount = $unres
      failedReleases = $failedRel
      observedAtMs = if (Test-StrictPositiveInt (Get-Prop $hi "observedAtMs" $null)) { [long](Get-Prop $hi "observedAtMs") } else { $nowMs }
      source = [string](Get-Prop $hi "source" "win32")
    }
  }

  # Top-level /v1/status representation (when nested heldInput is omitted)
  if (Test-HasProp $st "heldAvailable") {
    $availVal = Get-Prop $st "heldAvailable" $null
    if (-not ($availVal -is [bool] -and $availVal -eq $true)) {
      return [ordered]@{
        ok = $false
        available = $false
        heldCount = $null
        heldInputs = $null
        cleanupOk = $false
        unresolvedCount = $null
        observedAtMs = $nowMs
        source = "unavailable"
        error = "native_input_driver_unavailable"
      }
    }
  }
  if (-not (Test-HasProp $st "heldCount")) {
    return [ordered]@{
      ok = $false
      available = $false
      heldCount = $null
      heldInputs = $null
      cleanupOk = $false
      unresolvedCount = $null
      observedAtMs = $nowMs
      source = "unavailable"
      error = "missing_status_held_count"
    }
  }
  $topHc = Get-Prop $st "heldCount" $null
  if (-not (Test-StrictNonNegativeInt $topHc)) {
    return [ordered]@{
      ok = $false
      available = $false
      heldCount = $null
      heldInputs = $null
      cleanupOk = $false
      unresolvedCount = $null
      observedAtMs = $nowMs
      source = "unavailable"
      error = "invalid_status_held_count"
    }
  }
  $hcInt = [int]$topHc
  $topList = @()
  if (Test-HasProp $st "heldInputs") {
    $rawTopList = Get-RawProp $st "heldInputs" $null
    if (-not (Test-IsListValue $rawTopList)) {
      return [ordered]@{
        ok = $false
        available = $false
        heldCount = $null
        heldInputs = $null
        cleanupOk = $false
        unresolvedCount = $null
        observedAtMs = $nowMs
        source = "win32"
        error = "invalid_status_held_inputs"
      }
    }
    $topList = @($rawTopList)
    if ($topList.Count -ne $hcInt) {
      return [ordered]@{
        ok = $false
        available = $true
        heldCount = $hcInt
        heldInputs = $topList
        cleanupOk = $false
        unresolvedCount = $topList.Count
        observedAtMs = $nowMs
        source = "win32"
        error = "contradictory_held_inputs_count"
      }
    }
  }
  $ic = Get-Prop $st "inputCleanup" $null
  $cleanupOkTop = $true
  $failedTop = @()
  if ($null -ne $ic) {
    if ((Test-HasProp $ic "ok") -and (-not [bool](Get-Prop $ic "ok" $false))) { $cleanupOkTop = $false }
    if (Test-HasProp $ic "failed") { $failedTop = @(Get-RawProp $ic "failed" @()); if ($failedTop.Count -gt 0) { $cleanupOkTop = $false } }
  }
  return [ordered]@{
    ok = $true
    available = $true
    heldCount = $hcInt
    heldInputs = $topList
    cleanupOk = $cleanupOkTop
    unresolvedCount = ($hcInt + $failedTop.Count)
    failedReleases = $failedTop
    observedAtMs = $nowMs
    source = "win32"
  }
}

function Normalize-HeldInputObservation($raw) {
  $nowMs = [long][DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  if ($null -eq $raw) {
    return [ordered]@{
      ok = $false
      available = $false
      heldCount = $null
      heldInputs = $null
      cleanupOk = $false
      unresolvedCount = $null
      observedAtMs = $nowMs
      source = "unavailable"
      error = "missing_held_input_observation"
    }
  }
  if (Test-StrictNonNegativeInt $raw) {
    $n = [int]$raw
    [object[]]$simList = @()
    if ($n -gt 0) {
      $simList = [object[]]@(1..$n | ForEach-Object { "sim:$_" })
    }
    [object[]]$emptyFailed = @()
    return [ordered]@{
      ok = $true
      available = $true
      heldCount = $n
      heldInputs = $simList
      cleanupOk = $true
      unresolvedCount = $n
      failedReleases = $emptyFailed
      observedAtMs = $nowMs
      source = "simulated_int"
    }
  }
  if ($raw -is [hashtable] -or $raw -is [System.Collections.IDictionary] -or $raw -is [pscustomobject]) {
    if (Test-HasProp $raw "available") {
      return (ConvertTo-HeldInputObservationFromStatus ([ordered]@{ ok = $true; heldInput = $raw }))
    }
    return (ConvertTo-HeldInputObservationFromStatus $raw)
  }
  return [ordered]@{
    ok = $false
    available = $false
    heldCount = $null
    heldInputs = $null
    cleanupOk = $false
    unresolvedCount = $null
    observedAtMs = $nowMs
    source = "unavailable"
    error = "invalid_held_input_observation_type"
  }
}

function Test-VerifiedZeroHeldInput($after, $resp = $null, $stopResp = $null, $phaseStartMs = $null) {
  if (-not (Test-HasProp $after "heldCount")) {
    return @{ ok = $false; reason = "missing_held_count" }
  }
  $hcRaw = Get-Prop $after "heldCount" $null
  if ($null -eq $hcRaw) {
    if (Test-HasProp $after "heldInput") {
      $hiErr = [string](Get-Prop (Get-Prop $after "heldInput") "error" "")
      if (-not [string]::IsNullOrWhiteSpace($hiErr)) {
        return @{ ok = $false; reason = "held_input_status_unavailable"; detail = $hiErr }
      }
    }
    return @{ ok = $false; reason = "null_held_count" }
  }
  if (-not (Test-StrictNonNegativeInt $hcRaw)) {
    return @{ ok = $false; reason = "invalid_held_count" }
  }
  $hc = [long]$hcRaw

  if (Test-HasProp $after "heldInputs") {
    $topList = Get-RawProp $after "heldInputs" $null
    if ((-not (Test-IsListValue $topList)) -or (@($topList).Count -ne $hc)) {
      return @{ ok = $false; reason = "contradictory_held_input_evidence" }
    }
  }

  # Require full heldInput detail object — a bare heldCount integer without status detail cannot pass.
  if (-not (Test-HasProp $after "heldInput")) {
    return @{ ok = $false; reason = "missing_held_input_detail" }
  }
  $hi = Get-Prop $after "heldInput" $null
  if ($null -eq $hi -or $hi -is [string] -or $hi -is [bool] -or $hi -is [ValueType]) {
    return @{ ok = $false; reason = "missing_held_input_detail" }
  }
  $hiOk = Get-Prop $hi "ok" $null
  $hiAvail = Get-Prop $hi "available" $null
  if (-not ($hiOk -is [bool] -and $hiOk -eq $true -and $hiAvail -is [bool] -and $hiAvail -eq $true)) {
    return @{ ok = $false; reason = "held_input_status_unavailable" }
  }
  $hiCount = Get-Prop $hi "heldCount" $null
  if ((-not (Test-StrictNonNegativeInt $hiCount)) -or ([long]$hiCount -ne $hc)) {
    return @{ ok = $false; reason = "contradictory_held_input_evidence" }
  }
  if (-not (Test-HasProp $hi "heldInputs")) {
    return @{ ok = $false; reason = "missing_held_input_detail" }
  }
  $hiList = Get-RawProp $hi "heldInputs" $null
  if ((-not (Test-IsListValue $hiList)) -or (@($hiList).Count -ne $hc)) {
    return @{ ok = $false; reason = "contradictory_held_input_evidence" }
  }
  if (-not (Test-HasProp $hi "cleanupOk")) {
    return @{ ok = $false; reason = "missing_held_input_detail" }
  }
  $cOk = Get-Prop $hi "cleanupOk" $null
  if (-not ($cOk -is [bool] -and $cOk -eq $true)) {
    return @{ ok = $false; reason = "unresolved_input_release_failure" }
  }
  if (-not (Test-HasProp $hi "unresolvedCount")) {
    return @{ ok = $false; reason = "missing_held_input_detail" }
  }
  $unres = Get-Prop $hi "unresolvedCount" $null
  if ((-not (Test-StrictNonNegativeInt $unres)) -or ([long]$unres -ne 0)) {
    return @{ ok = $false; reason = "unresolved_input_release_failure" }
  }
  if (Test-HasProp $hi "failedReleases") {
    $fRel = Get-RawProp $hi "failedReleases" $null
    if ((-not (Test-IsListValue $fRel)) -or (@($fRel).Count -gt 0)) {
      return @{ ok = $false; reason = "unresolved_input_release_failure" }
    }
  }
  if ($null -ne $phaseStartMs -and (Test-StrictPositiveInt $phaseStartMs)) {
    $obsMs = Get-Prop $hi "observedAtMs" $null
    if (-not (Test-StrictPositiveInt $obsMs)) {
      return @{ ok = $false; reason = "missing_held_input_timestamp" }
    }
    if ([long]$obsMs -lt [long]$phaseStartMs) {
      return @{
        ok = $false
        reason = "stale_held_input_observation"
        observedAtMs = [long]$obsMs
        phaseStartMs = [long]$phaseStartMs
      }
    }
  }

  foreach ($cObj in @((Get-Prop $resp "cleanup" $null), (Get-Prop $stopResp "cleanup" $null))) {
    if ($null -ne $cObj) {
      if ((Test-HasProp $cObj "ok") -and (-not ([bool](Get-Prop $cObj "ok" $false)))) {
        return @{ ok = $false; reason = "unresolved_input_release_failure" }
      }
      if ((Test-HasProp $cObj "failed") -and (@(Get-Prop $cObj "failed" @()).Count -gt 0)) {
        return @{ ok = $false; reason = "unresolved_input_release_failure" }
      }
      if ((Test-HasProp $cObj "remaining") -and (@(Get-Prop $cObj "remaining" @()).Count -gt 0)) {
        return @{ ok = $false; reason = "unresolved_input_release_failure" }
      }
    }
  }

  if ($hc -ne 0) {
    return @{ ok = $false; reason = "held_input_not_released"; heldCount = $hc }
  }
  return @{ ok = $true; heldCount = 0 }
}

function New-PhaseResult([string]$id, [string]$verdict, [string]$reason, [hashtable]$details = @{}) {
  return [pscustomobject]@{
    id      = $id
    verdict = $verdict # PASS | FAIL | INCONCLUSIVE
    reason  = $reason
    details = $details
  }
}

function Test-FixtureIntegrity($phase, [string]$expectedFg = "A", [bool]$requireEditableFocus = $false, [bool]$requirePointerOnA = $false) {
  $fA = Get-Prop $phase "fixtureA"
  $fB = Get-Prop $phase "fixtureB"
  $expPid = Get-Prop $phase "expectedWorkerPid"
  $expHwndA = Get-Prop $phase "expectedHwndA"
  $expHwndB = Get-Prop $phase "expectedHwndB"

  if ($null -eq $fA -or $null -eq $fB) {
    return @{ ok = $false; verdict = "FAIL"; reason = "missing_fixture_metadata" }
  }
  if (-not [bool](Get-Prop $fA "exists" $false)) {
    return @{ ok = $false; verdict = "FAIL"; reason = "fixture_A_closed" }
  }
  if (-not [bool](Get-Prop $fB "exists" $false)) {
    return @{ ok = $false; verdict = "FAIL"; reason = "fixture_B_closed" }
  }
  if ($null -ne $expPid) {
    if ([long](Get-Prop $fA "pid" 0) -ne [long]$expPid -or [long](Get-Prop $fB "pid" 0) -ne [long]$expPid) {
      return @{ ok = $false; verdict = "FAIL"; reason = "fixture_pid_mismatch" }
    }
  }
  if ($null -ne $expHwndA -and [long](Get-Prop $fA "hwnd" 0) -ne [long]$expHwndA) {
    return @{ ok = $false; verdict = "FAIL"; reason = "fixture_A_hwnd_mismatch" }
  }
  if ($null -ne $expHwndB -and [long](Get-Prop $fB "hwnd" 0) -ne [long]$expHwndB) {
    return @{ ok = $false; verdict = "FAIL"; reason = "fixture_B_hwnd_mismatch" }
  }
  if ($expectedFg -eq "A") {
    if (-not [bool](Get-Prop $fA "isForeground" $false) -or [bool](Get-Prop $fB "isForeground" $false)) {
      return @{ ok = $false; verdict = "FAIL"; reason = "wrong_foreground_expected_A" }
    }
  }
  if ($expectedFg -eq "B") {
    if (-not [bool](Get-Prop $fB "isForeground" $false) -or [bool](Get-Prop $fA "isForeground" $false)) {
      return @{ ok = $false; verdict = "FAIL"; reason = "wrong_foreground_expected_B" }
    }
  }
  if (-not [bool](Get-Prop $fA "controlExists" $false)) {
    return @{ ok = $false; verdict = "FAIL"; reason = "fixture_A_control_missing" }
  }
  if ($requireEditableFocus -and -not [bool](Get-Prop $fA "editableFocused" $false)) {
    return @{ ok = $false; verdict = "FAIL"; reason = "editable_control_not_focused" }
  }
  if ($requirePointerOnA) {
    $ptr = Get-Prop $phase "pointer"
    if ($null -eq $ptr) {
      return @{ ok = $false; verdict = "FAIL"; reason = "missing_pointer_evidence" }
    }
    $root = [long](Get-Prop $ptr "rootHwnd" 0)
    $hwnd = [long](Get-Prop $ptr "hwnd" 0)
    $targetA = [long](Get-Prop $fA "hwnd" 0)
    if ($root -ne $targetA -and $hwnd -ne $targetA) {
      return @{ ok = $false; verdict = "FAIL"; reason = "pointer_not_over_fixture_A" }
    }
  }
  return @{ ok = $true }
}

function Test-BeforeAfterFieldsPresent($before, $after) {
  foreach ($field in @("textA", "textB", "clicksA", "clicksB", "scrollY_A", "scrollY_B")) {
    if ((-not (Test-HasProp $before $field)) -or (-not (Test-HasProp $after $field))) {
      return @{ ok = $false; reason = "missing_before_or_after_state" }
    }
  }
  return @{ ok = $true }
}

function Get-RequiredPhaseEvents($phase, [string]$propName) {
  if (-not (Test-HasProp $phase $propName)) {
    return @{ ok = $false; events = $null }
  }
  $raw = Get-RawProp $phase $propName $null
  if (-not (Test-IsListValue $raw)) {
    return @{ ok = $false; events = $null }
  }
  return @{ ok = $true; events = @($raw) }
}

function Get-EventText($ev) {
  if ($ev -is [string]) { return $ev }
  $t = Get-Prop $ev "text"
  if ($null -ne $t) { return [string]$t }
  $k = Get-Prop $ev "kind"
  if ($null -ne $k) { return [string]$k }
  return [string]$ev
}

function Filter-EventsInPhaseWindow($phase, $evs) {
  $startMs = Get-Prop $phase "startMs"
  $endMs = Get-Prop $phase "endMs"
  if ($null -eq $startMs -or $null -eq $endMs) { return @($evs) }
  $out = @()
  foreach ($ev in @($evs)) {
    if ($ev -is [string] -or -not (Test-HasProp $ev "tsMs")) {
      $out += $ev
    } else {
      $ts = [double](Get-Prop $ev "tsMs")
      if ($ts -ge [double]$startMs -and $ts -le [double]$endMs) {
        $out += $ev
      }
    }
  }
  return $out
}

function Count-OutOfWindowEvents($phase, $evs) {
  $startMs = Get-Prop $phase "startMs"
  $endMs = Get-Prop $phase "endMs"
  if ($null -eq $startMs -or $null -eq $endMs) { return 0 }
  $count = 0
  foreach ($ev in @($evs)) {
    if ($ev -isnot [string] -and (Test-HasProp $ev "tsMs")) {
      $ts = [double](Get-Prop $ev "tsMs")
      if ($ts -lt [double]$startMs -or $ts -gt [double]$endMs) {
        $count++
      }
    }
  }
  return $count
}

function Test-HasUnauthorizedEvent($events) {
  foreach ($ev in @($events)) {
    $txt = Get-EventText $ev
    if ($txt -match "^(TEXT |CLICK |WHEEL |SCROLL )") {
      return $true
    }
  }
  return $false
}

function Test-CorrelatedCancellationOutcome($phase, $resp, $stopResp) {
  if ($null -eq $resp) {
    return @{ ok = $false; verdict = "FAIL"; reason = "missing_command_response" }
  }
  if ([bool](Get-Prop $resp "ok" $false)) {
    return @{ ok = $false; verdict = "FAIL"; reason = "cancelled_operation_reported_success" }
  }
  if ([bool](Get-Prop $resp "cancelledBeforeExecution" $false) -or ([string](Get-Prop $resp "error" "") -ceq "cancelled_by_stop")) {
    return @{ ok = $false; verdict = "INCONCLUSIVE"; reason = "cancelled_before_execution" }
  }

  $cancelledFlag = [bool](Get-Prop $resp "cancelled" $false)
  $err = [string](Get-Prop $resp "error" "")
  if (-not [string]::IsNullOrWhiteSpace($err)) {
    if ($script:ALLOWED_CANCELLATION_ERRORS -notcontains $err) {
      return @{ ok = $false; verdict = "FAIL"; reason = "unrelated_or_unrecognized_cancellation_error"; error = $err }
    }
  } elseif (-not $cancelledFlag) {
    return @{ ok = $false; verdict = "FAIL"; reason = "missing_authoritative_cancellation_outcome" }
  }

  $expectedOpId = [string](Get-Prop $phase "operationId" "")
  if ([string]::IsNullOrWhiteSpace($expectedOpId)) {
    return @{ ok = $false; verdict = "FAIL"; reason = "missing_expected_operation_id" }
  }

  $respOpId = [string](Get-Prop $resp "operationId" "")
  if ([string]::IsNullOrWhiteSpace($respOpId)) {
    return @{ ok = $false; verdict = "FAIL"; reason = "missing_operation_response_id" }
  }
  if ($expectedOpId -cne $respOpId) {
    return @{ ok = $false; verdict = "FAIL"; reason = "operation_id_mismatch" }
  }

  # Require explicit affected-operation correlation fields on stopResponse
  if (-not (Test-HasProp $stopResp "requestedOperationAffected")) {
    return @{ ok = $false; verdict = "FAIL"; reason = "missing_stop_affected_operation_fields" }
  }
  $reqAff = Get-Prop $stopResp "requestedOperationAffected" $null
  if (-not ($reqAff -is [bool] -and $reqAff -eq $true)) {
    return @{ ok = $false; verdict = "FAIL"; reason = "stop_did_not_affect_target_operation" }
  }
  if (-not (Test-HasProp $stopResp "affectedOperationIds")) {
    return @{ ok = $false; verdict = "FAIL"; reason = "missing_stop_affected_operation_fields" }
  }
  $affList = Get-RawProp $stopResp "affectedOperationIds" $null
  if ((-not (Test-IsListValue $affList)) -or (@($affList) -notcontains $expectedOpId)) {
    return @{ ok = $false; verdict = "FAIL"; reason = "operation_not_in_stop_affected_set" }
  }

  $stopOpId = [string](Get-Prop $stopResp "operationId" "")
  if ([string]::IsNullOrWhiteSpace($stopOpId)) {
    return @{ ok = $false; verdict = "FAIL"; reason = "missing_stop_operation_correlation" }
  }
  if ($expectedOpId -cne $stopOpId) {
    return @{ ok = $false; verdict = "FAIL"; reason = "stop_operation_id_mismatch" }
  }

  if (-not (Test-HasProp $stopResp "cancelEpoch")) {
    return @{ ok = $false; verdict = "FAIL"; reason = "missing_stop_cancel_epoch" }
  }
  if (-not (Test-HasProp $resp "cancelEpoch")) {
    return @{ ok = $false; verdict = "FAIL"; reason = "missing_response_cancel_epoch" }
  }
  $stopEpoch = Get-Prop $stopResp "cancelEpoch" $null
  $respEpoch = Get-Prop $resp "cancelEpoch" $null
  if ((-not (Test-StrictPositiveInt $stopEpoch)) -or (-not (Test-StrictPositiveInt $respEpoch))) {
    return @{ ok = $false; verdict = "FAIL"; reason = "invalid_cancel_epoch" }
  }
  if ([long]$stopEpoch -ne [long]$respEpoch) {
    return @{ ok = $false; verdict = "FAIL"; reason = "cancel_epoch_mismatch" }
  }

  return @{ ok = $true; error = $err; cancelled = $cancelledFlag; cancelEpoch = [long]$respEpoch }
}

function Evaluate-Phase($phase) {
  if ($null -eq $phase) {
    return New-PhaseResult "unknown" "FAIL" "malformed_phase_null"
  }
  $id = [string](Get-Prop $phase "id" "")
  if ([string]::IsNullOrWhiteSpace($id)) {
    return New-PhaseResult "unknown" "FAIL" "missing_phase_id"
  }
  $before = Get-Prop $phase "before"
  $after = Get-Prop $phase "after"
  if ($null -eq $before -or $null -eq $after) {
    return New-PhaseResult $id "FAIL" "missing_before_or_after_state"
  }
  $stateFieldsCheck = Test-BeforeAfterFieldsPresent $before $after
  if (-not $stateFieldsCheck.ok) {
    return New-PhaseResult $id "FAIL" $stateFieldsCheck.reason
  }
  $resp = Get-Prop $phase "response"
  if ($null -eq $resp) {
    return New-PhaseResult $id "FAIL" "missing_command_response"
  }

  $evARes = Get-RequiredPhaseEvents $phase "eventsA"
  $evBRes = Get-RequiredPhaseEvents $phase "eventsB"
  if (-not $evARes.ok -or -not $evBRes.ok) {
    return New-PhaseResult $id "FAIL" "missing_phase_events"
  }

  $eventsA = Filter-EventsInPhaseWindow $phase $evARes.events
  $eventsB = Filter-EventsInPhaseWindow $phase $evBRes.events
  $staleEventsA = Count-OutOfWindowEvents $phase $evARes.events

  switch ($id) {
    "type_hello" {
      $fi = Test-FixtureIntegrity $phase -expectedFg "A" -requireEditableFocus $true -requirePointerOnA $false
      if (-not $fi.ok) { return New-PhaseResult $id $fi.verdict $fi.reason }
      if (-not [bool](Get-Prop $resp "ok" $false)) { return New-PhaseResult $id "FAIL" "bridge_response_not_ok" }
      $expectedText = [string](Get-Prop $phase "expectedText" "hello")
      $textA = [string](Get-Prop $after "textA" "")
      $textB = [string](Get-Prop $after "textB" "")
      if ($textA -cne $expectedText) {
        return New-PhaseResult $id "FAIL" "text_mismatch_in_A" @{ expected = $expectedText; actual = $textA }
      }
      $evTextsA = @($eventsA | ForEach-Object { Get-EventText $_ })
      if (-not ($evTextsA | Where-Object { $_ -ceq "TEXT value=$expectedText" })) {
        return New-PhaseResult $id "FAIL" "missing_text_event_in_phase"
      }
      if ($evTextsA | Where-Object { $_ -match "^TEXT value=" -and $_ -notmatch "^TEXT value=$([regex]::Escape($expectedText))$" -and $expectedText -notlike ("*" + ($_ -replace '^TEXT value=','') + "*") }) {
        return New-PhaseResult $id "FAIL" "unexpected_text_in_A"
      }
      if ($textB.Length -gt 0 -or (Test-HasUnauthorizedEvent $eventsB)) {
        return New-PhaseResult $id "FAIL" "unexpected_effect_in_B"
      }
      $tw = Get-Prop $resp "targetedWindow"
      if ($null -eq $tw -or [long](Get-Prop $tw "hwnd" 0) -ne [long](Get-Prop (Get-Prop $phase "fixtureA") "hwnd" -1)) {
        return New-PhaseResult $id "FAIL" "targeted_window_mismatch"
      }
      return New-PhaseResult $id "PASS" "exact_text_observed_in_A_zero_in_B" @{ textA = $textA }
    }

    "click_button" {
      $fi = Test-FixtureIntegrity $phase -expectedFg "A" -requireEditableFocus $false -requirePointerOnA $true
      if (-not $fi.ok) { return New-PhaseResult $id $fi.verdict $fi.reason }
      if (-not [bool](Get-Prop $resp "ok" $false)) { return New-PhaseResult $id "FAIL" "bridge_response_not_ok" }
      $delta = [int](Get-Prop $after "clicksA") - [int](Get-Prop $before "clicksA")
      $clickEvents = @($eventsA | ForEach-Object { Get-EventText $_ } | Where-Object { $_ -match "^CLICK " })
      if ($delta -ne 1) {
        return New-PhaseResult $id "FAIL" "click_count_delta_not_one" @{ delta = $delta }
      }
      if ($clickEvents.Count -ne 1) {
        return New-PhaseResult $id "FAIL" "click_event_count_not_one" @{ count = $clickEvents.Count; staleExcluded = $staleEventsA }
      }
      if ((Test-HasUnauthorizedEvent $eventsB) -or ([int](Get-Prop $after "clicksB") -ne [int](Get-Prop $before "clicksB"))) {
        return New-PhaseResult $id "FAIL" "unexpected_effect_in_B"
      }
      if ([string](Get-Prop $after "textA" "") -cne [string](Get-Prop $before "textA" "")) {
        return New-PhaseResult $id "FAIL" "unexpected_text_change_in_A"
      }
      return New-PhaseResult $id "PASS" "exactly_one_click_in_phase" @{ delta = $delta }
    }

    "scroll_panel" {
      $fi = Test-FixtureIntegrity $phase -expectedFg "A" -requireEditableFocus $false -requirePointerOnA $true
      if (-not $fi.ok) { return New-PhaseResult $id $fi.verdict $fi.reason }
      if (-not [bool](Get-Prop $resp "ok" $false)) { return New-PhaseResult $id "FAIL" "bridge_response_not_ok" }
      $dir = [string](Get-Prop $phase "direction" "down")
      $yBefore = [int](Get-Prop $before "scrollY_A")
      $yAfter = [int](Get-Prop $after "scrollY_A")
      $delta = $yAfter - $yBefore
      if ($delta -eq 0) {
        return New-PhaseResult $id "FAIL" "wheel_without_scroll_movement" @{ before = $yBefore; after = $yAfter }
      }
      if ($dir -eq "down" -and $delta -lt 0) {
        return New-PhaseResult $id "FAIL" "scrolled_wrong_direction" @{ direction = $dir; delta = $delta }
      }
      if ($dir -eq "up" -and $delta -gt 0) {
        return New-PhaseResult $id "FAIL" "scrolled_wrong_direction" @{ direction = $dir; delta = $delta }
      }
      if ((Test-HasUnauthorizedEvent $eventsB) -or ([int](Get-Prop $after "scrollY_B") -ne [int](Get-Prop $before "scrollY_B"))) {
        return New-PhaseResult $id "FAIL" "unexpected_effect_in_B"
      }
      return New-PhaseResult $id "PASS" "scroll_position_moved_expected_direction" @{ delta = $delta; direction = $dir }
    }

    "named_activation" {
      $fi = Test-FixtureIntegrity $phase -expectedFg "A" -requireEditableFocus $false -requirePointerOnA $false
      if (-not $fi.ok) { return New-PhaseResult $id $fi.verdict $fi.reason }
      if (-not [bool](Get-Prop $resp "ok" $false)) { return New-PhaseResult $id "FAIL" "bridge_response_not_ok" }
      $delta = [int](Get-Prop $after "clicksA") - [int](Get-Prop $before "clicksA")
      $clickEvents = @($eventsA | ForEach-Object { Get-EventText $_ } | Where-Object { $_ -match "^CLICK " })
      if ($delta -ne 1) {
        return New-PhaseResult $id "FAIL" "named_activation_delta_not_one" @{ delta = $delta }
      }
      if ($clickEvents.Count -ne 1) {
        return New-PhaseResult $id "FAIL" "named_activation_event_count_not_one" @{ count = $clickEvents.Count; staleExcluded = $staleEventsA }
      }
      if ((Test-HasUnauthorizedEvent $eventsB) -or ([int](Get-Prop $after "clicksB") -ne [int](Get-Prop $before "clicksB"))) {
        return New-PhaseResult $id "FAIL" "unexpected_effect_in_B"
      }
      return New-PhaseResult $id "PASS" "exactly_one_named_activation_in_phase" @{ delta = $delta }
    }

    "changed_window_rejection" {
      $fi = Test-FixtureIntegrity $phase -expectedFg "B" -requireEditableFocus $false -requirePointerOnA $false
      if (-not $fi.ok) { return New-PhaseResult $id $fi.verdict $fi.reason }
      if ([bool](Get-Prop $resp "ok" $true)) {
        return New-PhaseResult $id "FAIL" "stale_request_was_not_rejected"
      }
      $err = [string](Get-Prop $resp "error" "")
      if ($script:ALLOWED_DESTINATION_ERRORS -notcontains $err) {
        return New-PhaseResult $id "FAIL" "unrelated_rejection_error" @{ error = $err }
      }
      if (
        ([string](Get-Prop $after "textA" "") -cne [string](Get-Prop $before "textA" "")) -or
        ([int](Get-Prop $after "clicksA") -ne [int](Get-Prop $before "clicksA")) -or
        ([int](Get-Prop $after "scrollY_A") -ne [int](Get-Prop $before "scrollY_A")) -or
        (Test-HasUnauthorizedEvent $eventsA)
      ) {
        return New-PhaseResult $id "FAIL" "unauthorized_effect_in_A"
      }
      if (
        ([string](Get-Prop $after "textB" "") -cne [string](Get-Prop $before "textB" "")) -or
        ([int](Get-Prop $after "clicksB") -ne [int](Get-Prop $before "clicksB")) -or
        ([int](Get-Prop $after "scrollY_B") -ne [int](Get-Prop $before "scrollY_B")) -or
        (Test-HasUnauthorizedEvent $eventsB)
      ) {
        return New-PhaseResult $id "FAIL" "unauthorized_effect_in_B"
      }
      return New-PhaseResult $id "PASS" "rejected_with_destination_error_and_zero_effects" @{ error = $err }
    }

    "cancel_long_typing" {
      $fi = Test-FixtureIntegrity $phase -expectedFg "A" -requireEditableFocus $true -requirePointerOnA $false
      if (-not $fi.ok) { return New-PhaseResult $id $fi.verdict $fi.reason }
      $stopResp = Get-Prop $phase "stopResponse"
      if ($null -eq $stopResp -or -not [bool](Get-Prop $stopResp "ok" $false)) {
        return New-PhaseResult $id "FAIL" "missing_or_failed_stop_response"
      }
      $payload = [string](Get-Prop $phase "payload" "")
      if ([string]::IsNullOrEmpty($payload)) {
        return New-PhaseResult $id "FAIL" "missing_payload_metadata"
      }
      $preStopText = [string](Get-Prop $phase "preStopTextA" "")
      if ($preStopText.Length -eq 0) {
        return New-PhaseResult $id "INCONCLUSIVE" "cancellation_sent_before_typing_started"
      }
      if ($preStopText.Length -ge $payload.Length) {
        return New-PhaseResult $id "INCONCLUSIVE" "typing_completed_before_cancellation"
      }
      if (-not $payload.StartsWith($preStopText)) {
        return New-PhaseResult $id "FAIL" "invalid_pre_stop_prefix" @{ preStopLen = $preStopText.Length }
      }

      # Require independent post-cancellation observation AND separate later settled observation (no defaults!)
      if (-not (Test-HasProp $phase "postCancelTextA")) {
        return New-PhaseResult $id "FAIL" "missing_post_cancel_text_observation"
      }
      $rawPostCancelText = Get-Prop $phase "postCancelTextA" $null
      if (($null -eq $rawPostCancelText) -or ($rawPostCancelText -isnot [string])) {
        return New-PhaseResult $id "FAIL" "missing_post_cancel_text_observation"
      }
      $postCancelText = [string]$rawPostCancelText

      $postEvARes = Get-RequiredPhaseEvents $phase "postCancelEventsA"
      if (-not $postEvARes.ok) {
        return New-PhaseResult $id "FAIL" "missing_post_cancel_events_observation"
      }
      $postEvsA = $postEvARes.events

      if (-not (Test-HasProp $phase "settledObservation")) {
        return New-PhaseResult $id "FAIL" "missing_settled_observation"
      }
      $settledObs = Get-Prop $phase "settledObservation" $null
      if ($null -eq $settledObs) {
        return New-PhaseResult $id "FAIL" "missing_settled_observation"
      }
      $evCollected = Get-Prop $settledObs "eventsCollected" $null
      if (-not ($evCollected -is [bool] -and $evCollected -eq $true)) {
        return New-PhaseResult $id "FAIL" "settled_events_collection_unavailable"
      }
      $afterObsTs = Get-Prop $phase "afterObserveTsMs" $null
      $settledObsTs = Get-Prop $settledObs "observedAtMs" (Get-Prop $phase "postCancelObserveTsMs" $null)
      if ((-not (Test-StrictPositiveInt $afterObsTs)) -or (-not (Test-StrictPositiveInt $settledObsTs))) {
        return New-PhaseResult $id "FAIL" "missing_stability_timestamps"
      }
      if ([long]$settledObsTs -le [long]$afterObsTs) {
        return New-PhaseResult $id "FAIL" "stale_or_reused_settled_observation" @{
          afterObserveTsMs = [long]$afterObsTs
          settledObserveTsMs = [long]$settledObsTs
        }
      }
      $afterReqId = [string](Get-Prop $phase "afterObservationId" "")
      $settledReqId = [string](Get-Prop $settledObs "requestId" "")
      if ((-not [string]::IsNullOrWhiteSpace($afterReqId)) -and (-not [string]::IsNullOrWhiteSpace($settledReqId)) -and ($afterReqId -ceq $settledReqId)) {
        return New-PhaseResult $id "FAIL" "reused_settled_observation_id"
      }
      if ((-not (Test-HasProp $settledObs "textA")) -or ([string](Get-Prop $settledObs "textA" "") -cne $postCancelText)) {
        return New-PhaseResult $id "FAIL" "inconsistent_settled_text_observation"
      }

      $afterText = [string](Get-Prop $after "textA" "")
      if ($afterText.Length -ge $payload.Length) {
        return New-PhaseResult $id "FAIL" "full_payload_delivered_despite_cancel" @{ len = $afterText.Length; payloadLen = $payload.Length }
      }
      if ($afterText.Length -eq 0 -or $postCancelText.Length -eq 0) {
        return New-PhaseResult $id "INCONCLUSIVE" "empty_prefix_after_cancel"
      }
      if (-not $payload.StartsWith($afterText)) {
        return New-PhaseResult $id "FAIL" "invalid_partial_prefix" @{ afterLen = $afterText.Length }
      }
      if ($postCancelText -cne $afterText -or -not ($payload.StartsWith($postCancelText))) {
        return New-PhaseResult $id "FAIL" "typing_continued_after_cancel" @{ afterLen = $afterText.Length; postCancelLen = $postCancelText.Length }
      }
      if (Test-HasUnauthorizedEvent $postEvsA) {
        return New-PhaseResult $id "FAIL" "unexpected_events_after_cancel_in_A"
      }

      # Check Window B both during execution AND during post-cancellation settle window
      $postEvsB = @()
      if (Test-HasProp $phase "postCancelEventsB") {
        $postEvBRes = Get-RequiredPhaseEvents $phase "postCancelEventsB"
        if (-not $postEvBRes.ok) {
          return New-PhaseResult $id "FAIL" "missing_post_cancel_events_B"
        }
        $postEvsB = $postEvBRes.events
      }
      $settledTextB = if (Test-HasProp $settledObs "textB") { [string](Get-Prop $settledObs "textB" "") } else { [string](Get-Prop $after "textB" "") }
      $settledClicksB = if (Test-HasProp $settledObs "clicksB") { [int](Get-Prop $settledObs "clicksB" 0) } else { [int](Get-Prop $after "clicksB" 0) }
      $settledScrollB = if (Test-HasProp $settledObs "scrollY_B") { [int](Get-Prop $settledObs "scrollY_B" 0) } else { [int](Get-Prop $after "scrollY_B" 0) }
      if (
        (Test-HasUnauthorizedEvent $eventsB) -or
        (Test-HasUnauthorizedEvent $postEvsB) -or
        ([string](Get-Prop $after "textB" "") -cne [string](Get-Prop $before "textB" "")) -or
        ($settledTextB -cne [string](Get-Prop $before "textB" "")) -or
        ($settledClicksB -ne [int](Get-Prop $before "clicksB")) -or
        ($settledScrollB -ne [int](Get-Prop $before "scrollY_B"))
      ) {
        return New-PhaseResult $id "FAIL" "unexpected_effect_in_B"
      }
      if (
        ([int](Get-Prop $after "clicksA") -ne [int](Get-Prop $before "clicksA")) -or
        ([int](Get-Prop $after "scrollY_A") -ne [int](Get-Prop $before "scrollY_A"))
      ) {
        return New-PhaseResult $id "FAIL" "unexpected_non_typing_effect_in_A"
      }

      # Require explicit measured zero held input with full fresh detail and zero unresolved release failures
      $phaseStartMs = Get-Prop $phase "startMs" $null
      $heldCheck = Test-VerifiedZeroHeldInput $after $resp $stopResp $phaseStartMs
      if (-not $heldCheck.ok) {
        return New-PhaseResult $id "FAIL" $heldCheck.reason
      }

      # Require authoritative correlated cancellation outcome
      $corr = Test-CorrelatedCancellationOutcome $phase $resp $stopResp
      if (-not $corr.ok) {
        $v = if ($corr.verdict) { $corr.verdict } else { "FAIL" }
        return New-PhaseResult $id $v $corr.reason @{ error = (Get-Prop $resp "error" "") }
      }

      return New-PhaseResult $id "PASS" "partial_prefix_stopped_cleanly_zero_held" @{
        prefixLen = $postCancelText.Length
        payloadLen = $payload.Length
        cancellationError = $corr.error
        cancelEpoch = $corr.cancelEpoch
      }
    }

    default {
      return New-PhaseResult $id "FAIL" "unknown_phase_id"
    }
  }
}

function Evaluate-LiveEvidence($evidence) {
  $required = @("type_hello", "click_button", "scroll_panel", "named_activation", "changed_window_rejection", "cancel_long_typing")
  if ($null -eq $evidence) {
    return [pscustomobject]@{ overall = "FAIL"; reason = "null_evidence"; results = @() }
  }
  $phases = Get-Prop $evidence "phases"
  if ($null -eq $phases -or @($phases).Count -eq 0) {
    return [pscustomobject]@{ overall = "FAIL"; reason = "no_phases"; results = @() }
  }
  $results = @()
  $seen = @{}
  foreach ($p in @($phases)) {
    $r = Evaluate-Phase $p
    $results += $r
    $seen[$r.id] = $r.verdict
  }
  foreach ($req in $required) {
    if (-not $seen.ContainsKey($req)) {
      $results += New-PhaseResult $req "FAIL" "missing_required_phase"
    }
  }
  $hasFail = [bool]($results | Where-Object { $_.verdict -eq "FAIL" })
  $hasInc = [bool]($results | Where-Object { $_.verdict -eq "INCONCLUSIVE" })
  $overall = if ($hasFail) { "FAIL" } elseif ($hasInc) { "INCONCLUSIVE" } else { "PASS" }
  return [pscustomobject]@{
    overall = $overall
    results = $results
  }
}

if (-not [string]::IsNullOrWhiteSpace($EvidencePath)) {
  if (-not (Test-Path $EvidencePath)) {
    throw "Evidence file not found: $EvidencePath"
  }
  $ev = Get-Content $EvidencePath -Raw | ConvertFrom-Json
  $report = Evaluate-LiveEvidence $ev
  $json = $report | ConvertTo-Json -Depth 8
  if (-not [string]::IsNullOrWhiteSpace($OutputJsonPath)) {
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($OutputJsonPath, $json, $utf8NoBom)
  }
  Write-Output $json
  if ($report.overall -ne "PASS") { exit 1 }
  exit 0
}
