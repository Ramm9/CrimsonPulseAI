from datetime import timedelta
import numpy as np
from django.db import transaction
from django.db.models import Count, Max, Q
from django.utils import timezone

from apps.anomalies.models import Anomaly, MLModelRegistry
from apps.ai_assistant.models import (
    DebugChecklistItem,
    EvidenceCard,
    Investigation,
    InvestigationMessage,
    KnowledgeDocument,
)
from apps.ai_assistant.rag.assistant import answer_incident_question
from apps.ai_assistant.rag.ingestion import get_rag_status_summary
from apps.endpoints.models import Endpoint
from apps.incidents.models import Incident
from apps.telemetry.models import TelemetryEvent

STALE_PLACEHOLDER_MARKERS = (
    'Validate API response schema against uploaded OpenAPI contract',
    'CI/CD Deployment Feed',
    'Connection pool saturation caused by long-running transactions',
    'HTTP 500: Database connection pool exhausted while executing query.',
)


def _gather_incident_context(incident: Incident) -> dict:
    """Queries live telemetry, anomalies, incidents, and ML metadata for an incident."""
    env = (incident.environment or incident.project.environment or '').strip().lower()
    ep = incident.endpoint

    events_qs = TelemetryEvent.objects.filter(project=incident.project)
    if ep is not None:
        events_qs = events_qs.filter(endpoint=ep)
    else:
        events_qs = events_qs.filter(method=incident.method, normalized_path=incident.endpoint_path)
    if env:
        events_qs = events_qs.filter(environment=env)
    if incident.method != 'OPTIONS':
        events_qs = events_qs.exclude(method='OPTIONS')

    events = list(
        events_qs.order_by('-timestamp').values(
            'timestamp',
            'response_time_ms',
            'status_code',
            'app_version',
        )[:250]
    )
    recent_window_events = [
        e for e in events
        if e['timestamp'] >= (incident.first_detected - timedelta(hours=1))
        and e['timestamp'] <= (incident.last_occurred + timedelta(hours=1))
    ]
    sample_events = recent_window_events if recent_window_events else events[:50]

    total_events = events_qs.count()
    if sample_events:
        latencies = sorted(float(e['response_time_ms']) for e in sample_events if e['response_time_ms'] >= 0)
        p95_val = round(float(np.percentile(latencies, 95)), 2) if latencies else 0.0
        avg_val = round(sum(latencies) / len(latencies), 2) if latencies else 0.0
        max_val = round(max(latencies), 2) if latencies else 0.0
        err_cnt = sum(1 for e in sample_events if e['status_code'] >= 400)
        s4xx_cnt = sum(1 for e in sample_events if 400 <= e['status_code'] < 500)
        s5xx_cnt = sum(1 for e in sample_events if e['status_code'] >= 500)
        err_rate = round((err_cnt / len(sample_events)) * 100.0, 2)
    elif ep is not None:
        total_events = int(ep.request_count or 0)
        p95_val = round(float(ep.p95_latency or 0.0), 2)
        avg_val = round(float(ep.avg_latency or 0.0), 2)
        max_val = p95_val
        s4xx_cnt = int(ep.status_4xx or 0)
        s5xx_cnt = int(ep.status_5xx or 0)
        err_rate = round(float(ep.error_rate or 0.0), 2)
    else:
        p95_val = avg_val = max_val = err_rate = 0.0
        s4xx_cnt = s5xx_cnt = 0

    latest_app_ver = next((e['app_version'] for e in events if e.get('app_version')), '')
    error_rows = list(
        events_qs.filter(status_code__gte=400)
        .values('status_code', 'error_type', 'error_message')
        .annotate(count=Count('id'), latest=Max('timestamp'))
        .order_by('-count', '-latest')[:5]
    )
    latest_error_event = events_qs.filter(status_code__gte=400).order_by('-timestamp').first() if error_rows else None

    anom_q = Q(related_incident=incident)
    if ep is not None:
        anom_q |= Q(endpoint=ep, project=incident.project)
    anomalies = list(
        Anomaly.objects.filter(anom_q)
        .distinct()
        .order_by('-detected_at')[:5]
    )

    other_open_incidents = list(
        Incident.objects.filter(
            project=incident.project,
            status__in=['open', 'acknowledged', 'investigating'],
        )
        .exclude(id=incident.id)
        .order_by('-last_occurred')[:5]
    )
    degraded_endpoints = list(
        Endpoint.objects.filter(
            project=incident.project,
            health__in=['critical', 'degraded'],
        )
        .exclude(id=ep.id if ep else '')
        .order_by('-error_rate', '-p95_latency')[:5]
    )

    cutoff_90d = timezone.now() - timedelta(days=90)
    prior_incidents_90d = list(
        Incident.objects.filter(
            project=incident.project,
            endpoint_path=incident.endpoint_path,
            last_occurred__gte=cutoff_90d,
        )
        .exclude(id=incident.id)
        .order_by('-last_occurred')[:5]
    )

    ml_qs = MLModelRegistry.objects.filter(project=incident.project, is_active=True)
    if env:
        ml_qs = ml_qs.filter(environment=env)
    active_model = ml_qs.order_by('-activated_at', '-created_at').first()

    deployment_configured = bool(
        incident.deployment_changelog
        or (incident.deployment_version and incident.deployment_version != '2.4.1')
        or (incident.deployment_commit and incident.deployment_commit != 'a8f9c2d')
    )

    return {
        'env': env or 'unspecified',
        'endpoint': ep,
        'total_events': total_events,
        'sample_size': len(sample_events),
        'p95_latency': p95_val,
        'avg_latency': avg_val,
        'max_latency': max_val,
        'error_rate': err_rate,
        'status_4xx': s4xx_cnt,
        'status_5xx': s5xx_cnt,
        'error_rows': error_rows,
        'latest_error': latest_error_event,
        'app_version': latest_app_ver,
        'anomalies': anomalies,
        'other_open_incidents': other_open_incidents,
        'degraded_endpoints': degraded_endpoints,
        'prior_incidents_90d': prior_incidents_90d,
        'active_model': active_model,
        'deployment_configured': deployment_configured,
    }


