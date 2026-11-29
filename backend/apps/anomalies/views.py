from datetime import timedelta
from rest_framework import status, permissions
from rest_framework.views import APIView
from rest_framework.response import Response
from django.db.models import Q, Avg
from drf_spectacular.utils import extend_schema
from apps.anomalies.models import Anomaly, MLModelRegistry, AnomalyFeedback, MLInferenceRun
from apps.projects.models import Project
from apps.organizations.models import OrganizationMembership
from apps.telemetry.models import TelemetryEvent
from apps.anomalies.serializers import (
    AnomalySerializer,
    UpdateAnomalyStatusSerializer,
    AnomalyFeedbackSerializer,
    CreateFeedbackSerializer,
    MLModelRegistrySerializer,
    MLInferenceRunSerializer,
    TrainModelRequestSerializer,
    InferRequestSerializer,
)
from apps.anomalies.services import apply_anomaly_filters, compute_anomaly_metric_consistency
from apps.anomalies.ml.data_readiness import (
    assess_project_data_readiness,
    assess_global_data_readiness,
)
from apps.anomalies.ml.training import train_isolation_forest_model
from apps.anomalies.ml.evaluation import (
    evaluate_model_artifact,
    activate_model,
    rollback_model,
)
from apps.anomalies.ml.inference import run_ml_inference_for_window
from apps.anomalies.ml.correlation import get_detector_strategy
from apps.anomalies.ml.drift import evaluate_model_drift
from apps.anomalies.ml.feedback import (
    record_anomaly_feedback,
    calculate_false_positive_metrics,
)
from apps.anomalies.ml.constants import MODEL_STATUSES, DETECTOR_SOURCES
from common.constants import ROLE_OWNER, ROLE_ADMIN, ROLE_DEVELOPER
from common.exceptions import NotFoundError, ForbiddenError

OPERATOR_ROLES = {ROLE_OWNER, ROLE_ADMIN, ROLE_DEVELOPER}
ADMIN_ROLES = {ROLE_OWNER, ROLE_ADMIN}


def _require_project_role(user, project: Project, allowed_roles: set[str]):
    membership = OrganizationMembership.objects.filter(
        organization=project.organization,
        user=user,
    ).first()
    if not membership or membership.role not in allowed_roles:
        raise ForbiddenError(
            f"Operation requires one of roles {sorted(allowed_roles)} in '{project.organization.name}'."
        )
    return membership


