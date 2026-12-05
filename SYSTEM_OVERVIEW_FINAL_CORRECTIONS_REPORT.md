# CrimsonPulse AI — System Overview Final Corrections Report

**Date:** 2026-12-01  
**Scope:** System Overview (`/dashboard`), Global Filter Synchronization (`Topbar` / `appStore`), and Supporting Backend Metrics/Endpoints/Telemetry/Correlation Services  
**Neon Database Policy:** Preserved all existing Neon PostgreSQL telemetry, endpoint, anomaly, incident, and migration records without fabrication or destructive edits.

---

## 1. Executive Summary

All five reported defects on the CrimsonPulse AI **System Overview** page were inspected against the actual React/TypeScript frontend, Django REST API backend, and live Neon PostgreSQL telemetry for **HomeSyncAI**, corrected in isolation, and verified through automated tests and production builds while preserving the dark theme (`cp-*`), layout structure, and verified KPI/percentile logic.

---

## 2. Investigated Root Causes & Real Neon Telemetry Evidence

Read-only inspection of Neon PostgreSQL at `2026-12-01T06:40:12Z` (`12:10 IST`) revealed the exact mechanics behind every discrepancy:

### Issue 1 — Empty States Reported as Healthy
- **Root Causes:**
  1. `AISignalCard.tsx` only branched on `anomaly ? ... : 'All Baselines Healthy'`. Whenever `Staging`, `Production`, or an empty sub-window (`1H`/`6H`) returned `anomalies = []`, the card rendered green emerald borders, a pulsing green dot, `Nominal`, and `All Baselines Healthy`.
  2. `IncidentSummaryCard.tsx` unconditionally displayed `"All monitored service endpoints are operating normally."` when `incidents.length === 0`, even when `totalRequests === 0`.
  3. `MetricCard.tsx` displayed `0%` Error Rate and `0 ms` P95 Latency when `totalRequests === 0`, and its trend color formula evaluated `trend === 'down'` with `change === 0` (`isPositiveChange = true`) as `text-cp-critical` (red) while treating positive error surges (`trend === 'up'`, `change >= 0`) as `text-cp-healthy` (green).
  4. `EndpointListView.get()` (`backend/apps/endpoints/views.py`) combined `Q(telemetry_events__environment=env) | Q(project__environment=env)` with `Q(last_activity__gte=start_time)`, which could surface endpoints whose only events came from another environment or whose `request_count` was below `5`, while `EndpointSerializer` exposed `Endpoint.health` directly (whose model field default is `'healthy'`).

### Issue 2 — Loading-State Inconsistency & Stale Responses
- **Root Causes:**
  1. `DashboardPage.tsx` rendered `<AISignalCard anomaly={anomalies[0] || null} />` and `<IncidentSummaryCard incidents={incidents} />` immediately while `loading === true` and `anomalies = []`, flashing `"All Baselines Healthy"` and `"No Open Incidents"` during every page load or filter switch.
  2. `DashboardPage.tsx` lacked both an `AbortController` and a monotonic request sequence guard (`requestSeqRef`), allowing slower responses from previously selected project/environment/time filters to overwrite newer filter selections.
  3. `telemetryService` (`getDashboardSummary`, `getTrafficMetrics`), `endpointService.getEndpoints`, `anomalyService.getAnomalies`, and `incidentService.getIncidents` caught network/API failures in live mode and silently returned zeroed objects/empty arrays, preventing `DashboardPage`'s `error` banner from triggering and masking backend outages as `0`-KPI empty states.

### Issue 3 — Global & Page-Level Filter Synchronization
- **Root Causes:**
  1. `Topbar.tsx`'s project-loading `useEffect` included `currentProject` in its dependency array and ran `if (initial && !currentProject) setCurrentProject(initial.id)`. Clicking **"All Projects"** (`setCurrentProject(null)`) immediately re-triggered the effect and snapped the filter back to `projects[0]` (`HomeSyncAI`) while overwriting `currentEnvironment`.
  2. Desktop viewports rendered duplicated `<DateRangePicker />` controls in both `Topbar.tsx` and `DashboardPage.tsx`, whereas `< md` viewports hid `Topbar` Project/Environment/`DateRangePicker` selectors completely.
  3. `DashboardPage.tsx` queried `EndpointListView` without window-scoped metric aggregation, so endpoints with traffic in `24H` showed **lifetime** totals (e.g., `GET /api/saved/` showing `360` requests across `1H`/`6H`/`24H`/`7D`/`30D` instead of window-accurate counts like `6` in `24H` vs `304` in `7D`).

