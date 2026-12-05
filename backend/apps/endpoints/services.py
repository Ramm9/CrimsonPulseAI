"""
Endpoint health classification and window-scoped telemetry aggregation helpers.

Provides a single source of truth for sample-aware endpoint health classification
and builds environment- and time-window-scoped endpoint metrics for System Overview
without mutating cumulative Endpoint records.
"""
from typing import Optional
import numpy as np
from apps.telemetry.models import TelemetryEvent


def classify_endpoint_health(
    request_count: int,
    status_4xx: int,
    status_5xx: int,
    avg_latency: float,
) -> tuple[str, str]:
    """
    Classifies endpoint health and returns an explainable `(health, reason)` pair.
    Endpoints with fewer than 5 observations are classified as `unknown`
    ('Insufficient Data') unless repeated server crashes (>= 2x 5xx) occur.
    """
    count = int(request_count or 0)
    s4 = int(status_4xx or 0)
    s5 = int(status_5xx or 0)
    avg_lat = float(avg_latency or 0.0)

    if count <= 0:
        return 'unknown', 'No telemetry recorded — baseline establishing'

    if count < 5:
        if s5 >= 2:
            return 'critical', f'Critical — repeated server errors ({s5}x 5xx in {count} requests)'
        if s5 == 1:
            return 'unknown', f'Insufficient data ({count} reqs, 1x 500 error) — monitoring for recurrence'
        if s4 > 0:
            return 'unknown', f'Insufficient data ({count} reqs, {s4}x 4xx client error) — baseline establishing'
        return 'unknown', f'Insufficient data ({count} reqs) — baseline establishing'

    if s5 >= 3 or (count > 0 and (s5 / count) >= 0.05):
        rate = round((s5 / count) * 100, 1)
        return 'critical', f'Critical — elevated server errors ({rate}% 5xx)'
    if avg_lat > 2000:
        return 'critical', f'Critical — severe latency degradation ({round(avg_lat)}ms > 2000ms)'
    if s5 > 0:
        rate = round((s5 / count) * 100, 1)
        return 'degraded', f'Degraded — intermittent server errors ({rate}% 5xx)'
    if count > 0 and (s4 / count) >= 0.20:
        rate = round((s4 / count) * 100, 1)
        return 'degraded', f'Degraded — elevated client error rate ({rate}% 4xx)'
    if avg_lat > 600:
        return 'degraded', f'Degraded — elevated latency ({round(avg_lat)}ms > 600ms)'
    return 'healthy', 'Operating within expected baseline tolerances'


def build_window_scoped_endpoints(
    endpoints_qs,
    *,
    environment: Optional[str] = None,
    start_time=None,
    end_time=None,
    health_filter: Optional[str] = None,
    sort_by: str = 'requestCount',
    sort_order: str = 'desc',
    include_zero_events: bool = False,
) -> list[dict]:
    """
    Computes window- and environment-accurate telemetry profiles per Endpoint from
    genuine TelemetryEvent records so System Overview never shows stale lifetime counts,
    other-environment endpoints, or 'healthy' statuses without window observations.
    """
    endpoints = list(endpoints_qs.select_related('project'))
    if not endpoints:
        return []

    ep_by_id = {ep.id: ep for ep in endpoints}
    events_qs = TelemetryEvent.objects.filter(
        endpoint_id__in=list(ep_by_id.keys()),
        response_time_ms__gte=0,
    )
    if environment and environment != 'all':
        events_qs = events_qs.filter(environment=environment.strip().lower())
    if start_time is not None:
        events_qs = events_qs.filter(timestamp__gte=start_time)
    if end_time is not None:
        events_qs = events_qs.filter(timestamp__lte=end_time)

    grouped: dict[str, list[dict]] = {}
    for row in events_qs.values('endpoint_id', 'status_code', 'response_time_ms', 'timestamp'):
        grouped.setdefault(row['endpoint_id'], []).append(row)

    results: list[dict] = []
    for ep_id, evs in grouped.items():
        ep = ep_by_id[ep_id]
        cnt = len(evs)
        durations = sorted(float(e['response_time_ms']) for e in evs)
        s2xx = sum(1 for e in evs if 200 <= e['status_code'] < 300)
        s3xx = sum(1 for e in evs if 300 <= e['status_code'] < 400)
        s4xx = sum(1 for e in evs if 400 <= e['status_code'] < 500)
        s5xx = sum(1 for e in evs if 500 <= e['status_code'] <= 599)

        avg_lat = round(sum(durations) / cnt, 2)
        p50_lat = round(float(np.percentile(durations, 50)), 2)
        p95_lat = round(float(np.percentile(durations, 95)), 2)
        p99_lat = round(float(np.percentile(durations, 99)), 2)
        err_rate = round(((s4xx + s5xx) / cnt) * 100.0, 2)
        latest_ts = max(e['timestamp'] for e in evs)

        health_val, health_reason = classify_endpoint_health(cnt, s4xx, s5xx, avg_lat)
        if health_filter and health_val != health_filter:
            continue

        results.append({
            'id': ep.id,
            'projectId': ep.project_id,
            'method': ep.method,
            'path': ep.path,
            'requestCount': cnt,
            'avgLatency': avg_lat,
            'p50Latency': p50_lat,
            'p95Latency': p95_lat,
            'p99Latency': p99_lat,
            'errorRate': err_rate,
            'health': health_val,
            'healthReason': health_reason,
            'lastActivity': latest_ts.isoformat(),
            'statusDistribution': {
                '2xx': s2xx,
                '3xx': s3xx,
                '4xx': s4xx,
                '5xx': s5xx,
            },
        })

    if include_zero_events:
        env_norm = environment.strip().lower() if environment and environment != 'all' else None
        for ep in endpoints:
            if ep.id in grouped or int(ep.request_count or 0) > 0:
                continue
            if env_norm and ep.project.environment != env_norm:
                continue
            health_val = 'unknown'
            if health_filter and health_val != health_filter:
                continue
            results.append({
                'id': ep.id,
                'projectId': ep.project_id,
                'method': ep.method,
                'path': ep.path,
                'requestCount': 0,
                'avgLatency': 0.0,
                'p50Latency': 0.0,
                'p95Latency': 0.0,
                'p99Latency': 0.0,
                'errorRate': 0.0,
                'health': health_val,
                'healthReason': 'Manually registered — awaiting SDK telemetry',
                'lastActivity': ep.last_activity.isoformat() if ep.last_activity else None,
                'statusDistribution': {
                    '2xx': 0,
                    '3xx': 0,
                    '4xx': 0,
                    '5xx': 0,
                },
            })

    reverse = sort_order != 'asc'
    sort_key_map = {
        'requestCount': lambda r: r['requestCount'],
        'errorRate': lambda r: r['errorRate'],
        'p95Latency': lambda r: r['p95Latency'],
        'lastActivity': lambda r: r['lastActivity'] or '',
    }
    key_fn = sort_key_map.get(sort_by, sort_key_map['requestCount'])
    results.sort(key=key_fn, reverse=reverse)
    return results


