# CRIMSONPULSE AI — MACHINE LEARNING DEPLOYMENT & OPERATIONS GUIDE

---

### 1. Environment & Dependencies

Verified Python dependencies (`backend/requirements.txt`):
- `scikit-learn` (`>=1.9.1` tested with `1.9.1`)
- `numpy`
- `pandas`
- `joblib`
- `scipy`

Activate the backend virtual environment before running CLI or server commands:
```bash
source backend/.venv/bin/activate
pip install -r backend/requirements.txt
```

---

### 2. Django Configuration (`backend/config/settings/base.py`)

```python
ANOMALY_ML_ENABLED = os.environ.get('ANOMALY_ML_ENABLED', 'True') == 'True'
ANOMALY_ML_MODEL_DIR = BASE_DIR / 'storage' / 'ml_models'
ANOMALY_ML_MIN_TRAINING_WINDOWS = int(os.environ.get('ANOMALY_ML_MIN_TRAINING_WINDOWS', '30'))
ANOMALY_ML_INFERENCE_ENABLED = os.environ.get('ANOMALY_ML_INFERENCE_ENABLED', 'True') == 'True'
ANOMALY_ML_WINDOW_MINUTES = int(os.environ.get('ANOMALY_ML_WINDOW_MINUTES', '5'))
ANOMALY_ML_CONTAMINATION = float(os.environ.get('ANOMALY_ML_CONTAMINATION', '0.05'))
ANOMALY_DETECTOR_STRATEGY = os.environ.get('ANOMALY_DETECTOR_STRATEGY', 'hybrid')
```

- `ANOMALY_ML_MODEL_DIR`: Anchored root directory (`backend/storage/ml_models/`). Path traversal outside this root is rejected at save and load time.
- `ANOMALY_DETECTOR_STRATEGY`: Controls live correlation behavior (`hybrid`, `ml_only`, or `rule_only`). Rule detector `cp-rule-detector-v1.0` remains available as deterministic protection/fallback.

---

### 3. New Project / Environment Onboarding Workflow

For every newly integrated service or environment (`development`, `staging`, `production`):

1. **Instrument Service & Verify Telemetry Hygiene**: Send batches containing finite non-negative `responseTime`, valid HTTP `statusCode` (`100..599`), and explicit `environment`. `OPTIONS` preflight traffic is recorded separately and ignored during ML training.
2. **Accumulate Baseline Windows**: Collect at least `30` non-empty 5-minute windows, `100` valid non-OPTIONS events, across `>= 4` distinct UTC hours (`50+` windows across `>= 12` distinct hours recommended to stabilize the 20% holdout validation slice).
3. **Verify Isolated Data Readiness**:
   ```bash
   python backend/manage.py ml_data_readiness --project homesyncai --env development
   ```
4. **Train Candidate Artifact (`TRAINED`, non-active)**:
   ```bash
   python backend/manage.py ml_train --project homesyncai --env development --model-version cp-isoforest-v2.0
   ```
   *(Never overwrites an active model or an existing version tag; pass a distinct `--model-version` for each retrain.)*
5. **Evaluate Integrity, Schema Parity & Holdout Stability (`READY_FOR_ACTIVATION`)**:
   ```bash
   python backend/manage.py ml_evaluate --project homesyncai --env development
   ```
6. **Promote Verified Model to Active Inference (`ACTIVE`)**:
   ```bash
   python backend/manage.py ml_activate --model-id <MLMOD_ID> --project homesyncai --env development
   ```
7. **Dry-Run Inference Verification (`--no-persist`)**:
   ```bash
   python backend/manage.py ml_infer --project homesyncai --env development --window 5 --no-persist
   ```

---

### 4. Management CLI Reference (`backend/apps/anomalies/management/commands/`)

| Command | Purpose & Exact Flags |
| :--- | :--- |
| **`ml_data_readiness`** | Audits Neon telemetry readiness:<br>`python backend/manage.py ml_data_readiness [--project <ID\|SLUG>] [--env <ENV>] [--window 5] [--global] [--json]` |
| **`ml_train`** | Trains isolated `v2.0` Isolation Forest candidate under readiness gates:<br>`python backend/manage.py ml_train --project <ID\|SLUG> [--env development] [--window 5] [--contamination 0.05] [--n-estimators 100] [--model-version <LABEL>] [--json]` |
| **`ml_evaluate`** | Verifies SHA-256, schema parity, synthetic fault probe, and holdout outlier ceiling ($\le 35\%$):<br>`python backend/manage.py ml_evaluate [--model-id <ID>] [--project <ID\|SLUG>] [--env development] [--json]` |
| **`ml_activate`** | Promotes eligible candidate or rolls back to verified `RETIRED` version:<br>`python backend/manage.py ml_activate --model-id <ID> [--project <ID\|SLUG>] [--env <ENV>]`<br>`python backend/manage.py ml_activate --rollback --project <ID\|SLUG> --env development [--model-id <ID>]` |
| **`ml_infer`** | Executes recent window scoring (deduplicated per window unless `--force`):<br>`python backend/manage.py ml_infer --project <ID\|SLUG> [--env development] [--window 5] [--force] [--no-persist] [--json]` |
| **`ml_status`** | Displays detector strategy, active models, registry table, recent `MLInferenceRun` logs, and FPR metrics:<br>`python backend/manage.py ml_status [--project <ID\|SLUG>] [--env <ENV>]` |

