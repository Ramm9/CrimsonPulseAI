from rest_framework import status, permissions
from rest_framework.views import APIView
from rest_framework.response import Response
from django.db.models import Q
from drf_spectacular.utils import extend_schema
from apps.incidents.models import Incident
from apps.projects.models import Project
from apps.ai_assistant.models import Investigation, DebugChecklistItem
from apps.ai_assistant.rag.gemini_client import GeminiError
from apps.ai_assistant.rag.ingestion import get_rag_status_summary
from apps.ai_assistant.serializers import (
    AIInvestigationSerializer,
    AIMessageSerializer,
    SendAIMessageSerializer,
    ToggleChecklistSerializer,
    DebugChecklistItemSerializer,
)
from apps.ai_assistant.services import (
    get_or_create_investigation,
    send_investigation_message,
)
from common.exceptions import NotFoundError

class InvestigationDetailView(APIView):
    """
    Retrieve or synthesize an AI investigation for a given incident ID.
    Always maintains strict isolation per incident.
    """
    permission_classes = [permissions.IsAuthenticated]

    @extend_schema(responses={200: AIInvestigationSerializer})
    def get(self, request, incident_id: str):
        incident = Incident.objects.filter(
            project__organization__memberships__user=request.user,
        ).filter(
            Q(id=incident_id) |
            Q(id=incident_id.replace('-', '_')) |
            Q(id=incident_id.replace('_', '-'))
        ).first()

        if not incident:
            raise NotFoundError(f'Incident "{incident_id}" not found.')

        investigation = get_or_create_investigation(incident)
        serializer = AIInvestigationSerializer(investigation)
        return Response(serializer.data, status=status.HTTP_200_OK)

class InvestigationMessageView(APIView):
    """Send an inquiry to the RAG-powered investigation assistant grounded in telemetry, code, and docs."""
    permission_classes = [permissions.IsAuthenticated]

    @extend_schema(request=SendAIMessageSerializer, responses={201: AIMessageSerializer})
    def post(self, request, investigation_id: str):
        investigation = Investigation.objects.filter(
            id=investigation_id,
            incident__project__organization__memberships__user=request.user,
        ).select_related('incident', 'incident__project', 'incident__endpoint').first()

        if not investigation:
            raise NotFoundError(f'Investigation "{investigation_id}" not found.')

        serializer = SendAIMessageSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        try:
            ai_response = send_investigation_message(
                investigation,
                serializer.validated_data['message'],
                user=request.user,
            )
        except GeminiError as exc:
            payload = {
                'error': True,
                'status_code': exc.http_status,
                'code': exc.code,
                'message': exc.message,
            }
            if exc.details:
                payload['detail'] = exc.details
            return Response(payload, status=exc.http_status)
        return Response(AIMessageSerializer(ai_response).data, status=status.HTTP_201_CREATED)


class RAGStatusView(APIView):
    """Returns safe RAG indexing and Gemini integration configuration status (never exposes secrets)."""
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        project_id = request.query_params.get('projectId') or request.query_params.get('project_id')
        project = None
        if project_id and project_id != 'all':
            project = Project.objects.filter(
                organization__memberships__user=request.user,
            ).filter(Q(id=project_id) | Q(slug=project_id)).first()
            if not project:
                raise NotFoundError(f'Project "{project_id}" not found.')
        return Response(get_rag_status_summary(project=project), status=status.HTTP_200_OK)

class ChecklistToggleView(APIView):
    """Toggle completion status of a debug checklist step."""
    permission_classes = [permissions.IsAuthenticated]

    @extend_schema(request=ToggleChecklistSerializer, responses={200: DebugChecklistItemSerializer})
    def patch(self, request, item_id: str):
        item = DebugChecklistItem.objects.filter(
            id=item_id,
            investigation__incident__project__organization__memberships__user=request.user,
        ).first()

        if not item:
            raise NotFoundError(f'Checklist item "{item_id}" not found.')

        serializer = ToggleChecklistSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        item.completed = serializer.validated_data['completed']
        item.save(update_fields=['completed'])

        return Response(DebugChecklistItemSerializer(item).data, status=status.HTTP_200_OK)

class SuggestedQuestionsView(APIView):
    """Returns curated follow-up investigation questions grounded in real incident state."""
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        from apps.ai_assistant.services import build_suggested_questions_for_incident

        incident_id = request.query_params.get('incidentId') or request.query_params.get('incident_id')
        incident = None
        if incident_id:
            incident = Incident.objects.filter(
                project__organization__memberships__user=request.user,
            ).filter(
                Q(id=incident_id) | Q(id=incident_id.replace('-', '_')) | Q(id=incident_id.replace('_', '-'))
            ).first()
        else:
            project_id = request.query_params.get('projectId') or request.query_params.get('project_id')
            qs = Incident.objects.filter(project__organization__memberships__user=request.user)
            if project_id and project_id != 'all':
                qs = qs.filter(Q(project__id=project_id) | Q(project__slug=project_id))
            incident = qs.order_by('-last_occurred').first()

        return Response(build_suggested_questions_for_incident(incident), status=status.HTTP_200_OK)