def build_hypotheses_for_incident(incident: Incident, ctx: dict | None = None) -> list[dict]:
    """Derives ranked root-cause hypotheses grounded strictly in observed telemetry & anomalies."""
    ctx = ctx or _gather_incident_context(incident)
    hypotheses: list[dict] = []
    anomalies = ctx['anomalies']
    top_anom = anomalies[0] if anomalies else None

    if ctx['status_5xx'] > 0 or '5xx' in incident.description.lower() or '500' in incident.description:
        err_top = ctx['error_rows'][0] if ctx['error_rows'] else None
        detail = (
            f"HTTP {err_top['status_code']} ({err_top['error_type'] or 'Server Error'}): {err_top['error_message'] or incident.endpoint_path}"
            if err_top else f"{ctx['status_5xx']} server 5xx failures recorded on {incident.method} {incident.endpoint_path}"
        )
        hypotheses.append({
            'id': f"hyp_{incident.id}_5xx",
            'title': f"Unhandled Server Execution Failure on {incident.method} {incident.endpoint_path}",
            'confidence': 86 if err_top else 72,
            'description': (
                f"Observed {detail} across {ctx['sample_size'] or incident.occurrence_count} sampled requests "
                f"(error rate {ctx['error_rate']}%)."
            ),
            'evidence': [
                f"{ctx['status_5xx']}x 5xx status responses recorded in {ctx['env']}",
                f"Incident occurrence counter: {incident.occurrence_count}",
            ],
            'status': 'investigating',
        })

    latency_triggered = (
        ctx['p95_latency'] >= 500.0
        or 'latency' in incident.title.lower()
        or 'spike' in incident.title.lower()
        or (top_anom is not None and 'latency' in top_anom.metric.lower())
    )
    if latency_triggered:
        baseline_note = (
            f"baseline {top_anom.baseline_value}ms vs observed {top_anom.observed_value}ms ({top_anom.metric})"
            if top_anom else f"P95 {ctx['p95_latency']}ms (avg {ctx['avg_latency']}ms, max {ctx['max_latency']}ms)"
        )
        hypotheses.append({
            'id': f"hyp_{incident.id}_lat",
            'title': f"Latency Degradation on {incident.method} {incident.endpoint_path}",
            'confidence': 81 if top_anom else 68,
            'description': (
                f"Endpoint latency exceeded normal operating bounds ({baseline_note}). "
                f"Likely causes include blocking ORM/DB queries, unindexed filters, or synchronous external calls in the request handler."
            ),
            'evidence': [
                f"Observed P95 latency: {ctx['p95_latency']}ms in {ctx['env']}",
                f"Peak recorded latency: {ctx['max_latency']}ms",
            ],
            'status': 'investigating',
        })

    if ctx['status_4xx'] > 0 and ctx['status_5xx'] == 0:
        err_top = ctx['error_rows'][0] if ctx['error_rows'] else None
        status_label = err_top['status_code'] if err_top else '4xx'
        hypotheses.append({
            'id': f"hyp_{incident.id}_4xx",
            'title': f"Elevated Client / Validation Rejections (HTTP {status_label})",
            'confidence': 74,
            'description': (
                f"{ctx['status_4xx']} HTTP 4xx responses observed on {incident.method} {incident.endpoint_path} "
                f"(error rate {ctx['error_rate']}%), indicating malformed payloads, expired credentials, or missing validation preconditions."
            ),
            'evidence': [
                f"{ctx['status_4xx']}x 4xx responses recorded in {ctx['env']}",
            ],
            'status': 'investigating',
        })

    if ctx['degraded_endpoints'] or ctx['other_open_incidents']:
        other_names = ', '.join(
            f"{ep.method} {ep.path}" for ep in ctx['degraded_endpoints'][:3]
        ) or ', '.join(inc.endpoint_path for inc in ctx['other_open_incidents'][:3])
        hypotheses.append({
            'id': f"hyp_{incident.id}_sys",
            'title': 'Shared Infrastructure or Upstream Dependency Contention',
            'confidence': 61,
            'description': (
                f"{len(ctx['other_open_incidents'])} other unresolved incident(s) and "
                f"{len(ctx['degraded_endpoints'])} degraded endpoint(s) exist in {incident.project.name} ({other_names})."
            ),
            'evidence': [
                f"Concurrent open incidents: {len(ctx['other_open_incidents'])}",
                f"Concurrent degraded/critical endpoints: {len(ctx['degraded_endpoints'])}",
            ],
            'status': 'investigating',
        })

    if not hypotheses:
        hypotheses.append({
            'id': f"hyp_{incident.id}_gen",
            'title': f"Behavioral Shift Detected on {incident.method} {incident.endpoint_path}",
            'confidence': 60,
            'description': (
                f"Incident '{incident.title}' triggered with {incident.occurrence_count} occurrences "
                f"(P95 {ctx['p95_latency']}ms, error rate {ctx['error_rate']}%)."
            ),
            'evidence': [
                f"Detector trigger: {incident.description[:140]}",
            ],
            'status': 'investigating',
        })

    return hypotheses


