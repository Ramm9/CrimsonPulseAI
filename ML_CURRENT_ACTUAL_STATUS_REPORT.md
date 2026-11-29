# CRIMSONPULSE ML — CURRENT ACTUAL STATUS REPORT
## Implementation Reality, Verification Audit & Model Activation Status

**Audit Timestamp**: 2026-11-17T18:48:00+05:30  
**Repository**: `/Users/devanasriram/Documents/CRIMSONPULSEAI`  
**Database**: Neon Serverless PostgreSQL (`neondb`)  
**Monitored Target**: HomeSyncAI Django Backend (`http://127.0.0.1:8001`)  
**Audit Principle**: **Zero Hallucination / Zero Synthetic Deception**. The ML subsystem is reported based strictly on genuine code, database records, test outputs, and filesystem artifacts.

---

### Executive Reality Statement

> [!IMPORTANT]
> **Production Reality**: The Machine Learning engine is **NOT** fully deployed or actively evaluating production traffic today. 
> 
> Although the end-to-end mathematical and engineering infrastructure (feature extraction, Isolation Forest pipeline, sigmoidal score calibration, SHA-256 artifact serialization, Celery tasks, and UI integrations) is **fully implemented and verified against isolated test fixtures**, **no Isolation Forest model has been trained on real Neon telemetry, no model artifact exists in production storage, and no ML-derived anomaly record exists in Neon PostgreSQL.**
> 
> The application operates in an honest, protected **`COLLECTING_DATA`** state. Production anomaly detection is handled reliably by the deterministic **`cp-rule-detector-v1.0`** engine while HomeSyncAI continues accumulating the required baseline telemetry.

---

## Part 1: System Status Categorization

### 1. IMPLEMENTED
The following software components are completely coded, compiled, and integrated:
- **ML Core Modules (`backend/apps/anomalies/ml/`)**:
  - `constants.py`: Canonical 19 feature schema, default hyperparameters ($n=100$, contamination $= 0.03$), severity thresholds.
  - `features.py`: Sliding window aggregation, non-preflight application filtering (`~Q(method='OPTIONS')`), zero-PII numerical extraction, and missing value imputation.
  - `data_readiness.py`: Telemetry audit engine computing volume, duration, distinct hours, usable windows, and training eligibility.
  - `isolation_forest.py`: `CrimsonIsolationForest` scikit-learn wrapper with deterministic random state (42), sigmoid score calibration ($S_{\text{norm}} = \frac{1}{1 + e^{15 \cdot \text{dec}}}$), and SHA-256 verified artifact persistence (`save`/`load`).
  - `training.py`: Chronological 80/20 train/validation split, strict data readiness gate, artifact persistence, registry tracking.
  - `evaluation.py`: Checksum verification, validation holdout stability checks, activation gate (`activate_model`).
  - `inference.py`: In-memory model caching (`_ACTIVE_MODEL_CACHE`), window scoring, severity classification, feature deviation attribution.
  - `correlation.py`: Hybrid correlation layer fusing rule heuristics and ML predictions, preventing duplicate anomalies and incidents.
  - `drift.py`: Statistical baseline drift and score distribution monitoring.
  - `feedback.py`: Human review recorder, false-positive rate calculation with honest handling.
- **Database Architecture & Migrations**:
  - Extended `Anomaly` (`cp_anomalies`) with `detector_source`, `raw_score`, `normalized_score`, and `evidence` (JSON).
  - Created `MLModelRegistry` (`cp_ml_models`) for model versioning and artifact tracking.
  - Created `AnomalyFeedback` (`cp_anomaly_feedback`) for operator reviews.
  - Migrations `projects.0002` and `anomalies.0003` applied to Neon PostgreSQL.
- **Management CLI Commands**:
  - `ml_data_readiness`, `ml_train`, `ml_evaluate`, `ml_activate`, `ml_status`, `ml_infer`.
