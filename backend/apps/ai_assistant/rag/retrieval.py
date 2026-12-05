import functools
import logging
import math
import operator
import re
import numpy as np
from datetime import timedelta
from django.conf import settings
from django.db import connection
from django.db.models import Count, F, Max, Q
from django.utils import timezone
from pgvector.django import CosineDistance

try:
    from django.contrib.postgres.search import SearchQuery, SearchRank, SearchVector
except ImportError:  # pragma: no cover
    SearchQuery = SearchRank = SearchVector = None

from apps.ai_assistant.models import DocumentChunk
from apps.ai_assistant.rag.embeddings import embed_query_text, get_active_embedding_spec
from apps.ai_assistant.rag.sanitizer import sanitize_untrusted_text
from apps.anomalies.models import Anomaly, MLModelRegistry
from apps.endpoints.models import Endpoint
from apps.incidents.models import Incident
from apps.telemetry.models import TelemetryEvent

logger = logging.getLogger(__name__)


def _cosine_distance_python(vec_a: list[float], vec_b: list[float]) -> float:
    if not vec_a or not vec_b or len(vec_a) != len(vec_b):
        return 1.0
    dot = sum(float(a) * float(b) for a, b in zip(vec_a, vec_b))
    norm_a = math.sqrt(sum(float(a) * float(a) for a in vec_a))
    norm_b = math.sqrt(sum(float(b) * float(b) for b in vec_b))
    if norm_a <= 1e-12 or norm_b <= 1e-12:
        return 1.0
    sim = max(-1.0, min(1.0, dot / (norm_a * norm_b)))
    return 1.0 - sim