class AnomalyListView(APIView):
    """
    List detected anomalies filtered by project, environment, timeRange,
    severity, status, endpoint, detector source, or search text.
    Supports server-side pagination when `page` / `pageSize` / `paginated=true` is passed.
    """
    permission_classes = [permissions.IsAuthenticated]

    @extend_schema(responses={200: AnomalySerializer(many=True)})
    def get(self, request, project_id: str | None = None):
        base_qs = Anomaly.objects.filter(
            project__organization__memberships__user=request.user,
        ).select_related('endpoint', 'project', 'ml_model').prefetch_related('feedback_entries__user').distinct()

        queryset, filter_ctx = apply_anomaly_filters(
            base_qs,
            request.query_params,
            project_id=project_id,
            include_detail_filters=True,
        )
        ordered = queryset.order_by('-detected_at', '-created_at')

        paginated_flag = (
            'page' in request.query_params
            or 'pageSize' in request.query_params
            or str(request.query_params.get('paginated', '')).lower() in ('true', '1')
        )
        if paginated_flag:
            try:
                page = max(1, int(request.query_params.get('page', 1)))
            except (TypeError, ValueError):
                page = 1
            try:
                page_size = max(1, min(int(request.query_params.get('pageSize', 10)), 100))
            except (TypeError, ValueError):
                page_size = 10

            total_count = ordered.count()
            total_pages = max(1, (total_count + page_size - 1) // page_size)
            if page > total_pages:
                page = total_pages
            offset = (page - 1) * page_size
            items = list(ordered[offset:offset + page_size])
            serializer = AnomalySerializer(items, many=True)
            return Response(
                {
                    'results': serializer.data,
                    'count': total_count,
                    'page': page,
                    'pageSize': page_size,
                    'totalPages': total_pages,
                    'filters': filter_ctx,
                },
                status=status.HTTP_200_OK,
            )

        serializer = AnomalySerializer(ordered, many=True)
        return Response(serializer.data, status=status.HTTP_200_OK)


class AnomalyDetailView(APIView):
    """Retrieve anomaly with real telemetry series & review history, or update status."""
    permission_classes = [permissions.IsAuthenticated]

    def get_object(self, user, anomaly_id: str) -> Anomaly:
        anomaly = (
            Anomaly.objects.filter(project__organization__memberships__user=user)
            .filter(
                Q(id=anomaly_id)
                | Q(id=anomaly_id.replace('-', '_'))
                | Q(id=anomaly_id.replace('_', '-'))
            )
            .select_related('endpoint', 'project', 'project__organization')
            .prefetch_related('feedback_entries__user')
            .distinct()
            .first()
        )
        if not anomaly:
            raise NotFoundError(f'Anomaly "{anomaly_id}" not found.')
        return anomaly

    @extend_schema(responses={200: AnomalySerializer})
    def get(self, request, anomaly_id: str):
        anomaly = self.get_object(request.user, anomaly_id)
        data = dict(AnomalySerializer(anomaly).data)

        env = anomaly.environment or anomaly.project.environment
        tel_qs = (
            TelemetryEvent.objects.filter(
                project=anomaly.project,
                endpoint=anomaly.endpoint,
                environment=env,
                response_time_ms__gte=0,
            )
            .exclude(method='OPTIONS')
        )
        total_endpoint_events = tel_qs.count()
        window_events = list(
            tel_qs.filter(
                timestamp__gte=anomaly.detected_at - timedelta(hours=1),
                timestamp__lte=anomaly.detected_at + timedelta(hours=1),
            ).order_by('timestamp')[:30]
        )
        used_fallback_series = False
        if not window_events:
            window_events = list(reversed(list(tel_qs.order_by('-timestamp')[:24])))
            used_fallback_series = bool(window_events)

        data['telemetrySeries'] = [
            {
                'timestamp': ev.timestamp.isoformat(),
                'latency': round(ev.response_time_ms, 2),
                'statusCode': ev.status_code,
            }
            for ev in window_events
        ]
        consistency = compute_anomaly_metric_consistency(
            anomaly,
            [] if used_fallback_series else window_events,
            total_endpoint_events,
        )
        consistency['usedFallbackSeries'] = used_fallback_series
        data['metricConsistency'] = consistency
        data['feedbackHistory'] = AnomalyFeedbackSerializer(
            anomaly.feedback_entries.all(),
            many=True,
        ).data
        data['detectorStrategy'] = get_detector_strategy()
        return Response(data, status=status.HTTP_200_OK)

    @extend_schema(request=UpdateAnomalyStatusSerializer, responses={200: AnomalySerializer})
    def patch(self, request, anomaly_id: str):
        anomaly = self.get_object(request.user, anomaly_id)
        _require_project_role(request.user, anomaly.project, OPERATOR_ROLES)

        serializer = UpdateAnomalyStatusSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        anomaly.status = serializer.validated_data['status']
        anomaly.save(update_fields=['status', 'updated_at'])
        return Response(AnomalySerializer(anomaly).data, status=status.HTTP_200_OK)


class AnomalyStatsView(APIView):
    """
    Returns aggregate counts, severity breakdown, detector breakdown, active ML model
    availability, recent inference status, and review metrics strictly scoped by
    project, environment, and timeRange.
    """
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        base_qs = Anomaly.objects.filter(
            project__organization__memberships__user=request.user,
        ).distinct()

        scope_qs, scope_ctx = apply_anomaly_filters(
            base_qs,
            request.query_params,
            include_detail_filters=False,
        )
        queryset, filter_ctx = apply_anomaly_filters(
            base_qs,
            request.query_params,
            include_detail_filters=True,
        )

        proj_id = scope_ctx['projectId']
        env = scope_ctx['environment']

        total = queryset.count()
        active = queryset.filter(status='active').count()
        acknowledged = queryset.filter(status='acknowledged').count()
        resolved = queryset.filter(status='resolved').count()
        false_positive = queryset.filter(status='false_positive').count()

        by_severity = {
            'critical': queryset.filter(severity='critical').count(),
            'high': queryset.filter(severity='high').count(),
            'medium': queryset.filter(severity='medium').count(),
            'low': queryset.filter(severity='low').count(),
        }
        by_detector = {
            'rule': queryset.filter(detector_source=DETECTOR_SOURCES['RULE']).count(),
            'ml': queryset.filter(detector_source=DETECTOR_SOURCES['ML']).count(),
            'hybrid': queryset.filter(detector_source=DETECTOR_SOURCES['HYBRID']).count(),
        }

        avg_score_res = queryset.aggregate(avg=Avg('anomaly_score'))
        avg_score = round(avg_score_res['avg'] or 0.0, 2)

        available_endpoints = list(
            scope_qs.exclude(endpoint__path__isnull=True)
            .values_list('endpoint__path', flat=True)
            .distinct()
            .order_by('endpoint__path')
        )

        ml_qs = MLModelRegistry.objects.filter(
            project__organization__memberships__user=request.user,
        ).distinct()
        runs_qs = MLInferenceRun.objects.filter(
            project__organization__memberships__user=request.user,
        ).distinct()
        if proj_id and proj_id != 'all':
            ml_qs = ml_qs.filter(Q(project__id=proj_id) | Q(project__slug=proj_id))
            runs_qs = runs_qs.filter(Q(project__id=proj_id) | Q(project__slug=proj_id))
        if env and env != 'all':
            ml_qs = ml_qs.filter(environment=env)
            runs_qs = runs_qs.filter(environment=env)

        active_model_obj = ml_qs.filter(is_active=True).order_by('-activated_at', '-created_at').first()
        if active_model_obj:
            active_model_meta = {
                'id': active_model_obj.id,
                'name': active_model_obj.name,
                'version': active_model_obj.version,
                'algorithm': active_model_obj.algorithm,
                'schemaVersion': active_model_obj.feature_schema_version,
                'status': active_model_obj.status,
                'isActive': True,
                'activatedAt': active_model_obj.activated_at,
                'trainingSampleCount': active_model_obj.training_sample_count,
                'trainingWindowsCount': active_model_obj.training_windows_count,
                'fallbackDetector': DETECTOR_SOURCES['RULE'],
            }
        else:
            candidate_obj = ml_qs.first()
            active_model_meta = {
                'id': candidate_obj.id if candidate_obj else None,
                'name': 'cp-isolation-forest',
                'version': candidate_obj.version if candidate_obj else 'None',
                'algorithm': 'IsolationForest (scikit-learn)',
                'schemaVersion': candidate_obj.feature_schema_version if candidate_obj else 'v2.0',
                'status': candidate_obj.status if candidate_obj else MODEL_STATUSES['NOT_TRAINED'],
                'isActive': False,
                'fallbackDetector': DETECTOR_SOURCES['RULE'],
            }

        fp_metrics = calculate_false_positive_metrics(queryset=queryset)
        latest_run = runs_qs.order_by('-executed_at').first()

        return Response({
            'total': total,
            'active': active,
            'acknowledged': acknowledged,
            'resolved': resolved,
            'falsePositive': false_positive,
            'bySeverity': by_severity,
            'byDetector': by_detector,
            'availableEndpoints': available_endpoints,
            'timeRange': filter_ctx['timeRange'],
            'avgScore': avg_score,
            'detectorStrategy': get_detector_strategy(),
            'activeModel': active_model_meta,
            'feedbackMetrics': fp_metrics,
            'latestInferenceRun': MLInferenceRunSerializer(latest_run).data if latest_run else None,
        }, status=status.HTTP_200_OK)


class AnomalyFeedbackView(APIView):
    """Submits operator review feedback or retrieves review history for an anomaly."""
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request, anomaly_id: str):
        feedback_list = AnomalyFeedback.objects.filter(
            anomaly__id=anomaly_id,
            anomaly__project__organization__memberships__user=request.user,
        ).select_related('user')
        serializer = AnomalyFeedbackSerializer(feedback_list, many=True)
        return Response(serializer.data, status=status.HTTP_200_OK)

    def post(self, request, anomaly_id: str):
        serializer = CreateFeedbackSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        res = record_anomaly_feedback(
            anomaly_id=anomaly_id,
            user=request.user,
            feedback_type=serializer.validated_data['feedbackType'],
            reason=serializer.validated_data.get('reason', ''),
            severity_adjustment=serializer.validated_data.get('severityAdjustment'),
        )

        if not res.get('success'):
            code = res.get('status_code', 400)
            return Response({'error': res.get('message')}, status=code)

        return Response(res, status=status.HTTP_201_CREATED)