def build_suggested_questions_for_incident(incident: Incident | None = None, ctx: dict | None = None) -> list[str]:
    """Builds context-specific follow-up prompts aligned with real telemetry state."""
    if incident is None:
        return [
            'What was the root cause of this incident?',
            'Show me the P95 latency and recent HTTP error payloads',
            'Are other endpoints degraded right now (blast radius)?',
            'Which anomalies triggered this incident?',
            'Were there similar incidents on this endpoint in the past 90 days?',
            'Is deployment release tracking configured for this incident?',
            'What remediation steps do you recommend?',
        ]

    ctx = ctx or _gather_incident_context(incident)
    questions = [
        f"What caused '{incident.title}' on {incident.method} {incident.endpoint_path}?",
        f"Show P95 latency and status code breakdown for {incident.endpoint_path}",
        'What is the current blast radius across other project endpoints?',
    ]
    if ctx['anomalies']:
        questions.append('Which Rule Engine or ML anomalies are linked to this incident?')
    if ctx['deployment_configured']:
        questions.append(f"What changed in deployment {incident.deployment_version} ({incident.deployment_commit})?")
    else:
        questions.append('Is deployment commit tracking connected for this project?')
    questions.extend([
        'Were there similar incidents in the past 90 days?',
        'What concrete remediation steps should I take first?',
    ])
    return questions