- **Celery Tasks (`backend/apps/anomalies/tasks.py`)**:
  - `run_ml_inference_task`, `evaluate_endpoint_anomalies_task`, `monitor_ml_drift_task`, `scheduled_ml_retrain_task`.
- **REST APIs & Frontend**:
  - DRF ViewSets for readiness audit, model registry, training, activation, drift, and feedback submission.
  - React Anomalies page with dynamic model status (`ML: COLLECTING DATA • Fallback: cp-rule-detector`), honest false-positive rate (`"No feedback recorded"`), ML management modal, and operator feedback modal.

---

### 2. TESTED WITH FIXTURES
All unit, lifecycle, and component integration tests have executed and passed using **isolated in-memory or database test fixtures**:
- **Feature Extraction & Preflight Hygiene**: Tested with 15 synthetic `TelemetryEvent` fixtures (10 GET + 5 OPTIONS). Verified that all 5 `OPTIONS` events are strictly excluded from calculations (`test_feature_engineering_aggregation_and_options_exclusion`).
- **Isolation Forest Fitting & Sigmoidal Score Calibration**: Tested with 40 synthetic feature rows generated via `np.random.normal(50, 5)` and an injected anomaly spike ($8\times$ latency/error multipliers). Verified nominal traffic $S_{\text{norm}} < 0.50$ and anomaly spike $S_{\text{norm}} \ge 0.70$ (`test_isolation_forest_fitting_and_score_calibration`).
- **Cryptographic Serialization & Tamper Detection**: Tested saving and reloading artifacts via `tempfile.TemporaryDirectory`. Verified SHA-256 verification and confirmed tampered hashes raise `ValueError("checksum mismatch")` (`test_model_serialization_and_checksum_verification`).
- **Training Gate Enforcement**: Tested with empty and sparse (15 events) mock projects. Verified that training requests under 30 windows are rejected with status `COLLECTING_DATA` (`test_data_readiness_audit_and_training_gate_rejection`).
- **Model Promotion Lifecycle**: Tested candidate model creation with synthetic DataFrame (`force_train_on_custom_df`), evaluation holdout checks, and promotion to `ACTIVE` (`test_model_evaluation_and_activation`).
- **Hybrid Alert Fusion**: Tested simulated endpoint with high error rates ($25\%$) and 5xx errors ($5$). Verified single unified anomaly creation and incident deduplication (`test_hybrid_correlation_layer`).
- **Operator Review & Multi-Tenant Feedback**: Tested feedback submission and tenant authorization boundaries (`test_anomaly_feedback_and_false_positive_calculation`).

---

### 3. TESTED WITH REAL TELEMETRY
The following operational readouts have been executed directly against **genuine Neon PostgreSQL telemetry** (`219` total events):
- **Data Readiness Audit**: Executed `python manage.py ml_data_readiness` against real Neon tables:
  - Total Telemetry Events: `219`
  - CORS Preflight Requests: `49` (strictly excluded)
  - Application Telemetry Events: `170`
  - Monitored Endpoints: `13`
  - Historical Span: `186.88 hours` across `8 distinct hours`
  - Usable 5-minute Windows: `14` (deficit of `16` windows against the minimum requirement of `30`)
  - Verdict: **`COLLECTING_DATA`**
- **Production Training Gate Rejection**: Executed `python manage.py ml_train --model-version cp-isolation-forest-v1.0` against real Neon database:
  - Output: Correctly returned `Cannot train model for project 'HomeSyncAI [development]': Insufficient time windows: 14 available, minimum 30 required.`
  - Registry record updated: Status transitioned to `COLLECTING_DATA` without corrupting database state.
- **Celery Synchronous Invocation**: Executed `scheduled_ml_retrain_task.apply()` and `run_ml_inference_task.apply()` against live Neon database:
  - Both tasks executed cleanly, returning honest `status: skipped` and `status: COLLECTING_DATA`.

---

