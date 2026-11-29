"""
Model and Telemetry Distribution Drift Monitoring Engine.

Evaluates feature distribution shifts and outlier-rate shifts relative to the
active model's verified training baseline using matching schema parity.
"""
from datetime import timedelta
from typing import Dict, Any
import numpy as np
from django.db.models import Q
from django.utils import timezone as dj_timezone
from apps.projects.models import Project
from apps.telemetry.models import TelemetryEvent
from apps.anomalies.ml.constants import DEFAULT_WINDOW_MINUTES
from apps.anomalies.ml.features import extract_features_from_events
from apps.anomalies.ml.inference import get_active_model_with_status


def evaluate_model_drift(
    project_id: str,
    environment: str = 'development',
    lookback_hours: int = 24,
) -> Dict[str, Any]:
    """
    Evaluates whether recent telemetry distributions have drifted from the active
    model's baseline statistics and configured contamination band.
    """
    env_norm = (environment or 'development').strip().lower()
    project = Project.objects.filter(Q(id=project_id) | Q(slug=project_id)).first()
    if not project:
        return {'status': 'error', 'drift_detected': False, 'message': f"Project '{project_id}' not found."}

    active_model, reg_entry, load_status, load_msg = get_active_model_with_status(project, env_norm)
    if not active_model:
        return {
            'status': load_status,
            'drift_detected': False,
            'reason': load_msg,
        }

    now = dj_timezone.now()
    start_time = now - timedelta(hours=lookback_hours)

    recent_projected = list(
        TelemetryEvent.objects.filter(
            project=project,
            environment=env_norm,
            timestamp__gte=start_time,
            timestamp__lte=now,
            response_time_ms__gte=0,
            status_code__gte=100,
            status_code__lte=599,
        )
        .exclude(method='OPTIONS')
        .order_by('timestamp')
        .values('id', 'project_id', 'endpoint_id', 'normalized_path', 'method', 'status_code', 'response_time_ms', 'timestamp')
    )

    if len(recent_projected) < 10:
        return {
            'status': 'insufficient_recent_data',
            'drift_detected': False,
            'recent_events_count': len(recent_projected),
            'reason': f"Only {len(recent_projected)} valid application events recorded in the last {lookback_hours}h. Minimum 10 required.",
        }

    win_mins = int((reg_entry.hyperparameters or {}).get('window_minutes', DEFAULT_WINDOW_MINUTES)) if reg_entry else DEFAULT_WINDOW_MINUTES
    base_avg_lat = (active_model.training_baselines or {}).get('avg_latency_ms', {}).get('mean')
    features_df, _ = extract_features_from_events(
        recent_projected,
        window_minutes=win_mins,
        exclude_preflight=True,
        schema_version=active_model.feature_schema_version,
        baseline_avg_latency_ms=base_avg_lat,
    )
    if features_df.empty:
        return {
            'status': 'empty_features',
            'drift_detected': False,
            'reason': "Feature extraction returned empty window set.",
        }

    baselines = active_model.training_baselines
    feature_shifts = {}
    max_z_score = 0.0

    from apps.anomalies.ml.constants import ANOMALY_SCORE_THRESHOLD
    key_features = ['avg_latency_ms', 'p95_latency_ms', 'overall_error_rate', 'request_count']
    for feat in key_features:
        if feat in features_df.columns and feat in baselines:
            recent_mean = float(features_df[feat].mean())
            base_mean = baselines[feat]['mean']
            base_std = baselines[feat]['std']
            z = abs((recent_mean - base_mean) / base_std) if base_std > 0 else 0.0
            max_z_score = max(max_z_score, z)
            pct_diff = ((recent_mean - base_mean) / base_mean * 100.0) if base_mean > 0 else 0.0
            feature_shifts[feat] = {
                'recent_mean': round(recent_mean, 2),
                'baseline_mean': round(base_mean, 2),
                'baseline_std': round(base_std, 2),
                'z_score': round(z, 2),
                'percent_change': round(pct_diff, 1),
            }

    # Evaluate predicted score / outlier rate drift (preserving existing thresholds intact)
    is_anom, _, norm_scores = active_model.score(features_df)
    flagged_windows_count = int(np.sum(is_anom))
    high_conf_count = int(np.sum(norm_scores >= ANOMALY_SCORE_THRESHOLD))
    recent_anomaly_rate_pct = round(float(np.mean(is_anom) * 100.0), 2)
    high_conf_rate_pct = round(float((high_conf_count / len(features_df)) * 100.0), 2)
    expected_rate_pct = round(float(active_model.contamination * 100.0), 2)
    rate_ratio = (recent_anomaly_rate_pct / expected_rate_pct) if expected_rate_pct > 0 else 1.0

    # Classify Feature Z-score drift vs Predicted Outlier-Rate drift independently
    feature_drift_severity = 'severe' if max_z_score >= 3.0 else ('moderate' if max_z_score >= 2.0 else 'none')
    if len(features_df) >= 5 and rate_ratio >= 3.0 and recent_anomaly_rate_pct > 15.0:
        outlier_rate_drift_severity = 'severe'
    elif len(features_df) >= 5 and rate_ratio >= 2.0 and recent_anomaly_rate_pct > 10.0:
        outlier_rate_drift_severity = 'moderate'
    else:
        outlier_rate_drift_severity = 'none'

    drift_reasons = []
    if max_z_score >= 2.0:
        peak_feat = max(feature_shifts.items(), key=lambda kv: kv[1]['z_score']) if feature_shifts else None
        if peak_feat:
            drift_reasons.append(
                f"Feature distribution shift on {peak_feat[0]} (z={peak_feat[1]['z_score']}, "
                f"recent={peak_feat[1]['recent_mean']} vs baseline={peak_feat[1]['baseline_mean']}, "
                f"{peak_feat[1]['percent_change']:+.1f}%)."
            )
    if outlier_rate_drift_severity != 'none':
        drift_reasons.append(
            f"Tree-boundary outlier rate {recent_anomaly_rate_pct}% ({flagged_windows_count}/{len(features_df)} windows) "
            f"is {round(rate_ratio, 2)}x the {expected_rate_pct}% contamination baseline "
            f"(high-confidence outliers >= {ANOMALY_SCORE_THRESHOLD}: {high_conf_count}/{len(features_df)} = {high_conf_rate_pct}%)."
        )

    small_sample_note = (
        f"Comparison spans only {len(features_df)} window(s); each flagged window shifts rate by {round(100.0 / len(features_df), 1)}%."
        if len(features_df) < 20
        else None
    )

    if feature_drift_severity == 'severe' or outlier_rate_drift_severity == 'severe':
        severity = 'severe'
        drift_detected = True
        recommendation = "Significant telemetry distribution or outlier-rate shift detected. Retraining recommended once baseline stabilizes."
    elif feature_drift_severity == 'moderate' or outlier_rate_drift_severity == 'moderate':
        severity = 'moderate'
        drift_detected = True
        recommendation = "Moderate drift observed relative to training baseline. Monitor incoming windows before retraining."
    else:
        severity = 'none'
        drift_detected = False
        recommendation = "Telemetry distributions are consistent with the active model's training baseline."

    return {
        'status': 'evaluated',
        'model_id': reg_entry.id if reg_entry else None,
        'model_version': active_model.version,
        'drift_detected': drift_detected,
        'drift_severity': severity,
        'feature_drift_severity': feature_drift_severity,
        'outlier_rate_drift_severity': outlier_rate_drift_severity,
        'max_z_score': round(max_z_score, 2),
        'recent_anomaly_rate_pct': recent_anomaly_rate_pct,
        'high_confidence_outlier_rate_pct': high_conf_rate_pct,
        'flagged_windows_count': flagged_windows_count,
        'high_confidence_outliers_count': high_conf_count,
        'expected_contamination_pct': expected_rate_pct,
        'outlier_rate_ratio': round(rate_ratio, 2),
        'baseline_samples_count': active_model.training_sample_count,
        'comparison_window_hours': lookback_hours,
        'reference_dataset_start': reg_entry.dataset_start_time.isoformat() if (reg_entry and reg_entry.dataset_start_time) else None,
        'reference_dataset_end': reg_entry.dataset_end_time.isoformat() if (reg_entry and reg_entry.dataset_end_time) else None,
        'drift_reasons': drift_reasons,
        'small_sample_warning': small_sample_note,
        'feature_shifts': feature_shifts,
        'windows_analyzed': len(features_df),
        'recent_events_count': len(recent_projected),
        'recommendation': recommendation,
    }