### Issue 4 — 6H P95 Latency (~2,718.5 ms) vs AI Signal (`All Baselines Healthy`)
- **Verified Neon Evidence (`HomeSyncAI`, `development`):**
  - The two most recent telemetry bursts on Neon arrived at `2026-11-30T17:49:03Z–17:49:22Z` (`14` non-OPTIONS requests) and `2026-11-30T18:27:09Z–18:27:22Z` (`4` non-OPTIONS requests), totaling `18` non-OPTIONS requests inside the `24H` slice as of `2026-12-01T06:40Z` (`12` hours later).
  - Exact P95 calculation (`latencies[int(0.95 * (n - 1))]`, non-OPTIONS):
    - Across the **`17:49` burst (`14` events)**: index `int(0.95 * 13) = 12` equals **`2718.47 ms` -> `2,718.5 ms`** (on `GET /api/saved/`).
    - Across all **`18` events (`17:49 + 18:27`)**: index `int(0.95 * 17) = 16` equals **`5,826.5 ms`** (max `9,537.54 ms` on `GET /api/saved/`).
  - Endpoint rule thresholds (`min >= 5` non-OPTIONS reqs, `baseline = max(avg * 0.6, 120.0)`, threshold `= 2.2 * baseline`) and Isolation Forest evaluation:
    - All `6` endpoints hit in those bursts exceeded `2.2x` baseline on cumulative stats (e.g., `GET /api/saved/`: `win_cnt=6`, `win_avg=3,924.8 ms`, `win_p95=5,826.5 ms`, `life_cnt=360`, `life_p95=1,976.41 ms >= 1,258.6 ms` threshold).
    - Active Isolation Forest `cp-isoforest-v1.0` (`mlmod_264eaf4f5730`) scored `win 7` (`17:49`, 14 reqs) at `norm=0.5502 < 0.65` (`is_anomaly=False`) and `win 8` (`18:27`, 4 reqs) at `norm=0.9796 >= 0.65` (`is_anomaly=True`).
  - **Why AI Signal still showed `All Baselines Healthy`:**
    1. **Backend recurrence drop (`backend/apps/anomalies/ml/correlation.py`):** Existing active `Latency (P95)` anomalies on those endpoints from **Nov 9–16, 2026** (such as `anom_db738146408a` on `GET /api/saved/` and `anom_ced53fe10c97` on `GET /api/auth/profile/`) have legacy empty `evidence = {}`. `_record_anomaly_and_correlate()` required `isinstance(prev_req_count, (int, float))` for `telemetry_advanced`, so `prev_req_count = None` caused recurring rule and ML detections on Nov 30 to be silently discarded without updating `detected_at`, `observed_value`, `detector_source`, or `evidence`.
    2. **Sub-window blind spot (`DashboardPage` & `/api/v1/metrics/dashboard/`):** When `timeRange=6h` or `timeRange=24h` returned `anomalies=[]` (`detected_at` older than 24h), `AISignalCard` fell straight through to emerald `"All Baselines Healthy"` despite P95 latency of `2,718.5 ms` / `5,826.5 ms`, degraded/critical endpoints, and `15` carried-over active anomalies + `10` open incidents.

### Issue 5 — Backend Connectivity Conflated with Telemetry Freshness
- **Root Causes:**
  1. `Topbar.tsx` labeled any reachable Django API response (`backendConnected=true`) as **`Live API Connected`** with tooltip `"Telemetry pipeline actively connected and streaming records from PostgreSQL backend."`
  2. `DashboardPage.tsx` destructured `backendConnected` without using it and labeled any event `< 5` minutes old as **`Live Telemetry Streaming`** without checking SDK connectivity (`<= 30s` receiving vs `31s–900s` connected/waiting vs `> 900s` stale) or backend failure state.

---

