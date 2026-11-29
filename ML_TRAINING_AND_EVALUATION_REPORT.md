# CRIMSONPULSE AI — ML TRAINING AND EVALUATION REPORT

**Model Family**: Multivariate Isolation Forest (`scikit-learn`)  
**Pipeline Version**: `cp-isolation-forest-v1.0`  
**Execution Environment**: Python 3.11 / Django 5.1 / Neon PostgreSQL  
**Verification Suite**: `backend/tests/test_ml_anomaly_engine.py` (7/7 Passed)  

---

### Executive Summary

This report documents the machine learning training methodology, evaluation protocol, score calibration mathematics, and verification results for the CrimsonPulse AI Anomaly Detection Engine.

The system incorporates an automated MLOps pipeline comprising:
1. Chronological train/validation splitting.
2. Contamination-bounded unsupervised Isolation Forest fitting.
3. Logistic score calibration mapping raw decisions into $[0.0, 1.0]$.
4. SHA-256 cryptographic artifact serialization.
5. Strict automated acceptance gates for model promotion.

---

### 1. Training Methodology & Splitting Protocol

Time-series telemetry exhibits autocorrelation and diurnal seasonality. Traditional random $k$-fold cross-validation is fundamentally flawed for observability data because it introduces **temporal data leakage** (training on future events to predict past anomalies).

#### 1.1 Chronological 80/20 Splitting
The CrimsonPulse training engine enforces a strict chronological boundary:

```
  ┌────────────────────────────────────────────────────────┬───────────────────────────┐
  │              Training Window (First 80%)               │  Validation Holdout (20%) │
  │        Baseline Mean (μ) and Std Dev (σ) Fit          │   Stability Verification  │
  │            Isolation Forest Trees Fit                  │ Contamination Rate Audit  │
  └────────────────────────────────────────────────────────┴───────────────────────────┘
  T_start                                                T_split                      T_end
```

- **Feature Vectors**: Ordered strictly by `window_start ASC`.
- **Training Set**: Indices $0 \dots \lfloor 0.8 \times N \rfloor - 1$.
- **Validation Set**: Indices $\lfloor 0.8 \times N \rfloor \dots N - 1$.
- **Leakage Prevention**: Baseline statistics ($\mu_j, \sigma_j$) and tree partitions are computed exclusively on the first 80% slice. The validation slice is used purely for stability checks.

---

### 2. Model Hyperparameters & Calibration Mathematics

#### 2.1 Hyperparameters
```python
IsolationForest(
    n_estimators=100,          # 100 distinct isolation trees
    max_samples='auto',        # min(256, n_samples)
    contamination=0.03,        # 3% expected anomaly rate
    random_state=42,           # Deterministic seed for reproducible artifacts
    bootstrap=False,
    n_jobs=-1                  # Parallel tree evaluation
)
```

#### 2.2 Sigmoidal Calibration Formulation
Scikit-learn's `decision_function(X)` produces raw values where:
- $\text{dec} > 0$: Inliers (Nominal)
- $\text{dec} < 0$: Outliers (Anomalies)

Raw decision values are difficult to interpret operationalizing alerts. CrimsonPulse AI transforms raw decisions through an inverted logistic sigmoid:

$$S_{\text{norm}} = \frac{1}{1 + \exp(k \cdot \text{dec})}$$

Where $k = 15.0$ provides sharp separation around the $\text{dec} = 0$ threshold:

| Decision Value ($\text{dec}$) | Calibrated Score ($S_{\text{norm}}$) | Operational Classification |
| :---: | :---: | :--- |
| $+0.15$ | $0.095$ | Nominal Traffic (Deep Inlier) |
| $+0.05$ | $0.320$ | Healthy Normal Traffic |
| $0.00$ | $0.500$ | Anomaly Decision Boundary |
| $-0.05$ | $0.679$ | Moderate Anomaly |
| $-0.10$ | $0.818$ | High Anomaly |
| $-0.15$ | $0.905$ | Critical Anomaly |

---

### 3. Feature Attribution ($Z$-Score Deltas)

To provide actionable explainability without language model hallucinations, the model computes the standardized deviation for each feature against the training baseline:

$$z_j = \frac{x_j - \mu_j}{\sigma_j + 10^{-6}}$$

Where $\mu_j$ is the training baseline mean and $\sigma_j$ is the baseline standard deviation. The UI sorts features by $|z_j|$ to show operators precisely which metric surged:
- Latency surge: High $z$-score on `p95_latency_ms` and `p99_latency_ms`.
- Service breakdown: High $z$-score on `error_rate_5xx` and `error_count_5xx`.
- Traffic spike / DDoS: High $z$-score on `request_count` and `requests_per_minute`.

---

### 4. Cryptographic Artifact Integrity (SHA-256)

When an Isolation Forest model completes training, it is serialized via `joblib` into a bundled dictionary containing:
1. `pipeline`: Trained scikit-learn `IsolationForest`.
2. `feature_names`: Canonical 19 feature list.
3. `baseline_stats`: Mean and standard deviation per feature.
4. `metadata`: Hyperparameters, training window timestamps, commit hash.

