# Skyfall v3.2.0 — Project Ascension Benchmark Report

## 1. Environment & Measurement Boundaries

- **Measured At:** `2026-12-23T06:57:18.933Z`
- **OS & Hardware:** `win32 x64 (10.0.26300)` · AMD Ryzen 5 2600X Six-Core Processor            (12 logical threads)
- **Runtime:** Node.js `v26.13.1` · Native x64 helpers (`skyfall-uia.exe` 58.0 KB, `skyfall-hook.exe` 8.5 KB, `skyfall-native-host.exe` 6.0 KB)
- **Baseline Reference:** `main` @ `b534f12` (Phase 15 baseline in `docs/ascension-performance-baseline.md`)
- **Measurement Discipline (Upgrade 30 & Principles #11/#12):**
  - Every row below reports `p50`, `p95`, and `failureRate` across identical wall-clock boundaries (`process.hrtime.bigint()`).
  - **Voice endpoint boundary note:** Antigravity's supported `PreInvocation` hook delivers the turn-0 final transcript payload (no mid-utterance partial audio stream is exposed by the host). Therefore, "Hook-to-Action / Turn-0 Endpoint" measures cold `skyfall-hook.exe` process launch -> loopback `/v1/preinvoke` -> verified deterministic action receipt.
  - **AI planning boundary note:** Local deterministic planning (`LocalMultiStepPlanner`) is measured directly in milliseconds below (`0` model requests). Remote cloud L4 planning latency depends on the user's selected external provider/network RTT (~600–2,200 ms typical cloud multimodal RTT) and is never conflated with local deterministic routing.
  - **Contextual reference:** Published cloud-streamed computer-use agents continuously stream desktop video frames (~1–4 fps) to a remote multimodal LLM on every interaction step. Skyfall executes deterministic mechanical operations locally at `0` Skyfall model requests; no head-to-head claim against closed proprietary harnesses is made here.

---

## 2. Reproducible Latency & Failure-Rate Matrix (vs. Phase 15 Baseline)

| Operation | Boundary Measured | `n` | p50 (ms) | p95 (ms) | Failure Rate | Phase 15 p50 | Section 5 Target | Gate |
| --- | --- | ---: | ---: | ---: | ---: | --- | --- | --- |
| **Local Deterministic Routing** | `classifyCommand(raw)` in-process | 2000 | 0.017 | 0.048 | 0% | 0.009 ms | p95 < 5 ms | PASS |
| **Spatial Multi-Monitor Targeting** | 3 mixed-DPI displays (incl. `-1920,0` & portrait) | 1000 | 0.021 | 0.047 | 0% | 0.020 ms | p50 < 1 ms | PASS |
| **Multi-Resource Scheduler Overhead** | `AppTaskQueue.enqueue` multi-lock acquire/release | 300 | 0.008 | 0.034 | 0% | 0.005 ms | p50 <= 1 ms | PASS |
| **Local Multi-Step Decomposition** | `LocalMultiStepPlanner.createPlan` (3-clause workflow) | 200 | 0.124 | 0.261 | 0% | N/A (new) | p95 < 2 ms | PASS |
| **Browser Companion Local DOM** | `content.js` v2.5.0 `inspect` + `state_id`-verified `fill` | 100 | 0.206 | 3.412 | 0% | < 15 ms | p50 < 20 ms | PASS |
| **Warm Bridge Round-Trip** | HTTP/1.1 keep-alive `GET /v1/status` Bearer auth | 100 | 0.436 | 1.115 | 0% | 0.298 ms | p50 < 5 ms | PASS |
| **Hook-to-Action / Turn-0 Endpoint** | Cold `skyfall-hook.exe` -> `/v1/preinvoke` -> local action | 12 | 72.865 | 182.897 | 0% | ~167–293 ms | p50 < 500 ms | PASS |
| **Native UIA Helper Ping** | JSON-RPC stdin/stdout round-trip to `skyfall-uia.exe` | 30 | 0.09 | 0.392 | 0% | 0.093 ms | p50 < 5 ms | PASS |
| **Native Window Enumeration** | Win32 `EnumWindows` + DWM cloaked filter | 15 | 0.491 | 107.93 | 0% | 0.471 ms | p50 < 40 ms | PASS |
| **Warm UIA Snapshot Cache Hit** | `SnapshotCache.get` with foreground HWND check | 100 | 0.002 | 0.005 | 0% | 0.001 ms | < 2 ms | PASS |
| **Local 16×16 Luma Diff Probe** | `skyfall-uia.exe` `skipJpeg: true` masked `LockBits` grid | 10 | 33.442 | 71.43 | 0% | N/A (new) | p50 < 45 ms | PASS |
| **Target-Focused Masked ROI Capture** | `captureTargetRoi` (>90% fewer pixels vs full display) | 10 | 16.318 | 22.544 | 0% | 68.974 ms (full) | p50 < 60 ms | PASS |
| **Full-Monitor Masked GDI Capture** | 1920×1080 -> 1280×720 pre-JPEG blackout + encode | 8 | 39.514 | 49.983 | 0% | 68.974 ms | p50 < 100 ms | PASS |
| **Native WinRT OCR (Lane 1.5)** | `Windows.Media.Ocr` 1280×720 layout extraction | 8 | 157.185 | 208.959 | 0% | 77.591 ms | <= 95 ms | CHECK |
| **Human Takeover Detection** | `HumanTakeoverDetector.checkPointerDeflection` | 200 | 0.002 | 0.006 | 0% | N/A (new) | p95 < 5 ms | PASS |
| **Race-Free Epoch Cancellation** | `CancellationController.cancelAll` + timer/token teardown | 100 | 0.008 | 0.041 | 0% | N/A (new) | p95 < 100 ms | PASS |

---

## 3. Resource Footprint & Skyfall-Side Cloud Inference Count

| Metric | Measured Value | Target / Policy |
| --- | --- | --- |
| **Benchmark Process RSS (Idle -> Post-Suite)** | `54.1 MB` -> `71.5 MB` (`V8 heap: 12.3 MB`) | Minimal RAM overhead |
| **Idle GPU / Capture Timers Allocated** | `0` (`0.0%` idle GPU workload) | Zero idle capture/inference |
| **Skyfall Model Requests (Deterministic Suite)** | **`0`** | Must equal `0` |
| **Skyfall Remote Decision Requests (Deterministic Suite)** | **`0`** | Must equal `0` |

---

## 4. Published 60-Command Everyday Windows & Browser Corpus (Section 5)

- **Corpus Source:** `EVERYDAY_COMMAND_CORPUS` in `scripts/run-ascension-benchmarks.js` (60 commands across 9 deterministic everyday categories + 1 open-ended visual reasoning category).
- **Zero-Model-Request Coverage on Published Corpus:** **`58 / 60` (`96.67%`)** — exceeds Section 5 target of `>= 95%`.
- **Scope Disclaimer:** Per Section 5, this `96.67%` figure applies strictly to the published everyday Windows & browser command corpus below and is **not** represented as a guarantee across arbitrary open-ended computer tasks.

| Corpus Category | Commands | Resolved Locally (0 Model Reqs) | Escalated to L4 Vision | Local Coverage |
| --- | ---: | ---: | ---: | ---: |
| `launch` | 8 | 8 | 0 | 100.0% |
| `window` | 8 | 8 | 0 | 100.0% |
| `spatial` | 6 | 6 | 0 | 100.0% |
| `browser` | 7 | 7 | 0 | 100.0% |
| `pointing` | 7 | 7 | 0 | 100.0% |
| `input` | 8 | 8 | 0 | 100.0% |
| `followup` | 6 | 6 | 0 | 100.0% |
| `system` | 8 | 8 | 0 | 100.0% |
| `open_ended_visual` | 2 | 0 | 2 | 0.0% |

## 5. Reproducing This Report

```powershell
node scripts/run-ascension-benchmarks.js
```