## 3. Files Modified & Added

### Backend
- `backend/apps/endpoints/services.py` *(added)* — Single-source `classify_endpoint_health()` and `build_window_scoped_endpoints()` helpers.
- `backend/apps/endpoints/serializers.py` — Uses `classify_endpoint_health` and guarantees endpoints with `< 5` requests (`< 2` 5xx faults) never serialize as `'healthy'`.
- `backend/apps/endpoints/views.py` — Enforces strict combined `(environment, timeRange)` event filtering and supports `windowScoped=true` endpoint health aggregation.
- `backend/apps/telemetry/services.py` — Reuses `classify_endpoint_health` and re-evaluates endpoint health after atomic DB percentile recomputation.
- `backend/apps/anomalies/ml/correlation.py` — Fixes `_record_anomaly_and_correlate()` so legacy `evidence={}` active anomalies update when `endpoint.last_activity > active_anom.detected_at`, and updates `detector_source` / `model_version` / `ml_model` / `raw_score`.
- `backend/apps/metrics/services.py` — Prevents cross-environment endpoint leaks, exposes `serverTime` and `sdkStatus` (`receiving`, `connected`, `stale`, `disconnected`), and computes honest `_build_signal_assessment()` (`signalAssessment`) in `/api/v1/metrics/dashboard/`.
- `backend/tests/test_system_overview_dashboard.py` — Added `TestSystemOverviewAuditCorrections` (4 multi-scenario integration tests).

### Frontend
- `frontend/src/utils/dashboard.ts` *(added)* — Pure, unit-tested resolvers: `pickPrimaryAnomaly`, `normalizeEndpointHealth`, `resolveDashboardConnectivity`, `resolveAISignalPresentation`.
- `frontend/src/store/appStore.ts` — Adds `selectProject(id, env?)` and `projectScopeInitialized`.
- `frontend/src/components/layout/Topbar.tsx` — Fixes `"All Projects"` snap-back effect and replaces misleading `"Live API Connected"` / streaming tooltip with `"Backend Connected"` + accurate tooltip.
- `frontend/src/services/telemetryService.ts` — Adds `SignalAssessment`, `DashboardSDKStatus`, `RequestOptions` (`signal`, `throwOnError`).
- `frontend/src/services/endpointService.ts` — Adds `windowScoped`, `signal`, and `throwOnError` filter options.
- `frontend/src/services/anomalyService.ts` — Adds `signal` and `throwOnError` filter options.
- `frontend/src/services/incidentService.ts` — Adds `signal` and `throwOnError` filter options.
- `frontend/src/components/dashboard/MetricCard.tsx` — Adds `polarity` (`positive` / `inverse` / `neutral`) and neutral empty-state styling.
- `frontend/src/components/dashboard/AISignalCard.tsx` — Renders explicit `loading` skeletons, `error` unavailable view, `no_telemetry` / `insufficient_data` slate empty states, `warning` / `critical` explanation cards, crimson `anomaly` cards, and verified `nominal` state.
- `frontend/src/components/dashboard/EndpointHealthTable.tsx` — Enforces `< 5`-request `Insufficient Data` guard and renders informative `No Telemetry Available` / filter empty states.
- `frontend/src/components/dashboard/IncidentSummaryCard.tsx` — Adds `loading` skeleton, `error` view, and `No Telemetry Available` empty state.
- `frontend/src/components/dashboard/TrafficChart.tsx` — Normalizes `timeRange` casing and displays `No Telemetry Available` when traffic is empty.
- `frontend/src/pages/DashboardPage.tsx` — Synchronizes Topbar/mobile filters without desktop duplication, prevents stale responses via `AbortController` + `requestSeqRef`, hides KPIs behind skeletons during loading/error, shows `—` instead of `0%`/`0 ms` when no telemetry exists, and displays separated Backend/SDK/Freshness badges.
- `frontend/tests/systemOverview.test.ts` *(added)* — 7 unit tests validating all five System Overview fixes.

---

## 4. Verification Results

All checks below ran cleanly after final edits unless noted:

