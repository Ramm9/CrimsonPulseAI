"""
ML Anomaly Detection Constants and Configuration Schemas.
"""
from common.constants import (
    MODEL_STATUS_NOT_TRAINED,
    MODEL_STATUS_COLLECTING_DATA,
    MODEL_STATUS_INSUFFICIENT_DATA,
    MODEL_STATUS_TRAINING,
    MODEL_STATUS_TRAINED,
    MODEL_STATUS_EVALUATION_FAILED,
    MODEL_STATUS_READY_FOR_ACTIVATION,
    MODEL_STATUS_ACTIVE,
    MODEL_STATUS_RETIRED,
    DETECTOR_SOURCE_RULE,
    DETECTOR_SOURCE_ML,
    DETECTOR_SOURCE_HYBRID,
)

FEATURE_SCHEMA_VERSION_V1 = "v1.0"
FEATURE_SCHEMA_VERSION = "v2.0"

# Legacy 20-feature schema (retained for strict backward compatibility with v1.0 artifacts)
CORE_FEATURE_NAMES_V1 = [
    "request_count",
    "requests_per_minute",
    "traffic_growth_ratio",
    "traffic_drop_ratio",
    "avg_latency_ms",
    "median_latency_ms",
    "p50_latency_ms",
    "p95_latency_ms",
    "p99_latency_ms",
    "max_latency_ms",
    "latency_std_dev",
    "latency_ratio_to_baseline",
    "status_2xx_count",
    "status_4xx_count",
    "status_5xx_count",
    "client_error_rate",
    "server_error_rate",
    "overall_error_rate",
    "hour_of_day",
    "day_of_week",
]

# Canonical v2.0 orthogonal APM feature set derived cleanly from TelemetryEvent schema
# (removes exact collinear median/p50 duplicate and replaces zero-variance placeholder
# with causal baseline ratio, min latency, latency IQR, and active endpoint breadth).
CORE_FEATURE_NAMES_V2 = [
    # Traffic features
    "request_count",
    "requests_per_minute",
    "unique_endpoint_count",
    "traffic_growth_ratio",
    "traffic_drop_ratio",
    # Latency distribution features
    "min_latency_ms",
    "avg_latency_ms",
    "p50_latency_ms",
    "p95_latency_ms",
    "p99_latency_ms",
    "max_latency_ms",
    "latency_std_dev",
    "latency_iqr_ms",
    "latency_ratio_to_baseline",
    # Error features
    "status_2xx_count",
    "status_4xx_count",
    "status_5xx_count",
    "client_error_rate",
    "server_error_rate",
    "overall_error_rate",
    # Temporal features (UTC)
    "hour_of_day",
    "day_of_week",
]

# Default feature names used for new training runs
CORE_FEATURE_NAMES = CORE_FEATURE_NAMES_V2


def get_feature_names_for_schema(schema_version: str = FEATURE_SCHEMA_VERSION) -> list[str]:
    if schema_version == FEATURE_SCHEMA_VERSION_V1:
        return list(CORE_FEATURE_NAMES_V1)
    return list(CORE_FEATURE_NAMES_V2)


# Training and Window Defaults
DEFAULT_WINDOW_MINUTES = 5
DEFAULT_CONTAMINATION = 0.05
DEFAULT_N_ESTIMATORS = 100
DEFAULT_RANDOM_STATE = 42

# Strict Data Readiness Thresholds
# 30 windows (~24 train + 6 validation on 80/20 split) is the minimum bootstrap floor;
# >= 50 windows (>= 10 validation windows) is recommended to reduce small-holdout variance.
MIN_TRAINING_WINDOWS = 30
RECOMMENDED_TRAINING_WINDOWS = 50
MIN_NON_PREFLIGHT_EVENTS = 100
MIN_DISTINCT_HOURS = 4
RECOMMENDED_DISTINCT_HOURS = 12
MIN_VALIDATION_WINDOWS = 6

# Scoring Thresholds
# Decision-function boundary maps to normalized_score = 0.50;
# >= 0.65 filters borderline noise while flagging meaningful statistical outliers.
ANOMALY_SCORE_THRESHOLD = 0.65
ANOMALY_SCORE_CRITICAL_THRESHOLD = 0.85
ANOMALY_SCORE_HIGH_THRESHOLD = 0.75
ANOMALY_SCORE_MEDIUM_THRESHOLD = 0.65

# Validation safety ceilings
MAX_VALIDATION_ANOMALY_RATE = 0.35  # Hard stability ceiling; note small val sets (<10 rows) use binomial margin

# Model Lifecycle State Enum references
MODEL_STATUSES = {
    'NOT_TRAINED': MODEL_STATUS_NOT_TRAINED,
    'COLLECTING_DATA': MODEL_STATUS_COLLECTING_DATA,
    'INSUFFICIENT_DATA': MODEL_STATUS_INSUFFICIENT_DATA,
    'TRAINING': MODEL_STATUS_TRAINING,
    'TRAINED': MODEL_STATUS_TRAINED,
    'EVALUATION_FAILED': MODEL_STATUS_EVALUATION_FAILED,
    'READY_FOR_ACTIVATION': MODEL_STATUS_READY_FOR_ACTIVATION,
    'ACTIVE': MODEL_STATUS_ACTIVE,
    'RETIRED': MODEL_STATUS_RETIRED,
}

DETECTOR_SOURCES = {
    'RULE': DETECTOR_SOURCE_RULE,
    'ML': DETECTOR_SOURCE_ML,
    'HYBRID': DETECTOR_SOURCE_HYBRID,
}

DETECTOR_STRATEGIES = ('hybrid', 'ml_only', 'rule_only')
DEFAULT_DETECTOR_STRATEGY = 'hybrid'
