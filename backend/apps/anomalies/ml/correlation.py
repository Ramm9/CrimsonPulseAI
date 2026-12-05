"""
Hybrid Anomaly Correlation and Incident Deduplication Layer.

Fuses deterministic rule-based detections (`cp-rule-detector-v1.0`) and unsupervised
Isolation Forest predictions (`cp-isolation-forest`) into unified, auditable anomalies
using configurable detector strategy (`hybrid`, `ml_only`, `rule_only`) while guaranteeing
safe fallback and duplicate incident suppression.
"""
from typing import List, Dict, Any, Optional
import logging
from django.conf import settings
from django.utils import timezone as dj_timezone
from django.db import transaction
from django.db.models import Q
from apps.projects.models import Project
from apps.endpoints.models import Endpoint
from apps.telemetry.models import TelemetryEvent
from apps.anomalies.models import Anomaly
from apps.incidents.models import Incident, IncidentTimelineEvent
from apps.anomalies.ml.constants import (
    DEFAULT_DETECTOR_STRATEGY,
    DEFAULT_WINDOW_MINUTES,
    DETECTOR_SOURCES,
    DETECTOR_STRATEGIES,
)
from apps.anomalies.ml.inference import get_active_model_with_status, score_feature_vector
from apps.anomalies.ml.features import extract_features_from_events

logger = logging.getLogger(__name__)

_SEVERITY_RANK = {
    'low': 1,
    'medium': 2,
    'high': 3,
    'critical': 4,
}


def _higher_severity(current: str, candidate: str) -> str:
    if _SEVERITY_RANK.get(candidate, 0) > _SEVERITY_RANK.get(current, 0):
        return candidate
    return current


def get_detector_strategy() -> str:
    raw = str(getattr(settings, 'ANOMALY_DETECTOR_STRATEGY', DEFAULT_DETECTOR_STRATEGY) or '').strip().lower()
    return raw if raw in DETECTOR_STRATEGIES else DEFAULT_DETECTOR_STRATEGY


def _record_anomaly_and_correlate(
    *,
    endpoint: Endpoint,
    target_env: str,
    metric: str,
    severity: str,
    baseline: float,
    observed: float,
    score: float,
    raw_score: Optional[float],
    normalized_score: float,
    model_version: str,
    detector_source: str,
    description: str,
    evidence: Dict[str, Any],
    incident_title: str,
    incident_description: str,
    episode_incident: Optional[Incident],
    now,
    ml_model=None,
) -> tuple[Optional[Anomaly], Optional[Incident]]:
    """
    Correlates a single detection into an active incident without creating duplicate
    anomalies or inflating occurrence counts within the same evaluation episode.
    """
    active_anom = Anomaly.objects.filter(
        endpoint=endpoint,
        metric=metric,
        status='active',
    ).filter(
        Q(environment=target_env) | Q(environment='')
    ).first()

    if active_anom:
        prev_req_count = (active_anom.evidence or {}).get('request_count')
        telemetry_advanced = (
            (isinstance(prev_req_count, (int, float)) and endpoint.request_count > prev_req_count)
            or (
                prev_req_count is None
                and endpoint.last_activity is not None
                and endpoint.last_activity > active_anom.detected_at
            )
        )
        if telemetry_advanced:
            merged_evidence = {**(active_anom.evidence or {}), **evidence}
            active_anom.observed_value = observed
            active_anom.baseline_value = baseline
            active_anom.anomaly_score = max(active_anom.anomaly_score, score)
            active_anom.normalized_score = max(active_anom.normalized_score or score, normalized_score)
            active_anom.severity = _higher_severity(active_anom.severity, severity)
            if not active_anom.environment and target_env:
                active_anom.environment = target_env
            active_anom.detector_source = detector_source
            active_anom.model_version = model_version
            active_anom.ml_model = ml_model
            active_anom.raw_score = raw_score
            active_anom.description = description
            active_anom.evidence = merged_evidence
            active_anom.detected_at = now
            active_anom.save(update_fields=[
                'observed_value',
                'baseline_value',
                'anomaly_score',
                'normalized_score',
                'severity',
                'environment',
                'detector_source',
                'model_version',
                'ml_model',
                'raw_score',
                'description',
                'evidence',
                'detected_at',
                'updated_at',
            ])
            incident = episode_incident or get_or_create_incident_for_endpoint(
                endpoint=endpoint,
                title=incident_title,
                description=incident_description,
                severity=severity,
                environment=target_env,
                increment_occurrence=(episode_incident is None),
            )
            if active_anom.related_incident_id != incident.id:
                active_anom.related_incident = incident
                active_anom.save(update_fields=['related_incident', 'updated_at'])
            return None, incident
        return None, episode_incident

    is_first_in_episode = episode_incident is None
    incident = episode_incident or get_or_create_incident_for_endpoint(
        endpoint=endpoint,
        title=incident_title,
        description=incident_description,
        severity=severity,
        environment=target_env,
        increment_occurrence=is_first_in_episode,
    )

    if not is_first_in_episode:
        target_sev = _higher_severity(incident.severity, severity)
        if target_sev != incident.severity:
            incident.severity = target_sev
            incident.save(update_fields=['severity', 'updated_at'])

    anomaly = Anomaly.objects.create(
        project=endpoint.project,
        endpoint=endpoint,
        related_incident=incident,
        ml_model=ml_model,
        environment=target_env,
        severity=severity,
        metric=metric,
        baseline_value=baseline,
        observed_value=observed,
        anomaly_score=score,
        raw_score=raw_score,
        normalized_score=normalized_score,
        model_version=model_version,
        detector_source=detector_source,
        description=description,
        evidence=evidence,
        detected_at=now,
    )
    return anomaly, incident