| Check | Command | Actual Outcome |
|---|---|---|
| **Frontend Unit Tests** | `node --test frontend/tests/*.test.ts` | **23 passed, 0 failed, 0 skipped** across 5 suites (including all 7 new tests in `systemOverview.test.ts`). |
| **Frontend Build & Typecheck** | `npm --prefix frontend run build` (`tsc -b && vite build`) | **Passed** (`2829` modules transformed, `0` errors). |
| **Django System Check** | `backend/.venv/bin/python backend/manage.py check` | **Passed**: `System check identified no issues (0 silenced).` |
| **Read-Only Neon Scope Check** | Django ORM read-only check across `HomeSyncAI` (`development`, `staging`, `production`) & `All Projects` across `1H`, `6H`, `24H`, `7D`, `30D` | **Verified:** `Staging` & `Production` return `reqs=0`, `sdk=disconnected`, `sig=no_telemetry (No Telemetry Available)`, `eps=0`. `Development 1H/6H` returns `reqs=0`, `sig=no_telemetry` noting prior alerts. `Development 24H` (`reqs=18`, `P95=5826.5ms`) returns `sig=critical (Elevated Latency & Active Project Alerts)`, `eps=12` (`GET /api/saved/` critical at 6 reqs; `GET /api/auth/profile/` `unknown` at 4 reqs). `7D` (`818` reqs) and `30D` (`988` reqs) surface active window anomalies accurately. |
| **Backend Pytest Batch 1** | `backend/.venv/bin/pytest -c backend/pytest.ini backend/tests/test_system_overview_dashboard.py backend/tests/test_metrics_dashboard.py backend/tests/test_telemetry_ingest.py backend/tests/test_stage2_project_context.py backend/tests/test_live_traffic_audit.py -v` | **33 passed, 0 failed, 0 skipped** in `159.14s` (`test_system_overview_dashboard.py` 15/15, `test_metrics_dashboard.py` 4/4, `test_telemetry_ingest.py` 5/5, `test_stage2_project_context.py` 5/5, `test_live_traffic_audit.py` 4/4). |
| **Backend Pytest Batch 2** | `backend/.venv/bin/pytest -c backend/pytest.ini backend/tests/test_incident_management_audit.py backend/tests/test_ml_anomaly_engine.py backend/tests/test_projects_page_acceptance.py backend/tests/test_anomalies_incidents.py -v` | **21 passed, 0 failed, 0 skipped** in `115.83s`. |
| **Earlier 70-Test Observability Run** | Pre-fixture-fix run across 10 files (prior to adjusting `test_system_overview_dashboard.py` test fixture `request_count`) | **68 passed, 2 failed**: besides the now-fixed `test_high_p95_latency_unqualified...` fixture count mismatch (`6` vs `26`), `test_anomalies_page_audit.py::test_inference_history_zero_anomaly_cli_and_error_persistence` failed because Isolation Forest scored today's `hour_of_day`/`day_of_week` (`2026-12-01`) as anomalous vs 5-day-old synthetic training hours (`completed_anomalies_detected != completed_no_anomalies`) — unrelated to System Overview changes (`test_ml_comprehensive.py` passed 11/11 in that same run). |

---

## 5. Remaining Limitations & Operational Notes

1. **Historical Neon Anomaly Records Preserved Unmodified:** Per operational constraints, existing Neon `cp_anomalies` rows from Nov 9–16 (with legacy `environment=''` and `evidence={}`) were **not** mutated in the database. Until new telemetry arrives for those endpoints (triggering the fixed recurrence update path in `correlation.py`), those anomalies keep their historical `detected_at` timestamps; `signalAssessment` honestly surfaces them when viewing `24H`/`6H` telemetry rather than claiming `All Baselines Healthy`.
2. **Headless Browser Verification:** Automated TypeScript, Node unit, Django API, and Neon query verifications all passed, while interactive manual clicking inside a live Chromium browser session was not executed in this task.
3. **Time-of-Day Feature Sensitivity in Pre-Existing Anomaly Audit Test:** As observed in the broader run, `test_anomalies_page_audit.py::test_inference_history_zero_anomaly_cli_and_error_persistence` remains sensitive to UTC hour/weekday differences between synthetic 5-day training timestamps and wall-clock `timezone.now()`; left untouched as outside System Overview scope.