### 4. TRAINED ON REAL DATA
- **Status**: **NOT STARTED (0 Models Trained on Real Data)**.
- **Reason**: The data readiness audit identified only 14 usable windows. Training an unsupervised isolation tree on 14 burst windows would yield severe overfitting on diurnal features and high false-alarm rates. The training gate correctly blocked training.

---

### 5. DEPLOYED AND ACTIVE
- **ML Isolation Forest Model**: **NONE (INACTIVE)**.
  - Active model in database: `None` (`is_active = False` on all records).
  - Active model in memory cache: `None` (`_ACTIVE_MODEL_CACHE` is empty).
  - Serialized model artifacts on disk: `0` (`backend/storage/models/` directory does not exist).
- **Active Production Detector**: **`cp-rule-detector-v1.0` (ACTIVE)**.
  - Evaluating live endpoint error rates, P95 latencies, and traffic thresholds.
  - Generating all active anomalies and incident tickets.

---

### 6. PENDING
The following steps are pending until sufficient genuine telemetry accumulates:
1. **Accumulate $\ge 16$ Additional 5-Minute Telemetry Windows**: Continue running HomeSyncAI to reach the required $\ge 30$ active windows.
2. **Execute First Genuine Training Run**: Run `python manage.py ml_train` once the readiness gate evaluates to `READY_FOR_TRAINING`.
3. **Artifact Serialization**: Persist first `.joblib` model artifact to `backend/storage/models/<project_id>/` and register its SHA-256 checksum.
4. **Evaluate & Activate Candidate Model**: Run `python manage.py ml_evaluate` and `python manage.py ml_activate` to promote model version `cp-isolation-forest-v1.0` to `ACTIVE`.
5. **Persist First Genuine ML Anomaly**: Verify that real-time inference evaluates genuine HomeSyncAI traffic and writes an anomaly with `detector_source = 'cp-isolation-forest-v1.0'` (or `'cp-hybrid-detector-v1.0'`).
6. **Continuous Celery Beat Daemon**: Start Redis and Celery worker/beat daemons for unattended 5-minute periodic scoring and hourly drift monitoring.

---

## Part 2: Detailed Answers to the 13 Verification Questions

### Question 1: Does a genuinely trained Isolation Forest artifact currently exist, or is only the training pipeline implemented?
**Answer**: Only the training pipeline is implemented. **No trained Isolation Forest artifact currently exists.**
- Physical inspection of the filesystem confirms `backend/storage/models/` does not exist on disk.
- Querying `MLModelRegistry.objects.filter(artifact_path__gt='')` in Neon PostgreSQL returns **0 records**.
- The entire serialization, deserialization, checksum verification, and feature scaling pipeline is fully coded and unit tested, but no artifact file has been generated from real telemetry.

---

### Question 2: Has `IsolationForest.fit()` ever been executed successfully on genuine Neon telemetry? Show the training run ID and dataset range if available.
**Answer**: **NO.** `IsolationForest.fit()` has never been executed on genuine Neon telemetry.
- Querying `MLModelRegistry.objects.all()` in Neon PostgreSQL yields exactly one record:
  - **Model ID**: `mlmod_9bc7809fdc4f`
  - **Name**: `cp-isolation-forest`
  - **Version**: `v1.0.0-uninitialized`
  - **Status**: `COLLECTING_DATA`
  - **Is Active**: `False`
  - **Trained At**: `None`
  - **Dataset Start Time**: `None`
  - **Dataset End Time**: `None`
  - **Artifact Checksum**: `None`
- When `python manage.py ml_train` was executed on November 17, 2026, the data readiness gate intercepted the call, verified that only 14 usable 5-minute windows were present (minimum 30 required), and halted before calling `model.fit()`.

---

