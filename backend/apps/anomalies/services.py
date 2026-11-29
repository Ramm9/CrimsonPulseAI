"""
Anomaly Evaluation, Filtering, and Correlation Service.

Provides database-level anomaly filtering across time ranges, detector sources,
environments, and endpoints, alongside hybrid rule+ML endpoint evaluation.
"""
from datetime import timezone as dt_timezone
from typing import Optional, Tuple, Dict, Any
from django.db.models import Q, QuerySet
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from apps.endpoints.models import Endpoint
from apps.anomalies.models import Anomaly
from apps.incidents.models import Incident
from apps.metrics.services import calculate_time_windows
from apps.anomalies.ml.constants import DETECTOR_SOURCES
from apps.anomalies.ml.correlation import (
    evaluate_endpoint_hybrid_anomalies,
    get_or_create_incident_for_endpoint,
)

SUPPORTED_TIME_RANGES = {'1h', '6h', '12h', '24h', '7d', '30d', 'all'}


def evaluate_endpoint_anomalies(endpoint: Endpoint, environment: str | None = None) -> list[Anomaly]:
    """
    Evaluates endpoint telemetry using the hybrid correlation layer.
    Retains deterministic rule detection while fusing Isolation Forest ML predictions
    when an active model is deployed.
    """
    return evaluate_endpoint_hybrid_anomalies(endpoint, environment=environment)


def resolve_time_bounds(
    time_range: Optional[str] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
) -> Tuple[Optional[Any], Optional[Any], str]:
    """
    Converts timeRange presets ('1h', '6h', '24h', '7d', '30d', case-insensitive) or
    explicit ISO timestamps into UTC timezone-aware `(start_time, end_time, normalized_range)`.
    """
    if start_date or end_date:
        start_dt = parse_datetime(start_date) if start_date else None
        end_dt = parse_datetime(end_date) if end_date else timezone.now()
        if start_dt and timezone.is_naive(start_dt):
            start_dt = timezone.make_aware(start_dt, dt_timezone.utc)
        elif start_dt:
            start_dt = start_dt.astimezone(dt_timezone.utc)
        if end_dt and timezone.is_naive(end_dt):
            end_dt = timezone.make_aware(end_dt, dt_timezone.utc)
        elif end_dt:
            end_dt = end_dt.astimezone(dt_timezone.utc)
        return start_dt, end_dt, 'custom'

    if not time_range or str(time_range).strip().lower() == 'all':
        return None, None, 'all'

    norm = str(time_range).strip().lower()
    if norm not in SUPPORTED_TIME_RANGES:
        norm = '24h'
    start_dt, end_dt, _, _ = calculate_time_windows(norm)
    return start_dt, end_dt, norm


def detector_source_q(detector_param: str) -> Optional[Q]:
    """Builds a Q predicate mapping logical or literal detector identifiers."""
    if not detector_param or str(detector_param).strip().lower() == 'all':
        return None
    raw = str(detector_param).strip()
    low = raw.lower()
    if low in ('rule', 'rule_engine', DETECTOR_SOURCES['RULE'].lower()):
        return Q(detector_source=DETECTOR_SOURCES['RULE'])
    if low in ('ml', 'isolation_forest', 'isolation-forest', DETECTOR_SOURCES['ML'].lower()):
        return Q(detector_source=DETECTOR_SOURCES['ML'])
    if low in ('hybrid', 'hybrid_fusion', DETECTOR_SOURCES['HYBRID'].lower()):
        return Q(detector_source=DETECTOR_SOURCES['HYBRID'])
    return Q(detector_source=raw)


