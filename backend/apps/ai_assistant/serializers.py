from rest_framework import serializers
from apps.ai_assistant.models import (
    Investigation,
    InvestigationMessage,
    EvidenceCard,
    DebugChecklistItem,
)

from apps.ai_assistant.services import (
    _gather_incident_context,
    build_hypotheses_for_incident,
    build_suggested_questions_for_incident,
    get_matching_rag_sources_for_incident,
    get_rag_status_summary,
)


class AIMessageSerializer(serializers.ModelSerializer):
    evidenceRefs = serializers.ListField(source='evidence_refs', read_only=True)
    modelUsed = serializers.CharField(source='model_used', read_only=True)
    tokenUsage = serializers.JSONField(source='token_usage', read_only=True)
    retrievalMetadata = serializers.JSONField(source='retrieval_metadata', read_only=True)

    class Meta:
        model = InvestigationMessage
        fields = [
            'id',
            'role',
            'content',
            'timestamp',
            'evidenceRefs',
            'modelUsed',
            'tokenUsage',
            'retrievalMetadata',
        ]

class EvidenceCardSerializer(serializers.ModelSerializer):
    type = serializers.CharField(source='card_type')

    class Meta:
        model = EvidenceCard
        fields = ['id', 'title', 'type', 'content', 'source', 'verified', 'data', 'severity']

class DebugChecklistItemSerializer(serializers.ModelSerializer):
    class Meta:
        model = DebugChecklistItem
        fields = ['id', 'label', 'completed', 'priority']

class AIInvestigationSerializer(serializers.ModelSerializer):
    incidentId = serializers.CharField(source='incident_id', read_only=True)
    messages = AIMessageSerializer(many=True, read_only=True)
    evidenceCards = EvidenceCardSerializer(source='evidence_cards', many=True, read_only=True)
    suggestedActions = serializers.ListField(source='suggested_actions', read_only=True)
    debugChecklist = DebugChecklistItemSerializer(source='debug_checklist', many=True, read_only=True)
    hypotheses = serializers.SerializerMethodField()
    suggestedQuestions = serializers.SerializerMethodField()
    indexedSources = serializers.SerializerMethodField()
    ragStatus = serializers.SerializerMethodField()
    createdAt = serializers.DateTimeField(source='created_at', read_only=True)

    class Meta:
        model = Investigation
        fields = [
            'id',
            'incidentId',
            'messages',
            'evidenceCards',
            'suggestedActions',
            'debugChecklist',
            'hypotheses',
            'suggestedQuestions',
            'indexedSources',
            'ragStatus',
            'createdAt',
        ]

    def _get_ctx(self, obj):
        cache = getattr(self, '_ctx_cache', None)
        if cache is None:
            cache = {}
            self._ctx_cache = cache
        if obj.incident_id not in cache:
            prefetched = getattr(obj, '_prefetched_ctx', None)
            cache[obj.incident_id] = prefetched if prefetched is not None else _gather_incident_context(obj.incident)
        return cache[obj.incident_id]

    def get_hypotheses(self, obj) -> list[dict]:
        return build_hypotheses_for_incident(obj.incident, self._get_ctx(obj))

    def get_suggestedQuestions(self, obj) -> list[str]:
        return build_suggested_questions_for_incident(obj.incident, self._get_ctx(obj))

    def get_indexedSources(self, obj) -> list[dict]:
        return get_matching_rag_sources_for_incident(obj.incident)

    def get_ragStatus(self, obj) -> dict:
        return get_rag_status_summary(project=obj.incident.project)

class SendAIMessageSerializer(serializers.Serializer):
    message = serializers.CharField(required=True)

class ToggleChecklistSerializer(serializers.Serializer):
    completed = serializers.BooleanField(required=True)