def _build_suggested_actions(incident: Incident, ctx: dict) -> list[str]:
    actions = []
    if ctx['error_rows']:
        top = ctx['error_rows'][0]
        actions.append(
            f"Inspect handler stack trace for HTTP {top['status_code']} ({top['error_type'] or 'Error'}) on {incident.method} {incident.endpoint_path}"
        )
    else:
        actions.append(f"Profile handler execution time and query plans on {incident.method} {incident.endpoint_path}")

    if ctx['anomalies']:
        top_anom = ctx['anomalies'][0]
        actions.append(
            f"Compare observed {top_anom.metric} ({top_anom.observed_value}) against baseline ({top_anom.baseline_value})"
        )
    else:
        actions.append(f"Monitor recent SDK telemetry events on {incident.endpoint_path} in {ctx['env']}")

    if ctx['deployment_configured']:
        actions.append(
            f"Review release diff for deployment {incident.deployment_version} ({incident.deployment_commit})"
        )
    elif ctx['app_version']:
        actions.append(
            f"Check {incident.project.name} app v{ctx['app_version']} changes affecting {incident.endpoint_path}"
        )
    else:
        actions.append(f"Verify recent code changes on {incident.project.name} ({ctx['env']})")

    if ctx['degraded_endpoints']:
        actions.append("Inspect co-occurring degraded endpoints for shared dependency bottlenecks")
    return actions