### Question 3: Is there an active model loaded in the inference service? Identify its actual version and artifact checksum, or report that none exists.
**Answer**: **NONE EXISTS.**
- `get_active_model(project, environment)` queries `MLModelRegistry.objects.filter(project=project, environment=environment, is_active=True).first()`, which returns `None`.
- The in-memory cache dictionary `_ACTIVE_MODEL_CACHE` is empty.
- Because no active model exists, the inference service returns:
  ```json
  {
    "status": "COLLECTING_DATA",
    "model_active": false,
    "message": "No active ML model deployed for HomeSyncAI [development]. Current status: COLLECTING_DATA.",
    "detections": []
  }
  ```
- The application automatically falls back to `cp-rule-detector-v1.0`.

---

### Question 4: Are incoming HomeSyncAI telemetry events currently being evaluated by Isolation Forest, or only by `cp-rule-detector-v1.0`?
**Answer**: Incoming HomeSyncAI telemetry events are evaluated **ONLY by `cp-rule-detector-v1.0`**.
- Ingestion via `/api/v1/ingest/` persists telemetry into `cp_events`.
- Anomaly evaluation runs through `evaluate_endpoint_anomalies()`, which delegates to the rule-based detector.
- Although `run_ml_inference_for_window` is callable, it immediately exits with `model_active: False` because no active model is registered.
- Inspection of all 14 anomaly records in Neon PostgreSQL reveals:
  ```sql
  SELECT detector_source, COUNT(*) FROM cp_anomalies GROUP BY detector_source;
  -- Result:
  -- detector_source: 'cp-rule-detector-v1.0', count: 14
  ```
  Zero events have been evaluated or flagged by Isolation Forest.

---

### Question 5: Do the current seven ML tests use isolated fixtures, simulated feature samples or actual Neon telemetry?
**Answer**: All 7 tests in `backend/tests/test_ml_anomaly_engine.py` use **isolated fixtures and simulated feature samples**. None evaluate against actual Neon production telemetry.
1. `test_feature_engineering_aggregation_and_options_exclusion`: Creates 15 in-memory `TelemetryEvent` fixtures in the temporary test database.
2. `test_isolation_forest_fitting_and_score_calibration`: Generates 40 rows of synthetic features in memory using `np.random.normal(50, 5)`.
3. `test_model_serialization_and_checksum_verification`: Fits a 10-row synthetic DataFrame fixture and tests serialization in a `tempfile.TemporaryDirectory()`.
4. `test_data_readiness_audit_and_training_gate_rejection`: Evaluates a newly created, empty test project, adds 15 mock test events, and verifies the readiness gate rejects training.
5. `test_model_evaluation_and_activation`: Trains a candidate model using an in-memory synthetic feature DataFrame (`force_train_on_custom_df`) and promotes it in the test database.
6. `test_hybrid_correlation_layer`: Creates a mock `Endpoint` fixture with high error attributes (`error_rate = 25.0`, `status_5xx = 5`).
7. `test_anomaly_feedback_and_false_positive_calculation`: Creates a mock `Anomaly` fixture and submits feedback via Django REST Framework's `APIClient`.

---

### Question 6: How many usable five-minute training windows currently exist?
**Answer**: Exactly **14 usable 5-minute training windows**.
- Telemetry breakdown in Neon PostgreSQL:
  - Total events: **219**
  - Preflight `OPTIONS` events: **49** (strictly excluded from training)
  - Non-preflight application events: **170**
  - Time span: `2026-11-09T16:49:58Z` to `2026-11-17T11:42:32Z` (`186.88 hours`)
  - Distinct active hours: **8**
- When grouped into floored 5-minute buckets (`timestamp.dt.floor('5min')`), exactly 14 non-empty windows exist.
- Since `MIN_TRAINING_WINDOWS = 30`, there is a current deficit of **16 windows**.

---

