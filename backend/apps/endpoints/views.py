from rest_framework import status, permissions
from rest_framework.views import APIView
from rest_framework.response import Response
from django.db.models import Q
from django.utils import timezone
from datetime import timedelta
from drf_spectacular.utils import extend_schema
from apps.endpoints.models import Endpoint
from apps.endpoints.serializers import EndpointSerializer
from apps.organizations.models import OrganizationMembership
from apps.projects.models import Project
from apps.telemetry.models import TelemetryEvent
from common.constants import HEALTH_UNKNOWN, HTTP_METHODS
from common.exceptions import NotFoundError, ForbiddenError, ValidationError
from common.utils import normalize_path

class EndpointListView(APIView):
    """
    List discovered API endpoints for a project or workspace,
    with filtering, searching, and sorting support.
    """
    permission_classes = [permissions.IsAuthenticated]

    @extend_schema(responses={200: EndpointSerializer(many=True)})
    def get(self, request, project_id: str | None = None):
        queryset = Endpoint.objects.filter(
            project__organization__memberships__user=request.user,
        )

        proj_param = project_id or request.query_params.get('projectId') or request.query_params.get('project_id') or request.query_params.get('project')
        if proj_param and proj_param != 'all':
            queryset = queryset.filter(Q(project__id=proj_param) | Q(project__slug=proj_param))

        # Filter by Environment & timeRange without leaking cross-environment activity
        env = request.query_params.get('environment') or request.query_params.get('env')
        env_norm = env.strip().lower() if env else None
        time_range = request.query_params.get('timeRange') or request.query_params.get('range')
        window_scoped = request.query_params.get('windowScoped', '').lower() in ('true', '1')

        start_time = None
        end_time = None
        if time_range and time_range != 'all':
            from apps.metrics.services import calculate_time_windows
            start_time, end_time, _, _ = calculate_time_windows(time_range)

        include_zero_events = request.query_params.get('includeZeroEvents', '').lower() in ('true', '1')

        if env_norm and env_norm != 'all' and start_time is not None:
            if include_zero_events:
                queryset = queryset.filter(
                    Q(
                        telemetry_events__environment=env_norm,
                        telemetry_events__timestamp__gte=start_time,
                        telemetry_events__timestamp__lte=end_time,
                    )
                    | (Q(request_count=0) & Q(project__environment=env_norm))
                ).distinct()
            else:
                queryset = queryset.filter(
                    telemetry_events__environment=env_norm,
                    telemetry_events__timestamp__gte=start_time,
                    telemetry_events__timestamp__lte=end_time,
                ).distinct()
        else:
            if env_norm and env_norm != 'all':
                queryset = queryset.filter(
                    Q(telemetry_events__environment=env_norm)
                    | (Q(telemetry_events__isnull=True) & Q(project__environment=env_norm))
                ).distinct()

            if start_time is not None:
                if include_zero_events:
                    queryset = queryset.filter(
                        Q(telemetry_events__timestamp__gte=start_time, telemetry_events__timestamp__lte=end_time)
                        | Q(last_activity__gte=start_time)
                        | Q(request_count=0)
                    ).distinct()
                else:
                    queryset = queryset.filter(
                        Q(telemetry_events__timestamp__gte=start_time, telemetry_events__timestamp__lte=end_time)
                        | Q(last_activity__gte=start_time)
                    ).distinct()

        # Filter by HTTP method
        method = request.query_params.get('method')
        if method and method.upper() != 'ALL':
            queryset = queryset.filter(method=method.upper())

        # Exclude preflight OPTIONS if requested
        if request.query_params.get('excludeOptions', '').lower() in ('true', '1') or request.query_params.get('hide_options', '').lower() in ('true', '1'):
            queryset = queryset.exclude(method='OPTIONS')

        health = request.query_params.get('health')
        search = request.query_params.get('search')
        if search:
            queryset = queryset.filter(path__icontains=search)

        sort_by = request.query_params.get('sortBy', 'requestCount')
        sort_order = request.query_params.get('sortOrder', 'desc')

        if window_scoped:
            from apps.endpoints.services import build_window_scoped_endpoints
            scoped_data = build_window_scoped_endpoints(
                queryset,
                environment=env_norm if env_norm and env_norm != 'all' else None,
                start_time=start_time,
                end_time=end_time,
                health_filter=health,
                sort_by=sort_by,
                sort_order=sort_order,
                include_zero_events=include_zero_events,
            )
            return Response(scoped_data, status=status.HTTP_200_OK)

        # Filter by health status for cumulative endpoint inventory queries
        if health:
            queryset = queryset.filter(health=health)

        # Sorting
        sort_field_map = {
            'requestCount': 'request_count',
            'errorRate': 'error_rate',
            'p95Latency': 'p95_latency',
            'lastActivity': 'last_activity',
        }
        db_sort = sort_field_map.get(sort_by, 'request_count')
        if sort_order == 'desc':
            db_sort = f"-{db_sort}"

        endpoints = queryset.order_by(db_sort)
        serializer = EndpointSerializer(endpoints, many=True)
        return Response(serializer.data, status=status.HTTP_200_OK)

    @extend_schema(responses={201: EndpointSerializer})
    def post(self, request, project_id: str | None = None):
        """Manually register an endpoint path for a project."""
        proj_param = (
            project_id
            or request.data.get('projectId')
            or request.data.get('project_id')
            or request.data.get('project')
        )
        if not proj_param:
            raise ValidationError('projectId is required.')

        project = Project.objects.filter(
            organization__memberships__user=request.user,
        ).filter(
            Q(id=proj_param) | Q(slug=proj_param)
        ).first()
        if not project:
            raise NotFoundError(f'Project "{proj_param}" not found.')

        membership = OrganizationMembership.objects.filter(
            organization=project.organization,
            user=request.user,
        ).first()
        if not membership or membership.role not in ('owner', 'admin', 'developer'):
            raise ForbiddenError('You do not have permission to register endpoints.')

        method = str(request.data.get('method', '')).strip().upper()
        if method not in HTTP_METHODS:
            raise ValidationError(f'Unsupported HTTP method "{method}".')

        raw_path = str(request.data.get('path', '')).strip()
        if not raw_path:
            raise ValidationError('Endpoint path is required.')
        normalized = normalize_path(raw_path)

        endpoint, created = Endpoint.objects.get_or_create(
            project=project,
            method=method,
            path=normalized,
            defaults={'health': HEALTH_UNKNOWN},
        )
        serializer = EndpointSerializer(endpoint)
        return Response(
            serializer.data,
            status=status.HTTP_201_CREATED if created else status.HTTP_200_OK,
        )

