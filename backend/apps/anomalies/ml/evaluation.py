"""
Model Evaluation, Activation Gate Verification, and Safe Rollback Engine.

Verifies artifact existence, containment, SHA-256 checksums, feature schema alignment,
algorithm compatibility, project/environment isolation, historical holdout score stability,
and synthetic fault sensitivity before promoting or rolling back any ML model.
"""
from typing import Dict, Any, Optional
import numpy as np
import pandas as pd
from django.db import transaction
from django.db.models import Q
from django.utils import timezone as dj_timezone
from apps.anomalies.models import MLModelRegistry
from apps.telemetry.models import TelemetryEvent
from apps.anomalies.ml.constants import (
    DEFAULT_WINDOW_MINUTES,
    MAX_VALIDATION_ANOMALY_RATE,
    MODEL_STATUSES,
    get_feature_names_for_schema,
)
from apps.anomalies.ml.features import extract_features_from_events
from apps.anomalies.ml.isolation_forest import CrimsonIsolationForest
from apps.anomalies.ml.storage import get_artifact_storage
from apps.anomalies.ml.training import _run_synthetic_fault_probe


def _load_holdout_validation_df(model_entry: MLModelRegistry) -> Optional[pd.DataFrame]:
    """
    Loads the chronological 20% holdout telemetry tail up to `dataset_end_time`
    (matching the exact training dataset scope) when real Neon telemetry exists.
    """
    qs = TelemetryEvent.objects.filter(
        project=model_entry.project,
        environment=model_entry.environment,
        response_time_ms__gte=0,
        status_code__gte=100,
        status_code__lte=599,
    ).exclude(method='OPTIONS')

    if model_entry.dataset_end_time:
        qs = qs.filter(timestamp__lte=model_entry.dataset_end_time)

    projected = list(
        qs.order_by('timestamp').values(
            'id', 'project_id', 'endpoint_id', 'normalized_path', 'method',
            'status_code', 'response_time_ms', 'timestamp',
        )
    )
    if not projected:
        return None

    win_mins = int((model_entry.hyperparameters or {}).get('window_minutes', DEFAULT_WINDOW_MINUTES))
    features_df, _ = extract_features_from_events(
        projected,
        window_minutes=win_mins,
        exclude_preflight=True,
        schema_version=model_entry.feature_schema_version,
    )
    if len(features_df) < 5:
        return None
    n_train = max(int(len(features_df) * 0.8), 4)
    if n_train >= len(features_df):
        return features_df.iloc[-1:].copy()
    return features_df.iloc[n_train:].copy()