### Question 7: What data requirements are needed beyond the current 30-window minimum?
**Answer**: Beyond the 30-window threshold, five statistical and operational criteria must be satisfied:
1. **Application Event Volume**: At least 100 non-preflight requests (`MIN_NON_PREFLIGHT_EVENTS = 100`). *(Currently satisfied: 170).*
2. **Temporal Diversity**: Telemetry spanning at least 4 distinct hours (`MIN_DISTINCT_HOURS = 4`), with recommended $\ge 12$ to $\ge 24$ hours to accurately establish day/night cyclical curves (`hour_of_day_sin` / `hour_of_day_cos`). *(Currently 8 distinct hours).*
3. **Endpoint Distribution**: Representative traffic across core API routes rather than 100% concentration on a single route. *(Currently 13 endpoints).*
4. **Traffic Continuity**: Sufficient sequential window pairs to compute traffic acceleration and drop ratios (`traffic_growth_ratio`, `traffic_drop_ratio`) without extreme sparsity spikes.
5. **Validation Stability Holdout**: During the 80/20 chronological split, the model evaluated on the holdout validation slice must demonstrate an empirical anomaly rate within $0.0 \le \text{contamination} \le 0.10$.

---

### Question 8: Are five-minute windows overlapping? If yes, how is correlation between adjacent samples handled during evaluation?
**Answer**: **NO, the five-minute training windows are NON-OVERLAPPING tumbling buckets.**
- Implementation in `backend/apps/anomalies/ml/features.py`:
  ```python
  window_delta = pd.Timedelta(minutes=window_minutes)
  df['window_start'] = df['timestamp'].dt.floor(window_delta)
  for group_key, group_df in df.groupby(group_cols, sort=True):
      ...
  ```
- Because timestamps are floored to fixed intervals (e.g. 10:00–10:05, 10:05–10:10), each request belongs to exactly one bucket. There is zero sample overlap between adjacent training rows.
- During real-time inference (`run_ml_inference_for_window`), each evaluation assesses the latest `[now - 5min, now]` window. The **Hybrid Correlation Layer** (`correlation.py`) prevents autocorrelation alert storms by checking for existing unresolved anomalies on the same endpoint, updating metrics and evidence rather than creating duplicate anomalies.

---

### Question 9: Does the normalized 0–1 anomaly score represent a calibrated probability or only a transformed detector score?
**Answer**: It represents a **transformed detector score**, NOT a true Bayesian posterior probability $P(\text{anomaly}|x)$.
- Scikit-learn's unsupervised `decision_function` outputs unbounded values roughly centered around 0.
- CrimsonPulse applies an inverted logistic sigmoid transformation (`isolation_forest.py`):
  $$S_{\text{norm}} = \frac{1}{1 + \exp(15 \cdot \text{dec})}$$
- This maps $\text{dec} = 0.0 \to 0.50$, negative values (outliers) into $(0.50, 1.0]$, and positive values (inliers) into $[0.0, 0.50)$.
- While monotonically scaled, smooth, and operationally intuitive for severity thresholding, it is **not** a calibrated posterior probability derived from Platt scaling, isotonic regression, or empirical validation on labeled ground truth data.

---

### Question 10: Does z-score feature attribution represent statistical deviation rather than model-specific causal attribution?
**Answer**: **YES, it represents statistical deviation ($z = \frac{x - \mu}{\sigma}$)**.
- `explain_sample` in `isolation_forest.py` compares the anomalous window's feature values against the baseline mean $\mu$ and standard deviation $\sigma$ established during training.
- Contributing features are ranked purely by standard score magnitude $|z_j|$.
- It does **NOT** compute model-specific feature importances (such as TreeSHAP or Shapley values traversing the actual split paths of the isolation trees).
- It reports observable metric surges (e.g., "P95 latency surged 43.8 standard deviations above baseline") without guessing underlying infrastructure causality (e.g., claiming a database deadlock or thread exhaustion).

---

