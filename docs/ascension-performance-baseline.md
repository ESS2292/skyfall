# Skyfall — Project Ascension Performance Baseline

## 1. Measurement Environment & Methodology

- **Baseline Commit:** `b534f1272578169006aecbe533458223d10e4741` (`main`, post-Phase 15, version `3.1.0`)
- **Measured At:** `2026-12-23T05:25:55Z`
- **OS & Architecture:** Windows 11 x64 (`10.0.26300`), 3 active displays
- **Hardware:** AMD Ryzen 5 2600X Six-Core Processor (12 logical threads), 15.9 GB RAM
- **Runtime:** Node.js `v26.13.1`, Electron `45.7.0`, `.NET Framework 4.x` 64-bit native helpers (`skyfall-uia.exe`, `skyfall-hook.exe`, `skyfall-native-host.exe`), Python `3.12+` (`brain/.venv`)
- **Skyfall Model API Requests Made During Baseline Suite:** `0` (strictly local execution)

All timings below are real wall-clock measurements taken with `process.hrtime.bigint()` on the host Windows system, not synthetic mocks. Measurement boundaries are stated explicitly for every row so future phases compare identical boundaries.

---

## 2. Baseline Latency & Overhead Measurements

| Operation | Boundary Measured | Samples (`n`) | Min (ms) | p50 / Median (ms) | p95 (ms) | Max (ms) | Ascension Target | Status |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | --- |
| **Local Deterministic Routing** | `classifyCommand(raw)` in-process | 2,000 | 0.004 | **0.009** | **0.020** | 0.203 | p95 < 5 ms | PASS (250× margin) |
| **Spatial Multi-Monitor Resolution** | `resolveSpatialWindow` across 48 windows (incl. negative origins) | 1,000 | 0.017 | **0.020** | **0.042** | 0.965 | < 1 ms | PASS |
| **Per-Resource Queue Overhead** | `AppTaskQueue.enqueue` lock acquire + FIFO dispatch + release | 300 | 0.005 | **0.005** | **0.018** | 0.459 | <= 1 ms | PASS |
| **Warm Bridge Round-Trip** | HTTP/1.1 keep-alive `GET /v1/status` with Bearer auth on `127.0.0.1` | 100 | 0.247 | **0.298** | **0.392** | 0.946 | p50 < 5 ms | PASS (16× margin) |
| **Native UIA Helper Ping** | JSON-RPC stdin/stdout round-trip to persistent `skyfall-uia.exe` | 40 | 0.070 | **0.093** | **0.190** | 0.200 | p50 < 5 ms | PASS |
| **Native Window Enumeration** | `EnumWindows` + DWM cloaked filter + cached process identity | 20 | 0.291 | **0.471** | **0.869** | 0.869 | p50 < 40 ms | PASS |
| **Warm UIA Snapshot Cache Hit** | `SnapshotCache.get({ maxAgeMs })` with live foreground HWND check | 100 | 0.001 | **0.001** | **0.004** | 0.144 | < 2 ms | PASS |
| **Cold UIA Foreground Snapshot** | Full `ControlViewWalker` traversal (up to 96 interactive elements) | 8 | 112.075 | **132.747** | **247.912** | 247.912 | Pre-warmed off hot path | Baseline recorded |
| **Privacy Scan + Native GDI Masked Capture** | Server-side UIA `IsPassword` scan + Win32 `StretchBlt` (1920×1080 -> 1280×720) + pre-JPEG blackout + JPEG encode | 8 | 59.552 | **68.974** | **92.107** | 92.107 | p50 < 100 ms | PASS |
| **Native WinRT OCR** | `Windows.Media.Ocr` full-frame 1280×720 decode + line/word layout extraction | 8 | 67.121 | **77.591** | **82.232** | 82.232 | <= 85 ms baseline | Baseline recorded |
| **Native Hook -> `/v1/preinvoke` Dispatch** | Cold `skyfall-hook.exe` process spawn + loopback TCP_NODELAY + warm V8 local execution (`phase13` audit) | 1 (e2e) | — | **~167–293** | < 350 | 293.082 | p50 < 500 ms | PASS |

---

## 3. Baseline Resource & Footprint Measurements

- **Node Benchmark Harness Footprint (with `UiaClient` + `DesktopBridge` loaded):** `67.8 MB` RSS, `11.0 MB` V8 heap used.
- **Compiled Native Binaries:**
  - `native/skyfall-uia/skyfall-uia.exe`: `57,344 bytes` (56.0 KB)
  - `native/skyfall-hook/skyfall-hook.exe`: `8,704 bytes` (8.5 KB)
  - `native/skyfall-native-host/skyfall-native-host.exe`: `6,144 bytes` (6.0 KB)
- **Idle GPU Inference / Capture Workload:** `0.0%` (`OnDemandCapturePump` and `ScreenWatcher` allocate zero timers and capture zero frames while idle; local voice/STT permanently off so Antigravity owns voice without contention).

---

## 4. Baseline Test Suite Results

- **Desktop Test Suite (`desktop/test/*.test.js`):**
  - `180` tests across `20` test files (`phase1` through `phase16-updater`).
  - Pass rate on clean dependencies: **180 / 180 passing** (`phase12-speed-budget.test.js` 6/6 passing; `phase13-customer-usability-audit.test.js` 16/16 passing).
- **Known Measurement & Telemetry Gaps Identified for Remediation:**
  1. `MetricsTracker` currently estimates L4 tokens (`1100` eco / `2100` max) without distinguishing **measured provider usage** (`inputTokens`, `outputTokens`, `requests`, `decisionRequests`) from **heuristic estimates**, and without separating Skyfall-side inference from host Antigravity conversation tokens (Principles #11 & #12, Upgrade 28).
  2. Cold full-monitor capture (`69.0 ms` p50) captures the entire display even when verifying a single button or text field; Phase 16 ROI capture (`Upgrade 04`) will reduce target-verification capture size and latency substantially.
  3. No formal Windows everyday-command coverage benchmark exists yet in `desktop/` (only the 11-case Mac-stubbed Python suite in `brain/tests/bench/everyday_requests/`); Phase 22 (`Upgrade 30`) will add a reproducible Windows everyday-command & latency benchmark suite.