def apply_anomaly_filters(
    queryset: QuerySet,
    params: Dict[str, Any],
    *,
    project_id: Optional[str] = None,
    include_detail_filters: bool = True,
) -> Tuple[QuerySet, Dict[str, Any]]:
    """
    Applies project, environment, timezone-aware timeRange, severity, status,
    detectorSource, endpointId, and search filters at the database queryset level.
    """
    proj_id = (
        project_id
        or params.get('projectId')
        or params.get('project_id')
        or params.get('project')
    )
    if proj_id and proj_id != 'all':
        queryset = queryset.filter(Q(project__id=proj_id) | Q(project__slug=proj_id))

    env = params.get('environment') or params.get('env')
    if env and env != 'all':
        env_norm = str(env).strip().lower()
        queryset = queryset.filter(
            Q(environment=env_norm) | (Q(environment='') & Q(project__environment=env_norm))
        )

    time_range = params.get('timeRange') or params.get('range')
    start_date = params.get('startDate') or params.get('start')
    end_date = params.get('endDate') or params.get('end')
    start_dt, end_dt, norm_range = resolve_time_bounds(time_range, start_date, end_date)
    if start_dt and end_dt:
        queryset = queryset.filter(detected_at__gte=start_dt, detected_at__lte=end_dt)
    elif start_dt:
        queryset = queryset.filter(detected_at__gte=start_dt)

    if include_detail_filters:
        severity = params.get('severity')
        if severity and severity != 'all':
            queryset = queryset.filter(severity=str(severity).strip().lower())

        status_param = params.get('status')
        if status_param and status_param != 'all':
            queryset = queryset.filter(status=str(status_param).strip().lower())

        detector = params.get('detectorSource') or params.get('detector')
        det_q = detector_source_q(detector) if detector else None
        if det_q is not None:
            queryset = queryset.filter(det_q)

        endpoint_id = params.get('endpointId') or params.get('endpoint')
        if endpoint_id and endpoint_id != 'all':
            queryset = queryset.filter(Q(endpoint__id=endpoint_id) | Q(endpoint__path=endpoint_id))

        search = (params.get('search') or '').strip()
        if search:
            queryset = queryset.filter(
                Q(endpoint__path__icontains=search)
                | Q(description__icontains=search)
                | Q(metric__icontains=search)
                | Q(model_version__icontains=search)
                | Q(detector_source__icontains=search)
            )

    return queryset.distinct(), {
        'projectId': proj_id or 'all',
        'environment': str(env).strip().lower() if env else 'all',
        'timeRange': norm_range,
        'startTime': start_dt.isoformat() if start_dt else None,
        'endTime': end_dt.isoformat() if end_dt else None,
    }


def synchronize_anomaly_description(anomaly: Anomaly) -> str:
    """
    Ensures the displayed explanation matches persisted baseline/observed/evidence values
    without mutating legacy database rows when earlier updates omitted `description`.
    """
    raw_desc = anomaly.description or ''
    ev = anomaly.evidence if isinstance(anomaly.evidence, dict) else {}
    rule_name = ev.get('rule_name')

    if rule_name == 'p95_latency_spike' and anomaly.baseline_value > 0:
        obs = round(float(ev.get('p95_lat_ms', anomaly.observed_value)), 2)
        base = round(float(ev.get('baseline_lat_ms', anomaly.baseline_value)), 1)
        if base > 0:
            ratio = round(obs / base, 1)
            return f"P95 latency of {obs}ms is {ratio}x above expected baseline of {base}ms."

    if rule_name == 'error_rate_surge':
        obs = round(float(anomaly.observed_value), 2)
        base = round(float(anomaly.baseline_value), 2)
        return f"Observed error rate of {obs}% exceeds baseline of {base}%."

    return raw_desc


def compute_anomaly_metric_consistency(
    anomaly: Anomaly,
    window_events: list,
    total_endpoint_events: int,
) -> Dict[str, Any]:
    """
    Reconciles endpoint snapshot metrics (`baseline_value`, `observed_value`, `evidence`)
    against the ±1h TelemetryEvent sample slice shown on the detail chart.
    """
    ev = anomaly.evidence if isinstance(anomaly.evidence, dict) else {}
    synced_desc = synchronize_anomaly_description(anomaly)
    latencies = sorted(float(e.response_time_ms) for e in window_events) if window_events else []
    n_win = len(latencies)

    win_avg = round(sum(latencies) / n_win, 2) if n_win else None
    if n_win:
        import numpy as np
        win_p95 = round(float(np.percentile(latencies, 95)), 2)
    else:
        win_p95 = None
    win_max = round(max(latencies), 2) if n_win else None
    ev_req_count = ev.get('request_count')

    lifetime_count = int(ev_req_count) if isinstance(ev_req_count, (int, float)) else int(total_endpoint_events)
    if ev_req_count is not None and total_endpoint_events > lifetime_count:
        lifetime_count = int(total_endpoint_events)

    return {
        'baselineValue': round(float(anomaly.baseline_value), 2),
        'observedValue': round(float(anomaly.observed_value), 2),
        'endpointAvgLatencyMs': round(float(ev['avg_lat_ms']), 2) if isinstance(ev.get('avg_lat_ms'), (int, float)) else None,
        'endpointP95LatencyMs': round(float(ev['p95_lat_ms']), 2) if isinstance(ev.get('p95_lat_ms'), (int, float)) else None,
        'endpointRequestCount': int(ev_req_count) if isinstance(ev_req_count, (int, float)) else int(total_endpoint_events),
        'windowSamplesCount': n_win,
        'lifetimeTelemetryCount': int(total_endpoint_events),
        'windowAvgLatencyMs': win_avg,
        'windowP95LatencyMs': win_p95,
        'windowMaxLatencyMs': win_max,
        'descriptionSynchronized': synced_desc != (anomaly.description or ''),
        'rawDescription': anomaly.description or '',
        'scopeNote': (
            f"Chart plots {n_win} non-OPTIONS sample(s) within ±1h of detection ({anomaly.detected_at.isoformat()}); "
            f"rule evidence reflects {lifetime_count} cumulative non-OPTIONS request(s) recorded on this endpoint."
        ),
    }