def retrieve_structured_incident_evidence(incident: Incident, user=None) -> dict:
    """
    Retrieves strictly authorized structured incident, endpoint, HTTP status-code breakdown,
    latency percentiles, sanitized exception logs, linked anomalies, and deployment metadata
    directly from PostgreSQL using parameterized Django ORM queries.
    """
    if user is not None:
        authorized = Incident.objects.filter(
            id=incident.id,
            project__organization__memberships__user=user,
        ).exists()
        if not authorized:
            raise PermissionError(f'User is not authorized for incident {incident.id}.')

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

    total_events = events_qs.count()

    # Incident episode window plus full endpoint historical status breakdown
    window_start = incident.first_detected - timedelta(hours=1)
    window_end = incident.last_occurred + timedelta(hours=1)
    window_qs = events_qs.filter(timestamp__gte=window_start, timestamp__lte=window_end)

    sample_rows = list(
        window_qs.order_by('-timestamp').values(
            'id',
            'timestamp',
            'response_time_ms',
            'status_code',
            'app_version',
            'sdk_version',
        )[:250]
    )
    if not sample_rows:
        sample_rows = list(
            events_qs.order_by('-timestamp').values(
                'id',
                'timestamp',
                'response_time_ms',
                'status_code',
                'app_version',
                'sdk_version',
            )[:100]
        )

    if sample_rows:
        latencies = sorted(float(r['response_time_ms']) for r in sample_rows if r['response_time_ms'] >= 0)
        p95_val = round(float(np.percentile(latencies, 95)), 2) if latencies else 0.0
        avg_val = round(sum(latencies) / len(latencies), 2) if latencies else 0.0
        max_val = round(max(latencies), 2) if latencies else 0.0
        s4xx_cnt = sum(1 for r in sample_rows if 400 <= r['status_code'] < 500)
        s5xx_cnt = sum(1 for r in sample_rows if r['status_code'] >= 500)
        err_cnt = s4xx_cnt + s5xx_cnt
        err_rate = round((err_cnt / len(sample_rows)) * 100.0, 2)
    elif ep is not None:
        p95_val = round(float(ep.p95_latency or 0.0), 2)
        avg_val = round(float(ep.avg_latency or 0.0), 2)
        max_val = p95_val
        s4xx_cnt = int(ep.status_4xx or 0)
        s5xx_cnt = int(ep.status_5xx or 0)
        err_rate = round(float(ep.error_rate or 0.0), 2)
    else:
        p95_val = avg_val = max_val = err_rate = 0.0
        s4xx_cnt = s5xx_cnt = 0

    # Exact HTTP status code distribution across the full endpoint telemetry in this project/env
    raw_status_rows = list(
        events_qs.order_by()
        .values('status_code')
        .annotate(count=Count('id'))
        .order_by('-count', 'status_code')
    )
    status_counts = {int(r['status_code']): int(r['count']) for r in raw_status_rows}

    # Sanitized exception & error logs (preserving event IDs & original timestamps)
    error_event_rows = list(
        events_qs.filter(status_code__gte=400)
        .order_by('-timestamp')
        .values(
            'id',
            'timestamp',
            'method',
            'raw_path',
            'status_code',
            'response_time_ms',
            'error_type',
            'error_message',
            'error_stack',
            'app_version',
            'request_query',
        )[:10]
    )
    sanitized_logs = []
    for ev in error_event_rows:
        sanitized_logs.append({
            'event_id': ev['id'],
            'timestamp': ev['timestamp'].isoformat(),
            'method': ev['method'],
            'raw_path': sanitize_untrusted_text(ev['raw_path'], max_chars=240),
            'status_code': int(ev['status_code']),
            'response_time_ms': round(float(ev['response_time_ms'] or 0.0), 2),
            'error_type': sanitize_untrusted_text(ev['error_type'], max_chars=120),
            'error_message': sanitize_untrusted_text(ev['error_message'], max_chars=600),
            'error_stack': sanitize_untrusted_text(ev['error_stack'], max_chars=900),
            'request_query': sanitize_untrusted_text(ev['request_query'], max_chars=200),
            'app_version': ev['app_version'] or '',
        })

    # Also capture top latency samples in window if non-error slow requests dominate
    slow_samples = list(
        events_qs.filter(response_time_ms__gte=500.0)
        .order_by('-response_time_ms', '-timestamp')
        .values('id', 'timestamp', 'status_code', 'response_time_ms', 'raw_path')[:5]
    )
    slow_sample_dicts = [
        {
            'event_id': r['id'],
            'timestamp': r['timestamp'].isoformat(),
            'status_code': int(r['status_code']),
            'response_time_ms': round(float(r['response_time_ms']), 2),
            'raw_path': sanitize_untrusted_text(r['raw_path'], max_chars=200),
        }
        for r in slow_samples
    ]

    # Linked & endpoint anomalies (project + environment isolated)
    anom_q = Q(related_incident=incident)
    if ep is not None:
        anom_q |= Q(endpoint=ep, project=incident.project)
    anomalies_qs = Anomaly.objects.filter(anom_q).distinct().order_by('-detected_at')
    if env:
        anomalies_qs = anomalies_qs.filter(Q(environment=env) | Q(environment=''))
    anomalies = [
        {
            'anomaly_id': a.id,
            'metric': a.metric,
            'severity': a.severity,
            'status': a.status,
            'detector_source': a.detector_source,
            'model_version': a.model_version,
            'baseline_value': round(float(a.baseline_value), 2),
            'observed_value': round(float(a.observed_value), 2),
            'anomaly_score': round(float(a.anomaly_score), 3),
            'detected_at': a.detected_at.isoformat(),
            'description': sanitize_untrusted_text(a.description, max_chars=300),
        }
        for a in anomalies_qs[:6]
    ]

    ml_qs = MLModelRegistry.objects.filter(project=incident.project, is_active=True)
    if env:
        ml_qs = ml_qs.filter(environment=env)
    active_model = ml_qs.order_by('-activated_at', '-created_at').first()

    # Related open incidents (strictly same project + env)
    other_open_qs = Incident.objects.filter(
        project=incident.project,
        status__in=['open', 'acknowledged', 'investigating'],
    ).exclude(id=incident.id)
    if env:
        other_open_qs = other_open_qs.filter(Q(environment=env) | (Q(environment='') & Q(project__environment=env)))
    related_incidents = [
        {
            'incident_id': inc_row.id,
            'title': inc_row.title,
            'method': inc_row.method,
            'endpoint_path': inc_row.endpoint_path,
            'severity': inc_row.severity,
            'status': inc_row.status,
            'last_occurred': inc_row.last_occurred.isoformat(),
        }
        for inc_row in other_open_qs.order_by('-last_occurred')[:5]
    ]

    latest_app_ver = next((r['app_version'] for r in sample_rows if r.get('app_version')), '')
    deployment_configured = bool(
        incident.deployment_changelog
        or (incident.deployment_version and incident.deployment_version != '2.4.1')
        or (incident.deployment_commit and incident.deployment_commit != 'a8f9c2d')
    )

    return {
        'incident': {
            'id': incident.id,
            'title': incident.title,
            'description': sanitize_untrusted_text(incident.description, max_chars=600),
            'severity': incident.severity,
            'status': incident.status,
            'method': incident.method,
            'endpoint_path': incident.endpoint_path,
            'occurrence_count': int(incident.occurrence_count or 0),
            'first_detected': incident.first_detected.isoformat(),
            'last_occurred': incident.last_occurred.isoformat(),
            'resolved_at': incident.resolved_at.isoformat() if incident.resolved_at else None,
        },
        'project': {
            'id': incident.project.id,
            'name': incident.project.name,
            'slug': incident.project.slug,
            'environment': env or 'unspecified',
            'base_url': incident.project.base_url,
        },
        'endpoint_summary': {
            'id': ep.id if ep else None,
            'health': ep.health if ep else 'unknown',
            'lifetime_requests': int(ep.request_count or 0) if ep else total_events,
            'lifetime_avg_latency_ms': round(float(ep.avg_latency or 0.0), 2) if ep else avg_val,
            'lifetime_p95_latency_ms': round(float(ep.p95_latency or 0.0), 2) if ep else p95_val,
            'lifetime_error_rate_pct': round(float(ep.error_rate or 0.0), 2) if ep else err_rate,
            'lifetime_status_2xx': int(ep.status_2xx or 0) if ep else 0,
            'lifetime_status_3xx': int(ep.status_3xx or 0) if ep else 0,
            'lifetime_status_4xx': int(ep.status_4xx or 0) if ep else s4xx_cnt,
            'lifetime_status_5xx': int(ep.status_5xx or 0) if ep else s5xx_cnt,
        },
        'telemetry_window': {
            'window_start': window_start.isoformat(),
            'window_end': window_end.isoformat(),
            'total_matching_events': total_events,
            'sampled_events': len(sample_rows),
            'avg_latency_ms': avg_val,
            'p95_latency_ms': p95_val,
            'max_latency_ms': max_val,
            'error_rate_pct': err_rate,
            'status_4xx_sample': s4xx_cnt,
            'status_5xx_sample': s5xx_cnt,
            'http_status_counts': status_counts,
        },
        'sanitized_error_logs': sanitized_logs,
        'slow_samples': slow_sample_dicts,
        'anomalies': anomalies,
        'active_ml_model': (
            f"{active_model.name}:{active_model.version} ({active_model.status})"
            if active_model else 'None active (Rule engine cp-rule-detector-v1.0)'
        ),
        'related_incidents': related_incidents,
        'deployment': {
            'configured': deployment_configured,
            'version': incident.deployment_version if deployment_configured else '',
            'commit': incident.deployment_commit if deployment_configured else '',
            'by': incident.deployment_by if deployment_configured else '',
            'changelog': sanitize_untrusted_text(incident.deployment_changelog, max_chars=400) if deployment_configured else '',
            'sdk_app_version': latest_app_ver,
        },
    }


