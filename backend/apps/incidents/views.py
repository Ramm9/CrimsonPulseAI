from rest_framework import status, permissions
from rest_framework.views import APIView
from rest_framework.response import Response
from django.db.models import Q
from django.utils import timezone
from drf_spectacular.utils import extend_schema
from apps.incidents.models import Incident, IncidentComment, IncidentTimelineEvent
from apps.incidents.services import (
    ACTIVE_INCIDENT_STATUSES,
    apply_incident_filters,
    build_incident_telemetry_evidence,
    get_detector_status_for_scope,
)
from apps.incidents.serializers import (
    IncidentSerializer,
    UpdateIncidentStatusSerializer,
    AddCommentSerializer,
    AssignIncidentSerializer,
)
from apps.accounts.models import User
from apps.organizations.models import OrganizationMembership
from common.constants import ROLE_VIEWER
from common.exceptions import NotFoundError, ForbiddenError


class IncidentBaseView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def get_incident(self, user, incident_id: str) -> Incident:
        incident = Incident.objects.filter(
            project__organization__memberships__user=user,
        ).filter(
            Q(id=incident_id)
            | Q(id=incident_id.replace('-', '_'))
            | Q(id=incident_id.replace('_', '-'))
        ).select_related('project', 'endpoint', 'assignee').prefetch_related(
            'comments__user',
            'timeline__user',
            'anomalies',
        ).distinct().first()

        if not incident:
            raise NotFoundError(f'Incident "{incident_id}" not found.')
        return incident

    def require_write_access(self, user, incident: Incident) -> OrganizationMembership:
        membership = OrganizationMembership.objects.filter(
            organization=incident.project.organization,
            user=user,
        ).first()
        if not membership or membership.role == ROLE_VIEWER:
            raise ForbiddenError('Viewers have read-only access and cannot modify incidents.')
        return membership

    def serialize_detail(self, user, incident: Incident) -> dict:
        data = dict(IncidentSerializer(incident).data)
        env = incident.environment or incident.project.environment
        ml_status = get_detector_status_for_scope(user, project_id=incident.project_id, environment=env)
        data['mlStatus'] = ml_status
        data['telemetryEvidence'] = build_incident_telemetry_evidence(incident, ml_status)
        return data


class IncidentListView(APIView):
    """List and filter incidents across user projects with optional metadata."""
    permission_classes = [permissions.IsAuthenticated]

    @extend_schema(responses={200: IncidentSerializer(many=True)})
    def get(self, request, project_id: str | None = None):
        base_qs = Incident.objects.filter(
            project__organization__memberships__user=request.user,
        ).select_related('project', 'endpoint', 'assignee').prefetch_related(
            'comments__user',
            'timeline__user',
            'anomalies',
        ).distinct()

        filtered_qs, filter_ctx = apply_incident_filters(base_qs, request.query_params, project_id=project_id)
        incidents = list(filtered_qs.order_by('-last_occurred'))
        serializer = IncidentSerializer(incidents, many=True)

        include_meta = str(request.query_params.get('includeMeta', 'false')).lower() in ('true', '1')
        if not include_meta:
            return Response(serializer.data, status=status.HTTP_200_OK)

        window_start = filter_ctx['windowStart']
        in_window_count = (
            sum(1 for inc in incidents if inc.last_occurred >= window_start)
            if window_start
            else len(incidents)
        )
        carried_over_active = (
            sum(
                1
                for inc in incidents
                if inc.status in ACTIVE_INCIDENT_STATUSES and inc.last_occurred < window_start
            )
            if window_start
            else 0
        )

        proj_param = filter_ctx['projectId'] if filter_ctx['projectId'] != 'all' else None
        env_param = filter_ctx['environment'] if filter_ctx['environment'] != 'all' else None
        ml_status = get_detector_status_for_scope(request.user, project_id=proj_param, environment=env_param)

        meta = {
            'total': len(incidents),
            'criticalActive': sum(1 for inc in incidents if inc.severity == 'critical' and inc.status != 'resolved'),
            'criticalTotal': sum(1 for inc in incidents if inc.severity == 'critical'),
            'openCount': sum(1 for inc in incidents if inc.status == 'open'),
            'acknowledgedCount': sum(1 for inc in incidents if inc.status == 'acknowledged'),
            'investigatingCount': sum(1 for inc in incidents if inc.status == 'investigating'),
            'resolvedCount': sum(1 for inc in incidents if inc.status == 'resolved'),
            'inWindowCount': in_window_count,
            'carriedOverActiveCount': carried_over_active,
            'timeRange': filter_ctx['timeRange'],
            'environment': filter_ctx['environment'],
            'policy': filter_ctx['policy'],
            'mlStatus': ml_status,
        }

        return Response({'incidents': serializer.data, 'meta': meta}, status=status.HTTP_200_OK)


