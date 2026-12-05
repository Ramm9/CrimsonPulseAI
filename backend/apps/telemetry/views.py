from rest_framework import status, permissions
from rest_framework.views import APIView
from rest_framework.response import Response
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from django.db.models import Avg, Q
from datetime import timedelta
from drf_spectacular.utils import extend_schema
from apps.telemetry.models import TelemetryEvent
from apps.telemetry.serializers import (
    TelemetryEventSerializer,
    IngestEventItemSerializer,
)
from apps.telemetry.authentication import ProjectAPIKeyAuthentication
from apps.telemetry.services import process_telemetry_batch, normalize_sdk_version
from apps.metrics.services import calculate_time_windows
from apps.projects.models import Project
from apps.organizations.models import OrganizationMembership
from common.exceptions import NotFoundError, AuthenticationFailedError

class TelemetryIngestView(APIView):
    """
    High-throughput ingestion gateway for the CrimsonPulse Python SDK.
    Secured by project API key passed in 'X-CrimsonPulse-Key' header.
    Accepts single telemetry objects or batches of events.
    """
    authentication_classes = [ProjectAPIKeyAuthentication]
    permission_classes = []

    @extend_schema(request=IngestEventItemSerializer(many=True))
    def post(self, request):
        project = getattr(request, 'project', None)
        if not project:
            # Check header directly in case DRF authentication was bypassed (e.g. test client)
            api_key_header = request.headers.get('X-CrimsonPulse-Key')
            if not api_key_header:
                auth_header = request.headers.get('Authorization', '')
                if auth_header.startswith('Bearer cpk_'):
                    api_key_header = auth_header[7:].strip()

            if api_key_header:
                from common.utils import hash_api_key
                from apps.projects.models import ProjectAPIKey
                key_hash = hash_api_key(api_key_header.strip())
                api_key_obj = ProjectAPIKey.objects.select_related('project').filter(
                    key_hash=key_hash,
                    status='active',
                ).first()
                if api_key_obj:
                    project = api_key_obj.project
                    request.project = project

        if not project:
            raise AuthenticationFailedError('Valid X-CrimsonPulse-Key header is required for telemetry ingestion.')

        raw_data = request.data
        if isinstance(raw_data, list):
            events = raw_data
        elif isinstance(raw_data, dict) and 'events' in raw_data and isinstance(raw_data['events'], list):
            events = raw_data['events']
        elif isinstance(raw_data, dict):
            events = [raw_data]
        else:
            return Response(
                {'error': True, 'message': 'Invalid payload format. Expected JSON object or array.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        user_agent_header = (request.headers.get('User-Agent') or '').strip()
        default_sdk_version = (
            normalize_sdk_version(user_agent_header)
            if user_agent_header.startswith('CrimsonPulse-')
            else ''
        )

        ingest_stats = process_telemetry_batch(
            project,
            events,
            default_sdk_version=default_sdk_version,
        )
        return Response(
            {
                'success': True,
                'accepted': ingest_stats['accepted'],
                'duplicates': ingest_stats['duplicates'],
                'rejected': ingest_stats['rejected'],
                'ingested': ingest_stats['ingested'],
                'projectId': project.id,
                'timestamp': timezone.now().isoformat(),
            },
            status=status.HTTP_202_ACCEPTED,
        )

class LiveTrafficFeedView(APIView):
    """
    Returns recent live telemetry events for a project or all projects in the user's workspace.
    Supports filtering by project, environment, timeRange, method, status, search, and incremental cursors.
    Excludes OPTIONS preflight requests from application latency calculations while keeping them visible.
    """
    permission_classes = [permissions.IsAuthenticated]

    @extend_schema(responses={200: TelemetryEventSerializer(many=True)})
    def get(self, request, project_id: str | None = None):
        try:
            limit = max(1, min(int(request.query_params.get('limit', 100)), 200))
        except (TypeError, ValueError):
            limit = 100

        include_meta = request.query_params.get('includeMeta', '').lower() in ('true', '1')

        base_qs = TelemetryEvent.objects.filter(
            project__organization__memberships__user=request.user,
        )

        proj_param = (
            project_id
            or request.query_params.get('projectId')
            or request.query_params.get('project_id')
            or request.query_params.get('project')
        )
        if proj_param and proj_param != 'all':
            base_qs = base_qs.filter(Q(project__id=proj_param) | Q(project__slug=proj_param))

        env_param = request.query_params.get('environment') or request.query_params.get('env')
        if env_param and env_param.lower() != 'all':
            base_qs = base_qs.filter(environment=env_param.strip().lower())

        endpoint_param = (
            request.query_params.get('endpointId')
            or request.query_params.get('endpoint_id')
            or ''
        ).strip()
        if endpoint_param and endpoint_param != 'all':
            base_qs = base_qs.filter(endpoint_id=endpoint_param)

        # Overall latest telemetry event for SDK connectivity / staleness (ignores search/method/timeRange)
        overall_latest = base_qs.order_by('-timestamp').first() if include_meta else None

        filtered_qs = base_qs

        # Time range filter (consistent with System Overview windows)
        time_range = request.query_params.get('timeRange') or request.query_params.get('range')
        if time_range and time_range.lower() != 'all':
            start_time, end_time, _, _ = calculate_time_windows(time_range.lower())
            filtered_qs = filtered_qs.filter(timestamp__gte=start_time, timestamp__lte=end_time)

        # Endpoint / error search filter
        search_param = (request.query_params.get('search') or '').strip()
        if search_param:
            filtered_qs = filtered_qs.filter(
                Q(normalized_path__icontains=search_param)
                | Q(raw_path__icontains=search_param)
                | Q(error_message__icontains=search_param)
                | Q(method__icontains=search_param)
            )

        # HTTP method filter
        method_param = (request.query_params.get('method') or '').strip().upper()
        if method_param and method_param != 'ALL':
            methods = [m.strip().upper() for m in method_param.split(',') if m.strip()]
            if methods:
                filtered_qs = filtered_qs.filter(method__in=methods)

        # HTTP status filter
        status_param = (request.query_params.get('status') or '').strip().lower()
        if status_param and status_param != 'all':
            if status_param == '2xx':
                filtered_qs = filtered_qs.filter(status_code__gte=200, status_code__lt=300)
            elif status_param == '3xx':
                filtered_qs = filtered_qs.filter(status_code__gte=300, status_code__lt=400)
            elif status_param == '4xx':
                filtered_qs = filtered_qs.filter(status_code__gte=400, status_code__lt=500)
            elif status_param == '5xx':
                filtered_qs = filtered_qs.filter(status_code__gte=500, status_code__lt=600)
            elif status_param.isdigit():
                filtered_qs = filtered_qs.filter(status_code=int(status_param))

        if request.query_params.get('excludeOptions', '').lower() in ('true', '1'):
            filtered_qs = filtered_qs.exclude(method='OPTIONS')

        meta_payload = None
        if include_meta:
            now = timezone.now()
            total_matching = filtered_qs.count()
            app_qs = filtered_qs.exclude(method='OPTIONS')
            app_requests = app_qs.count()
            preflight_requests = filtered_qs.filter(method='OPTIONS').count()
            avg_lat_val = app_qs.aggregate(avg=Avg('response_time_ms'))['avg']
            avg_latency_ms = round(float(avg_lat_val), 1) if avg_lat_val is not None else 0.0
            server_errors_5xx = filtered_qs.filter(status_code__gte=500).count()
            client_errors_4xx = filtered_qs.filter(status_code__gte=400, status_code__lt=500).count()
            window_latest = filtered_qs.order_by('-timestamp').first()

            if not overall_latest:
                sdk_status_data = {
                    'status': 'disconnected',
                    'connected': False,
                    'stale': False,
                    'lastSeen': None,
                    'ageSeconds': None,
                    'message': 'No telemetry has been received for this scope yet.',
                }
            else:
                age_sec = max(0, int((now - overall_latest.timestamp).total_seconds()))
                is_active = age_sec <= 900  # 15 minutes
                sdk_status_data = {
                    'status': 'connected' if is_active else 'inactive',
                    'connected': is_active,
                    'stale': not is_active,
                    'lastSeen': overall_latest.timestamp.isoformat(),
                    'ageSeconds': age_sec,
                    'message': (
                        'Telemetry Pipeline Connected'
                        if is_active
                        else 'Telemetry pipeline inactive for over 15 minutes'
                    ),
                }

            meta_payload = {
                'totalMatching': total_matching,
                'totalHistorical': base_qs.count(),
                'appRequests': app_requests,
                'preflightRequests': preflight_requests,
                'avgLatencyMs': avg_latency_ms,
                'serverErrors5xx': server_errors_5xx,
                'clientErrors4xx': client_errors_4xx,
                'historicalServerErrors5xx': base_qs.filter(status_code__gte=500).count(),
                'historicalClientErrors4xx': base_qs.filter(status_code__gte=400, status_code__lt=500).count(),
                'windowLastEventTimestamp': window_latest.timestamp.isoformat() if window_latest else None,
                'overallLastEventTimestamp': overall_latest.timestamp.isoformat() if overall_latest else None,
                'sdkStatus': sdk_status_data,
                'serverTime': now.isoformat(),
            }

        # Incremental polling cursors (applied after window meta aggregation)
        events_qs = filtered_qs
        since_param = request.query_params.get('since')
        if since_param:
            parsed_since = parse_datetime(since_param)
            if parsed_since:
                if timezone.is_naive(parsed_since):
                    parsed_since = timezone.make_aware(parsed_since, timezone.get_current_timezone())
                events_qs = events_qs.filter(timestamp__gt=parsed_since)

        since_created = request.query_params.get('sinceCreated')
        if since_created:
            parsed_created = parse_datetime(since_created)
            if parsed_created:
                if timezone.is_naive(parsed_created):
                    parsed_created = timezone.make_aware(parsed_created, timezone.get_current_timezone())
                events_qs = events_qs.filter(created_at__gt=parsed_created)

        events = events_qs.select_related('project', 'endpoint').order_by('-timestamp', '-created_at')[:limit]
        serializer = TelemetryEventSerializer(events, many=True)

        if include_meta:
            return Response(
                {
                    'events': serializer.data,
                    'meta': meta_payload,
                },
                status=status.HTTP_200_OK,
            )

        return Response(serializer.data, status=status.HTTP_200_OK)

class SDKStatusView(APIView):
    """
    Calculates SDK pipeline connection status derived from real telemetry events.
    """
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request, project_id: str):
        project = Project.objects.filter(
            id=project_id,
            organization__memberships__user=request.user,
        ).first()

        if not project:
            raise NotFoundError(f'Project "{project_id}" not found.')

        qs = TelemetryEvent.objects.filter(project=project)
        env_param = request.query_params.get('environment') or request.query_params.get('env')
        if env_param and env_param.lower() != 'all':
            qs = qs.filter(environment=env_param.strip().lower())

        latest_event = qs.order_by('-timestamp').first()

        if not latest_event:
            return Response({
                'status': 'disconnected',
                'connected': False,
                'stale': False,
                'lastSeen': None,
                'ageSeconds': None,
                'message': 'No telemetry has been received from this project yet.',
            }, status=status.HTTP_200_OK)

        now = timezone.now()
        age = now - latest_event.timestamp
        age_sec = max(0, int(age.total_seconds()))
        is_active = age <= timedelta(minutes=15)

        return Response({
            'status': 'connected' if is_active else 'inactive',
            'connected': is_active,
            'stale': not is_active,
            'lastSeen': latest_event.timestamp.isoformat(),
            'ageSeconds': age_sec,
            'eventCount': qs.count(),
            'message': 'Telemetry Pipeline Connected' if is_active else 'Telemetry pipeline inactive for over 15 minutes',
        }, status=status.HTTP_200_OK)
