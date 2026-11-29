"""
Data Readiness Audit Engine for CrimsonPulse Machine Learning.

Analyzes stored telemetry in Neon PostgreSQL using projection queries to assess
statistical viability, density, temporal coverage, data quality, and readiness
for per-project/environment Isolation Forest training vs global telemetry audits.
"""
from typing import Dict, Any, Optional, List
from django.db.models import Count, Min, Max, Avg, Q
from apps.projects.models import Project
from apps.telemetry.models import TelemetryEvent
from apps.anomalies.ml.constants import (
    MIN_TRAINING_WINDOWS,
    RECOMMENDED_TRAINING_WINDOWS,
    MIN_NON_PREFLIGHT_EVENTS,
    MIN_DISTINCT_HOURS,
    RECOMMENDED_DISTINCT_HOURS,
    DEFAULT_WINDOW_MINUTES,
    MODEL_STATUSES,
)
from apps.anomalies.ml.features import extract_features_from_events


def assess_project_data_readiness(
    project_id: Optional[str] = None,
    environment: Optional[str] = None,
    window_minutes: int = DEFAULT_WINDOW_MINUTES,
) -> Dict[str, Any]:
    """
    Performs an isolated data readiness audit for a specific project/environment
    (or workspace-wide when `project_id` is None/'all' — explicitly flagged as global).
    """
    is_global_scope = not project_id or project_id == 'all'
    project_obj = None
    qs = TelemetryEvent.objects.all()

    if not is_global_scope:
        project_obj = Project.objects.filter(Q(id=project_id) | Q(slug=project_id)).first()
        if not project_obj:
            return {
                'scope': 'project',
                'project_id': project_id,
                'environment': environment or 'all',
                'status': MODEL_STATUSES['NOT_TRAINED'],
                'ready_for_training': False,
                'reason': f"Project '{project_id}' not found.",
                'total_events': 0,
                'app_events': 0,
                'preflight_events': 0,
                'usable_windows_count': 0,
                'required_windows_count': MIN_TRAINING_WINDOWS,
                'recommended_windows_count': RECOMMENDED_TRAINING_WINDOWS,
                'endpoints_count': 0,
                'time_coverage_hours': 0.0,
                'distinct_hours_count': 0,
                'recommendations': ['Register the project before auditing telemetry readiness.'],
            }
        qs = qs.filter(project=project_obj)

    if environment and environment != 'all':
        qs = qs.filter(environment=environment.strip().lower())

    total_events = qs.count()
    if total_events == 0:
        return {
            'scope': 'global' if is_global_scope else 'project',
            'project_id': project_obj.id if project_obj else 'all',
            'project_slug': project_obj.slug if project_obj else 'all',
            'environment': environment or 'all',
            'status': MODEL_STATUSES['NOT_TRAINED'],
            'ready_for_training': False,
            'reason': 'No telemetry events recorded for this scope in the database.',
            'total_events': 0,
            'app_events': 0,
            'preflight_events': 0,
            'usable_windows_count': 0,
            'required_windows_count': MIN_TRAINING_WINDOWS,
            'recommended_windows_count': RECOMMENDED_TRAINING_WINDOWS,
            'endpoints_count': 0,
            'time_coverage_hours': 0.0,
            'distinct_hours_count': 0,
            'data_quality': {
                'invalid_latency_records': 0,
                'invalid_status_records': 0,
                'options_preflights_excluded': 0,
            },
            'recommendations': [
                'Integrate the CrimsonPulse SDK with the target service and send traffic.',
                'Ensure the target project/environment combination matches your SDK configuration.',
            ],
        }

    time_agg = qs.aggregate(earliest=Min('timestamp'), latest=Max('timestamp'))
    earliest = time_agg['earliest']
    latest = time_agg['latest']
    duration_hours = (latest - earliest).total_seconds() / 3600.0 if (earliest and latest) else 0.0

    preflight_count = qs.filter(method='OPTIONS').count()
    app_events_qs = qs.exclude(method='OPTIONS')
    app_count = app_events_qs.count()

    s2xx = qs.filter(status_code__gte=200, status_code__lt=300).count()
    s3xx = qs.filter(status_code__gte=300, status_code__lt=400).count()
    s4xx = qs.filter(status_code__gte=400, status_code__lt=500).count()
    s5xx = qs.filter(status_code__gte=500, status_code__lte=599).count()

    invalid_latency = qs.filter(Q(response_time_ms__isnull=True) | Q(response_time_ms__lt=0)).count()
    invalid_status = qs.filter(Q(status_code__lt=100) | Q(status_code__gt=599)).count()

    endpoint_counts = list(
        app_events_qs.values('endpoint_id', 'method', 'endpoint__path')
        .annotate(count=Count('id'), avg_lat=Avg('response_time_ms'))
        .order_by('-count')
    )
    unique_endpoints = len(endpoint_counts)

    # Efficient projected values query avoids instantiating full ORM instances
    valid_projected_events = list(
        app_events_qs.filter(
            response_time_ms__gte=0,
            status_code__gte=100,
            status_code__lte=599,
        )
        .order_by('timestamp')
        .values('id', 'project_id', 'endpoint_id', 'normalized_path', 'method', 'status_code', 'response_time_ms', 'timestamp')
    )
    features_df, metadata = extract_features_from_events(
        valid_projected_events,
        window_minutes=window_minutes,
        exclude_preflight=True,
    )
    usable_windows_count = len(features_df)
    distinct_hours = len(set(m['window_start'][:13] for m in metadata)) if metadata else 0
    duplicate_windows_count = int(features_df.duplicated().sum()) if not features_df.empty else 0
    missing_feature_values_count = int(features_df.isna().sum().sum()) if not features_df.empty else 0
    zero_variance_features = (
        [col for col in features_df.columns if float(features_df[col].std()) == 0.0]
        if len(features_df) > 1
        else []
    )
    est_train = max(int(usable_windows_count * 0.8), 4) if usable_windows_count >= 5 else usable_windows_count
    if usable_windows_count >= 5 and est_train >= usable_windows_count:
        est_train = usable_windows_count - 1
    est_val = max(0, usable_windows_count - est_train)

    variability = {}
    if not features_df.empty:
        for col in ['request_count', 'avg_latency_ms', 'p95_latency_ms', 'client_error_rate', 'server_error_rate']:
            if col in features_df.columns:
                val_std = float(features_df[col].std()) if len(features_df) > 1 else 0.0
                variability[col] = round(val_std, 2)

    reasons = []
    if usable_windows_count < MIN_TRAINING_WINDOWS:
        reasons.append(
            f"Insufficient time windows: {usable_windows_count} available, minimum {MIN_TRAINING_WINDOWS} required."
        )
    if app_count < MIN_NON_PREFLIGHT_EVENTS:
        reasons.append(
            f"Low application traffic: {app_count} valid non-OPTIONS events recorded, minimum {MIN_NON_PREFLIGHT_EVENTS} required."
        )
    if distinct_hours < MIN_DISTINCT_HOURS:
        reasons.append(
            f"Limited temporal diversity: telemetry spans {distinct_hours} distinct hours, minimum {MIN_DISTINCT_HOURS} required."
        )

    if not reasons:
        is_ready = True
        verdict_status = MODEL_STATUSES['READY_FOR_ACTIVATION']
        if usable_windows_count < RECOMMENDED_TRAINING_WINDOWS:
            reason_text = (
                f"Meets minimum bootstrap thresholds ({usable_windows_count}/{MIN_TRAINING_WINDOWS} windows); "
                f"however, {RECOMMENDED_TRAINING_WINDOWS}+ windows ({RECOMMENDED_DISTINCT_HOURS}+ distinct hours) "
                "are recommended to stabilize the 20% holdout validation slice."
            )
        else:
            reason_text = "Telemetry meets recommended thresholds for robust Isolation Forest training."
    elif usable_windows_count >= 10:
        is_ready = False
        verdict_status = MODEL_STATUSES['COLLECTING_DATA']
        reason_text = "Telemetry collection active but baseline remains statistically insufficient: " + "; ".join(reasons)
    else:
        is_ready = False
        verdict_status = MODEL_STATUSES['INSUFFICIENT_DATA']
        reason_text = "Insufficient historical observations: " + "; ".join(reasons)

    recommendations = []
    if usable_windows_count < MIN_TRAINING_WINDOWS:
        recommendations.append(
            f"Accumulate at least {MIN_TRAINING_WINDOWS - usable_windows_count} more non-empty {window_minutes}-minute windows before training."
        )
    elif usable_windows_count < RECOMMENDED_TRAINING_WINDOWS:
        recommendations.append(
            f"Holdout validation currently has only {max(1, usable_windows_count - int(usable_windows_count * 0.8))} windows; accumulate {RECOMMENDED_TRAINING_WINDOWS - usable_windows_count} more windows for lower validation variance."
        )
    if distinct_hours < RECOMMENDED_DISTINCT_HOURS:
        recommendations.append(
            f"Capture telemetry across at least {RECOMMENDED_DISTINCT_HOURS} distinct hours (currently {distinct_hours}) to capture diurnal traffic patterns."
        )
    if is_global_scope:
        recommendations.append(
            "Global readiness combines multiple projects and does NOT guarantee any individual project is ready to train."
        )
    recommendations.append(
        "Keep rule-based detector ('cp-rule-detector-v1.0') enabled as deterministic protection and fallback."
    )

    return {
        'scope': 'global' if is_global_scope else 'project',
        'project_id': project_obj.id if project_obj else 'all',
        'project_slug': project_obj.slug if project_obj else 'all',
        'environment': environment or 'all',
        'status': verdict_status,
        'ready_for_training': is_ready,
        'reason': reason_text,
        'total_events': total_events,
        'app_events': app_count,
        'preflight_events': preflight_count,
        'usable_windows_count': usable_windows_count,
        'required_windows_count': MIN_TRAINING_WINDOWS,
        'recommended_windows_count': RECOMMENDED_TRAINING_WINDOWS,
        'endpoints_count': unique_endpoints,
        'time_coverage_hours': round(duration_hours, 2),
        'distinct_hours_count': distinct_hours,
        'earliest_event': earliest.isoformat() if earliest else None,
        'latest_event': latest.isoformat() if latest else None,
        'status_code_distribution': {
            '2xx': s2xx,
            '3xx': s3xx,
            '4xx': s4xx,
            '5xx': s5xx,
        },
        'data_quality': {
            'invalid_latency_records': invalid_latency,
            'invalid_status_records': invalid_status,
            'options_preflights_excluded': preflight_count,
            'duplicate_windows_count': duplicate_windows_count,
            'missing_feature_values_count': missing_feature_values_count,
            'zero_variance_features_count': len(zero_variance_features),
            'zero_variance_features': zero_variance_features,
        },
        'chronological_split_preview': {
            'total_windows': usable_windows_count,
            'estimated_train_windows': est_train,
            'estimated_validation_windows': est_val,
            'leakage_free_temporal_order': True,
        },
        'endpoint_distribution': endpoint_counts[:10],
        'feature_variability': variability,
        'recommendations': recommendations,
    }