def _populate_investigation_records(investigation: Investigation, incident: Incident, ctx: dict, preserve_completed: bool = False):
    """Populates evidence cards, checklist items, and initial summary message from live DB telemetry."""
    investigation.suggested_actions = _build_suggested_actions(incident, ctx)
    investigation.save(update_fields=['suggested_actions', 'updated_at'])

    investigation.evidence_cards.all().delete()

    ep = ctx['endpoint']
    top_anom = ctx['anomalies'][0] if ctx['anomalies'] else None

    # 1. Metric Evidence Card (Verified Observed Telemetry)
    if ctx['sample_size'] > 0 or (ep is not None and ep.request_count > 0):
        metric_content = (
            f"Observed P95 latency of {ctx['p95_latency']}ms (avg {ctx['avg_latency']}ms) "
            f"and {ctx['error_rate']}% error rate across {ctx['sample_size'] or ctx['total_events']} requests "
            f"({ctx['status_5xx']}x 5xx, {ctx['status_4xx']}x 4xx) in {ctx['env']}."
        )
        metric_verified = True
    else:
        metric_content = (
            f"No TelemetryEvent samples matched {incident.method} {incident.endpoint_path} in {ctx['env']}; "
            f"incident has {incident.occurrence_count} recorded occurrence(s)."
        )
        metric_verified = False

    EvidenceCard.objects.create(
        investigation=investigation,
        title=f"Endpoint Telemetry ({incident.method} {incident.endpoint_path})",
        card_type="metric",
        content=metric_content,
        source="Telemetry Pipeline (Observed Neon Data)",
        verified=metric_verified,
        data={
            "p95Latency": ctx['p95_latency'],
            "avgLatency": ctx['avg_latency'],
            "errorRate": ctx['error_rate'],
            "requestCount": ctx['total_events'],
            "status4xx": ctx['status_4xx'],
            "status5xx": ctx['status_5xx'],
            "occurrences": incident.occurrence_count,
            "environment": ctx['env'],
        },
        severity="critical" if incident.severity == "critical" or ctx['status_5xx'] > 0 else "warning",
    )

    # 2. Log / Error Evidence Card
    latest_error = ctx['latest_error']
    if latest_error:
        top_err = ctx['error_rows'][0] if ctx['error_rows'] else None
        count_suffix = f" ({top_err['count']}x observed)" if top_err else ""
        err_msg = latest_error.error_message or f"HTTP {latest_error.status_code} on {latest_error.raw_path}"
        EvidenceCard.objects.create(
            investigation=investigation,
            title=f"Observed Error Telemetry (HTTP {latest_error.status_code})",
            card_type="log",
            content=f"{err_msg}{count_suffix} at {latest_error.timestamp.strftime('%Y-%m-%d %H:%M UTC')}.",
            source="Application SDK Telemetry Collector",
            verified=True,
            data={
                "statusCode": latest_error.status_code,
                "errorType": latest_error.error_type or f"HTTP {latest_error.status_code}",
                "responseTimeMs": round(latest_error.response_time_ms, 2),
                "totalErrorSamples": sum(r['count'] for r in ctx['error_rows']),
            },
            severity="critical" if latest_error.status_code >= 500 else "warning",
        )
    else:
        EvidenceCard.objects.create(
            investigation=investigation,
            title="HTTP Error Audit",
            card_type="log",
            content=(
                f"Zero 4xx/5xx error events recorded on {incident.method} {incident.endpoint_path} in {ctx['env']}; "
                f"trigger was: {incident.description[:160]}"
            ),
            source="Application SDK Telemetry Collector",
            verified=True,
            data={"statusCode": None, "totalErrorSamples": 0},
            severity="info",
        )

    # 3. Anomaly Correlation & Blast Radius Card
    if top_anom is not None:
        corr_content = (
            f"Linked {top_anom.detector_source} detection ({top_anom.metric}): "
            f"baseline {round(top_anom.baseline_value, 2)} -> observed {round(top_anom.observed_value, 2)} "
            f"(score {round(top_anom.anomaly_score, 2)}). "
            f"Project impact: {len(ctx['other_open_incidents'])} other open incident(s), "
            f"{len(ctx['degraded_endpoints'])} degraded endpoint(s)."
        )
        corr_data = {
            "anomalyId": top_anom.id,
            "detectorSource": top_anom.detector_source,
            "baselineValue": top_anom.baseline_value,
            "observedValue": top_anom.observed_value,
            "anomalyScore": top_anom.anomaly_score,
            "otherOpenIncidents": len(ctx['other_open_incidents']),
            "degradedEndpoints": len(ctx['degraded_endpoints']),
        }
    else:
        corr_content = (
            f"Blast radius across {incident.project.name}: "
            f"{len(ctx['other_open_incidents'])} other unresolved incident(s) and "
            f"{len(ctx['degraded_endpoints'])} degraded/critical endpoint(s) observed in {ctx['env']}."
        )
        corr_data = {
            "otherOpenIncidents": len(ctx['other_open_incidents']),
            "degradedEndpoints": len(ctx['degraded_endpoints']),
            "priorIncidents90d": len(ctx['prior_incidents_90d']),
        }

    EvidenceCard.objects.create(
        investigation=investigation,
        title="Anomaly & Blast Radius Correlation",
        card_type="correlation",
        content=corr_content,
        source="CrimsonPulse Correlation Engine",
        verified=True,
        data=corr_data,
        severity="warning" if ctx['degraded_endpoints'] or (top_anom and top_anom.severity == 'critical') else "info",
    )

    # 4. Deployment / App Version Card (honest when CI/CD hooks are unconfigured)
    if ctx['deployment_configured']:
        EvidenceCard.objects.create(
            investigation=investigation,
            title=f"Deployment Context ({incident.deployment_version})",
            card_type="deployment",
            content=(
                f"Release {incident.deployment_version} (commit {incident.deployment_commit}) "
                f"recorded via {incident.deployment_by}. {incident.deployment_changelog}".strip()
            ),
            source="Incident Deployment Metadata",
            verified=True,
            data={"commit": incident.deployment_commit, "version": incident.deployment_version},
            severity="info",
        )
    elif ctx['app_version']:
        EvidenceCard.objects.create(
            investigation=investigation,
            title=f"SDK App Version ({ctx['app_version']})",
            card_type="deployment",
            content=(
                f"SDK telemetry identifies app version {ctx['app_version']}. "
                "CI/CD release commit hooks are not configured for automatic diff attribution."
            ),
            source="SDK Telemetry Metadata",
            verified=True,
            data={"appVersion": ctx['app_version'], "configured": False},
            severity="info",
        )
    else:
        EvidenceCard.objects.create(
            investigation=investigation,
            title="Deployment Integration Status",
            card_type="deployment",
            content="No CI/CD deployment commit or release webhook is attached to this incident.",
            source="Deployment Integration Status",
            verified=False,
            data={"configured": False},
            severity="info",
        )

    # 5. Grounded Debug Checklist Items
    if not (preserve_completed and investigation.debug_checklist.filter(completed=True).exists()):
        investigation.debug_checklist.all().delete()
        checklist_specs = []
        if ctx['error_rows']:
            top = ctx['error_rows'][0]
            checklist_specs.append((
                f"Inspect {incident.project.name} server logs for HTTP {top['status_code']} ({top['error_type'] or 'error'}) on {incident.endpoint_path}",
                "high",
            ))
        checklist_specs.append((
            f"Verify response time distribution on {incident.method} {incident.endpoint_path} (current P95: {ctx['p95_latency']}ms)",
            "high",
        ))
        if ctx['anomalies']:
            checklist_specs.append((
                f"Review anomaly {ctx['anomalies'][0].id} ({ctx['anomalies'][0].detector_source}) baseline vs observed metrics",
                "medium",
            ))
        checklist_specs.append((
            f"Confirm blast radius across {len(ctx['degraded_endpoints'])} degraded endpoints in {ctx['env']} environment",
            "medium",
        ))
        if len(checklist_specs) < 3:
            checklist_specs.append((
                f"Audit recent Live Traffic samples for {incident.method} {incident.endpoint_path} ({ctx['error_rate']}% error rate, {ctx['status_4xx']}x 4xx / {ctx['status_5xx']}x 5xx)",
                "medium",
            ))
        if len(checklist_specs) < 4:
            checklist_specs.append((
                f"Compare against 90-day incident history for {incident.endpoint_path} ({len(ctx['prior_incidents_90d'])} prior incident(s))",
                "low",
            ))
        for label, priority in checklist_specs:
            DebugChecklistItem.objects.create(
                investigation=investigation,
                label=label,
                completed=False,
                priority=priority,
            )

    # 6. Initial Grounded Assistant Summary Message
    deploy_line = (
        f"`{incident.deployment_version}` (Commit `{incident.deployment_commit}`)"
        if ctx['deployment_configured']
        else (
            f"SDK `v{ctx['app_version']}` (CI/CD release hooks not configured)"
            if ctx['app_version']
            else "Not configured (no CI/CD commit metadata attached)"
        )
    )
    error_line = (
        f"`HTTP {latest_error.status_code}` — {latest_error.error_message or latest_error.error_type or 'Recorded error payload'}"
        if latest_error
        else "None recorded in sampled TelemetryEvent logs"
    )
    top_hyps = build_hypotheses_for_incident(incident, ctx)
    hyp_lines = "\n".join(
        f"{idx}. **{h['title']}** ({h['confidence']}% confidence): {h['description']}"
        for idx, h in enumerate(top_hyps[:2], start=1)
    )
    summary_text = (
        f"### Investigation Summary for Incident: {incident.title}\n\n"
        f"**Observed Telemetry (Verified from PostgreSQL):**\n"
        f"- Target endpoint: `{incident.method} {incident.endpoint_path}` (`{ctx['env']}`)\n"
        f"- Observed P95 Latency: `{ctx['p95_latency']}ms` (avg `{ctx['avg_latency']}ms`)\n"
        f"- Observed Error Rate: `{ctx['error_rate']}%` ({ctx['status_5xx']}x 5xx, {ctx['status_4xx']}x 4xx across `{incident.occurrence_count}` incident occurrences)\n"
        f"- Latest Error Sample: {error_line}\n"
        f"- Build / Release Metadata: {deploy_line}\n\n"
        f"**Working Hypotheses:**\n{hyp_lines}"
    )

    first_assistant = investigation.messages.filter(role='assistant').order_by('timestamp').first()
    if first_assistant:
        first_assistant.content = summary_text
        first_assistant.save(update_fields=['content'])
    else:
        InvestigationMessage.objects.create(
            investigation=investigation,
            role="assistant",
            content=summary_text,
            timestamp=timezone.now(),
        )