class MLDataReadinessView(APIView):
    """Audits stored telemetry in Neon PostgreSQL to assess training readiness."""
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        project_id = request.query_params.get('projectId') or request.query_params.get('project')
        env = request.query_params.get('environment') or request.query_params.get('env')
        window = max(1, min(int(request.query_params.get('window', 5)), 60))
        is_global = str(request.query_params.get('global', 'false')).lower() in ('true', '1')

        if project_id and project_id != 'all':
            p = (
                Project.objects.filter(organization__memberships__user=request.user)
                .filter(Q(id=project_id) | Q(slug=project_id))
                .first()
            )
            if not p:
                raise NotFoundError(f"Project '{project_id}' not found.")
            report = assess_project_data_readiness(
                project_id=p.id,
                environment=env,
                window_minutes=window,
            )
            return Response(report, status=status.HTTP_200_OK)

        if is_global:
            report = assess_global_data_readiness(window_minutes=window, user=request.user)
            return Response(report, status=status.HTTP_200_OK)

        first_proj = Project.objects.filter(organization__memberships__user=request.user).first()
        if not first_proj:
            return Response(assess_project_data_readiness(project_id='__none__', environment=env, window_minutes=window))

        report = assess_project_data_readiness(
            project_id=first_proj.id,
            environment=env or first_proj.environment,
            window_minutes=window,
        )
        return Response(report, status=status.HTTP_200_OK)


