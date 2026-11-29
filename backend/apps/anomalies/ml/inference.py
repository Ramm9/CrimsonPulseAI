"""
Model Inference and Explainability Engine for CrimsonPulse ML.

Safely loads active project+environment model artifacts via checksum validation,
computes parity-guaranteed features using artifact schema metadata, scores recent windows,
persists MLInferenceRun audit logs with duplicate-window concurrency protection,
and records anomalies when statistical outliers are detected.
"""
from datetime import timedelta
from typing import Dict, Any, Optional, List, Tuple
import logging
from django.db import transaction
from django.db.models import Q
from django.utils import timezone as dj_timezone
from django.utils.dateparse import parse_datetime
import pandas as pd
from apps.projects.models import Project
from apps.telemetry.models import TelemetryEvent
from apps.anomalies.models import MLModelRegistry, MLInferenceRun
from apps.anomalies.ml.constants import (
    ANOMALY_SCORE_CRITICAL_THRESHOLD,
    ANOMALY_SCORE_HIGH_THRESHOLD,
    ANOMALY_SCORE_MEDIUM_THRESHOLD,
    DEFAULT_WINDOW_MINUTES,
    DETECTOR_SOURCES,
    MODEL_STATUSES,
)
from apps.anomalies.ml.features import extract_features_from_events
from apps.anomalies.ml.isolation_forest import CrimsonIsolationForest

logger = logging.getLogger(__name__)

# In-memory cache: key -> (model, registry_id, checksum, version)
_MODEL_CACHE: Dict[str, Tuple[CrimsonIsolationForest, str]] = {}

INFERENCE_STATUSES = {
    'COMPLETED_NO_ANOMALIES': 'completed_no_anomalies',
    'COMPLETED_ANOMALIES': 'completed_anomalies_detected',
    'NO_RECENT_TELEMETRY': 'no_recent_telemetry',
    'NO_VALID_WINDOWS': 'no_valid_windows',
    'NO_ACTIVE_MODEL': 'no_active_model',
    'INVALID_ARTIFACT': 'invalid_artifact',
    'INFERENCE_FAILED': 'inference_failed',
    'SKIPPED_ALREADY_PROCESSED': 'skipped_already_processed',
}


def invalidate_model_cache(project_id: Optional[str] = None):
    if not project_id:
        _MODEL_CACHE.clear()
        return
    keys_to_drop = [k for k in _MODEL_CACHE if k.startswith(f"{project_id}:")]
    for k in keys_to_drop:
        _MODEL_CACHE.pop(k, None)


def get_active_model_with_status(
    project: Project,
    environment: str = 'development',
) -> Tuple[Optional[CrimsonIsolationForest], Optional[MLModelRegistry], str, str]:
    """
    Loads the active CrimsonIsolationForest for `(project, environment)` with strict
    integrity verification, distinguishing missing active models from corrupted/tampered artifacts.

    Returns:
        `(model_or_none, registry_entry_or_none, status_code, diagnostic_message)`
    """
    env_norm = (environment or 'development').strip().lower()
    registry_entry = (
        MLModelRegistry.objects.filter(
            project=project,
            environment=env_norm,
            is_active=True,
        )
        .order_by('-activated_at', '-created_at')
        .first()
    )

    if not registry_entry:
        latest_reg = MLModelRegistry.objects.filter(project=project, environment=env_norm).first()
        reg_state = latest_reg.status if latest_reg else MODEL_STATUSES['NOT_TRAINED']
        return (
            None,
            None,
            INFERENCE_STATUSES['NO_ACTIVE_MODEL'],
            f"No active ML model deployed for {project.name} [{env_norm}] (registry state: {reg_state}).",
        )

    if not registry_entry.artifact_path or not registry_entry.artifact_checksum:
        return (
            None,
            registry_entry,
            INFERENCE_STATUSES['INVALID_ARTIFACT'],
            f"Active model {registry_entry.version} has incomplete artifact path or checksum metadata.",
        )

    cache_key = f"{project.id}:{env_norm}:{registry_entry.id}:{registry_entry.artifact_checksum}"
    if cache_key in _MODEL_CACHE:
        return _MODEL_CACHE[cache_key][0], registry_entry, 'ok', 'Loaded from verified cache.'

    try:
        model = CrimsonIsolationForest.load(
            filepath=registry_entry.artifact_path,
            expected_checksum=registry_entry.artifact_checksum,
            enforce_storage_root=True,
            require_checksum=True,
        )
        _MODEL_CACHE[cache_key] = (model, registry_entry.version)
        return model, registry_entry, 'ok', 'Verified and loaded active artifact.'
    except Exception as exc:
        logger.error(
            "Security/integrity error loading active ML model %s for project %s [%s]: %s",
            registry_entry.id,
            project.id,
            env_norm,
            exc,
        )
        return (
            None,
            registry_entry,
            INFERENCE_STATUSES['INVALID_ARTIFACT'],
            f"Failed to verify or load active artifact for {registry_entry.version}: {exc}",
        )