---

### 5. Celery Tasks & Periodic Schedule (`backend/apps/anomalies/tasks.py`)

Configured in `CELERY_BEAT_SCHEDULE`:
- `ml-periodic-inference-all-active-projects` (`apps.anomalies.tasks.run_scheduled_ml_inference_sweep_task`, every `*/5` minutes): Iterates active `(project, environment)` models and executes deduplicated inference (`force=False`).
- `ml-hourly-drift-check` (`apps.anomalies.tasks.run_scheduled_drift_sweep_task`, hourly at minute `:15`): Checks telemetry feature z-score drift and recent anomaly rate shifts against active baselines.

Additional on-demand tasks:
- `evaluate_endpoint_anomalies_task(endpoint_id, environment=None)`
- `run_ml_inference_task(project_id, environment='development', window_minutes=5, force=False)`
- `monitor_ml_drift_task(project_id, environment='development')`
- `scheduled_ml_retrain_task(project_id, environment='development')` *(registers candidate in `TRAINED` without auto-promoting over active model)*

Run worker + single beat scheduler in production:
```bash
celery -A config worker -l info -c 4
celery -A config beat -l info
```

---

### 6. REST API Endpoints & RBAC (`/api/v1/anomalies/`)

All endpoints require JWT authentication and enforce organization membership + project role guards (`viewer`: read-only; `developer`: feedback/train/evaluate/infer; `admin`/`owner`: activate/rollback):

- `GET /api/v1/anomalies/` & `GET /api/v1/anomalies/<id>/` (includes `telemetrySeries`, `feedbackHistory`, `detectorStrategy`)
- `PATCH /api/v1/anomalies/<id>/` (`developer`/`admin`/`owner`)
- `GET /api/v1/anomalies/stats/` (includes `activeModel`, `feedbackMetrics`, `detectorStrategy`, `latestInferenceRun`)
- `GET, POST /api/v1/anomalies/<id>/feedback/` (`409` on duplicate identical review by same user)
- `GET /api/v1/anomalies/feedback/metrics/`
- `GET /api/v1/anomalies/ml/readiness/?projectId=...&environment=...` or `?global=true`
- `GET /api/v1/anomalies/ml/models/`
- `POST /api/v1/anomalies/ml/train/` (`developer`/`admin`/`owner`)
- `POST /api/v1/anomalies/ml/models/<id>/evaluate/` (`developer`/`admin`/`owner`)
- `POST /api/v1/anomalies/ml/models/<id>/activate/` (`admin`/`owner` only; cross-project/env guarded)
- `POST /api/v1/anomalies/ml/models/<id>/rollback/` (`admin`/`owner` only)
- `POST /api/v1/anomalies/ml/infer/` & `GET /api/v1/anomalies/ml/inference-runs/`
- `GET /api/v1/anomalies/ml/drift/`

---

### 7. Instant Rollback & Emergency Controls

#### Roll Back to Previous Verified Model
```bash
python backend/manage.py ml_activate --rollback --project homesyncai --env development
```
Or target a specific model ID via UI (**Model Management -> Rollback**) or `POST /api/v1/anomalies/ml/models/<id>/rollback/`.

#### Revert to Rule-Only Detection Without Code Changes
Set `ANOMALY_DETECTOR_STRATEGY=rule_only` (or `ANOMALY_ML_INFERENCE_ENABLED=False`) in environment configuration and reload workers. `cp-rule-detector-v1.0` handles threshold alerts immediately.

---

### 8. Multi-Instance / Cloud Deployment Checklist

When scaling CrimsonPulse across multiple backend/Celery containers (`LocalFilesystemArtifactStorage` is single-node only):
1. **Shared Artifact Storage**: Implement an S3/GCS backend subclassing `ModelArtifactStorage` (`backend/apps/anomalies/ml/storage.py`) before scaling horizontally across ephemeral containers so all workers verify and load identical SHA-256 artifacts.
2. **External Broker & Result Backend**: Point `CELERY_BROKER_URL` and `CELERY_RESULT_BACKEND` to managed Redis, set `CELERY_TASK_ALWAYS_EAGER=False`.
3. **Single Beat Scheduler**: Run **one** `celery beat` replica (or `django-celery-beat` DB scheduler) while running `run_scheduled_ml_inference_sweep_task`; database row locking (`select_for_update()`) prevents duplicate window persistence across overlapping runs.
4. **sklearn Version Parity**: Ensure training and inference containers pin matching `scikit-learn` versions in `backend/requirements.txt` to avoid `InconsistentVersionWarning` during artifact loads.
5. **Database Indexes**: Verify migrations `telemetry.0004` (`project`, `environment`, `-timestamp`), `anomalies.0004` (`MLInferenceRun` & registry/anomaly composite indexes), and `endpoints.0002` are applied before deployment.