_LEXICAL_STOP_WORDS = {
    'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were',
    'did', 'does', 'have', 'has', 'had', 'what', 'which', 'why', 'how', 'when',
    'can', 'could', 'would', 'should', 'into', 'about', 'there', 'here', 'your',
    'please', 'explain', 'incident', 'endpoint', 'error', 'issue', 'failed',
    'failure', 'status', 'code', 'codes', 'returning', 'return', 'http', 'occur',
    'observed', 'verified', 'source', 'support', 'additional', 'needed', 'determine',
    'root', 'cause', 'happened', 'versus', 'hypothetical', 'evidence',
}

_BACKEND_CODE_DOC_TYPES = (
    'source_view',
    'source_url',
    'source_serializer',
    'source_model',
    'source_service',
    'source_code',
)

_SHARED_DOC_TYPES = ('architecture_doc', 'troubleshooting_doc', 'runbook')

_FRONTEND_QUERY_HINTS = ('frontend', 'react', '.tsx', '.jsx', 'tsx', 'ui page', 'component', 'browser')
_HISTORICAL_QUERY_HINTS = ('similar incident', 'history', 'historical', 'previous incident', 'past incident')


def _is_backend_endpoint_query(endpoint_path: str, query_text: str) -> bool:
    query_low = (query_text or '').lower()
    if any(tok in query_low for tok in _FRONTEND_QUERY_HINTS):
        return False
    norm_ep = (endpoint_path or '').strip().lower()
    if norm_ep.startswith(('/api/', '/v1/', '/v2/', '/graphql', '/admin/')):
        return True
    return bool(norm_ep and not norm_ep.endswith(('.html', '.css', '.js', '.png')))