class MLModelListView(APIView):
    """Lists registered ML models for the user's workspace/project."""
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        queryset = MLModelRegistry.objects.filter(
            project__organization__memberships__user=request.user,
        ).select_related('project').distinct()

        project_id = request.query_params.get('projectId') or request.query_params.get('project')
        if project_id and project_id != 'all':
            queryset = queryset.filter(Q(project__id=project_id) | Q(project__slug=project_id))

        env = request.query_params.get('environment') or request.query_params.get('env')
        if env and env != 'all':
            queryset = queryset.filter(environment=env.strip().lower())

        serializer = MLModelRegistrySerializer(queryset, many=True)
        return Response(serializer.data, status=status.HTTP_200_OK)


class MLModelTrainView(APIView):
    """Initiates training of a project+environment-isolated Isolation Forest model."""
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        serializer = TrainModelRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        data = serializer.validated_data
        project_id = data.get('projectId')

        if not project_id:
            project_obj = Project.objects.filter(organization__memberships__user=request.user).first()
            if not project_obj:
                return Response({'error': 'No project available to train.'}, status=status.HTTP_400_BAD_REQUEST)
        else:
            project_obj = (
                Project.objects.filter(organization__memberships__user=request.user)
                .filter(Q(id=project_id) | Q(slug=project_id))
                .first()
            )
            if not project_obj:
                raise NotFoundError(f"Project '{project_id}' not found or access denied.")

        _require_project_role(request.user, project_obj, OPERATOR_ROLES)

        train_res = train_isolation_forest_model(
            project_id=project_obj.id,
            environment=data.get('environment', 'development'),
            contamination=data.get('contamination', 0.05),
            window_minutes=data.get('windowMinutes', 5),
            n_estimators=data.get('nEstimators', 100),
            version_label=data.get('modelVersion'),
        )

        http_status = status.HTTP_201_CREATED if train_res.get('success') else status.HTTP_422_UNPROCESSABLE_ENTITY
        return Response(train_res, status=http_status)


class MLModelEvaluateView(APIView):
    """Evaluates a candidate/existing model artifact for integrity, schema parity, and sensitivity."""
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request, model_id: str):
        model_entry = MLModelRegistry.objects.select_related('project', 'project__organization').filter(
            id=model_id,
            project__organization__memberships__user=request.user,
        ).first()
        if not model_entry:
            raise NotFoundError(f"Model '{model_id}' not found or access denied.")

        _require_project_role(request.user, model_entry.project, OPERATOR_ROLES)
        eval_res = evaluate_model_artifact(model_entry, persist_result=True)
        return Response(
            eval_res,
            status=status.HTTP_200_OK if eval_res.get('eligible') else status.HTTP_422_UNPROCESSABLE_ENTITY,
        )


class MLModelActivateView(APIView):
    """Promotes a verified, eligible model artifact to active status (admin/owner only)."""
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request, model_id: str):
        model_entry = MLModelRegistry.objects.select_related('project', 'project__organization').filter(
            id=model_id,
            project__organization__memberships__user=request.user,
        ).first()

        if not model_entry:
            raise NotFoundError(f"Model '{model_id}' not found or you lack permission.")

        _require_project_role(request.user, model_entry.project, ADMIN_ROLES)

        res = activate_model(
            model_entry,
            expected_project_id=request.data.get('projectId') if isinstance(request.data, dict) else None,
            expected_environment=request.data.get('environment') if isinstance(request.data, dict) else None,
            allow_rollback=False,
        )
        if not res.get('success'):
            return Response(res, status=status.HTTP_400_BAD_REQUEST)

        return Response(res, status=status.HTTP_200_OK)