def _investigation_needs_refresh(investigation: Investigation) -> bool:
    first_msg = investigation.messages.filter(role='assistant').order_by('timestamp').first()
    if not first_msg:
        return True
    if any(marker in first_msg.content for marker in STALE_PLACEHOLDER_MARKERS):
        return True
    if investigation.evidence_cards.filter(Q(source='CI/CD Deployment Feed') | Q(content__in=STALE_PLACEHOLDER_MARKERS)).exists():
        return True
    if investigation.debug_checklist.filter(label__in=STALE_PLACEHOLDER_MARKERS).exists():
        return True
    return False


def get_or_create_investigation(incident: Incident) -> Investigation:
    """
    Retrieves or synthesizes an evidence-first investigation for an incident,
    grounded strictly in live Neon telemetry, anomalies, and incident records.
    """
    existing = Investigation.objects.filter(incident=incident).first()
    if existing:
        if _investigation_needs_refresh(existing):
            ctx = _gather_incident_context(incident)
            _populate_investigation_records(existing, incident, ctx, preserve_completed=True)
            existing.refresh_from_db()
            existing._prefetched_ctx = ctx
        return existing

    investigation = Investigation.objects.create(incident=incident, suggested_actions=[])
    ctx = _gather_incident_context(incident)
    _populate_investigation_records(investigation, incident, ctx, preserve_completed=False)
    investigation.refresh_from_db()
    investigation._prefetched_ctx = ctx
    return investigation