def _extract_lexical_terms(endpoint_path: str, method: str, query_text: str) -> tuple[list[str], list[str]]:
    norm_ep = (endpoint_path or '').strip().lower()
    route_segments = [
        seg for seg in norm_ep.strip('/').split('/')
        if seg and seg not in ('api', 'v1', 'v2', '{id}', '$') and not seg.startswith('<')
    ]

    terms: list[str] = []
    seen: set[str] = set()

    def _add(tok: str):
        clean = tok.strip().lower()
        if len(clean) >= 3 and clean not in _LEXICAL_STOP_WORDS and clean not in seen:
            seen.add(clean)
            terms.append(clean)

    for seg in route_segments:
        _add(seg)

    # Extract identifiers (CamelCase/snake_case/filenames) and domain terms from query
    for raw_tok in re.findall(r'[A-Za-z0-9_]{3,}', query_text or ''):
        _add(raw_tok)
        # Split CamelCase e.g. SavedHouseListCreateView -> saved, house, list, create, view
        for sub in re.findall(r'[A-Z][a-z]+|[a-z]+|[0-9]+', raw_tok):
            _add(sub)

    if method:
        _add(method)

    return route_segments, terms[:14]


def _python_lexical_score(
    chunk: DocumentChunk,
    route_segments: list[str],
    lexical_terms: list[str],
    endpoint_path: str,
) -> float:
    path_lower = chunk.source_path.lower()
    text_lower = chunk.chunk_text.lower()
    symbol_lower = str((chunk.metadata or {}).get('symbol_name') or '').lower()
    score = 0.0

    norm_ep = (endpoint_path or '').strip().lower()
    if norm_ep and len(norm_ep) > 1 and norm_ep in text_lower:
        score += 0.35

    seg_hits = 0
    for seg in route_segments:
        if f"/{seg}/" in path_lower or path_lower.startswith(f"{seg}/") or f"/{seg}" in path_lower:
            seg_hits += 1
        elif seg in text_lower or seg in symbol_lower:
            seg_hits += 0.6
    if route_segments:
        score += min(0.35, 0.25 * (seg_hits / len(route_segments)))

    if lexical_terms:
        matched = sum(1 for t in lexical_terms if t in text_lower or t in path_lower or t in symbol_lower)
        score += min(0.30, 0.30 * (matched / max(1, min(len(lexical_terms), 8))))

    return round(min(1.0, score), 4)


_URL_HANDLER_REGEX = re.compile(r"""path\(\s*['"]([^'"]*)['"]\s*,\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?:\.as_view\(|,)""")


def _extract_target_view_symbols(chunks: list[DocumentChunk], endpoint_path: str) -> set[str]:
    """
    Infers exact Django View/ViewSet symbol names bound to `endpoint_path` from retrieved
    `source_url` chunks matching the route resource prefix (e.g., `/api/saved/` -> `SavedHouseListCreateView`).
    """
    norm_ep = (endpoint_path or '').strip().lower()
    segments = [seg for seg in norm_ep.strip('/').split('/') if seg and seg not in ('api', 'v1', 'v2', '{id}', '$')]
    if not segments:
        return set()
    primary_seg = segments[0]
    remainder = '/'.join(segments[1:]).strip('/')
    expected_subpaths = {remainder, f"{remainder}/"} if remainder else {''}

    matched_symbols: set[str] = set()
    for ch in chunks:
        if ch.doc_type != 'source_url':
            continue
        path_lower = ch.source_path.lower()
        if not (f"/{primary_seg}/" in path_lower or path_lower.startswith(f"{primary_seg}/")):
            continue
        for sub_route, view_sym in _URL_HANDLER_REGEX.findall(ch.chunk_text):
            clean_sub = sub_route.strip('/').lower()
            clean_sub_slash = f"{clean_sub}/" if clean_sub else ''
            if clean_sub in expected_subpaths or clean_sub_slash in expected_subpaths:
                matched_symbols.add(view_sym.strip())
    return matched_symbols