def get_active_model(project: Project, environment: str = 'development') -> Optional[CrimsonIsolationForest]:
    """Convenience accessor preserving original 1-value return signature."""
    model, _, _, _ = get_active_model_with_status(project, environment)
    return model


def score_feature_vector(
    model: CrimsonIsolationForest,
    feature_row: pd.Series,
) -> Dict[str, Any]:
    """
    Scores a single feature vector using the provided Isolation Forest model.
    """
    df_row = pd.DataFrame([feature_row])
    is_anom, raw_dec, norm_scores = model.score(df_row)

    raw_val = float(raw_dec[0])
    norm_val = float(norm_scores[0])
    is_anomaly_bool = bool(is_anom[0])

    server_err = float(feature_row.get('server_error_rate', 0.0))
    overall_err = float(feature_row.get('overall_error_rate', 0.0))
    p95_lat = float(feature_row.get('p95_latency_ms', 0.0))

    if norm_val >= ANOMALY_SCORE_CRITICAL_THRESHOLD or server_err >= 5.0 or p95_lat >= 2500.0:
        severity = 'critical'
    elif norm_val >= ANOMALY_SCORE_HIGH_THRESHOLD or overall_err >= 10.0 or p95_lat >= 1200.0:
        severity = 'high'
    elif norm_val >= ANOMALY_SCORE_MEDIUM_THRESHOLD:
        severity = 'medium'
    else:
        severity = 'low'

    explanation = model.explain_sample(feature_row)
    top_features = explanation.get('top_contributing_features', [])
    if top_features:
        lead_feature = top_features[0]['feature']
        if 'latency' in lead_feature:
            metric_label = 'Latency Degradation (ML Outlier)'
        elif 'error' in lead_feature:
            metric_label = 'Error Rate Surge (ML Outlier)'
        elif 'traffic' in lead_feature or 'request' in lead_feature:
            metric_label = 'Traffic Anomaly (ML Outlier)'
        else:
            metric_label = 'Multidimensional Outlier'
    else:
        metric_label = 'Multidimensional Outlier'

    return {
        'is_anomaly': is_anomaly_bool,
        'raw_score': round(raw_val, 4),
        'normalized_score': round(norm_val, 4),
        'severity': severity,
        'metric': metric_label,
        'explanation': explanation,
        'model_version': model.version,
        'detector_source': DETECTOR_SOURCES['ML'],
    }


def _record_inference_run(
    *,
    project: Project,
    environment: str,
    registry_entry: Optional[MLModelRegistry],
    window_minutes: int,
    window_start=None,
    window_end=None,
    windows_evaluated: int = 0,
    anomalies_detected: int = 0,
    anomaly_score: Optional[float] = None,
    raw_score: Optional[float] = None,
    is_anomaly: bool = False,
    detection_status: str,
    feature_values: Optional[Dict[str, Any]] = None,
    anomaly=None,
    message: str = '',
    error_message: str = '',
    execution_source: str = 'manual',
) -> MLInferenceRun:
    return MLInferenceRun.objects.create(
        project=project,
        environment=environment,
        model=registry_entry,
        model_version=registry_entry.version if registry_entry else '',
        window_minutes=window_minutes,
        observation_window_start=window_start,
        observation_window_end=window_end,
        windows_evaluated=windows_evaluated,
        anomalies_detected=anomalies_detected,
        anomaly_score=anomaly_score,
        raw_score=raw_score,
        is_anomaly=is_anomaly,
        detection_status=detection_status,
        feature_values=feature_values or {},
        anomaly=anomaly,
        message=message,
        error_message=error_message,
        execution_source=execution_source or 'manual',
    )