class EndpointDetailView(APIView):
    """Retrieve detailed telemetry profile for a specific endpoint."""
    permission_classes = [permissions.IsAuthenticated]

    @extend_schema(responses={200: EndpointSerializer})
    def get(self, request, endpoint_id: str):
        # Support flexible ID matching (e.g. ep_01, ep-001)
        endpoint = Endpoint.objects.filter(
            project__organization__memberships__user=request.user,
        ).filter(
            Q(id=endpoint_id) |
            Q(id=endpoint_id.replace('-', '_')) |
            Q(id=endpoint_id.replace('_', '-'))
        ).first()

        if not endpoint:
            raise NotFoundError(f'Endpoint "{endpoint_id}" not found.')

        env = request.query_params.get('environment') or request.query_params.get('env')
        env_norm = env.strip().lower() if env else None
        time_range = request.query_params.get('timeRange') or request.query_params.get('range')

        if (env_norm and env_norm != 'all') or (time_range and time_range.lower() != 'all'):
            from apps.metrics.services import calculate_time_windows
            from apps.endpoints.services import build_scoped_endpoint_detail

            start_time = None
            end_time = None
            if time_range and time_range.lower() != 'all':
                start_time, end_time, _, _ = calculate_time_windows(time_range)

            scoped = build_scoped_endpoint_detail(
                endpoint,
                environment=env_norm if env_norm and env_norm != 'all' else None,
                start_time=start_time,
                end_time=end_time,
            )
            return Response(scoped, status=status.HTTP_200_OK)

        serializer = EndpointSerializer(endpoint)
        return Response(serializer.data, status=status.HTTP_200_OK)

class EndpointMetricsView(APIView):
    """
    Returns time-series metric windows for a specific endpoint across 1h, 6h, 12h, 24h, 7d, or 30d.
    Calculates actual metric buckets from real TelemetryEvent records.
    """
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request, endpoint_id: str):
        endpoint = Endpoint.objects.filter(
            project__organization__memberships__user=request.user,
        ).filter(
            Q(id=endpoint_id) |
            Q(id=endpoint_id.replace('-', '_')) |
            Q(id=endpoint_id.replace('_', '-'))
        ).first()

        if not endpoint:
            raise NotFoundError(f'Endpoint "{endpoint_id}" not found.')

        from apps.metrics.services import calculate_time_windows

        time_range = request.query_params.get('timeRange', '24h')
        start_time, now, step_delta, num_steps = calculate_time_windows(time_range)

        events_qs = TelemetryEvent.objects.filter(
            endpoint=endpoint,
            timestamp__gte=start_time,
            timestamp__lte=now,
        )
        env = request.query_params.get('environment') or request.query_params.get('env')
        env_norm = env.strip().lower() if env else None
        if env_norm and env_norm != 'all':
            events_qs = events_qs.filter(environment=env_norm)

        events = list(events_qs.order_by('timestamp'))

        metric_windows = []
        for step in range(num_steps):
            window_start = start_time + (step * step_delta)
            window_end = window_start + step_delta

            window_events = [e for e in events if window_start <= e.timestamp < window_end]
            req_count = len(window_events)

            if req_count > 0:
                latencies = sorted([e.response_time_ms for e in window_events])
                err_count = sum(1 for e in window_events if e.status_code >= 400)
                p50_idx = int(0.50 * (req_count - 1))
                p95_idx = int(0.95 * (req_count - 1))

                avg_lat = round(sum(latencies) / req_count, 1)
                p50_lat = round(latencies[p50_idx], 1)
                p95_lat = round(latencies[p95_idx], 1)
                err_rate = round((err_count / req_count) * 100, 2)
            else:
                avg_lat = 0.0
                p50_lat = 0.0
                p95_lat = 0.0
                err_rate = 0.0

            metric_windows.append({
                'timestamp': window_start.isoformat(),
                'requests': req_count,
                'p95Latency': p95_lat,
                'p50Latency': p50_lat,
                'errorRate': err_rate,
                'avgLatency': avg_lat,
            })

        return Response(metric_windows, status=status.HTTP_200_OK)

