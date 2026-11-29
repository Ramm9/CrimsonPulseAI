"""
Incident Management Domain Services.

Provides database-backed incident filtering, active-window preservation semantics,
honest ML detector status reporting, and genuine telemetry evidence aggregation
for incident triage views.
"""
from datetime import timedelta
from django.db.models import Q, Count, Max
from django.utils import timezone
from apps.anomalies.ml.constants import DETECTOR_SOURCES, MODEL_STATUSES
from apps.anomalies.models import MLModelRegistry
from apps.metrics.services import calculate_time_windows
from apps.telemetry.models import TelemetryEvent

ACTIVE_INCIDENT_STATUSES = ('open', 'acknowledged', 'investigating')


def get_detector_status_for_scope(user, project_id: str | None = None, environment: str | None = None) -> dict:
    """
    Queries MLModelRegistry to report honest detector status for the requested
    project and environment without hardcoding active ML claims.
    """
    base_qs = MLModelRegistry.objects.filter(
        project__organization__memberships__user=user,
    )
    if project_id and project_id != 'all':
        base_qs = base_qs.filter(Q(project__id=project_id) | Q(project__slug=project_id))
    if environment and environment != 'all':
        base_qs = base_qs.filter(environment=environment)

    active_model = base_qs.filter(is_active=True).order_by('-activated_at', '-created_at').first()
    if active_model:
        return {
            'isActive': True,
            'status': active_model.status,
            'modelName': active_model.name,
            'modelVersion': active_model.version,
            'algorithm': active_model.algorithm,
            'activeDetector': DETECTOR_SOURCES['HYBRID'],
            'fallbackDetector': DETECTOR_SOURCES['RULE'],
            'detectorMode': 'hybrid_ml_and_rule',
        }

    latest_candidate = base_qs.order_by('-created_at').first()
    return {
        'isActive': False,
        'status': latest_candidate.status if latest_candidate else MODEL_STATUSES['NOT_TRAINED'],
        'modelName': latest_candidate.name if latest_candidate else 'cp-isolation-forest',
        'modelVersion': latest_candidate.version if latest_candidate else 'None',
        'algorithm': 'IsolationForest (scikit-learn)',
        'activeDetector': DETECTOR_SOURCES['RULE'],
        'fallbackDetector': DETECTOR_SOURCES['RULE'],
        'detectorMode': 'rule_only',
    }


def apply_incident_filters(queryset, params: dict, project_id: str | None = None):
    """
    Applies project, environment, severity, status, search, and timeRange filters.

    Policy for timeRange:
      When `includeActiveOutsideWindow` is true (default), unresolved incidents
      (`open`, `acknowledged`, `investigating`) remain visible across time windows
      so active outages are never hidden; `resolved` incidents are strictly bounded
      to the selected window. Returns `(filtered_qs, meta_context)`.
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
        normalized_env = env.strip().lower()
        queryset = queryset.filter(
            Q(environment=normalized_env)
            | (Q(environment='') & Q(project__environment=normalized_env))
        )

    severity = params.get('severity')
    if severity and severity != 'all':
        queryset = queryset.filter(severity=severity)

    status_param = params.get('status')
    if status_param and status_param != 'all':
        queryset = queryset.filter(status=status_param)

    search = (params.get('search') or '').strip()
    if search:
        queryset = queryset.filter(
            Q(id__icontains=search)
            | Q(title__icontains=search)
            | Q(description__icontains=search)
            | Q(endpoint_path__icontains=search)
            | Q(method__icontains=search)
            | Q(assignee__name__icontains=search)
        )

    time_range = params.get('timeRange') or params.get('range')
    include_active_outside = str(params.get('includeActiveOutsideWindow', 'true')).lower() != 'false'

    window_start = None
    window_end = None
    if time_range and time_range != 'all':
        window_start, window_end, _, _ = calculate_time_windows(time_range)
        in_window_q = Q(last_occurred__gte=window_start, last_occurred__lte=window_end)
        if include_active_outside:
            queryset = queryset.filter(Q(status__in=ACTIVE_INCIDENT_STATUSES) | in_window_q)
        else:
            queryset = queryset.filter(in_window_q)

    return queryset.distinct(), {
        'projectId': proj_id or 'all',
        'environment': env or 'all',
        'timeRange': time_range or 'all',
        'windowStart': window_start,
        'windowEnd': window_end,
        'policy': (
            'unresolved_incidents_pinned_across_windows'
            if (window_start and include_active_outside)
            else ('strict_time_window' if window_start else 'all_history')
        ),
    }


def build_incident_telemetry_evidence(incident, ml_status: dict) -> dict:
    """
    Aggregates real Neon TelemetryEvent latency series, observed HTTP error groups,
    and endpoint metrics for an incident's detail view.
    """
    env = incident.environment or incident.project.environment
    events_qs = TelemetryEvent.objects.filter(project=incident.project)
    if incident.endpoint_id:
        events_qs = events_qs.filter(endpoint_id=incident.endpoint_id)
    else:
        events_qs = events_qs.filter(method=incident.method, normalized_path=incident.endpoint_path)
    if env:
        events_qs = events_qs.filter(environment=env)

    # Prefer events around the incident window, falling back to most recent endpoint telemetry
    app_events_qs = events_qs.exclude(method='OPTIONS')
    window_start = incident.first_detected - timedelta(hours=1)
    window_end = incident.last_occurred + timedelta(hours=1)
    episode_events = list(
        app_events_qs.filter(timestamp__gte=window_start, timestamp__lte=window_end)
        .order_by('timestamp')[:30]
    )
    if not episode_events:
        episode_events = list(reversed(list(app_events_qs.order_by('-timestamp')[:30])))

    latency_series = [
        {
            'timestamp': ev.timestamp.isoformat(),
            'latency': round(ev.response_time_ms, 2),
            'statusCode': ev.status_code,
        }
        for ev in episode_events
    ]

    error_rows = (
        app_events_qs.filter(status_code__gte=400)
        .values('status_code', 'error_type', 'error_message')
        .annotate(count=Count('id'), latest=Max('timestamp'))
        .order_by('-count', '-latest')[:10]
    )
    error_groups = [
        {
            'statusCode': row['status_code'],
            'errorType': row['error_type'] or f"HTTP {row['status_code']}",
            'message': row['error_message'] or f"HTTP {row['status_code']} response recorded on {incident.method} {incident.endpoint_path}",
            'count': row['count'],
            'latestTimestamp': row['latest'].isoformat() if row['latest'] else None,
        }
        for row in error_rows
    ]

    latest_app_ver_row = app_events_qs.exclude(app_version='').order_by('-timestamp').values('app_version').first()
    ep = incident.endpoint
    endpoint_metrics = {
        'requestCount': ep.request_count if ep else 0,
        'avgLatency': round(ep.avg_latency, 2) if ep else 0.0,
        'p95Latency': round(ep.p95_latency, 2) if ep else 0.0,
        'errorRate': round(ep.error_rate, 2) if ep else 0.0,
        'status4xx': ep.status_4xx if ep else 0,
        'status5xx': ep.status_5xx if ep else 0,
        'appVersion': latest_app_ver_row['app_version'] if latest_app_ver_row else '',
    }

    return {
        'latencySeries': latency_series,
        'errorGroups': error_groups,
        'endpointMetrics': endpoint_metrics,
        'mlStatus': ml_status,
    }