@transaction.atomic
def persist_ml_window_detection(
    *,
    project: Project,
    environment: str,
    window_start,
    window_end,
    score_res: Dict[str, Any],
    registry_entry=None,
) -> Optional[Anomaly]:
    """
    Persists an anomaly detected during scheduled or CLI window-level ML inference
    (`ml_infer`), attaching it to the highest-impact active endpoint in that window
    and preventing duplicate active alerts.
    """
    env_norm = (environment or project.environment or 'development').strip().lower()
    qs = TelemetryEvent.objects.filter(
        project=project,
        environment=env_norm,
        response_time_ms__gte=0,
    ).exclude(method='OPTIONS')
    if window_start and window_end:
        qs = qs.filter(timestamp__gte=window_start, timestamp__lte=window_end)

    # Attribute window alert to highest latency/fault endpoint observed in window
    lead_event = qs.order_by('-status_code', '-response_time_ms').select_related('endpoint').first()
    if not lead_event or not lead_event.endpoint:
        return None
    endpoint = lead_event.endpoint
    Endpoint.objects.select_for_update().filter(id=endpoint.id).first()

    now = dj_timezone.now()
    norm_score = float(score_res['normalized_score'])
    desc = (
        f"Isolation Forest window outlier detected on {endpoint.method} {endpoint.path} "
        f"(score {norm_score}, raw {score_res['raw_score']})."
    )
    evidence = {
        **(score_res.get('explanation') or {}),
        'window_metadata': score_res.get('window_metadata') or {},
        'feature_values': score_res.get('feature_values') or {},
        'request_count': endpoint.request_count,
    }
    anom, _ = _record_anomaly_and_correlate(
        endpoint=endpoint,
        target_env=env_norm,
        metric=score_res['metric'],
        severity=score_res['severity'],
        baseline=0.50,
        observed=norm_score,
        score=norm_score,
        raw_score=score_res['raw_score'],
        normalized_score=norm_score,
        model_version=score_res['model_version'],
        detector_source=DETECTOR_SOURCES['ML'],
        description=desc,
        evidence=evidence,
        incident_title=f"ML Window Outlier on {endpoint.method} {endpoint.path}",
        incident_description=desc,
        episode_incident=None,
        now=now,
        ml_model=registry_entry,
    )
    return anom