def assess_global_data_readiness(
    window_minutes: int = DEFAULT_WINDOW_MINUTES,
    user: Any = None,
) -> Dict[str, Any]:
    """
    Executes an explicit combined summary alongside strictly isolated per-project/env audits.
    When `user` is supplied (API requests), restricts audits strictly to user-accessible projects.
    """
    if user and not getattr(user, 'is_staff', False):
        projects_qs = Project.objects.filter(organization__memberships__user=user).distinct()
        events_qs = TelemetryEvent.objects.filter(project__in=projects_qs)
    else:
        projects_qs = Project.objects.all()
        events_qs = TelemetryEvent.objects.all()

    total_events = events_qs.count()
    preflight_events = events_qs.filter(method='OPTIONS').count()
    app_events_qs = events_qs.exclude(method='OPTIONS')
    valid_projected = list(
        app_events_qs.filter(response_time_ms__gte=0, status_code__gte=100, status_code__lte=599)
        .order_by('timestamp')
        .values('id', 'project_id', 'endpoint_id', 'normalized_path', 'method', 'status_code', 'response_time_ms', 'timestamp')
    )
    features_df, _ = extract_features_from_events(
        valid_projected,
        window_minutes=window_minutes,
        exclude_preflight=True,
    )
    global_summary = {
        'scope': 'global',
        'total_events': total_events,
        'app_events': app_events_qs.count(),
        'preflight_events': preflight_events,
        'usable_windows_count': len(features_df),
        'required_windows_count': MIN_TRAINING_WINDOWS,
        'recommended_windows_count': RECOMMENDED_TRAINING_WINDOWS,
    }

    per_project_reports: List[Dict[str, Any]] = []
    for project in projects_qs.order_by('name'):
        envs = list(
            TelemetryEvent.objects.filter(project=project)
            .values_list('environment', flat=True)
            .distinct()
        )
        if not envs:
            envs = [project.environment]
        for env in sorted(set(envs)):
            report = assess_project_data_readiness(
                project_id=project.id,
                environment=env,
                window_minutes=window_minutes,
            )
            report['project_name'] = project.name
            per_project_reports.append(report)

    ready_projects_count = sum(1 for r in per_project_reports if r.get('ready_for_training'))

    return {
        'audit_type': 'global_and_per_project',
        'warning': (
            'Global window totals combine all projects. Only projects individually marked '
            'ready_for_training=True may initiate project-isolated model training.'
        ),
        'global_summary': global_summary,
        'total_project_env_scopes': len(per_project_reports),
        'ready_scopes_count': ready_projects_count,
        'project_readiness': per_project_reports,
    }
