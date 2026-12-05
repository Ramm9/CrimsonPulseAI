from datetime import timedelta
from django.utils import timezone
from django.db.models import Avg, Count, Q
from apps.telemetry.models import TelemetryEvent
from apps.endpoints.models import Endpoint
from apps.projects.models import Project

def calculate_time_windows(time_range: str):
    """
    Returns (start_time, end_time, step_delta, num_steps) for a given time range string
    using UTC timezone-aware datetimes (case-insensitive: '1h'/'1H', '6h'/'6H', etc.).
    """
    from datetime import timezone as dt_timezone
    now = timezone.now().astimezone(dt_timezone.utc)
    normalized = (time_range or '24h').strip().lower()
    range_config = {
        '1h': (1, timedelta(minutes=5), 12),
        '6h': (6, timedelta(minutes=30), 12),
        '12h': (12, timedelta(hours=1), 12),
        '24h': (24, timedelta(hours=1), 24),
        '7d': (168, timedelta(hours=12), 14),
        '30d': (720, timedelta(days=1), 30),
    }

    hours, step_delta, num_steps = range_config.get(normalized, (24, timedelta(hours=1), 24))
    start_time = now - timedelta(hours=hours)
    return start_time, now, step_delta, num_steps

def get_traffic_metrics(
    user,
    project_id: str | None = None,
    time_range: str = '24h',
    environment: str | None = None,
    include_options: bool = False,
) -> list[dict]:
    """
    Calculates time-series metric windows from real TelemetryEvents.
    Filters by project, environment, and rolling time window.
    Excludes preflight OPTIONS requests from latency/volume curves unless explicitly requested.
    Returns: list of dicts matching frontend MetricWindow:
      [{ timestamp, requests, p95Latency, p50Latency, avgLatency, errorRate }]
    """
    start_time, now, step_delta, num_steps = calculate_time_windows(time_range)

    events_qs = TelemetryEvent.objects.filter(
        project__organization__memberships__user=user,
        timestamp__gte=start_time,
        timestamp__lte=now,
    )

    if project_id and project_id != 'all':
        events_qs = events_qs.filter(Q(project__id=project_id) | Q(project__slug=project_id))

    if environment and environment != 'all':
        events_qs = events_qs.filter(environment=environment)

    if not include_options:
        events_qs = events_qs.exclude(method='OPTIONS')

    all_events = list(events_qs.order_by('timestamp').values('timestamp', 'response_time_ms', 'status_code'))

    windows = []
    for step in range(num_steps):
        win_start = start_time + (step * step_delta)
        win_end = win_start + step_delta

        bucket_events = [
            e for e in all_events
            if win_start <= e['timestamp'] < win_end
        ]
        count = len(bucket_events)

        if count > 0:
            latencies = sorted([e['response_time_ms'] for e in bucket_events])
            errors = sum(1 for e in bucket_events if e['status_code'] >= 400)

            p50_idx = int(0.50 * (count - 1))
            p95_idx = int(0.95 * (count - 1))

            avg_lat = round(sum(latencies) / count, 1)
            p50_lat = round(latencies[p50_idx], 1)
            p95_lat = round(latencies[p95_idx], 1)
            err_rate = round((errors / count) * 100, 2)
        else:
            avg_lat = 0
            p50_lat = 0
            p95_lat = 0
            err_rate = 0.0

        windows.append({
            'timestamp': win_start.isoformat(),
            'requests': count,
            'p95Latency': p95_lat,
            'p50Latency': p50_lat,
            'avgLatency': avg_lat,
            'errorRate': err_rate,
        })

    return windows