@transaction.atomic
def evaluate_endpoint_hybrid_anomalies(
    endpoint: Endpoint,
    environment: Optional[str] = None,
) -> List[Anomaly]:
    """
    Executes configurable hybrid detection across rule heuristics and the active ML model.
    Uses project+environment-isolated telemetry with parity feature schemas so ML models
    trained on project windows evaluate consistent distributions.
    """
    Endpoint.objects.select_for_update().filter(id=endpoint.id).first()

    if endpoint.method == 'OPTIONS':
        return []

    now = dj_timezone.now()
    target_env = (environment or endpoint.project.environment or 'development').strip().lower()
    strategy = get_detector_strategy()
    ml_enabled = bool(getattr(settings, 'ANOMALY_ML_ENABLED', True)) and bool(
        getattr(settings, 'ANOMALY_ML_INFERENCE_ENABLED', True)
    )
    created_anomalies: List[Anomaly] = []

    # 1. Deterministic Rule-Based Evaluation (enabled under 'hybrid' and 'rule_only')
    rule_detections = []
    if strategy in ('hybrid', 'rule_only'):
        if endpoint.request_count >= 5 and endpoint.error_rate >= 5.0:
            baseline_err = 0.4
            err_diff = endpoint.error_rate - baseline_err
            rule_score = min(round(0.60 + (err_diff / 50.0) * 0.35, 2), 0.98)
            rule_sev = 'critical' if endpoint.error_rate >= 20.0 else 'high' if endpoint.error_rate >= 10.0 else 'medium'
            rule_detections.append({
                'metric': 'Error Rate',
                'severity': rule_sev,
                'baseline': baseline_err,
                'observed': endpoint.error_rate,
                'score': rule_score,
                'description': f"Observed error rate of {endpoint.error_rate}% exceeds baseline of {baseline_err}%.",
                'evidence': {
                    'rule_name': 'error_rate_surge',
                    'threshold_pct': 5.0,
                    'status_5xx': endpoint.status_5xx,
                    'status_4xx': endpoint.status_4xx,
                    'request_count': endpoint.request_count,
                },
            })

        baseline_lat = max(endpoint.avg_latency * 0.6, 120.0)
        if endpoint.request_count >= 5 and endpoint.p95_latency >= (baseline_lat * 2.2):
            lat_ratio = endpoint.p95_latency / baseline_lat
            rule_score = min(round(0.65 + (lat_ratio / 10.0) * 0.30, 2), 0.99)
            rule_sev = 'critical' if lat_ratio >= 4.0 else 'high' if lat_ratio >= 2.5 else 'medium'
            rule_detections.append({
                'metric': 'Latency (P95)',
                'severity': rule_sev,
                'baseline': round(baseline_lat, 1),
                'observed': endpoint.p95_latency,
                'score': rule_score,
                'description': f"P95 latency of {endpoint.p95_latency}ms is {round(lat_ratio, 1)}x above expected baseline of {round(baseline_lat, 1)}ms.",
                'evidence': {
                    'rule_name': 'p95_latency_spike',
                    'baseline_lat_ms': round(baseline_lat, 1),
                    'p95_lat_ms': endpoint.p95_latency,
                    'avg_lat_ms': endpoint.avg_latency,
                    'request_count': endpoint.request_count,
                },
            })

    # 2. Machine Learning Isolation Forest Evaluation (enabled under 'hybrid' or 'ml_only')
    ml_detection = None
    reg_entry = None
    if ml_enabled and strategy in ('hybrid', 'ml_only'):
        try:
            active_model, reg_entry, load_status, load_msg = get_active_model_with_status(
                endpoint.project,
                target_env,
            )
            if active_model:
                win_mins = int((reg_entry.hyperparameters or {}).get('window_minutes', DEFAULT_WINDOW_MINUTES)) if reg_entry else DEFAULT_WINDOW_MINUTES
                # Evaluate project+env window distribution matching training parity
                recent_project_events = list(
                    TelemetryEvent.objects.filter(
                        project=endpoint.project,
                        environment=target_env,
                        response_time_ms__gte=0,
                    )
                    .exclude(method='OPTIONS')
                    .order_by('-timestamp')
                    .values('id', 'project_id', 'endpoint_id', 'normalized_path', 'method', 'status_code', 'response_time_ms', 'timestamp')[:150]
                )
                if recent_project_events:
                    base_avg = (active_model.training_baselines or {}).get('avg_latency_ms', {}).get('mean')
                    features_df, _ = extract_features_from_events(
                        recent_project_events,
                        window_minutes=win_mins,
                        exclude_preflight=True,
                        schema_version=active_model.feature_schema_version,
                        baseline_avg_latency_ms=base_avg,
                    )
                    if not features_df.empty:
                        latest_vector = features_df.iloc[-1]
                        ml_result = score_feature_vector(active_model, latest_vector)
                        if ml_result['is_anomaly']:
                            ml_detection = ml_result
            elif load_status == 'invalid_artifact':
                logger.error(
                    "ML artifact corrupted/unverified for %s [%s]; rule detector fallback engaged: %s",
                    endpoint.project.slug,
                    target_env,
                    load_msg,
                )
        except Exception as exc:
            logger.warning("ML inference gracefully skipped for endpoint %s: %s", endpoint.id, exc)

    # 3. Fusion & Deduplicated Incident Correlation
    episode_incident: Optional[Incident] = None

    if rule_detections and ml_detection:
        for r in rule_detections:
            anom, episode_incident = _record_anomaly_and_correlate(
                endpoint=endpoint,
                target_env=target_env,
                metric=r['metric'],
                severity=r['severity'],
                baseline=r['baseline'],
                observed=r['observed'],
                score=max(r['score'], ml_detection['normalized_score']),
                raw_score=ml_detection['raw_score'],
                normalized_score=ml_detection['normalized_score'],
                model_version=f"{DETECTOR_SOURCES['RULE']}+{ml_detection['model_version']}",
                detector_source=DETECTOR_SOURCES['HYBRID'],
                description=f"Hybrid Detection: {r['description']} ML Outlier Score: {ml_detection['normalized_score']}.",
                evidence={
                    'rule_evidence': r['evidence'],
                    'ml_evidence': ml_detection['explanation'],
                    'fusion': 'correlated_both_sources',
                    'request_count': endpoint.request_count,
                },
                incident_title=f"Hybrid Anomaly on {endpoint.method} {endpoint.path}",
                incident_description=f"{r['description']} Concurrently confirmed by {ml_detection['model_version']}.",
                episode_incident=episode_incident,
                now=now,
                ml_model=reg_entry,
            )
            if anom:
                created_anomalies.append(anom)

    elif rule_detections:
        for r in rule_detections:
            anom, episode_incident = _record_anomaly_and_correlate(
                endpoint=endpoint,
                target_env=target_env,
                metric=r['metric'],
                severity=r['severity'],
                baseline=r['baseline'],
                observed=r['observed'],
                score=r['score'],
                raw_score=None,
                normalized_score=r['score'],
                model_version=DETECTOR_SOURCES['RULE'],
                detector_source=DETECTOR_SOURCES['RULE'],
                description=r['description'],
                evidence=r['evidence'],
                incident_title=f"{r['metric']} Surge on {endpoint.method} {endpoint.path}",
                incident_description=r['description'],
                episode_incident=episode_incident,
                now=now,
                ml_model=None,
            )
            if anom:
                created_anomalies.append(anom)

    elif ml_detection:
        anom, episode_incident = _record_anomaly_and_correlate(
            endpoint=endpoint,
            target_env=target_env,
            metric=ml_detection['metric'],
            severity=ml_detection['severity'],
            baseline=0.50,
            observed=ml_detection['normalized_score'],
            score=ml_detection['normalized_score'],
            raw_score=ml_detection['raw_score'],
            normalized_score=ml_detection['normalized_score'],
            model_version=ml_detection['model_version'],
            detector_source=DETECTOR_SOURCES['ML'],
            description=f"Isolation Forest detected anomalous behavior: normalized score {ml_detection['normalized_score']} (raw {ml_detection['raw_score']}).",
            evidence={**ml_detection['explanation'], 'request_count': endpoint.request_count},
            incident_title=f"ML Outlier Detected on {endpoint.method} {endpoint.path}",
            incident_description=f"Isolation Forest identified multidimensional performance drift (score: {ml_detection['normalized_score']}).",
            episode_incident=episode_incident,
            now=now,
            ml_model=reg_entry,
        )
        if anom:
            created_anomalies.append(anom)

    return created_anomalies