class MLModelRollbackView(APIView):
    """Rolls back active ML inference to a verified RETIRED/prior candidate model (admin/owner only)."""
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request, model_id: str):
        model_entry = MLModelRegistry.objects.select_related('project', 'project__organization').filter(
            id=model_id,
            project__organization__memberships__user=request.user,
        ).first()

        if not model_entry:
            raise NotFoundError(f"Model '{model_id}' not found or you lack permission.")

        _require_project_role(request.user, model_entry.project, ADMIN_ROLES)

        res = rollback_model(
            project_id=model_entry.project_id,
            environment=model_entry.environment,
            target_model_id=model_entry.id,
        )
        if not res.get('success'):
            return Response(res, status=status.HTTP_400_BAD_REQUEST)
        return Response(res, status=status.HTTP_200_OK)


class MLInferenceRunListView(APIView):
    """Lists recent ML inference audit logs scoped by user's organization/project/environment."""
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        queryset = MLInferenceRun.objects.filter(
            project__organization__memberships__user=request.user,
        ).select_related('project', 'model').distinct()

        project_id = request.query_params.get('projectId') or request.query_params.get('project')
        if project_id and project_id != 'all':
            queryset = queryset.filter(Q(project__id=project_id) | Q(project__slug=project_id))

        env = request.query_params.get('environment') or request.query_params.get('env')
        if env and env != 'all':
            queryset = queryset.filter(environment=env.strip().lower())

        limit = max(1, min(int(request.query_params.get('limit', 20)), 100))
        serializer = MLInferenceRunSerializer(queryset[:limit], many=True)
        return Response(serializer.data, status=status.HTTP_200_OK)


class MLInferenceRunTriggerView(APIView):
    """Triggers isolated window inference for a project and environment."""
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        serializer = InferRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        project_id = data.get('projectId')
        if not project_id or project_id == 'all':
            project_obj = Project.objects.filter(organization__memberships__user=request.user).first()
            if not project_obj:
                raise NotFoundError('No project available for inference.')
        else:
            project_obj = (
                Project.objects.filter(organization__memberships__user=request.user)
                .filter(Q(id=project_id) | Q(slug=project_id))
                .first()
            )
            if not project_obj:
                raise NotFoundError(f"Project '{project_id}' not found.")

        _require_project_role(request.user, project_obj, OPERATOR_ROLES)

        res = run_ml_inference_for_window(
            project_id=project_obj.id,
            environment=data.get('environment', project_obj.environment),
            window_minutes=data.get('windowMinutes', 5),
            force=data.get('force', False),
            persist_anomalies=data.get('persistAnomalies', True),
            record_audit=True,
            source='api',
        )
        return Response(res, status=status.HTTP_200_OK)


class MLDriftView(APIView):
    """Evaluates distribution drift between recent telemetry and the active model baseline."""
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        project_id = request.query_params.get('projectId') or request.query_params.get('project')
        env = request.query_params.get('environment') or request.query_params.get('env', 'development')

        if not project_id or project_id == 'all':
            p = Project.objects.filter(organization__memberships__user=request.user).first()
            if not p:
                return Response({'status': 'no_project', 'drift_detected': False, 'reason': 'No project found.'})
            project_id = p.id
        else:
            p = (
                Project.objects.filter(organization__memberships__user=request.user)
                .filter(Q(id=project_id) | Q(slug=project_id))
                .first()
            )
            if not p:
                raise NotFoundError(f"Project '{project_id}' not found.")
            project_id = p.id

        report = evaluate_model_drift(project_id=project_id, environment=env)
        return Response(report, status=status.HTTP_200_OK)


class AnomalyFeedbackMetricsView(APIView):
    """Returns empirical human review metrics and false positive rates."""
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        base_qs = Anomaly.objects.filter(
            project__organization__memberships__user=request.user,
        ).distinct()
        filtered_qs, _ = apply_anomaly_filters(
            base_qs,
            request.query_params,
            include_detail_filters=True,
        )
        res = calculate_false_positive_metrics(queryset=filtered_qs)
        return Response(res, status=status.HTTP_200_OK)
