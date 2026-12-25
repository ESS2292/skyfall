<#
.SYNOPSIS
  Deterministic, independently callable result evaluator for Skyfall live target-binding tests.
.DESCRIPTION
  Evaluates structured per-phase fixture evidence (events, before/after state, foreground/PID checks,
  bridge responses, stop responses) and returns PASS, FAIL, or INCONCLUSIVE per check and overall.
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

# Authoritative cancellation error codes emitted by Skyfall production bridge, executor,
# text-composer, and task-queue cancellation paths.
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

function Test-HasProp($obj, [string]$name) {
  if ($null -eq $obj) { return $false }
  if ($obj -is [hashtable] -or $obj -is [System.Collections.IDictionary]) {
    return $obj.Contains($name)
  }
  return ($null -ne $obj.PSObject.Properties[$name])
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

function Get-PhaseEvents($phase, [string]$propName) {
  $raw = Get-Prop $phase $propName @()
  if ($null -eq $raw) { return @() }
  return @($raw)
}

function Get-EventText($ev) {
  if ($ev -is [string]) { return $ev }
  $t = Get-Prop $ev "text"
  if ($null -ne $t) { return [string]$t }
  $k = Get-Prop $ev "kind"
  if ($null -ne $k) { return [string]$k }
  return [string]$ev
}

function Filter-EventsInPhaseWindow($phase, [string]$propName) {
  $evs = Get-PhaseEvents $phase $propName
  $startMs = Get-Prop $phase "startMs"
  $endMs = Get-Prop $phase "endMs"
  if ($null -eq $startMs -or $null -eq $endMs) { return $evs }
  $out = @()
  foreach ($ev in $evs) {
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

function Count-OutOfWindowEvents($phase, [string]$propName) {
  $evs = Get-PhaseEvents $phase $propName
  $startMs = Get-Prop $phase "startMs"
  $endMs = Get-Prop $phase "endMs"
  if ($null -eq $startMs -or $null -eq $endMs) { return 0 }
  $count = 0
  foreach ($ev in $evs) {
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
    return @{ ok = $false; reason = "missing_command_response" }
  }
  if ([bool](Get-Prop $resp "ok" $false)) {
    return @{ ok = $false; reason = "cancelled_operation_reported_success" }
  }
  $cancelledFlag = [bool](Get-Prop $resp "cancelled" $false)
  $err = [string](Get-Prop $resp "error" "")
  if (-not [string]::IsNullOrWhiteSpace($err)) {
    if ($script:ALLOWED_CANCELLATION_ERRORS -notcontains $err) {
      return @{ ok = $false; reason = "unrelated_or_unrecognized_cancellation_error"; error = $err }
    }
  } elseif (-not $cancelledFlag) {
    return @{ ok = $false; reason = "missing_authoritative_cancellation_outcome" }
  }

  $expectedOpId = [string](Get-Prop $phase "operationId" "")
  $respOpId = [string](Get-Prop $resp "operationId" "")
  $stopOpId = [string](Get-Prop $stopResp "operationId" "")
  if (-not [string]::IsNullOrWhiteSpace($expectedOpId)) {
    if (-not [string]::IsNullOrWhiteSpace($respOpId) -and ($expectedOpId -cne $respOpId)) {
      return @{ ok = $false; reason = "operation_id_mismatch" }
    }
    if (-not [string]::IsNullOrWhiteSpace($stopOpId) -and ($expectedOpId -cne $stopOpId)) {
      return @{ ok = $false; reason = "stop_operation_id_mismatch" }
    }
  } elseif (-not [string]::IsNullOrWhiteSpace($respOpId) -and -not [string]::IsNullOrWhiteSpace($stopOpId)) {
    if ($respOpId -cne $stopOpId) {
      return @{ ok = $false; reason = "operation_id_mismatch" }
    }
  }

  $stopEpoch = Get-Prop $stopResp "cancelEpoch" $null
  $respEpoch = Get-Prop $resp "cancelEpoch" $null
  if ($null -ne $stopEpoch -and $null -ne $respEpoch) {
    if ([long]$stopEpoch -ne [long]$respEpoch) {
      return @{ ok = $false; reason = "cancel_epoch_mismatch" }
    }
  }

  return @{ ok = $true; error = $err; cancelled = $cancelledFlag }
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
  $resp = Get-Prop $phase "response"
  if ($null -eq $resp) {
    return New-PhaseResult $id "FAIL" "missing_command_response"
  }

  $eventsA = Filter-EventsInPhaseWindow $phase "eventsA"
  $eventsB = Filter-EventsInPhaseWindow $phase "eventsB"
  $staleEventsA = Count-OutOfWindowEvents $phase "eventsA"
  $staleEventsB = Count-OutOfWindowEvents $phase "eventsB"
  if ($staleEventsA -gt 0 -or $staleEventsB -gt 0) {
    # Note: we strictly exclude out-of-window events from satisfying the phase.
  }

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
      $delta = [int](Get-Prop $after "clicksA" 0) - [int](Get-Prop $before "clicksA" 0)
      $clickEvents = @($eventsA | ForEach-Object { Get-EventText $_ } | Where-Object { $_ -match "^CLICK " })
      if ($delta -ne 1) {
        return New-PhaseResult $id "FAIL" "click_count_delta_not_one" @{ delta = $delta }
      }
      if ($clickEvents.Count -ne 1) {
        return New-PhaseResult $id "FAIL" "click_event_count_not_one" @{ count = $clickEvents.Count; staleExcluded = $staleEventsA }
      }
      if (Test-HasUnauthorizedEvent $eventsB) {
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
      $yBefore = [int](Get-Prop $before "scrollY_A" 0)
      $yAfter = [int](Get-Prop $after "scrollY_A" 0)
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
      if (Test-HasUnauthorizedEvent $eventsB) {
        return New-PhaseResult $id "FAIL" "unexpected_effect_in_B"
      }
      return New-PhaseResult $id "PASS" "scroll_position_moved_expected_direction" @{ delta = $delta; direction = $dir }
    }

    "named_activation" {
      $fi = Test-FixtureIntegrity $phase -expectedFg "A" -requireEditableFocus $false -requirePointerOnA $false
      if (-not $fi.ok) { return New-PhaseResult $id $fi.verdict $fi.reason }
      if (-not [bool](Get-Prop $resp "ok" $false)) { return New-PhaseResult $id "FAIL" "bridge_response_not_ok" }
      $delta = [int](Get-Prop $after "clicksA" 0) - [int](Get-Prop $before "clicksA" 0)
      $clickEvents = @($eventsA | ForEach-Object { Get-EventText $_ } | Where-Object { $_ -match "^CLICK " })
      if ($delta -ne 1) {
        return New-PhaseResult $id "FAIL" "named_activation_delta_not_one" @{ delta = $delta }
      }
      if ($clickEvents.Count -ne 1) {
        return New-PhaseResult $id "FAIL" "named_activation_event_count_not_one" @{ count = $clickEvents.Count; staleExcluded = $staleEventsA }
      }
      if (Test-HasUnauthorizedEvent $eventsB) {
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
      if ([string](Get-Prop $after "textA" "") -cne [string](Get-Prop $before "textA" "") -or (Test-HasUnauthorizedEvent $eventsA)) {
        return New-PhaseResult $id "FAIL" "unauthorized_effect_in_A"
      }
      if ([string](Get-Prop $after "textB" "") -cne [string](Get-Prop $before "textB" "") -or (Test-HasUnauthorizedEvent $eventsB)) {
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
      $afterText = [string](Get-Prop $after "textA" "")
      $postCancelText = [string](Get-Prop $phase "postCancelTextA" $afterText)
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
      $postEvs = Get-PhaseEvents $phase "postCancelEventsA"
      if ($postEvs | Where-Object { (Get-EventText $_) -match "^TEXT " }) {
        return New-PhaseResult $id "FAIL" "text_events_arrived_after_cancel"
      }
      if (Test-HasUnauthorizedEvent $eventsB -or [string](Get-Prop $after "textB" "") -cne [string](Get-Prop $before "textB" "")) {
        return New-PhaseResult $id "FAIL" "unexpected_effect_in_B"
      }
      $held = [int](Get-Prop $after "heldCount" 0)
      if ($held -ne 0) {
        return New-PhaseResult $id "FAIL" "held_input_not_released" @{ heldCount = $held }
      }
      $corr = Test-CorrelatedCancellationOutcome $phase $resp $stopResp
      if (-not $corr.ok) {
        return New-PhaseResult $id "FAIL" $corr.reason @{ error = (Get-Prop $resp "error" "") }
      }
      return New-PhaseResult $id "PASS" "partial_prefix_stopped_cleanly_zero_held" @{
        prefixLen = $postCancelText.Length
        payloadLen = $payload.Length
        cancellationError = $corr.error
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
