# CRIMSONPULSE AI — INCIDENT MANAGEMENT AUDIT & FIX REPORT

**Audit Date**: November 28, 2026  
**Scope**: Incident Management Page ([`IncidentsPage.tsx`](file:///Users/devanasriram/Documents/CRIMSONPULSEAI/frontend/src/pages/IncidentsPage.tsx)), Incident Details Page ([`IncidentDetailsPage.tsx`](file:///Users/devanasriram/Documents/CRIMSONPULSEAI/frontend/src/pages/IncidentDetailsPage.tsx)), Incident Service ([`incidentService.ts`](file:///Users/devanasriram/Documents/CRIMSONPULSEAI/frontend/src/services/incidentService.ts)), Pure Utilities ([`incidents.ts`](file:///Users/devanasriram/Documents/CRIMSONPULSEAI/frontend/src/utils/incidents.ts)), Incident Backend (`apps/incidents`), Anomaly Correlation (`apps/anomalies/ml/correlation.py`), and Organization Membership Serializer (`apps/organizations`)  
**Database**: Neon Serverless PostgreSQL (`neondb` / `test_neondb`)  
**Monitored Project**: `HomeSyncAI` (`proj_a61d33356c6e`, `environment='development'`)

---

### Executive Summary

We audited and corrected the **Incident Management** flow (`/incidents` and `/incidents/:id`) end-to-end across the React frontend, Django REST Framework backend, anomaly correlation layer, and Neon PostgreSQL database without modifying unrelated pages or redesigning the existing dark UI.

All 9 persisted incidents in Neon PostgreSQL were verified alongside their 14 correlated `cp-rule-detector-v1.0` anomalies, and confirmed defects in environment/time filtering, ML status honesty, hardcoded detail mock evidence, double-incremented single-episode correlation, and authorization/assignment permissions were resolved and verified by automated backend, frontend, and live Neon checks.

---

### 1. Confirmed Issues & Root Causes

| # | Area | Issue Confirmed | Root Cause |
| :- | :--- | :--- | :--- |
| **1** | **Environment & Time Filters Ignored** | Switching Topbar `Development` / `Staging` / `Production` or global time windows (`1H`, `6H`, `24H`, `7D`, `30D`) did not filter the Incident Management page; `HomeSyncAI` Development incidents appeared even under Staging or Production. | [`IncidentsPage.tsx`](file:///Users/devanasriram/Documents/CRIMSONPULSEAI/frontend/src/pages/IncidentsPage.tsx) read only `currentProject` from `useAppStore` and ignored `currentEnvironment` and `timeRange`; `IncidentListView` also had no `timeRange` support and did not treat `severity=all` / `status=all` cleanly. |
| **2** | **11–18 Day Incidents in 24H Window** | Incidents detected 11–18 days ago (`2026-11-09` to `2026-11-16`) appeared while `24H` was selected, without explaining why or distinguishing resolved vs active history. | All 9 `HomeSyncAI` incidents remain `open` (unresolved), and `IncidentListView` / UI lacked an explicit active-outage pinning policy across historical time windows. |
| **3** | **Summary Card Counting Drift** | `CRITICAL INCIDENTS` counted all critical incidents regardless of whether they had already been `resolved`. `IncidentListView` env filtering joined `endpoint__telemetry_events__environment` directly without explicit `Incident.environment` tracking. | `IncidentsPage.tsx` filtered `i.severity === 'critical'` without excluding `resolved`; `Incident` model lacked `environment` and `resolved_at` columns. |
| **4** | **Hardcoded False Evidence on Details Page** | [`IncidentDetailsPage.tsx`](file:///Users/devanasriram/Documents/CRIMSONPULSEAI/frontend/src/pages/IncidentDetailsPage.tsx) rendered hardcoded mock chart latencies (`-60m: 180` -> `now: 1840`), fabricated `HTTP 503`/`504` `'order-processor'` error groups, a fake `'orders_order table'` `aiSummary` fallback, and placeholder `v2.4.1 / a8f9c2d` deployment metadata on every real `HomeSyncAI` incident. | Detail components relied on static placeholder literals instead of serialized `TelemetryEvent` latencies, error groups, and correlated `Anomaly` baseline/observed records. |
| **5** | **Misleading ML Correlation Claim** | [`IncidentsPage.tsx`](file:///Users/devanasriram/Documents/CRIMSONPULSEAI/frontend/src/pages/IncidentsPage.tsx) statically stated `"ML-correlated incident triage, deployment impact mapping..."` despite `MLModelRegistry` reporting `COLLECTING_DATA` (`is_active=False`) and all 14 Neon anomalies coming from `cp-rule-detector-v1.0`. | Frontend header copy and cards did not query `MLModelRegistry` or surface `Anomaly.detector_source`. |
| **6** | **Correlation Double Counting & Concurrency Risk** | In [`correlation.py`](file:///Users/devanasriram/Documents/CRIMSONPULSEAI/backend/apps/anomalies/ml/correlation.py), a single evaluation pass triggering both `Error Rate` and `Latency (P95)` incremented `occurrence_count` twice (`inc_5e13d6203a18`, `inc_83b4fff93484`, etc.), omitted row-level locking against concurrent ingestion races, and never escalated severity when a second correlated rule had higher severity. | Each detection rule inside the loop called `get_or_create_incident_for_endpoint()` unconditionally without episode state sharing, severity ranking, or `select_for_update()`. |
| **7** | **Missing UI Actions & Backend Permission Gaps** | `IncidentDetailsPage.tsx` had no assignee selection control, no explicit `Acknowledge` or `Reopen Incident` actions, and no `try/catch` error feedback; `incidentService.getIncidents()` silently returned `[]` on live API failures; `IncidentAssignView` allowed assigning incidents to users **outside** the organization, and write endpoints allowed `viewer` users to mutate status, post comments, and reassign incidents. | `IncidentBaseView` checked membership existence without rejecting `ROLE_VIEWER`; `IncidentAssignView` queried global `User.objects` without checking `OrganizationMembership`; `OrganizationMemberSerializer` returned membership `id` without `userId`. |

---

### 2. Files Modified & Created

#### Modified Files
- [`backend/apps/incidents/models.py`](file:///Users/devanasriram/Documents/CRIMSONPULSEAI/backend/apps/incidents/models.py): Added `environment` and `resolved_at` to `Incident`.
- [`backend/apps/incidents/serializers.py`](file:///Users/devanasriram/Documents/CRIMSONPULSEAI/backend/apps/incidents/serializers.py): Exposed `projectName`, `environment`, `resolvedAt`, `detectorSource`, `relatedAnomalies` (baseline/observed/score/detector/timestamps), honest `deploymentInfo.configured` flag, trimmed non-empty validation in `AddCommentSerializer`, and nullable/unassign support in `AssignIncidentSerializer`.
- [`backend/apps/incidents/views.py`](file:///Users/devanasriram/Documents/CRIMSONPULSEAI/backend/apps/incidents/views.py): Implemented `require_write_access()` blocking `viewer` role (`403 Forbidden`), organization-membership verification in `IncidentAssignView` (blocking cross-org assignments with `403` and supporting unassign), `resolved_at` / reopen timeline logging, `?includeMeta=true` summary/ML status envelope, and genuine `telemetryEvidence` + `mlStatus` on `IncidentDetailView.get()`.
- [`backend/apps/anomalies/ml/correlation.py`](file:///Users/devanasriram/Documents/CRIMSONPULSEAI/backend/apps/anomalies/ml/correlation.py), [`backend/apps/anomalies/services.py`](file:///Users/devanasriram/Documents/CRIMSONPULSEAI/backend/apps/anomalies/services.py), and [`backend/apps/telemetry/services.py`](file:///Users/devanasriram/Documents/CRIMSONPULSEAI/backend/apps/telemetry/services.py): Propagated event environment, added `@transaction.atomic` + `Endpoint.objects.select_for_update()` concurrency protection, added single-episode `increment_occurrence` coordination so simultaneous multi-rule detections correlate onto one incident without double-counting, added severity escalation, and updated active anomaly metrics when subsequent requests increase `request_count`.
- [`backend/apps/organizations/serializers.py`](file:///Users/devanasriram/Documents/CRIMSONPULSEAI/backend/apps/organizations/serializers.py): Added `userId` (`source='user_id'`) to `OrganizationMemberSerializer`.
- [`frontend/src/types/index.ts`](file:///Users/devanasriram/Documents/CRIMSONPULSEAI/frontend/src/types/index.ts): Added `IncidentAnomalyEvidence`, `IncidentMLStatus`, `IncidentTelemetryEvidence`, `Incident` extended fields, and optional `TeamMember.userId`.
- [`frontend/src/services/incidentService.ts`](file:///Users/devanasriram/Documents/CRIMSONPULSEAI/frontend/src/services/incidentService.ts): Added `getIncidentsWithMeta()` (propagating live API errors cleanly) and `getOrganizationMembers()`, updated `assignIncident()` to support unassigning, and preserved backward compatibility of `getIncidents()`.
- [`frontend/src/pages/IncidentsPage.tsx`](file:///Users/devanasriram/Documents/CRIMSONPULSEAI/frontend/src/pages/IncidentsPage.tsx): Connected global `currentProject`, `currentEnvironment`, and `timeRange`; added active-window policy banner (`Pinned Active` badge for carried-over unresolved incidents); updated summary cards (`criticalActive`, `openCount`, `acknowledgedCount`, `investigatingCount`, `resolvedCount`); surfaced dynamic `mlStatus`, `detectorSource`, and `baseline vs observed` metrics; added backend error/retry and filtered vs empty scope states.
- [`frontend/src/pages/IncidentDetailsPage.tsx`](file:///Users/devanasriram/Documents/CRIMSONPULSEAI/frontend/src/pages/IncidentDetailsPage.tsx): Replaced all hardcoded mock charts, fake `orders_order` copy, fake `503`/`504` `'order-processor'` error groups, and static placeholder deployment display with real Neon telemetry latency series, real HTTP error groups, correlated anomaly cards, honest ML detector status, `Acknowledge` / `Resolve Incident` / `Reopen Incident` controls, real assignee dropdown, and `viewer` read-only protection + error toasts.

#### Created Files
- [`backend/apps/incidents/migrations/0002_incident_environment_incident_resolved_at.py`](file:///Users/devanasriram/Documents/CRIMSONPULSEAI/backend/apps/incidents/migrations/0002_incident_environment_incident_resolved_at.py): Non-destructive schema migration applied to both Neon `neondb` and `test_neondb`.
- [`backend/apps/incidents/services.py`](file:///Users/devanasriram/Documents/CRIMSONPULSEAI/backend/apps/incidents/services.py): Shared filtering/window policy, real `MLModelRegistry` status resolver, and real `TelemetryEvent` evidence aggregator.
- [`frontend/src/utils/incidents.ts`](file:///Users/devanasriram/Documents/CRIMSONPULSEAI/frontend/src/utils/incidents.ts): Pure helpers for incident filtering, active/critical summary counts, time-window carry-over classification, metric formatting, detector badges, and `viewer` write-permission guard.
- [`backend/tests/test_incident_management_audit.py`](file:///Users/devanasriram/Documents/CRIMSONPULSEAI/backend/tests/test_incident_management_audit.py): Backend regression suite covering deduplication/correlation, summary math, time-range/environment/project isolation, dynamic ML state, actions, and role/tenant permissions.
- [`frontend/tests/incidents.test.ts`](file:///Users/devanasriram/Documents/CRIMSONPULSEAI/frontend/tests/incidents.test.ts): Node native unit test suite covering `incidents.ts` helpers.

---

### 3. Live Neon PostgreSQL & Time-Window Behavior Verification

Verified directly via read-only ORM + serializer execution against Neon (`HomeSyncAI`, `proj_a61d33356c6e`, all 9 existing incidents preserved intact):

- **Summary Counts (`development`, `24H` and `30D`)**:
  - `total`: **9** (`open: 9`, `acknowledged: 0`, `investigating: 0`, `resolved: 0`)
  - `criticalActive`: **5**, `high`: **4**
  - `production` (`24H`): **0** incidents; `staging` (`24H`): **0** incidents.
- **Time-Window Policy**:
  - At `24H`, `in_window: 0`, `carried_over_active: 9` — unresolved incidents from 11–18 days ago (`2026-11-09`..`2026-11-16`) remain intentionally pinned so active outages are never hidden, while `resolved` incidents strictly honor `[start_time, end_time]`.
- **ML Detection Reality**:
  - `MLModelRegistry`: `mlmod_9bc7809fdc4f`, `status='COLLECTING_DATA'`, `is_active=False`, `version='v1.0.0-uninitialized'`.
  - Backend and UI honestly report `detectorMode='rule_only'`, `activeDetector='cp-rule-detector-v1.0'` across all 9 incidents and dynamically switch when a trained `MLModelRegistry` row becomes active (`is_active=True`).
- **Observed Incident Evidence Snapshot**:
  - `inc_437b62fee8ee` (`POST /api/preferences/`): `high`, `Latency (P95)` baseline `235.2 ms` vs observed `627.1 ms`, `err_groups: 0`, `lat_points: 2`.
  - `inc_5e13d6203a18` (`POST /api/saved/add/`): `critical`, `Error Rate` (`0.4% -> 20.0%`) + `Latency (P95)` (`329.8 -> 879.47 ms`), `err_groups: 1`, `lat_points: 4`.
  - `inc_1e0a046b9e9a` (`GET /api/houses/`): `critical`, `Error Rate` (`0.4% -> 66.67%`) + `Latency (P95)` (`261.7 -> 697.86 ms`), `err_groups: 3`, `lat_points: 6`.

---

### 4. Automated Test & Build Results (Executed After Final Edits)

- **Backend & Integration Pytest Suite**:
  `backend/.venv/bin/pytest backend/tests/test_incident_management_audit.py backend/tests/test_anomalies_incidents.py backend/tests/test_ml_anomaly_engine.py backend/tests/test_auth_and_org.py backend/tests/test_audit_e2e_pipeline.py -c backend/pytest.ini -v`
  - **Result**: **23 passed in 93.29s** (`0 failures`, `0 skipped`):
    - [`test_incident_management_audit.py`](file:///Users/devanasriram/Documents/CRIMSONPULSEAI/backend/tests/test_incident_management_audit.py): **3/3 passed** (single-episode correlation & escalation, time-window pinning + project/env isolation + dynamic ML state, `viewer` `403` enforcement + cross-org assign rejection + acknowledge/investigate/resolve/reopen + real telemetry evidence).
    - `test_anomalies_incidents.py`: **3/3 passed**.
    - `test_ml_anomaly_engine.py`: **7/7 passed**.
    - `test_auth_and_org.py`: **7/7 passed**.
    - `test_audit_e2e_pipeline.py`: **3/3 passed**.
- **Django System Check**:
  `backend/.venv/bin/python backend/manage.py check` -> **System check identified no issues (0 silenced).**
- **Frontend Unit Tests**:
  `node --test frontend/tests/incidents.test.ts frontend/tests/liveTraffic.test.ts`
  - **Result**: **10 passed, 0 failed** across 2 suites in `88.93ms` (`incidents.test.ts`: **4/4 passed**).
- **Frontend TypeScript Check & Production Build**:
  `npm --prefix frontend run build` (`tsc -b && vite build`)
  - **Result**: **0 TypeScript or bundler errors**, built cleanly in **2.38s** (`2828 modules transformed`).
- **Live Vite Server Check**:
  Confirmed `http://localhost:5173/src/pages/IncidentsPage.tsx` and `http://localhost:5173/src/pages/IncidentDetailsPage.tsx` serve the updated components cleanly.

---

### 5. Remaining Limitations

1. **Historical `occurrence_count` on Pre-Existing Multi-Rule Neon Rows**: Existing Neon rows created prior to this fix (`inc_5e13d6203a18`, `inc_83b4fff93484`, `inc_e35d6cb39aba`, `inc_af576eb72560`, `inc_1e0a046b9e9a`) retain their stored `occurrence_count=2` and anomaly links untouched in order to preserve existing Neon history; new multi-rule episodes record `occurrence_count=1` accurately.
2. **Legacy Pre-Migration Rows `environment=''`**: The 9 existing Neon `Incident` rows have `environment=''` from before migration `incidents.0002`; `IncidentListView` resolves their environment via `project.environment` (`'development'`) while newly created incidents store `environment` explicitly.
3. **No JSDOM / Live Browser DOM Automation Executed**: `frontend/package.json` does not include React Testing Library or JSDOM, so frontend verification covered pure logic/filtering/summary unit tests (`node --test`), strict `tsc -b` + Vite production bundling, Vite dev-server module inspection, and backend DRF API contract integration tests rather than automated DOM click testing inside Chrome.
