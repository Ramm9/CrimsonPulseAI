from rest_framework import serializers
from apps.incidents.models import Incident, IncidentComment, IncidentTimelineEvent
from apps.accounts.serializers import UserSerializer


class IncidentCommentSerializer(serializers.ModelSerializer):
    userId = serializers.CharField(source='user_id', read_only=True)
    userName = serializers.SerializerMethodField()
    createdAt = serializers.DateTimeField(source='created_at', read_only=True)

    class Meta:
        model = IncidentComment
        fields = ['id', 'userId', 'userName', 'content', 'createdAt']

    def get_userName(self, obj) -> str:
        return obj.user.name if obj.user else 'System Agent'


class IncidentTimelineEventSerializer(serializers.ModelSerializer):
    type = serializers.CharField(source='event_type')
    userId = serializers.CharField(source='user_id', read_only=True)
    userName = serializers.SerializerMethodField()
    timestamp = serializers.DateTimeField()

    class Meta:
        model = IncidentTimelineEvent
        fields = ['id', 'type', 'description', 'timestamp', 'userId', 'userName', 'metadata']

    def get_userName(self, obj) -> str | None:
        return obj.user.name if obj.user else None


class IncidentSerializer(serializers.ModelSerializer):
    """Formats Incident matching frontend Incident interface with anomaly evidence."""
    projectId = serializers.CharField(source='project_id', read_only=True)
    projectName = serializers.CharField(source='project.name', read_only=True)
    environment = serializers.SerializerMethodField()
    endpoint = serializers.CharField(source='endpoint_path')
    occurrenceCount = serializers.IntegerField(source='occurrence_count')
    firstDetected = serializers.DateTimeField(source='first_detected')
    lastOccurred = serializers.DateTimeField(source='last_occurred')
    resolvedAt = serializers.DateTimeField(source='resolved_at', read_only=True, allow_null=True)
    assignee = UserSerializer(read_only=True)
    detectorSource = serializers.SerializerMethodField()
    relatedAnomalyIds = serializers.SerializerMethodField()
    relatedAnomalies = serializers.SerializerMethodField()
    aiSummary = serializers.CharField(source='ai_summary', allow_blank=True, required=False)
    comments = IncidentCommentSerializer(many=True, read_only=True)
    timeline = IncidentTimelineEventSerializer(many=True, read_only=True)
    deploymentInfo = serializers.SerializerMethodField()

    class Meta:
        model = Incident
        fields = [
            'id',
            'projectId',
            'projectName',
            'environment',
            'title',
            'description',
            'severity',
            'status',
            'endpoint',
            'method',
            'occurrenceCount',
            'firstDetected',
            'lastOccurred',
            'resolvedAt',
            'assignee',
            'detectorSource',
            'relatedAnomalyIds',
            'relatedAnomalies',
            'aiSummary',
            'comments',
            'timeline',
            'deploymentInfo',
        ]

    def get_environment(self, obj) -> str:
        return obj.environment or obj.project.environment

    def _ordered_anomalies(self, obj):
        anomalies = list(obj.anomalies.all())
        anomalies.sort(key=lambda a: a.detected_at, reverse=True)
        return anomalies

    def get_detectorSource(self, obj) -> str:
        anomalies = self._ordered_anomalies(obj)
        sources = {a.detector_source for a in anomalies if a.detector_source}
        if 'cp-hybrid-detector-v1.0' in sources or (
            'cp-rule-detector-v1.0' in sources and 'cp-isolation-forest-v1.0' in sources
        ):
            return 'cp-hybrid-detector-v1.0'
        if 'cp-isolation-forest-v1.0' in sources:
            return 'cp-isolation-forest-v1.0'
        return next(iter(sources), 'cp-rule-detector-v1.0')

    def get_relatedAnomalyIds(self, obj) -> list[str]:
        return [a.id for a in self._ordered_anomalies(obj)]

    def get_relatedAnomalies(self, obj) -> list[dict]:
        return [
            {
                'id': a.id,
                'metric': a.metric,
                'severity': a.severity,
                'status': a.status,
                'baselineValue': a.baseline_value,
                'observedValue': a.observed_value,
                'anomalyScore': a.anomaly_score,
                'rawScore': a.raw_score,
                'normalizedScore': a.normalized_score,
                'detectorSource': a.detector_source,
                'modelVersion': a.model_version,
                'evidence': a.evidence,
                'detectedAt': a.detected_at.isoformat(),
                'description': a.description,
            }
            for a in self._ordered_anomalies(obj)
        ]

    def get_deploymentInfo(self, obj) -> dict:
        configured = bool(
            obj.deployment_changelog
            or (obj.deployment_version and obj.deployment_version != '2.4.1')
            or (obj.deployment_commit and obj.deployment_commit != 'a8f9c2d')
        )
        return {
            'configured': configured,
            'version': obj.deployment_version,
            'deployedAt': obj.created_at.isoformat(),
            'deployedBy': obj.deployment_by,
            'commitHash': obj.deployment_commit,
            'changelog': obj.deployment_changelog or 'No release pipeline changelog recorded',
        }


class UpdateIncidentStatusSerializer(serializers.Serializer):
    status = serializers.ChoiceField(choices=['open', 'acknowledged', 'investigating', 'resolved'])


class AddCommentSerializer(serializers.Serializer):
    content = serializers.CharField(required=True, allow_blank=False)
    userId = serializers.CharField(required=False, allow_blank=True)

    def validate_content(self, value: str) -> str:
        trimmed = value.strip()
        if not trimmed:
            raise serializers.ValidationError('Comment content cannot be empty.')
        return trimmed


class AssignIncidentSerializer(serializers.Serializer):
    userId = serializers.CharField(required=False, allow_null=True, allow_blank=True)