def build_scoped_endpoint_detail(
    endpoint,
    *,
    environment: Optional[str] = None,
    start_time=None,
    end_time=None,
) -> dict:
    """Computes environment- and window-scoped summary fields for a single Endpoint."""
    events_qs = TelemetryEvent.objects.filter(endpoint=endpoint, response_time_ms__gte=0)
    env_norm = environment.strip().lower() if environment and environment != 'all' else None
    if env_norm:
        events_qs = events_qs.filter(environment=env_norm)
    if start_time is not None:
        events_qs = events_qs.filter(timestamp__gte=start_time)
    if end_time is not None:
        events_qs = events_qs.filter(timestamp__lte=end_time)

    evs = list(events_qs.values('status_code', 'response_time_ms', 'timestamp'))
    if not evs:
        return {
            'id': endpoint.id,
            'projectId': endpoint.project_id,
            'method': endpoint.method,
            'path': endpoint.path,
            'requestCount': 0,
            'avgLatency': 0.0,
            'p50Latency': 0.0,
            'p95Latency': 0.0,
            'p99Latency': 0.0,
            'errorRate': 0.0,
            'health': 'unknown',
            'healthReason': 'No telemetry recorded in the selected window — baseline establishing',
            'lastActivity': None,
            'statusDistribution': {'2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0},
        }

    cnt = len(evs)
    durations = sorted(float(e['response_time_ms']) for e in evs)
    s2xx = sum(1 for e in evs if 200 <= e['status_code'] < 300)
    s3xx = sum(1 for e in evs if 300 <= e['status_code'] < 400)
    s4xx = sum(1 for e in evs if 400 <= e['status_code'] < 500)
    s5xx = sum(1 for e in evs if 500 <= e['status_code'] <= 599)

    avg_lat = round(sum(durations) / cnt, 2)
    p50_lat = round(float(np.percentile(durations, 50)), 2)
    p95_lat = round(float(np.percentile(durations, 95)), 2)
    p99_lat = round(float(np.percentile(durations, 99)), 2)
    err_rate = round(((s4xx + s5xx) / cnt) * 100.0, 2)
    latest_ts = max(e['timestamp'] for e in evs)
    health_val, health_reason = classify_endpoint_health(cnt, s4xx, s5xx, avg_lat)

    return {
        'id': endpoint.id,
        'projectId': endpoint.project_id,
        'method': endpoint.method,
        'path': endpoint.path,
        'requestCount': cnt,
        'avgLatency': avg_lat,
        'p50Latency': p50_lat,
        'p95Latency': p95_lat,
        'p99Latency': p99_lat,
        'errorRate': err_rate,
        'health': health_val,
        'healthReason': health_reason,
        'lastActivity': latest_ts.isoformat(),
        'statusDistribution': {
            '2xx': s2xx,
            '3xx': s3xx,
            '4xx': s4xx,
            '5xx': s5xx,
        },
    }
