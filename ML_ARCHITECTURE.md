# CRIMSONPULSE AI — MACHINE LEARNING ANOMALY DETECTION ENGINE
## Production Architecture & Technical Specification

---

### Executive Overview

CrimsonPulse AI implements a multi-project, environment-isolated Anomaly Detection Engine combining an unsupervised multivariate **Isolation Forest** (`scikit-learn`) with a deterministic **Rule-Based Detector** (`cp-rule-detector-v1.0`).

Core design guarantees:
1. **Strict Project & Environment Isolation**: Readiness audits, training sets, `.joblib` artifacts, activation locks, drift baselines, and `MLInferenceRun` logs are partitioned independently per `(project, environment)` (`development`, `staging`, `production`).
2. **Zero-PII Feature Extraction**: Fixed 5-minute window aggregations computed strictly from sanitized telemetry fields (`method`, `normalized_path`, `status_code`, `response_time_ms`, UTC `timestamp`), with CORS `OPTIONS` preflights and corrupt values (`NaN`, `Inf`, latency `< 0`, status outside `100..599`) excluded.
3. **Backward-Compatible Feature Versioning (`v1.0` & `v2.0`)**: Legacy `v1.0` models (20 features, used by `cp-isoforest-v1.0`) remain loadable alongside the orthogonal 22-feature `v2.0` schema used for all new training runs.
4. **Calibrated Scoring & Operational OOD Safeguard**: Decision function outputs are transformed via sigmoid calibration $S_{\text{norm}} \in [0.0, 1.0]$ and paired with an upward statistical Out-Of-Distribution (OOD) guard so severe latency surges or sudden 5xx outages above a zero-error baseline are flagged reliably.
5. **Cryptographic Artifact Security**: Path-traversal prevention, directory containment under `ANOMALY_ML_MODEL_DIR`, non-overwrite versioning, atomic `tempfile` + `0o600` serialization, and mandatory SHA-256 verification before deserialization.
6. **Honest Unsupervised Telemetry & Auditability**: Never mislabels unsupervised outlier rates as supervised accuracy/precision/recall/F1. Persists `MLInferenceRun` execution history, deduplicates identical observation windows unless `--force` is specified, and computes non-double-counted human review false positive rates.

---

### 1. High-Level Architecture

```
            ┌──────────────────────────────────────────────────┐
            │     Monitored Applications & CrimsonPulse SDK    │
            └────────────────────────┬─────────────────────────┘
                                     │ Batched HTTP Telemetry
                                     ▼
            ┌──────────────────────────────────────────────────┐
            │   Telemetry Ingestion & Validation Pipeline      │
            │  • Finite latency >= 0, status 100..599, UTC TS  │
            │  • Neon PostgreSQL (cp_telemetry_events)         │
            └────────────────────────┬─────────────────────────┘
                                     │
         ┌───────────────────────────┴───────────────────────────┐
         ▼                                                       ▼
┌─────────────────────────────────────┐         ┌─────────────────────────────────────┐
│   Deterministic Rule Detector       │         │   Isolation Forest ML Engine        │
│       cp-rule-detector-v1.0         │         │    Schema v2.0 (22 features)        │
│                                     │         │    Schema v1.0 legacy compatible    │
│ • Error Rate >= 5%                  │         │ • Causal 5m window aggregation      │
│ • P95 Latency >= 2.2x Baseline      │         │ • Tree isolation + OOD safeguard    │
└──────────────────┬──────────────────┘         └──────────────────┬──────────────────┘
                   │                                               │
                   └───────────────────────┬───────────────────────┘
                                           ▼
            ┌──────────────────────────────────────────────────┐
            │     Configurable Hybrid Correlation Engine       │
            │    Strategy: hybrid | ml_only | rule_only        │
            │  • Deduplicates active window/endpoint alerts    │
            │  • Correlates into unified Incident episodes     │
            │  • Records MLInferenceRun & Anomaly evidence     │
            └────────────────────────┬─────────────────────────┘
                                     │
                                     ▼
            ┌──────────────────────────────────────────────────┐
            │   Neon PostgreSQL + Django REST API + React UI   │
            │   cp_anomalies | cp_ml_models | cp_ml_inference  │
            └──────────────────────────────────────────────────┘
```