def evaluate_model_artifact(
    model_entry: MLModelRegistry,
    validation_df: Optional[pd.DataFrame] = None,
    persist_result: bool = True,
) -> Dict[str, Any]:
    """
    Executes multi-stage verification on a candidate or active MLModelRegistry entry.
    """
    def _fail(reason: str, metrics: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        summary = {'eligible': False, 'reason': reason, 'metrics': metrics or {}}
        if persist_result and not model_entry.is_active:
            model_entry.status = MODEL_STATUSES['EVALUATION_FAILED']
            model_entry.evaluated_at = dj_timezone.now()
            model_entry.evaluation_summary = summary
            model_entry.save(update_fields=['status', 'evaluated_at', 'evaluation_summary', 'updated_at'])
        return {
            'eligible': False,
            'reason': reason,
            'status': MODEL_STATUSES['EVALUATION_FAILED'],
            'metrics': metrics or {},
        }

    if not model_entry.artifact_path:
        return _fail("Model registry record has no artifact_path configured.")
    if not model_entry.artifact_checksum:
        return _fail("Model registry record is missing SHA-256 artifact_checksum.")

    storage = get_artifact_storage()
    if not storage.artifact_exists(model_entry.artifact_path):
        return _fail(f"Artifact file missing or outside authorized storage at '{model_entry.artifact_path}'.")

    try:
        model = CrimsonIsolationForest.load(
            filepath=model_entry.artifact_path,
            expected_checksum=model_entry.artifact_checksum,
            enforce_storage_root=True,
            require_checksum=True,
        )
    except Exception as exc:
        return _fail(f"Artifact verification or deserialization failed: {exc}")

    # Verify algorithm & schema alignment
    if model_entry.algorithm != 'IsolationForest' or model.model.__class__.__name__ != 'IsolationForest':
        return _fail(
            f"Incompatible algorithm '{model.model.__class__.__name__}' (expected 'IsolationForest')."
        )

    expected_features = model_entry.feature_names or get_feature_names_for_schema(model_entry.feature_schema_version)
    if list(model.feature_names) != list(expected_features):
        return _fail(
            f"Feature schema mismatch: artifact defines {len(model.feature_names)} features, "
            f"registry expects {len(expected_features)}."
        )

    if not model.is_fitted or model.training_sample_count <= 0:
        return _fail("Loaded Isolation Forest artifact is not properly fitted.")

    # Metadata completeness checks
    if not model_entry.trained_at:
        return _fail("Training metadata incomplete (trained_at is missing).")

    probe = _run_synthetic_fault_probe(model)
    eval_results: Dict[str, Any] = {
        'checksum_verified': True,
        'schema_version': model_entry.feature_schema_version,
        'algorithm': model.model.__class__.__name__,
        'n_features': len(model.feature_names),
        'training_samples': model.training_sample_count,
        'project': model_entry.project.slug,
        'environment': model_entry.environment,
        'synthetic_fault_probe': probe,
        'disclaimer': (
            'Evaluation measures holdout outlier stability and synthetic fault sensitivity; '
            'true precision/recall/F1 require human-reviewed labeled ground truth.'
        ),
    }

    if not probe.get('fault_sensitivity_passed', False):
        return _fail(
            "Synthetic fault probe failed: injected latency/5xx perturbation did not score higher than nominal baseline.",
            eval_results,
        )

    if validation_df is None:
        validation_df = _load_holdout_validation_df(model_entry)

    if validation_df is not None and not validation_df.empty:
        try:
            is_anomaly, raw_scores, norm_scores = model.score(validation_df)
        except Exception as exc:
            return _fail(f"Holdout validation scoring failed schema check: {exc}", eval_results)

        anomaly_count = int(np.sum(is_anomaly))
        n_val = len(validation_df)
        anomaly_rate = float(anomaly_count / n_val)
        eval_results.update({
            'validation_windows': n_val,
            'anomaly_count': anomaly_count,
            'anomaly_rate_pct': round(anomaly_rate * 100, 2),
            'mean_score': round(float(np.mean(norm_scores)), 4),
            'p95_score': round(float(np.percentile(norm_scores, 95)), 4),
            'max_score': round(float(np.max(norm_scores)), 4),
        })
        if n_val < 10:
            eval_results['small_holdout_warning'] = (
                f"Holdout contains only {n_val} windows; single outlier shifts rate by {round(100.0 / n_val, 1)}%."
            )

        if anomaly_rate > MAX_VALIDATION_ANOMALY_RATE:
            return _fail(
                f"Validation anomaly rate ({eval_results['anomaly_rate_pct']}%) exceeds {int(MAX_VALIDATION_ANOMALY_RATE * 100)}% stability ceiling.",
                eval_results,
            )

    summary = {'eligible': True, 'reason': 'Model artifact verified and eligible for activation.', 'metrics': eval_results}
    if persist_result:
        now = dj_timezone.now()
        model_entry.evaluated_at = now
        model_entry.evaluation_summary = summary
        if not model_entry.is_active:
            model_entry.status = MODEL_STATUSES['READY_FOR_ACTIVATION']
            model_entry.save(update_fields=['status', 'evaluated_at', 'evaluation_summary', 'updated_at'])
        else:
            model_entry.save(update_fields=['evaluated_at', 'evaluation_summary', 'updated_at'])

    return {
        'eligible': True,
        'status': MODEL_STATUSES['ACTIVE'] if model_entry.is_active else MODEL_STATUSES['READY_FOR_ACTIVATION'],
        'metrics': eval_results,
        'reason': summary['reason'],
    }


def activate_model(
    model_entry: MLModelRegistry,
    expected_project_id: Optional[str] = None,
    expected_environment: Optional[str] = None,
    allow_rollback: bool = False,
) -> Dict[str, Any]:
    """
    Atomically promotes an eligible model to ACTIVE status for its project and environment,
    enforcing cross-project/environment isolation, status eligibility, and SHA-256 verification.
    Preserves prior active models in RETIRED state for instant rollback.
    """
    if expected_project_id and expected_project_id != 'all':
        if model_entry.project_id != expected_project_id and model_entry.project.slug != expected_project_id:
            return {
                'success': False,
                'reason': (
                    f"Cross-project activation rejected: model belongs to '{model_entry.project.slug}', "
                    f"not '{expected_project_id}'."
                ),
            }

    if expected_environment and expected_environment != 'all':
        if model_entry.environment != expected_environment.strip().lower():
            return {
                'success': False,
                'reason': (
                    f"Cross-environment activation rejected: model environment is '{model_entry.environment}', "
                    f"not '{expected_environment}'."
                ),
            }

    if model_entry.status == MODEL_STATUSES['EVALUATION_FAILED']:
        return {
            'success': False,
            'reason': 'Cannot activate a model whose status is EVALUATION_FAILED. Retrain or resolve evaluation failure first.',
        }

    if model_entry.status in (
        MODEL_STATUSES['NOT_TRAINED'],
        MODEL_STATUSES['COLLECTING_DATA'],
        MODEL_STATUSES['INSUFFICIENT_DATA'],
        MODEL_STATUSES['TRAINING'],
    ):
        return {
            'success': False,
            'reason': f"Model is in non-activatable state '{model_entry.status}'.",
        }

    if model_entry.status == MODEL_STATUSES['RETIRED'] and not allow_rollback:
        return {
            'success': False,
            'reason': 'Model is RETIRED. Use explicit rollback to restore a previously retired model.',
        }

    eval_check = evaluate_model_artifact(model_entry, persist_result=True)
    if not eval_check['eligible']:
        return {
            'success': False,
            'reason': eval_check['reason'],
        }

    now = dj_timezone.now()
    with transaction.atomic():
        # Lock all registry rows for this (project, environment) to serialize concurrent activations
        scoped_models = list(
            MLModelRegistry.objects.select_for_update().filter(
                project=model_entry.project,
                environment=model_entry.environment,
            )
        )
        locked_target = next((m for m in scoped_models if m.id == model_entry.id), model_entry)

        MLModelRegistry.objects.filter(
            project=model_entry.project,
            environment=model_entry.environment,
            is_active=True,
        ).exclude(id=locked_target.id).update(
            is_active=False,
            status=MODEL_STATUSES['RETIRED'],
            updated_at=now,
        )

        locked_target.is_active = True
        locked_target.status = MODEL_STATUSES['ACTIVE']
        locked_target.activated_at = now
        locked_target.save(update_fields=['is_active', 'status', 'activated_at', 'updated_at'])

    from apps.anomalies.ml.inference import invalidate_model_cache
    invalidate_model_cache(model_entry.project_id)

    action_label = 'rolled back and reactivated' if allow_rollback else 'activated'
    return {
        'success': True,
        'model_id': model_entry.id,
        'version': model_entry.version,
        'environment': model_entry.environment,
        'status': MODEL_STATUSES['ACTIVE'],
        'message': (
            f"Model {model_entry.version} successfully {action_label} for "
            f"{model_entry.project.name} [{model_entry.environment}]. "
            "Rule detector 'cp-rule-detector-v1.0' remains enabled as deterministic fallback."
        ),
    }


def rollback_model(
    project_id: str,
    environment: str = 'development',
    target_model_id: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Rolls back to a previously trained/retired verified model for `(project, environment)`,
    or retires the current active model cleanly to fall back to `cp-rule-detector-v1.0` if no target exists.
    """
    env_norm = (environment or 'development').strip().lower()
    if target_model_id:
        candidate = MLModelRegistry.objects.filter(id=target_model_id).first()
        if not candidate:
            return {'success': False, 'reason': f"Rollback target model '{target_model_id}' not found."}
        return activate_model(
            candidate,
            expected_project_id=project_id,
            expected_environment=env_norm,
            allow_rollback=True,
        )

    candidate = (
        MLModelRegistry.objects.filter(
            environment=env_norm,
            status__in=[MODEL_STATUSES['RETIRED'], MODEL_STATUSES['READY_FOR_ACTIVATION'], MODEL_STATUSES['TRAINED']],
            is_active=False,
        )
        .filter(Q(project__id=project_id) | Q(project__slug=project_id))
        .exclude(artifact_path='')
        .order_by('-trained_at', '-created_at')
        .first()
    )
    if not candidate:
        return {
            'success': False,
            'reason': f"No eligible prior verified model found to roll back to for '{project_id}' [{env_norm}].",
        }
    return activate_model(
        candidate,
        expected_project_id=project_id,
        expected_environment=env_norm,
        allow_rollback=True,
    )