@transaction.atomic
def get_or_create_incident_for_endpoint(
    endpoint: Endpoint,
    title: str,
    description: str,
    severity: str,
    environment: Optional[str] = None,
    increment_occurrence: bool = True,
) -> Incident:
    """
    Correlates anomalies with an active unresolved incident for the endpoint/environment,
    or initializes a single new incident record under a row-level lock.
    """
    Endpoint.objects.select_for_update().filter(id=endpoint.id).first()
    target_env = (environment or endpoint.project.environment or '').strip().lower()

    active_qs = Incident.objects.filter(
        endpoint=endpoint,
        status__in=['open', 'acknowledged', 'investigating'],
    )
    if target_env:
        active_qs = active_qs.filter(Q(environment=target_env) | Q(environment=''))

    incident = active_qs.order_by('-last_occurred').first()

    now = dj_timezone.now()
    if incident:
        update_fields = ['last_occurred', 'updated_at']
        incident.last_occurred = now
        if increment_occurrence:
            incident.occurrence_count += 1
            update_fields.append('occurrence_count')
        if not incident.environment and target_env:
            incident.environment = target_env
            update_fields.append('environment')
        escalated_severity = _higher_severity(incident.severity, severity)
        if escalated_severity != incident.severity:
            incident.severity = escalated_severity
            update_fields.append('severity')

        incident.save(update_fields=update_fields)
        IncidentTimelineEvent.objects.create(
            incident=incident,
            event_type='anomaly_detected',
            description=f"Recurring anomaly correlated: {title}",
            timestamp=now,
        )
    else:
        incident = Incident.objects.create(
            project=endpoint.project,
            endpoint=endpoint,
            title=title,
            description=description,
            severity=severity,
            status='open',
            method=endpoint.method,
            endpoint_path=endpoint.path,
            environment=target_env,
            occurrence_count=1,
            first_detected=now,
            last_occurred=now,
            ai_summary=f"Anomaly detected on {endpoint.method} {endpoint.path}: {description}",
        )
        IncidentTimelineEvent.objects.create(
            incident=incident,
            event_type='created',
            description=f"Incident opened: {title}",
            timestamp=now,
        )

    return incident