---

### 2. Feature Engineering & Data Hygiene (`features.py`)

#### 2.1 Telemetry Validation & Preflight Exclusion
Both ingestion (`backend/apps/telemetry/services.py`) and feature extraction (`backend/apps/anomalies/ml/features.py`) enforce:
- HTTP `OPTIONS` requests are stored for CORS traffic visibility but excluded from latency percentiles, error rate baselines, readiness window gates, and ML feature windows.
- Non-finite (`NaN`, `Inf`) or negative response times (`response_time_ms < 0`) and invalid HTTP statuses (`< 100` or `> 599`) are rejected or dropped before aggregation.
- Timestamps are normalized strictly to UTC timezone-aware datetimes before binning into fixed `window_minutes` (default: 5 minutes) buckets. Empty windows are dropped.

#### 2.2 Feature Schema `v2.0` (22 Orthogonal Features — Default)
Defined in `CORE_FEATURE_NAMES_V2` (`backend/apps/anomalies/ml/constants.py`):

| Category | Feature Name | Definition |
| :--- | :--- | :--- |
| **Traffic / Scale** | `request_count` | Non-OPTIONS requests in the window |
| | `requests_per_minute` | `request_count / window_minutes` |
| | `unique_endpoint_count` | Distinct monitored `endpoint_key` values active in the window |
| | `traffic_growth_ratio` | Causal fractional increase over immediately preceding window ($\ge 0$) |
| | `traffic_drop_ratio` | Causal fractional drop from immediately preceding window ($\ge 0$) |
| **Latency Distribution** | `min_latency_ms` | Minimum observed latency in ms |
| | `avg_latency_ms` | Mean response latency in ms |
| | `p50_latency_ms` | 50th percentile latency in ms |
| | `p95_latency_ms` | 95th percentile latency in ms |
| | `p99_latency_ms` | 99th percentile latency in ms |
| | `max_latency_ms` | Maximum observed latency in ms |
| | `latency_std_dev` | Sample standard deviation in ms |
| | `latency_iqr_ms` | Interquartile range ($P_{75} - P_{25}$) in ms |
| | `latency_ratio_to_baseline` | Causal ratio `avg_latency_ms / prior_baseline` (uses model's trained `avg_latency_ms.mean` at inference/drift or strictly prior windows at training; clamped to `[0.01, 100.0]`) |
| **Errors** | `status_2xx_count` | Count of 2xx responses |
| | `status_4xx_count` | Count of 4xx responses |
| | `status_5xx_count` | Count of 5xx responses |
| | `client_error_rate` | `status_4xx_count / request_count * 100` |
| | `server_error_rate` | `status_5xx_count / request_count * 100` |
| | `overall_error_rate` | `(4xx + 5xx) / request_count * 100` |
| **Temporal Context** | `hour_of_day` | UTC hour (`0..23`) |
| | `day_of_week` | UTC day of week (`0..6`) |

#### 2.3 Legacy `v1.0` Compatibility
`CORE_FEATURE_NAMES_V1` (20 features, containing `median_latency_ms` without `unique_endpoint_count`, `min_latency_ms`, `latency_iqr_ms`) is preserved automatically whenever scoring or evaluating an existing `feature_schema_version == 'v1.0'` artifact such as `cp-isoforest-v1.0`.

#### 2.4 Training / Inference Parity
To prevent training-serving skew on causal delta features (`traffic_growth_ratio`, `traffic_drop_ratio`, `latency_ratio_to_baseline`), `run_ml_inference_for_window()` queries a $2\times$ lookback window and supplies the model's `training_baselines['avg_latency_ms']['mean']` reference before scoring the target window slice.

---

### 3. Model Algorithm, Calibration & OOD Safeguard (`isolation_forest.py`)

- **Base Estimator**: `sklearn.ensemble.IsolationForest(n_estimators=100, contamination=0.05, random_state=42, bootstrap=False)`
- **Score Calibration**:
  $$S_{\text{tree}}(x) = \frac{1}{1 + e^{15.0 \cdot \text{decision\_function}(x)}}$$
- **Upward Operational Out-of-Distribution (OOD) Safeguard**: Tree splits inside `[min_train, max_train]` saturate above training maxima and skip constant zero-error training features (`server_error_rate == 0`). When critical upward fault KPIs (`avg_latency_ms`, `p95_latency_ms`, `p99_latency_ms`, `max_latency_ms`, `latency_ratio_to_baseline`, `server_error_rate`, `overall_error_rate`, `status_5xx_count`) exceed both historical training maxima and `mean + 4 * max(std, 1.0)` with peak $z \ge 5.0$, the normalized score incorporates $1 / (1 + e^{-0.5 (z_{\text{peak}} - 5.0)})$.
- **Thresholds (`constants.py`)**:
  - `ANOMALY_SCORE_THRESHOLD = 0.65` (triggers detection when `predict == -1` or `normalized_score >= 0.65`)
  - Severity mapping: `critical` ($\ge 0.85$), `high` ($\ge 0.75$), `medium` ($\ge 0.65$), `low` ($< 0.65$).

---

### 4. Readiness Gate, Lifecycle & Cryptographic Storage

#### 4.1 Data Readiness Thresholds (`data_readiness.py`)
- **Minimum bootstrap gates**: `MIN_TRAINING_WINDOWS = 30`, `MIN_NON_PREFLIGHT_EVENTS = 100`, `MIN_DISTINCT_HOURS = 4`.
- **Recommended robustness targets**: `RECOMMENDED_TRAINING_WINDOWS = 50` ($\ge 10$ validation windows under 80/20 split), `RECOMMENDED_DISTINCT_HOURS = 12`.
- `assess_global_data_readiness()` explicitly separates workspace-wide combined totals (`global_summary`) from per-project/environment readiness (`project_readiness`) and scopes API callers strictly by organization membership.

#### 4.2 Training, Evaluation & Transactional Activation
1. **Train (`training.py`)**: Validates version labels against traversal tokens, blocks duplicate `(project, environment, version)` collisions, splits chronologically 80% train / 20% holdout validation, records `training_duration_ms`, runs a synthetic latency/5xx perturbation probe, saves via `ModelArtifactStorage`, and registers as `TRAINED` (`is_active=False`). Never mutates or overwrites existing active models.
2. **Evaluate (`evaluation.py`)**: Re-verifies artifact existence, containment, SHA-256 checksum, schema parity, `synthetic_fault_probe`, and loads historical holdout validation data automatically if none was supplied (`MAX_VALIDATION_ANOMALY_RATE = 0.35`). Moves to `READY_FOR_ACTIVATION` or `EVALUATION_FAILED`.
3. **Activate & Rollback (`evaluation.py`)**: Enforces `expected_project_id` and `expected_environment` guards, locks `(project, environment)` registry rows via `select_for_update()`, retires prior active models (`RETIRED`), promotes the verified artifact atomically, and invalidates in-memory caches. `rollback_model()` restores a verified `RETIRED` model safely.

#### 4.3 Storage Abstraction (`storage.py`)
- `ModelArtifactStorage` ABC defines `build_artifact_path`, `save_artifact`, `load_artifact`, and `artifact_exists`.
- `LocalFilesystemArtifactStorage` anchors strictly to `settings.ANOMALY_ML_MODEL_DIR` (`backend/storage/ml_models/`), sanitizes path tokens, blocks `..` / external symlinks (`ensure_contained`), writes via temporary file + `os.chmod(..., 0o600)` + `os.replace`, enforces `allow_overwrite=False`, and requires non-empty SHA-256 matching on load.

---

### 5. Inference Engine, Correlation & Feedback (`inference.py`, `correlation.py`, `feedback.py`)

- **Explicit Inference Outcomes (`INFERENCE_STATUSES`)**:
  `completed_no_anomalies`, `completed_anomalies_detected`, `no_recent_telemetry`, `no_valid_windows`, `no_active_model`, `invalid_artifact`, `inference_failed`, `skipped_already_processed`.
- **Window Deduplication & Audit Trail**: Each run logs an `MLInferenceRun` (`cp_ml_inference_runs`) row capturing feature values, normalized/raw score, and detection outcome. Concurrent/repeat calls for the same window skip duplicate scoring (`skipped_already_processed`) unless `force=True`.
- **Hybrid Correlation Strategies**: Controlled by `ANOMALY_DETECTOR_STRATEGY` (`hybrid`, `ml_only`, `rule_only`). When detecting an ML window anomaly, `persist_ml_window_detection()` attributes the alert to the highest severity/latency endpoint in that window and correlates it into `Anomaly` (`cp_anomalies`) + `Incident`.
- **Human Feedback**: Supports `confirmed_anomaly`, `false_positive`, `expected_behavior`, and `needs_investigation`. Prevents identical duplicate reviews (`409 Conflict`), restricts `viewer` roles (`403 Forbidden`), and deduplicates across multiple reviewers per anomaly so empirical FPR ($\frac{\text{False Positives}}{\text{Confirmed} + \text{False Positives}}$) never double-counts.

---

### 6. System Modules & Database Tables

| Component | Location | Responsibility |
| :--- | :--- | :--- |
| **Models** | `backend/apps/anomalies/models.py` | `Anomaly` (`cp_anomalies`), `MLModelRegistry` (`cp_ml_models`), `MLInferenceRun` (`cp_ml_inference_runs`), `AnomalyFeedback` (`cp_anomaly_feedback`) |
| **Constants & Schemas** | `backend/apps/anomalies/ml/constants.py` | `v1.0` & `v2.0` schemas, thresholds, readiness limits, detector strategies |
| **Storage Backend** | `backend/apps/anomalies/ml/storage.py` | `ModelArtifactStorage`, `LocalFilesystemArtifactStorage`, SHA-256 & containment guards |
| **Feature Extraction** | `backend/apps/anomalies/ml/features.py` | UTC window binning, preflight filtering, `v1.0`/`v2.0` vectors, causal baseline ratios |
| **Readiness Audit** | `backend/apps/anomalies/ml/data_readiness.py` | Project/env isolated readiness + global workspace audit |
| **Detector Wrapper** | `backend/apps/anomalies/ml/isolation_forest.py` | `CrimsonIsolationForest`, calibration, OOD safeguard, z-score explainability |
| **Training & Eval** | `backend/apps/anomalies/ml/training.py`, `evaluation.py` | Chronological split, fault probe, holdout validation, transactional activation/rollback |
| **Inference & Drift** | `backend/apps/anomalies/ml/inference.py`, `drift.py` | Audited window scoring, corruption detection, schema-matched drift z-scores |
| **Correlation & Feedback** | `backend/apps/anomalies/ml/correlation.py`, `feedback.py` | Strategy routing, incident deduplication, non-double-counted FPR metrics |
| **API & Celery** | `backend/apps/anomalies/views.py`, `serializers.py`, `tasks.py` | RBAC REST endpoints & Celery Beat periodic inference/drift sweeps |
| **Management CLI** | `backend/apps/anomalies/management/commands/ml_*.py` | `ml_data_readiness`, `ml_train`, `ml_evaluate`, `ml_activate`, `ml_infer`, `ml_status` |