def _route_match_score(
    chunk: DocumentChunk,
    endpoint_path: str,
    method: str,
    query_text: str,
    backend_target: bool = True,
    target_view_symbols: set[str] | None = None,
) -> float:
    """Computes bounded route, URL-handler, and HTTP method alignment cleanly."""
    norm_ep = (endpoint_path or '').strip().lower()
    route_hints = [str(r).lower() for r in (chunk.metadata or {}).get('route_paths', [])]
    text_lower = chunk.chunk_text.lower()
    path_lower = chunk.source_path.lower()
    symbol_name = str((chunk.metadata or {}).get('symbol_name') or '').strip()
    query_lower = (query_text or '').lower()
    is_api_client = chunk.doc_type == 'api_client'

    bonus = 0.0
    if is_api_client and backend_target:
        # On React/TS client pages, only credit literal /api/... references, not JSX <Link to="/saved"> metadata
        if norm_ep and len(norm_ep) > 1 and norm_ep in text_lower:
            bonus += 0.05
        return round(bonus, 4)

    if norm_ep and len(norm_ep) > 1:
        if norm_ep in text_lower:
            bonus += 0.20
        elif norm_ep in route_hints:
            bonus += 0.16

    segments = [seg for seg in norm_ep.strip('/').split('/') if seg and seg not in ('api', 'v1', 'v2', '{id}', '$')]
    if segments:
        primary_seg = segments[0]
        if (
            f"/{primary_seg}/" in path_lower
            or path_lower.startswith(f"{primary_seg}/")
            or f"/{primary_seg}." in path_lower
            or f"/{primary_seg}" in text_lower
        ):
            bonus += 0.14

    # Exact URL-to-View symbol resolution (e.g., SavedHouseListCreateView vs SaveHouseView)
    if chunk.doc_type == 'source_view' and target_view_symbols:
        if symbol_name in target_view_symbols or any(f"class {sym}(" in chunk.chunk_text for sym in target_view_symbols):
            bonus += 0.28

    # HTTP method capability alignment for views
    m_upper = (method or '').upper()
    if chunk.doc_type == 'source_view' and m_upper:
        if m_upper == 'GET':
            supports_get = any(
                k in text_lower
                for k in ('def get(', 'def list(', 'def retrieve(', 'listcreateapiview', 'listapiview', 'retrieve', 'viewset')
            )
            only_mutating = any(k in text_lower for k in ('def post(', 'def put(', 'def patch(', 'def delete(')) and not supports_get
            if supports_get:
                bonus += 0.12
            elif only_mutating:
                bonus -= 0.08
        elif f"def {m_upper.lower()}(" in text_lower or f"'{m_upper.lower()}'" in text_lower:
            bonus += 0.10

    if chunk.doc_type == 'source_view' and (
        'listcreateapiview' in text_lower or 'apiview' in text_lower or 'viewset' in text_lower or 'generics.' in text_lower
    ):
        bonus += 0.06
    elif chunk.doc_type == 'source_url' and 'urlpatterns' in text_lower:
        bonus += 0.06

    if any(k in query_lower for k in ('405', 'method', 'route', 'endpoint', 'urls', 'view', 'source code', 'support')):
        if chunk.doc_type in ('source_view', 'source_url'):
            bonus += 0.06

    return round(bonus, 4)