def get_matching_rag_sources_for_incident(incident: Incident, limit: int = 8) -> list[dict]:
    """
    Returns real indexed KnowledgeDocument metadata relevant to the incident's project
    and endpoint without fabricating documents or consuming Gemini quota.
    """
    docs = list(
        KnowledgeDocument.objects.filter(
            is_active=True,
        )
        .filter(
            Q(project=incident.project)
            | (
                Q(project__isnull=True)
                & Q(doc_type__in=('architecture_doc', 'troubleshooting_doc', 'runbook'))
            )
        )
        .order_by('-last_indexed_at', '-updated_at')[:500]
    )
    if not docs:
        return []

    ep_path = (incident.endpoint_path or '').strip().lower()
    ep_tokens = [seg for seg in ep_path.strip('/').split('/') if seg and seg not in ('api', 'v1', 'v2', '{id}', '$')]

    scored: list[tuple[float, KnowledgeDocument]] = []
    for doc in docs:
        meta = doc.metadata or {}
        routes = [str(r).lower() for r in meta.get('route_paths', [])]
        path_lower = doc.source_path.lower()
        score = 0.0
        if doc.project_id == incident.project_id:
            score += 2.0
        if ep_path and any(ep_path in r or r in ep_path for r in routes):
            score += 4.0
        if any(tok in path_lower for tok in ep_tokens):
            score += 2.5
        if doc.doc_type in ('source_view', 'source_url', 'source_serializer'):
            score += 1.0
        elif doc.doc_type == 'incident_note':
            score += 1.5
        if score >= 1.5:
            scored.append((score, doc))

    scored.sort(key=lambda pair: pair[0], reverse=True)
    return [
        {
            'documentId': doc.id,
            'title': doc.title,
            'repoName': doc.repo_name,
            'sourcePath': doc.source_path,
            'docType': doc.doc_type,
            'docVersion': doc.doc_version,
            'projectId': doc.project_id,
            'lastIndexedAt': doc.last_indexed_at.isoformat() if doc.last_indexed_at else None,
            'chunkCount': int((doc.metadata or {}).get('chunk_count', 0)),
        }
        for _, doc in scored[:limit]
    ]


def send_investigation_message(investigation: Investigation, user_content: str, user=None) -> InvestigationMessage:
    """
    Executes hybrid structured + semantic RAG retrieval and generates a grounded
    Google Gemini response. Persists both user and assistant messages atomically ONLY
    when generation succeeds; never silently returns predefined fallback text.
    """
    cleaned_question = (user_content or '').strip()
    rag_result = answer_incident_question(
        investigation=investigation,
        user_question=cleaned_question,
        user=user,
    )

    now = timezone.now()
    with transaction.atomic():
        InvestigationMessage.objects.create(
            investigation=investigation,
            role='user',
            content=cleaned_question,
            timestamp=now,
        )
        ai_msg = InvestigationMessage.objects.create(
            investigation=investigation,
            role='assistant',
            content=rag_result['content'],
            evidence_refs=rag_result['evidence_refs'],
            model_used=rag_result['model_used'],
            token_usage=rag_result['token_usage'],
            retrieval_metadata=rag_result['retrieval_metadata'],
            timestamp=timezone.now(),
        )

    return ai_msg