def run_ml_inference_for_window(
    project_id: str,
    environment: str = 'development',
    window_minutes: int = DEFAULT_WINDOW_MINUTES,
    events_window: Optional[List[TelemetryEvent]] = None,
    force: bool = False,
    persist_anomalies: bool = True,
    record_audit: bool = True,
    source: str = 'manual',
) -> Dict[str, Any]:
    """
    Evaluates recent application telemetry for `(project, environment)` against the active
    Isolation Forest model, preventing duplicate scoring of identical windows unless
    `force=True`, persisting `MLInferenceRun` audit metadata, and recording anomalous windows.
    """
    env_norm = (environment or 'development').strip().lower()
    project = Project.objects.filter(Q(id=project_id) | Q(slug=project_id)).first()
    if not project:
        return {
            'status': INFERENCE_STATUSES['INFERENCE_FAILED'],
            'model_active': False,
            'message': f"Project '{project_id}' not found.",
            'error_message': f"Project '{project_id}' not found.",
            'detections': [],
        }

    model, registry_entry, load_status, load_msg = get_active_model_with_status(project, env_norm)
    if not model:
        err_msg = load_msg if load_status in (INFERENCE_STATUSES['INVALID_ARTIFACT'], INFERENCE_STATUSES['NO_ACTIVE_MODEL']) else ''
        if record_audit:
            _record_inference_run(
                project=project,
                environment=env_norm,
                registry_entry=registry_entry,
                window_minutes=window_minutes,
                detection_status=load_status,
                message=load_msg,
                error_message=err_msg,
                execution_source=source,
            )
        return {
            'status': load_status,
            'model_active': False,
            'model_id': registry_entry.id if registry_entry else None,
            'model_version': registry_entry.version if registry_entry else None,
            'message': load_msg,
            'error_message': err_msg,
            'detections': [],
        }

    try:
        now = dj_timezone.now()
        target_start = now - timedelta(minutes=window_minutes)
        context_start = now - timedelta(minutes=window_minutes * 2)

        if events_window is None:
            # Fetch 2x window lookback so causal traffic delta matches training parity
            target_count = (
                TelemetryEvent.objects.filter(
                    project=project,
                    environment=env_norm,
                    timestamp__gte=target_start,
                    timestamp__lte=now,
                )
                .exclude(method='OPTIONS')
                .count()
            )
            if target_count == 0:
                msg = f"No recent application telemetry in the last {window_minutes}m for {project.name} [{env_norm}]."
                if record_audit:
                    _record_inference_run(
                        project=project,
                        environment=env_norm,
                        registry_entry=registry_entry,
                        window_minutes=window_minutes,
                        window_start=target_start,
                        window_end=now,
                        detection_status=INFERENCE_STATUSES['NO_RECENT_TELEMETRY'],
                        message=msg,
                        execution_source=source,
                    )
                return {
                    'status': INFERENCE_STATUSES['NO_RECENT_TELEMETRY'],
                    'model_active': True,
                    'model_version': model.version,
                    'model_id': registry_entry.id if registry_entry else None,
                    'message': msg,
                    'detections': [],
                }

            events_projected = list(
                TelemetryEvent.objects.filter(
                    project=project,
                    environment=env_norm,
                    timestamp__gte=context_start,
                    timestamp__lte=now,
                )
                .exclude(method='OPTIONS')
                .order_by('timestamp')
                .values('id', 'project_id', 'endpoint_id', 'normalized_path', 'method', 'status_code', 'response_time_ms', 'timestamp')
            )
        else:
            events_projected = list(events_window)

        if not events_projected:
            msg = 'No recent application telemetry in inference window.'
            if record_audit:
                _record_inference_run(
                    project=project,
                    environment=env_norm,
                    registry_entry=registry_entry,
                    window_minutes=window_minutes,
                    detection_status=INFERENCE_STATUSES['NO_RECENT_TELEMETRY'],
                    message=msg,
                    execution_source=source,
                )
            return {
                'status': INFERENCE_STATUSES['NO_RECENT_TELEMETRY'],
                'model_active': True,
                'model_version': model.version,
                'message': msg,
                'detections': [],
            }

        base_avg_lat = (model.training_baselines or {}).get('avg_latency_ms', {}).get('mean')
        features_df, metadata = extract_features_from_events(
            events_projected,
            window_minutes=window_minutes,
            exclude_preflight=True,
            schema_version=model.feature_schema_version,
            baseline_avg_latency_ms=base_avg_lat,
        )

        if features_df.empty:
            msg = 'Telemetry contained no valid numerical observations after quality filtering.'
            if record_audit:
                _record_inference_run(
                    project=project,
                    environment=env_norm,
                    registry_entry=registry_entry,
                    window_minutes=window_minutes,
                    detection_status=INFERENCE_STATUSES['NO_VALID_WINDOWS'],
                    message=msg,
                    execution_source=source,
                )
            return {
                'status': INFERENCE_STATUSES['NO_VALID_WINDOWS'],
                'model_active': True,
                'model_version': model.version,
                'message': msg,
                'detections': [],
            }

        # Filter to target windows when DB context lookback included an earlier window
        target_indices = []
        if events_window is None:
            floored_target = (now - timedelta(minutes=window_minutes))
            for idx, m in enumerate(metadata):
                w_end_dt = parse_datetime(m['window_end'])
                if w_end_dt and w_end_dt >= floored_target:
                    target_indices.append(idx)
        if not target_indices:
            target_indices = [len(features_df) - 1]

        detections = []
        skipped_windows = 0
        evaluated_windows = 0
        latest_run_id = None

        with transaction.atomic():
            # Serialize concurrent inference checks for the same (project, env, model)
            if registry_entry:
                MLModelRegistry.objects.select_for_update().filter(id=registry_entry.id).first()

            for idx in target_indices:
                row = features_df.iloc[idx]
                meta = metadata[idx] if idx < len(metadata) else {}
                w_start_dt = parse_datetime(meta['window_start']) if meta.get('window_start') else target_start
                w_end_dt = parse_datetime(meta['window_end']) if meta.get('window_end') else now

                if not force and registry_entry and w_start_dt:
                    already_scored = MLInferenceRun.objects.filter(
                        project=project,
                        environment=env_norm,
                        model=registry_entry,
                        observation_window_start=w_start_dt,
                        detection_status__in=[
                            INFERENCE_STATUSES['COMPLETED_NO_ANOMALIES'],
                            INFERENCE_STATUSES['COMPLETED_ANOMALIES'],
                        ],
                    ).exists()
                    if already_scored:
                        skipped_windows += 1
                        continue

                score_res = score_feature_vector(model, row)
                evaluated_windows += 1
                feature_dict = {k: round(float(v), 4) for k, v in row.to_dict().items()}
                persisted_anom = None

                if score_res['is_anomaly']:
                    score_res['window_metadata'] = meta
                    score_res['feature_values'] = feature_dict
                    detections.append(score_res)

                    if persist_anomalies:
                        from apps.anomalies.ml.correlation import persist_ml_window_detection
                        persisted_anom = persist_ml_window_detection(
                            project=project,
                            environment=env_norm,
                            window_start=w_start_dt,
                            window_end=w_end_dt,
                            score_res=score_res,
                            registry_entry=registry_entry,
                        )
                        if persisted_anom:
                            score_res['anomaly_id'] = persisted_anom.id

                run_status = (
                    INFERENCE_STATUSES['COMPLETED_ANOMALIES']
                    if score_res['is_anomaly']
                    else INFERENCE_STATUSES['COMPLETED_NO_ANOMALIES']
                )
                if record_audit:
                    run_obj = _record_inference_run(
                        project=project,
                        environment=env_norm,
                        registry_entry=registry_entry,
                        window_minutes=window_minutes,
                        window_start=w_start_dt,
                        window_end=w_end_dt,
                        windows_evaluated=1,
                        anomalies_detected=1 if score_res['is_anomaly'] else 0,
                        anomaly_score=score_res['normalized_score'],
                        raw_score=score_res['raw_score'],
                        is_anomaly=score_res['is_anomaly'],
                        detection_status=run_status,
                        feature_values=feature_dict,
                        anomaly=persisted_anom,
                        message=(
                            f"Detected {score_res['metric']} (score={score_res['normalized_score']})"
                            if score_res['is_anomaly']
                            else f"Window nominal (score={score_res['normalized_score']})"
                        ),
                        execution_source=source,
                    )
                    latest_run_id = run_obj.id

        if evaluated_windows == 0 and skipped_windows > 0:
            msg = f"Observation window already processed for {model.version}; rerun with force=True to re-score."
            return {
                'status': INFERENCE_STATUSES['SKIPPED_ALREADY_PROCESSED'],
                'model_active': True,
                'model_id': registry_entry.id if registry_entry else None,
                'model_version': model.version,
                'windows_evaluated': 0,
                'windows_skipped': skipped_windows,
                'anomalies_detected': 0,
                'detections': [],
                'message': msg,
            }

        overall_status = (
            INFERENCE_STATUSES['COMPLETED_ANOMALIES']
            if detections
            else INFERENCE_STATUSES['COMPLETED_NO_ANOMALIES']
        )
        return {
            'status': overall_status,
            'model_active': True,
            'model_id': registry_entry.id if registry_entry else None,
            'model_version': model.version,
            'inference_run_id': latest_run_id,
            'windows_evaluated': evaluated_windows,
            'windows_skipped': skipped_windows,
            'anomalies_detected': len(detections),
            'detections': detections,
            'message': (
                f"Evaluated {evaluated_windows} window(s); detected {len(detections)} statistical outlier(s)."
                if detections
                else f"Evaluated {evaluated_windows} window(s); all metrics within nominal baseline."
            ),
        }

    except Exception as exc:
        logger.exception("ML inference failure on project %s [%s]: %s", project.slug, env_norm, exc)
        if record_audit:
            _record_inference_run(
                project=project,
                environment=env_norm,
                registry_entry=registry_entry,
                window_minutes=window_minutes,
                detection_status=INFERENCE_STATUSES['INFERENCE_FAILED'],
                message=f"Inference failed: {exc}",
                error_message=str(exc),
                execution_source=source,
            )
        return {
            'status': INFERENCE_STATUSES['INFERENCE_FAILED'],
            'model_active': True,
            'model_version': registry_entry.version if registry_entry else None,
            'message': f"Inference failed: {exc}",
            'error_message': str(exc),
            'detections': [],
        }