def _role_adjustment(chunk: DocumentChunk, query_text: str, backend_target: bool) -> float:
    doc_type = chunk.doc_type
    symbol_name = str((chunk.metadata or {}).get('symbol_name') or '').strip()
    is_preamble = (symbol_name == 'module_preamble')
    path_lower = chunk.source_path.lower()
    query_low = (query_text or '').lower()

    if not backend_target:
        if doc_type == 'api_client':
            return 0.12
        return 0.0

    if doc_type == 'source_view':
        if is_preamble:
            return 0.02
        return 0.22
    if doc_type == 'source_url':
        return 0.20
    if doc_type in ('source_serializer', 'source_model', 'source_service'):
        return -0.02 if is_preamble else 0.12
    if doc_type == 'source_code':
        if '/migrations/' in path_lower or path_lower.endswith(('/tests.py', '/apps.py', '/admin.py')):
            return -0.10
        return 0.02
    if doc_type in _SHARED_DOC_TYPES or 'readme' in path_lower:
        return 0.03
    if doc_type == 'incident_note':
        if any(h in query_low for h in _HISTORICAL_QUERY_HINTS):
            return 0.02
        return -0.08
    if doc_type == 'api_client':
        return -0.14
    return 0.0


def _select_diverse_candidates(ranked: list[dict], limit: int, backend_target: bool) -> list[dict]:
    """
    Selects top-K hybrid results enforcing source-file and per-symbol diversity,
    incident-note caps, and guaranteed backend view/URL representation.
    """
    if not ranked or limit <= 0:
        return []

    max_incident_notes = 1
    max_api_client = 1 if backend_target else limit

    selected: list[dict] = []
    selected_ids: set[str] = set()
    file_counts: dict[str, int] = {}
    symbol_keys: set[tuple[str, str]] = set()
    incident_note_count = 0
    api_client_count = 0

    def _can_add(item: dict) -> bool:
        nonlocal incident_note_count, api_client_count
        if item['chunk_id'] in selected_ids:
            return False
        doc_type = item['doc_type']
        spath = item['source_path']
        sym = (item.get('symbol_name') or '').strip()
        per_file_cap = 1 if doc_type in ('api_client', 'incident_note') else 2
        if file_counts.get(spath, 0) >= per_file_cap:
            return False
        if sym and (spath, sym) in symbol_keys:
            return False
        if doc_type == 'incident_note' and incident_note_count >= max_incident_notes:
            return False
        if backend_target and doc_type == 'api_client' and api_client_count >= max_api_client:
            return False
        return True

    def _add(item: dict):
        nonlocal incident_note_count, api_client_count
        selected.append(item)
        selected_ids.add(item['chunk_id'])
        file_counts[item['source_path']] = file_counts.get(item['source_path'], 0) + 1
        sym = (item.get('symbol_name') or '').strip()
        if sym:
            symbol_keys.add((item['source_path'], sym))
        if item['doc_type'] == 'incident_note':
            incident_note_count += 1
        if item['doc_type'] == 'api_client':
            api_client_count += 1

    # Pass 1: Anchor top backend source_view (non-preamble preferred) & source_url if strongly matched
    if backend_target and limit >= 3:
        for anchor_type in ('source_view', 'source_url'):
            anchor_candidates = [
                item for item in ranked
                if item['doc_type'] == anchor_type
                and (item.get('route_bonus', 0.0) >= 0.14 or item.get('lexical_score', 0.0) >= 0.25)
            ]
            if anchor_type == 'source_view':
                non_preamble = [c for c in anchor_candidates if c.get('symbol_name') != 'module_preamble']
                if non_preamble:
                    anchor_candidates = non_preamble
            if anchor_candidates and _can_add(anchor_candidates[0]):
                _add(anchor_candidates[0])
                if len(selected) >= limit:
                    return selected[:limit]

    # Pass 2: Fill remaining slots by hybrid final_score while preserving diversity & caps
    for item in ranked:
        if len(selected) >= limit:
            break
        if _can_add(item):
            _add(item)

    selected.sort(key=lambda item: item['final_score'], reverse=True)
    return selected[:limit]