class IncidentDetailView(IncidentBaseView):
    """Retrieve or update status of an individual incident."""

    @extend_schema(responses={200: IncidentSerializer})
    def get(self, request, incident_id: str):
        incident = self.get_incident(request.user, incident_id)
        return Response(self.serialize_detail(request.user, incident), status=status.HTTP_200_OK)

    @extend_schema(request=UpdateIncidentStatusSerializer, responses={200: IncidentSerializer})
    def patch(self, request, incident_id: str):
        incident = self.get_incident(request.user, incident_id)
        self.require_write_access(request.user, incident)

        serializer = UpdateIncidentStatusSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        new_status = serializer.validated_data['status']
        prev_status = incident.status

        if prev_status != new_status:
            now = timezone.now()
            incident.status = new_status
            update_fields = ['status', 'updated_at']
            if new_status == 'resolved':
                incident.resolved_at = now
                update_fields.append('resolved_at')
                event_type = 'resolved'
                description = f"Incident resolved by {request.user.name} (from {prev_status})"
            elif prev_status == 'resolved':
                incident.resolved_at = None
                update_fields.append('resolved_at')
                event_type = 'status_change'
                description = f"Incident reopened from resolved to {new_status} by {request.user.name}"
            else:
                event_type = 'status_change'
                description = f"Status changed from {prev_status} to {new_status}"

            incident.save(update_fields=update_fields)

            IncidentTimelineEvent.objects.create(
                incident=incident,
                event_type=event_type,
                description=description,
                user=request.user,
                metadata={'from': prev_status, 'to': new_status},
                timestamp=now,
            )

        fresh_incident = self.get_incident(request.user, incident_id)
        return Response(self.serialize_detail(request.user, fresh_incident), status=status.HTTP_200_OK)


class IncidentCommentView(IncidentBaseView):
    """Add a developer comment to an incident."""

    @extend_schema(request=AddCommentSerializer, responses={200: IncidentSerializer})
    def post(self, request, incident_id: str):
        incident = self.get_incident(request.user, incident_id)
        self.require_write_access(request.user, incident)

        serializer = AddCommentSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        content = serializer.validated_data['content']
        IncidentComment.objects.create(
            incident=incident,
            user=request.user,
            content=content,
        )

        IncidentTimelineEvent.objects.create(
            incident=incident,
            event_type='comment',
            description=f"{request.user.name} added a comment",
            user=request.user,
            timestamp=timezone.now(),
        )

        fresh_incident = self.get_incident(request.user, incident_id)
        return Response(self.serialize_detail(request.user, fresh_incident), status=status.HTTP_200_OK)


class IncidentAssignView(IncidentBaseView):
    """Assign or unassign an incident to a member of the project's organization."""

    @extend_schema(request=AssignIncidentSerializer, responses={200: IncidentSerializer})
    def post(self, request, incident_id: str):
        incident = self.get_incident(request.user, incident_id)
        self.require_write_access(request.user, incident)

        serializer = AssignIncidentSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        target_user_id = (serializer.validated_data.get('userId') or '').strip()
        now = timezone.now()

        if not target_user_id:
            prev_assignee = incident.assignee.name if incident.assignee else None
            incident.assignee = None
            incident.save(update_fields=['assignee', 'updated_at'])
            IncidentTimelineEvent.objects.create(
                incident=incident,
                event_type='assignment',
                description=f"Incident unassigned{f' (was {prev_assignee})' if prev_assignee else ''}",
                user=request.user,
                timestamp=now,
            )
        else:
            target_user = User.objects.filter(id=target_user_id).first()
            if not target_user:
                raise NotFoundError('User to assign not found.')

            is_org_member = OrganizationMembership.objects.filter(
                organization=incident.project.organization,
                user=target_user,
            ).exists()
            if not is_org_member:
                raise ForbiddenError('Cannot assign incident to a user outside the organization.')

            prev_assignee = incident.assignee
            incident.assignee = target_user
            incident.save(update_fields=['assignee', 'updated_at'])

            action_word = 'Reassigned' if prev_assignee and prev_assignee.id != target_user.id else 'Assigned'
            IncidentTimelineEvent.objects.create(
                incident=incident,
                event_type='assignment',
                description=f"{action_word} incident to {target_user.name}",
                user=request.user,
                timestamp=now,
            )

        fresh_incident = self.get_incident(request.user, incident_id)
        return Response(self.serialize_detail(request.user, fresh_incident), status=status.HTTP_200_OK)