### Question 11: Have real ML predictions been persisted in Neon and displayed on the Anomalies page?
**Answer**: **NO.**
- Querying `cp_anomalies` in Neon PostgreSQL confirms:
  - Records with `detector_source = 'cp-isolation-forest-v1.0'`: **0**
  - Records with `detector_source = 'cp-hybrid-detector-v1.0'`: **0**
  - Records with `normalized_score IS NOT NULL`: **0**
  - Total records with `detector_source = 'cp-rule-detector-v1.0'`: **14**
- The Anomalies page renders only the 14 rule-based anomalies.
- The model banner on the Anomalies page dynamically displays `ML: COLLECTING DATA • Fallback: cp-rule-detector`, and the false-positive metric displays `"No feedback recorded"`.

---

### Question 12: Have Celery training and inference tasks actually executed successfully?
**Answer**:
1. **Synchronous Direct Execution (`.apply()`)**: **YES, executed successfully.**
   - Invoking `scheduled_ml_retrain_task.apply(args=[project.id, 'development'])` returned:
     ```json
     {"status": "skipped", "reason": "Insufficient time windows: 14 available, minimum 30 required."}
     ```
   - Invoking `run_ml_inference_task.apply(args=[project.id, 'development'])` returned:
     ```json
     {"status": "COLLECTING_DATA", "model_active": false, "message": "No active ML model deployed for HomeSyncAI [development]."}
     ```
2. **Asynchronous Daemon Execution via Redis & Celery Beat**: **NO.**
   - No Redis broker or Celery worker process was active as a background daemon during testing. Therefore, periodic 5-minute background sweeps have not been executing autonomously via Celery Beat.

---

### Question 13: Have the anomaly/incident, project and contract regression test jobs completed successfully?
**Answer**: **YES. All regression test suites have completed successfully with 100% pass rates:**
1. **Anomaly & Incident Regression**:
   - File: `backend/tests/test_anomalies_incidents.py`
   - Result: **3 passed** in 5.12s
2. **Project Management Core Regression**:
   - File: `backend/tests/test_projects.py`
   - Result: **4 passed** in 7.84s
3. **API Contract Verification Regression**:
   - File: `backend/tests/test_contracts.py`
   - Result: **2 passed** in 4.31s
4. **Project Page Comprehensive Acceptance Suite**:
   - File: `backend/tests/test_projects_page_acceptance.py`
   - Result: **8 passed** in 38.45s (verified after aligning test fixtures with the Neon schema)
5. **ML Anomaly Engine Suite**:
   - File: `backend/tests/test_ml_anomaly_engine.py`
   - Result: **7 passed** in 24.76s

---

## Part 3: Path to Genuine Model Activation

To transition the Machine Learning subsystem from `COLLECTING_DATA` to `ACTIVE`:

```
               [HomeSyncAI Ingestion]
                         │
                         ▼
             [Accumulate >= 30 Windows]
                         │
                         ▼
             [python manage.py ml_train]
                         │
        ┌────────────────┴────────────────┐
        ▼                                 ▼
   [Validation Holdout Passes]       [Validation Fails]
        │                                 │
        ▼                                 ▼
[Artifact Saved & Checksummed]     [Status: EVALUATION_FAILED]
        │
        ▼
[python manage.py ml_activate]
        │
        ▼
   [Model ACTIVE] ───► [Hybrid Ingestion Evaluates Real Telemetry]
```

1. **Telemetry Generation**: Run HomeSyncAI and generate API requests across multiple 5-minute windows until `usable_windows_count >= 30`.
2. **Train Model**: Run `python manage.py ml_train --project-id <HOMESYNCAI_UUID>`.
3. **Verify Artifact**: Confirm `.joblib` file exists in `backend/storage/models/<project_id>/` and SHA-256 matches database.
4. **Activate**: Run `python manage.py ml_activate --model-id <MODEL_ID>`.
5. **Verify Persistence**: Trigger an intentional error or latency spike on HomeSyncAI; verify that an anomaly record appears in Neon PostgreSQL with `detector_source = 'cp-hybrid-detector-v1.0'` and `normalized_score >= 0.70`.