def retrieve_semantic_evidence(
    *,
    incident: Incident,
    query: str,
    top_k: int | None = None,
    user=None,
) -> list[dict]:
    """
    Performs true hybrid retrieval over project-isolated, version-isolated, embedding-compatible
    DocumentChunks combining:
      1. Neon pgvector cosine similarity search (global + backend-code-focused pools)
      2. PostgreSQL full-text / keyword lexical search (SearchVector + SearchRank / route icontains)
      3. Backend view/URL/serializer/model prioritization & source-diversity caps
    Excludes the selected incident's own auto-generated incident_note and never fabricates docs.
    """
    if user is not None:
        authorized = Incident.objects.filter(
            id=incident.id,
            project__organization__memberships__user=user,
        ).exists()
        if not authorized:
            raise PermissionError(f'User is not authorized for incident {incident.id}.')

    limit = int(top_k or getattr(settings, 'RAG_TOP_K', 6) or 6)
    min_sim = float(getattr(settings, 'RAG_MIN_SIMILARITY', 0.20) or 0.20)
    embed_model, embed_dims = get_active_embedding_spec()
    env = (incident.environment or incident.project.environment or '').strip().lower()
    backend_target = _is_backend_endpoint_query(incident.endpoint_path, query)
    route_segments, lexical_terms = _extract_lexical_terms(incident.endpoint_path, incident.method, query)

    # Strict isolation & self-note exclusion
    qs = (
        DocumentChunk.objects.select_related('document', 'project')
        .filter(
            document__is_active=True,
            doc_version=F('document__doc_version'),
            embedding__isnull=False,
            embedding_model=embed_model,
            embedding_dimensions=embed_dims,
        )
        .filter(
            Q(project=incident.project)
            | (
                Q(project__isnull=True)
                & Q(doc_type__in=_SHARED_DOC_TYPES)
            )
        )
        .exclude(source_path=f"incident:{incident.id}")
    )

    if not qs.exists():
        return []

    enriched_query = (
        f"Project: {incident.project.name} ({env})\n"
        f"Endpoint: {incident.method} {incident.endpoint_path}\n"
        f"Incident: {incident.title}\n"
        f"Question: {query}"
    )
    query_vec = embed_query_text(enriched_query)

    candidates_by_id: dict[str, DocumentChunk] = {}

    if connection.vendor == 'postgresql':
        vector_limit = max(limit * 6, 32)
        for ch in qs.annotate(distance=CosineDistance('embedding', query_vec)).order_by('distance')[:vector_limit]:
            candidates_by_id[ch.id] = ch

        # Dedicated backend source/doc vector pool prevents incident notes or TSX pages from crowding out backend handlers
        backend_pool_qs = qs.filter(doc_type__in=_BACKEND_CODE_DOC_TYPES + _SHARED_DOC_TYPES)
        for ch in backend_pool_qs.annotate(distance=CosineDistance('embedding', query_vec)).order_by('distance')[:24]:
            existing_ch = candidates_by_id.get(ch.id)
            if existing_ch is None:
                candidates_by_id[ch.id] = ch

        # Real PostgreSQL lexical / keyword candidate pool (SearchVector + SearchRank + exact path/segment filters)
        if SearchVector is not None and SearchQuery is not None and SearchRank is not None:
            norm_ep = (incident.endpoint_path or '').strip()
            lex_q_filter = Q()
            has_lex_filter = False
            if norm_ep and len(norm_ep) > 1:
                lex_q_filter |= Q(chunk_text__icontains=norm_ep)
                has_lex_filter = True
            for seg in route_segments[:3]:
                lex_q_filter |= Q(source_path__icontains=seg) | Q(chunk_text__icontains=seg)
                has_lex_filter = True

            search_vector = (
                SearchVector('source_path', weight='A', config='simple')
                + SearchVector('chunk_text', weight='B', config='simple')
            )
            sq_parts = [SearchQuery(t, config='simple', search_type='plain') for t in lexical_terms[:10]]
            if sq_parts:
                combined_sq = functools.reduce(operator.or_, sq_parts)
                lex_qs = qs.annotate(
                    distance=CosineDistance('embedding', query_vec),
                    lexical_rank=SearchRank(search_vector, combined_sq),
                )
                if has_lex_filter:
                    lex_qs = lex_qs.filter(Q(lexical_rank__gt=0.0) | lex_q_filter)
                else:
                    lex_qs = lex_qs.filter(lexical_rank__gt=0.0)
                for ch in lex_qs.order_by('-lexical_rank', 'distance')[:24]:
                    existing_ch = candidates_by_id.get(ch.id)
                    if existing_ch is not None:
                        existing_ch.lexical_rank = getattr(ch, 'lexical_rank', 0.0)
                    else:
                        candidates_by_id[ch.id] = ch
            elif has_lex_filter:
                for ch in qs.filter(lex_q_filter).annotate(distance=CosineDistance('embedding', query_vec)).order_by('distance')[:20]:
                    candidates_by_id.setdefault(ch.id, ch)
    else:
        for ch in qs:
            ch.distance = _cosine_distance_python(list(ch.embedding or []), query_vec)
            candidates_by_id[ch.id] = ch

    candidates_list = list(candidates_by_id.values())
    target_view_symbols = _extract_target_view_symbols(candidates_list, incident.endpoint_path) if backend_target else set()

    # Ensure resolved URL-to-View handler symbols from urls.py always enter the candidate pool cleanly
    if connection.vendor == 'postgresql' and target_view_symbols:
        sym_q = Q()
        for sym in list(target_view_symbols)[:4]:
            sym_q |= (
                Q(chunk_text__icontains=f"class {sym}")
                | Q(chunk_text__icontains=f"def {sym}")
                | Q(metadata__symbol_name=sym)
            )
        for ch in (
            qs.filter(doc_type='source_view')
            .filter(sym_q)
            .annotate(distance=CosineDistance('embedding', query_vec))
            .order_by('distance')[:8]
        ):
            candidates_by_id.setdefault(ch.id, ch)
        candidates_list = list(candidates_by_id.values())

    ranked: list[dict] = []
    for ch in candidates_list:
        chunk_env = ((ch.metadata or {}).get('environment') or '').strip().lower()
        if chunk_env and env and chunk_env != env and ch.doc_type == 'incident_note':
            continue

        dist = float(getattr(ch, 'distance', 1.0) or 1.0)
        semantic_sim = max(0.0, round(1.0 - dist, 4))
        pg_lex_raw = float(getattr(ch, 'lexical_rank', 0.0) or 0.0)
        pg_lex_norm = (pg_lex_raw / (pg_lex_raw + 0.25)) if pg_lex_raw > 0 else 0.0
        py_lex = _python_lexical_score(ch, route_segments, lexical_terms, incident.endpoint_path)
        lexical_score = round(max(py_lex, (0.6 * pg_lex_norm) + (0.4 * py_lex)), 4)

        route_bonus = _route_match_score(
            ch,
            incident.endpoint_path,
            incident.method,
            query,
            backend_target=backend_target,
            target_view_symbols=target_view_symbols,
        )
        role_adj = _role_adjustment(ch, query, backend_target=backend_target)
        project_bonus = 0.08 if ch.project_id == incident.project_id else 0.0
        final_score = round((0.55 * semantic_sim) + (0.30 * lexical_score) + route_bonus + role_adj + project_bonus, 4)

        if semantic_sim < min_sim and lexical_score < 0.22 and route_bonus < 0.14:
            continue

        meta = ch.metadata or {}
        retrieval_mode = 'hybrid' if lexical_score > 0 and semantic_sim > 0 else ('lexical' if lexical_score > 0 else 'pgvector')
        ranked.append({
            'chunk_id': ch.id,
            'document_id': ch.document_id,
            'doc_type': ch.doc_type,
            'repo_name': meta.get('repo_name') or ch.document.repo_name,
            'source_path': ch.source_path,
            'title': meta.get('title') or ch.document.title,
            'doc_version': ch.doc_version,
            'project_id': ch.project_id,
            'start_line': meta.get('start_line'),
            'end_line': meta.get('end_line'),
            'symbol_name': meta.get('symbol_name') or '',
            'timestamp': meta.get('timestamp') or (ch.document.last_indexed_at.isoformat() if ch.document.last_indexed_at else ch.updated_at.isoformat()),
            'origin': 'project_repository' if ch.project_id == incident.project_id else 'platform_documentation',
            'semantic_similarity': semantic_sim,
            'lexical_score': lexical_score,
            'route_bonus': route_bonus,
            'retrieval_mode': retrieval_mode,
            'final_score': final_score,
            'embedding_model': ch.embedding_model,
            'embedding_dimensions': ch.embedding_dimensions,
            'chunk_text': sanitize_untrusted_text(ch.chunk_text, max_chars=2200),
        })

    ranked.sort(key=lambda item: item['final_score'], reverse=True)
    return _select_diverse_candidates(ranked, limit=limit, backend_target=backend_target)