def _build_signal_assessment(
    user,
    *,
    project_id: str | None,
    environment: str | None,
    time_range: str,
    start_time,
    now,
    total_requests: int,
    p95_lat: float,
    error_rate: float,
    in_window_events: list[dict],
    last_event_dt,
) -> dict:
    """
    Produces a factual, project- and environment-scoped AI Signal assessment reconciling
    window KPI latency/error observations with rule thresholds (min 5 reqs, 2.2x baseline),
    carried-over active anomalies, open incidents, and active ML status without fabricating alerts.
    """
    from apps.anomalies.models import Anomaly, MLModelRegistry, MLInferenceRun
    from apps.incidents.models import Incident

    env_norm = environment.strip().lower() if environment and environment != 'all' else None

    def _scope_alerts(qs):
        if project_id and project_id != 'all':
            qs = qs.filter(Q(project__id=project_id) | Q(project__slug=project_id))
        if env_norm:
            qs = qs.filter(Q(environment=env_norm) | (Q(environment='') & Q(project__environment=env_norm)))
        return qs

    active_anoms_qs = _scope_alerts(
        Anomaly.objects.filter(
            project__organization__memberships__user=user,
            status='active',
        )
    ).select_related('endpoint', 'project')

    in_window_active_count = active_anoms_qs.filter(
        detected_at__gte=start_time,
        detected_at__lte=now,
    ).count()
    total_active_anoms = active_anoms_qs.count()
    latest_active_anom = active_anoms_qs.order_by('-detected_at').first()

    open_inc_qs = _scope_alerts(
        Incident.objects.filter(
            project__organization__memberships__user=user,
            status__in=['open', 'acknowledged', 'investigating'],
        )
    )
    open_incidents_count = open_inc_qs.count()

    # Check active ML model presence for factual context
    ml_qs = MLModelRegistry.objects.filter(project__organization__memberships__user=user, is_active=True)
    if project_id and project_id != 'all':
        ml_qs = ml_qs.filter(Q(project__id=project_id) | Q(project__slug=project_id))
    if env_norm:
        ml_qs = ml_qs.filter(environment=env_norm)
    active_ml = ml_qs.order_by('-activated_at', '-created_at').first()
    ml_label = f"{active_ml.name} ({active_ml.version})" if active_ml else "Rule detector (no active ML model)"

    if total_requests == 0:
        detail = f"No application requests recorded in the {time_range.upper()} window"
        if last_event_dt is not None:
            age_secs = max(0, int((now - last_event_dt).total_seconds()))
            if age_secs >= 86400:
                age_str = f"{age_secs // 86400}d ago"
            elif age_secs >= 3600:
                age_str = f"{age_secs // 3600}h ago"
            else:
                age_str = f"{max(1, age_secs // 60)}m ago"
            detail += f" (latest telemetry {age_str})."
        else:
            detail += " for this project and environment."

        if total_active_anoms > 0 or open_incidents_count > 0:
            detail += (
                f" Note: {total_active_anoms} active anomaly alert(s) and {open_incidents_count} open incident(s)"
                " remain open from prior traffic."
            )
        return {
            'status': 'no_telemetry',
            'badge': 'No Data',
            'headline': 'No Telemetry Available',
            'explanation': detail,
            'thresholdContext': 'Baseline evaluation requires recent telemetry observations.',
            'carriedOverAnomalies': total_active_anoms,
            'openIncidents': open_incidents_count,
            'detectorSummary': ml_label,
        }

    # Summarize per-endpoint window metrics & check whether endpoints met rule thresholds
    ep_groups: dict[str, dict] = {}
    for row in in_window_events:
        ep_id = row.get('endpoint_id')
        if not ep_id:
            continue
        grp = ep_groups.setdefault(ep_id, {
            'id': ep_id,
            'method': row['endpoint__method'],
            'path': row['endpoint__path'],
            'lifeCount': int(row['endpoint__request_count'] or 0),
            'lifeAvg': float(row['endpoint__avg_latency'] or 0.0),
            'lifeP95': float(row['endpoint__p95_latency'] or 0.0),
            'lifeHealth': row['endpoint__health'],
            'latencies': [],
            'errors': 0,
        })
        grp['latencies'].append(float(row['response_time_ms']))
        if row['status_code'] >= 400:
            grp['errors'] += 1

    ep_summaries = []
    max_life_cnt = 0
    has_unhealthy_ep = False
    for grp in ep_groups.values():
        lats = sorted(grp['latencies'])
        cnt = len(lats)
        win_p95 = round(lats[int(0.95 * (cnt - 1))], 1)
        win_avg = round(sum(lats) / cnt, 1)
        rule_base = round(max(grp['lifeAvg'] * 0.6, 120.0), 1)
        rule_thresh = round(rule_base * 2.2, 1)
        max_life_cnt = max(max_life_cnt, grp['lifeCount'])
        if grp['lifeHealth'] in ('degraded', 'critical') or win_avg > 600:
            has_unhealthy_ep = True
        ep_summaries.append({
            **grp,
            'winCount': cnt,
            'winP95': win_p95,
            'winAvg': win_avg,
            'ruleBaseline': rule_base,
            'ruleThreshold': rule_thresh,
            'exceedsRule': grp['lifeCount'] >= 5 and grp['lifeP95'] >= rule_thresh,
        })

    ep_summaries.sort(key=lambda x: x['winP95'], reverse=True)
    lead_ep = ep_summaries[0] if ep_summaries else None

    if in_window_active_count > 0:
        sev = latest_active_anom.severity if latest_active_anom else 'high'
        return {
            'status': 'anomaly',
            'badge': sev.capitalize(),
            'headline': f"{in_window_active_count} Active Anomaly Alert(s) in {time_range.upper()}",
            'explanation': latest_active_anom.description if latest_active_anom else '',
            'thresholdContext': 'Active detection triggered under configured anomaly rules/ML thresholds.',
            'carriedOverAnomalies': max(0, total_active_anoms - in_window_active_count),
            'openIncidents': open_incidents_count,
            'detectorSummary': ml_label,
        }

    # Check if window telemetry has insufficient samples across all touched endpoints
    if max_life_cnt < 5 and p95_lat <= 600.0 and error_rate < 5.0 and total_active_anoms == 0 and open_incidents_count == 0:
        return {
            'status': 'insufficient_data',
            'badge': 'Insufficient Data',
            'headline': 'Insufficient Data for Baseline Assessment',
            'explanation': (
                f"Observed {total_requests} application request(s) in {time_range.upper()}, "
                "but no endpoint has reached the 5-request minimum required to classify baselines as Healthy."
            ),
            'thresholdContext': 'Minimum 5 non-OPTIONS requests per endpoint required.',
            'carriedOverAnomalies': 0,
            'openIncidents': 0,
            'detectorSummary': ml_label,
        }

    # High latency, high error rate, degraded endpoints, or carried-over alerts outside the sub-window
    if p95_lat > 600.0 or error_rate >= 5.0 or total_active_anoms > 0 or open_incidents_count > 0 or has_unhealthy_ep:
        is_crit = p95_lat > 2000.0 or error_rate >= 20.0
        lead_desc = ''
        thresh_ctx = f"Rule threshold: >=5 reqs & P95 >= 2.2x baseline (600ms/2000ms watch levels); ML: {ml_label}."
        if lead_ep:
            lead_label = f"{lead_ep['method']} {lead_ep['path']}"
            lead_desc = (
                f" Peak latency on {lead_label} (window P95: {lead_ep['winP95']} ms across {lead_ep['winCount']} reqs;"
                f" endpoint P95: {lead_ep['lifeP95']} ms vs {lead_ep['ruleThreshold']} ms threshold)."
            )

        if total_active_anoms > 0 or open_incidents_count > 0:
            if p95_lat > 600.0:
                headline = 'Elevated Latency & Active Project Alerts'
                explanation = (
                    f"Window P95 latency is {p95_lat} ms (above {2000 if p95_lat > 2000 else 600} ms watch threshold).{lead_desc}"
                    f" {total_active_anoms} active anomaly alert(s) and {open_incidents_count} open incident(s) exist in prior history"
                    f" outside the {time_range.upper()} detection timestamp filter."
                )
            else:
                headline = 'Active Alerts Outside Window Filter'
                explanation = (
                    f"Recent {time_range.upper()} traffic shows {p95_lat} ms P95 latency, while "
                    f"{total_active_anoms} active anomaly alert(s) and {open_incidents_count} open incident(s) remain unresolved from prior traffic."
                )
        else:
            headline = 'Elevated Latency — Anomaly Criteria Not Met' if p95_lat > 600.0 else 'Elevated Error Rate — Anomaly Criteria Not Met'
            if lead_ep and lead_ep['lifeCount'] < 5:
                reason = (
                    f"Affected endpoint {lead_ep['method']} {lead_ep['path']} has only {lead_ep['lifeCount']} non-OPTIONS request(s)"
                    " (below the 5-request minimum required by detection rules)."
                )
            elif lead_ep and not lead_ep['exceedsRule']:
                reason = (
                    f"Endpoint {lead_ep['method']} {lead_ep['path']} cumulative P95 ({lead_ep['lifeP95']} ms)"
                    f" remains below 2.2x its baseline ({lead_ep['ruleThreshold']} ms)."
                )
            else:
                reason = 'Active anomaly detectors evaluated recent windows without emitting a new outlier.'
            explanation = f"Window P95 latency reached {p95_lat} ms ({error_rate}% error rate).{lead_desc} {reason}"

        return {
            'status': 'critical' if is_crit else 'warning',
            'badge': 'Critical Latency' if p95_lat > 2000.0 else 'Elevated Latency' if p95_lat > 600.0 else 'Active Alerts',
            'headline': headline,
            'explanation': explanation,
            'thresholdContext': thresh_ctx,
            'carriedOverAnomalies': total_active_anoms,
            'openIncidents': open_incidents_count,
            'detectorSummary': ml_label,
        }

    return {
        'status': 'nominal',
        'badge': 'Nominal',
        'headline': 'All Baselines Healthy',
        'explanation': (
            f"Observed {total_requests} application request(s) within expected baseline tolerances "
            f"(P95: {p95_lat} ms, error rate: {error_rate}%)."
        ),
        'thresholdContext': f"Within <600ms latency and <5% error thresholds ({ml_label}).",
        'carriedOverAnomalies': 0,
        'openIncidents': 0,
        'detectorSummary': ml_label,
    }