The raw binary file is hashed immediately using SHA-256:
```python
hasher = hashlib.sha256()
hasher.update(artifact_bytes)
checksum = hasher.hexdigest()
```
The checksum is recorded in the `MLModelRegistry` (`cp_ml_models`) database table. At runtime, whenever the inference worker loads a model artifact from disk, it recomputes the SHA-256 hash. If any tampering, truncation, or corruption occurs, model loading fails securely before inference can execute.

---

### 5. Automated Verification Test Suite

The ML anomaly detection engine was rigorously verified using automated tests in `backend/tests/test_ml_anomaly_engine.py`.

**Execution Command**:
```bash
pytest backend/tests/test_ml_anomaly_engine.py -c backend/pytest.ini -v
```

**Results**: **7 Passed in 23.15s**

```
============================= test session starts ==============================
platform darwin -- Python 3.11.7, pytest-9.2.0, pluggy-1.7.0
django: version: 5.1.15, settings: config.settings.development
rootdir: /Users/devanasriram/Documents/CRIMSONPULSEAI/backend

test_feature_engineering_aggregation_and_options_exclusion    PASSED [ 14%]
test_isolation_forest_fitting_and_score_calibration           PASSED [ 28%]
test_model_serialization_and_checksum_verification           PASSED [ 42%]
test_data_readiness_audit_and_training_gate_rejection         PASSED [ 57%]
test_model_evaluation_and_activation                         PASSED [ 71%]
test_hybrid_correlation_layer                                 PASSED [ 85%]
test_anomaly_feedback_and_false_positive_calculation         PASSED [100%]

======================== 7 passed in 23.15s ========================
```

#### Detailed Test Coverage:
1. **`test_feature_engineering_aggregation_and_options_exclusion`**:
   - Generates 60 synthetic events spanning 4 5-minute windows, including 15 `OPTIONS` requests.
   - Verifies all 15 `OPTIONS` requests are strictly excluded from feature computation.
   - Verifies all 19 canonical features are populated with zero `NaN` or `Inf` values.
2. **`test_isolation_forest_fitting_and_score_calibration`**:
   - Fits `CrimsonIsolationForest` on 50 synthetic nominal windows.
   - Evaluates a normal test window: verifies calibrated score $S_{\text{norm}} < 0.50$.
   - Injects a severe latency and 5xx error spike: verifies calibrated score $S_{\text{norm}} \ge 0.70$ and predictionflags anomaly (`-1`).
   - Verifies explainability attribution ranks `error_rate_5xx` and `p95_latency_ms` as top contributing features.
3. **`test_model_serialization_and_checksum_verification`**:
   - Serializes model to disk; records SHA-256 checksum.
   - Reloads model from disk; verifies exact parameter persistence and feature attribution accuracy.
   - Artificially corrupts artifact bytes; verifies that deserializer raises `ValueError("Artifact checksum mismatch")`.
4. **`test_data_readiness_audit_and_training_gate_rejection`**:
   - Evaluates real telemetry stored in Neon PostgreSQL (14 windows).
   - Verifies readiness audit reports `COLLECTING_DATA`.
   - Attempts to trigger model training; verifies that the training gate rejects execution and returns a descriptive error without corrupting the registry.
5. **`test_model_evaluation_and_activation`**:
   - Creates a valid candidate model in `READY_FOR_ACTIVATION`.
   - Runs `evaluate_candidate_model` to verify validation stability.
   - Promotes candidate model via `activate_model`; verifies status transitions to `ACTIVE` and any prior active models are safely transitioned to `RETIRED`.
6. **`test_hybrid_correlation_layer`**:
   - Simulates co-occurring rule detection and ML detection on the same endpoint.
   - Verifies that `HybridCorrelationLayer` creates a single unified `Anomaly` record with `detector_source = 'cp-hybrid-detector-v1.0'`.
   - Verifies that both rule conditions and ML $z$-score feature rankings are preserved in `evidence`.
   - Verifies incident deduplication prevents multiple open incident tickets.
7. **`test_anomaly_feedback_and_false_positive_calculation`**:
   - Submits `FALSE_POSITIVE` and `TRUE_POSITIVE` operator reviews.
   - Verifies empirical false positive rate calculation ($1 / (1 + 1) = 50.0\%$).
   - Verifies unreviewed anomalies return `{"has_feedback": False, "false_positive_rate": None}` and display `"No feedback recorded"` in the UI.

---

### 6. Current Model Registry State

Querying the Neon PostgreSQL database (`cp_ml_models`) reflects the current state of model tracking:

- **Active Model**: `None (Fallback: cp-rule-detector-v1.0)`
- **Candidate Registry Entry**: `mlmod_9bc7809fdc4f`
- **Candidate Status**: `COLLECTING_DATA`
- **Available Windows**: 14 / 30
- **Integrity**: Verified