def get_dashboard_summary(
    user,
    project_id: str | None = None,
    time_range: str = '24h',
    environment: str | None = None,
    include_options: bool = False,
) -> dict:
    """
    Aggregates high-level telemetry, KPI metrics, health overview, SDK connectivity,
    and factual signal assessment for the selected project, environment, and rolling time window.
    Calculates true percentiles (P50, P95, P99) and genuine window-over-window trends.
    """
    start_time, now, _, _ = calculate_time_windows(time_range)

    telemetry_qs = TelemetryEvent.objects.filter(
        project__organization__memberships__user=user,
        timestamp__gte=start_time,
        timestamp__lte=now,
    )

    endpoints_qs = Endpoint.objects.filter(project__organization__memberships__user=user)
    overall_qs = TelemetryEvent.objects.filter(project__organization__memberships__user=user)

    if project_id and project_id != 'all':
        telemetry_qs = telemetry_qs.filter(Q(project__id=project_id) | Q(project__slug=project_id))
        endpoints_qs = endpoints_qs.filter(Q(project__id=project_id) | Q(project__slug=project_id))
        overall_qs = overall_qs.filter(Q(project__id=project_id) | Q(project__slug=project_id))

    if environment and environment != 'all':
        env_norm = environment.strip().lower()
        telemetry_qs = telemetry_qs.filter(environment=env_norm)
        overall_qs = overall_qs.filter(environment=env_norm)
        endpoints_qs = endpoints_qs.filter(
            Q(telemetry_events__environment=env_norm)
            | (Q(telemetry_events__isnull=True) & Q(project__environment=env_norm))
        ).distinct()

    app_requests = telemetry_qs.exclude(method='OPTIONS').count()
    preflight_requests = telemetry_qs.filter(method='OPTIONS').count()

    if not include_options:
        telemetry_qs = telemetry_qs.exclude(method='OPTIONS')
        endpoints_qs = endpoints_qs.exclude(method='OPTIONS')
        total_requests = app_requests
    else:
        total_requests = app_requests + preflight_requests

    total_endpoints = endpoints_qs.count()
    healthy_endpoints = endpoints_qs.filter(health='healthy', request_count__gte=5).count()

    # Check latest telemetry event across the project+env scope (even if only preflight or outside window)
    overall_latest = overall_qs.order_by('-timestamp').first()

    # Latency and error distributions
    in_window_events = []
    if total_requests > 0:
        in_window_events = list(
            telemetry_qs.select_related('endpoint').values(
                'endpoint_id',
                'endpoint__method',
                'endpoint__path',
                'endpoint__request_count',
                'endpoint__avg_latency',
                'endpoint__p95_latency',
                'endpoint__error_rate',
                'endpoint__health',
                'response_time_ms',
                'status_code',
            )
        )
        latencies = sorted(float(e['response_time_ms']) for e in in_window_events)
        n = len(latencies)
        avg_lat = round(sum(latencies) / n, 1)
        p50_lat = round(latencies[int(0.50 * (n - 1))], 1)
        p95_lat = round(latencies[int(0.95 * (n - 1))], 1)
        p99_lat = round(latencies[int(0.99 * (n - 1))], 1)

        err_4xx = telemetry_qs.filter(status_code__gte=400, status_code__lt=500).count()
        err_5xx = telemetry_qs.filter(status_code__gte=500).count()
        total_errors = err_4xx + err_5xx
        error_rate = round((total_errors / total_requests) * 100, 2)
        client_error_rate = round((err_4xx / total_requests) * 100, 2)
        server_error_rate = round((err_5xx / total_requests) * 100, 2)

        last_ev = telemetry_qs.order_by('-timestamp').first()
        last_event_timestamp = last_ev.timestamp.isoformat() if last_ev else None
    else:
        avg_lat = 0.0
        p50_lat = 0.0
        p95_lat = 0.0
        p99_lat = 0.0
        error_rate = 0.0
        client_error_rate = 0.0
        server_error_rate = 0.0
        last_event_timestamp = overall_latest.timestamp.isoformat() if overall_latest else None

    if overall_latest is None:
        sdk_status = {
            'status': 'disconnected',
            'connected': False,
            'stale': False,
            'receiving': False,
            'lastSeen': None,
            'ageSeconds': None,
            'message': 'No telemetry has been received for this project/environment scope yet.',
        }
    else:
        age_sec = max(0, int((now - overall_latest.timestamp).total_seconds()))
        is_receiving = age_sec <= 30
        is_connected = age_sec <= 900  # 15 minutes
        sdk_status = {
            'status': 'connected' if is_connected else 'inactive',
            'connected': is_connected,
            'stale': not is_connected,
            'receiving': is_receiving,
            'lastSeen': overall_latest.timestamp.isoformat(),
            'ageSeconds': age_sec,
            'message': (
                'Receiving Telemetry'
                if is_receiving
                else (
                    'SDK Connected / Waiting for Events'
                    if is_connected
                    else 'Telemetry pipeline inactive for over 15 minutes'
                )
            ),
        }

    signal_assessment = _build_signal_assessment(
        user,
        project_id=project_id,
        environment=environment,
        time_range=time_range,
        start_time=start_time,
        now=now,
        total_requests=total_requests,
        p95_lat=p95_lat,
        error_rate=error_rate,
        in_window_events=in_window_events,
        last_event_dt=overall_latest.timestamp if overall_latest else None,
    )

    # Calculate previous window metrics for genuine trend percentages
    window_duration = now - start_time
    prev_start = start_time - window_duration
    prev_qs = TelemetryEvent.objects.filter(
        project__organization__memberships__user=user,
        timestamp__gte=prev_start,
        timestamp__lt=start_time,
    )
    if project_id and project_id != 'all':
        prev_qs = prev_qs.filter(Q(project__id=project_id) | Q(project__slug=project_id))
    if environment and environment != 'all':
        prev_qs = prev_qs.filter(environment=environment.strip().lower())
    if not include_options:
        prev_qs = prev_qs.exclude(method='OPTIONS')

    prev_requests = prev_qs.count()
    if prev_requests > 0:
        requests_change = round(((total_requests - prev_requests) / prev_requests) * 100, 1)
        prev_errors = prev_qs.filter(status_code__gte=400).count()
        prev_err_rate = (prev_errors / prev_requests) * 100
        error_rate_change = round(error_rate - prev_err_rate, 2)
        prev_lats = list(prev_qs.order_by('response_time_ms').values_list('response_time_ms', flat=True))
        prev_p95 = prev_lats[int(0.95 * (len(prev_lats) - 1))]
        p95_change = round(((p95_lat - prev_p95) / prev_p95) * 100, 1) if prev_p95 > 0 else 0.0
    else:
        requests_change = 0.0 if total_requests == 0 else 100.0
        error_rate_change = 0.0
        p95_change = 0.0

    return {
        'totalRequests': total_requests,
        'appRequests': app_requests,
        'preflightRequests': preflight_requests,
        'avgLatency': avg_lat,
        'p50Latency': p50_lat,
        'p95Latency': p95_lat,
        'p99Latency': p99_lat,
        'errorRate': error_rate,
        'clientErrorRate': client_error_rate,
        'serverErrorRate': server_error_rate,
        'totalEndpoints': total_endpoints,
        'healthyEndpoints': healthy_endpoints,
        'requestsChange': requests_change,
        'errorRateChange': error_rate_change,
        'p95Change': p95_change,
        'lastEventTimestamp': overall_latest.timestamp.isoformat() if overall_latest else last_event_timestamp,
        'serverTime': now.isoformat(),
        'sdkStatus': sdk_status,
        'signalAssessment': signal_assessment,
        'timeRange': time_range,
        'environment': environment or 'all',
        'policy': 'preflight_excluded_by_default' if not include_options else 'preflight_included',
    }

