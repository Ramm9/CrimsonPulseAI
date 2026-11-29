from rest_framework import serializers
from apps.anomalies.models import Anomaly, MLModelRegistry, AnomalyFeedback, MLInferenceRun
from apps.anomalies.services import synchronize_anomaly_description
from common.constants import (
    FEEDBACK_TYPE_CHOICES,
    SEVERITY_CHOICES,
)


class AnomalySerializer(serializers.ModelSerializer):
    """Formats Anomaly matching frontend Anomaly interface."""
    projectId = serializers.CharField(source='project_id', read_only=True)
    endpointId = serializers.CharField(source='endpoint_id', read_only=True)
    endpoint = serializers.CharField(source='endpoint.path', read_only=True)
    method = serializers.CharField(source='endpoint.method', read_only=True)
    environment = serializers.SerializerMethodField()
    baselineValue = serializers.FloatField(source='baseline_value')
    observedValue = serializers.FloatField(source='observed_value')
    anomalyScore = serializers.FloatField(source='anomaly_score')
    rawScore = serializers.FloatField(source='raw_score', read_only=True, allow_null=True)
    normalizedScore = serializers.FloatField(source='normalized_score', read_only=True, allow_null=True)
    mlModelId = serializers.CharField(source='ml_model_id', read_only=True, allow_null=True)
    modelVersion = serializers.CharField(source='model_version')
    detectorSource = serializers.CharField(source='detector_source', read_only=True)
    evidence = serializers.JSONField(read_only=True)
    description = serializers.SerializerMethodField()
    rawDescription = serializers.CharField(source='description', read_only=True)
    detectedAt = serializers.DateTimeField(source='detected_at')
    relatedIncidentId = serializers.CharField(source='related_incident_id', allow_null=True, required=False)
    reviewStatus = serializers.SerializerMethodField()
    latestFeedback = serializers.SerializerMethodField()

    class Meta:
        model = Anomaly
        fields = [
            'id',
            'projectId',
            'endpointId',
            'endpoint',
            'method',
            'environment',
            'severity',
            'metric',
            'baselineValue',
            'observedValue',
            'anomalyScore',
            'rawScore',
            'normalizedScore',
            'mlModelId',
            'modelVersion',
            'detectorSource',
            'evidence',
            'description',
            'rawDescription',
            'detectedAt',
            'status',
            'relatedIncidentId',
            'reviewStatus',
            'latestFeedback',
        ]

    def get_environment(self, obj) -> str:
        return obj.environment or obj.project.environment

    def get_description(self, obj) -> str:
        return synchronize_anomaly_description(obj)

    def get_reviewStatus(self, obj) -> str:
        entries = list(obj.feedback_entries.all())
        if not entries:
            return 'unreviewed'
        entries.sort(key=lambda e: e.created_at, reverse=True)
        return entries[0].feedback_type

    def get_latestFeedback(self, obj):
        entries = list(obj.feedback_entries.all())
        if not entries:
            return None
        entries.sort(key=lambda e: e.created_at, reverse=True)
        latest = entries[0]
        return {
            'id': latest.id,
            'feedbackType': latest.feedback_type,
            'reason': latest.reason,
            'userName': latest.user.name if latest.user else 'Operator',
            'createdAt': latest.created_at.isoformat(),
        }


class UpdateAnomalyStatusSerializer(serializers.Serializer):
    status = serializers.ChoiceField(choices=['active', 'acknowledged', 'resolved', 'false_positive'])


class AnomalyFeedbackSerializer(serializers.ModelSerializer):
    anomalyId = serializers.CharField(source='anomaly_id', read_only=True)
    userId = serializers.CharField(source='user_id', read_only=True, allow_null=True)
    userName = serializers.SerializerMethodField()
    feedbackType = serializers.CharField(source='feedback_type')
    severityAdjustment = serializers.CharField(source='severity_adjustment', allow_null=True, required=False)
    createdAt = serializers.DateTimeField(source='created_at', read_only=True)

    class Meta:
        model = AnomalyFeedback
        fields = [
            'id',
            'anomalyId',
            'userId',
            'userName',
            'feedbackType',
            'reason',
            'severityAdjustment',
            'createdAt',
        ]

    def get_userName(self, obj) -> str:
        return obj.user.name if obj.user else 'Operator'


class CreateFeedbackSerializer(serializers.Serializer):
    feedbackType = serializers.ChoiceField(choices=[c[0] for c in FEEDBACK_TYPE_CHOICES])
    reason = serializers.CharField(required=False, allow_blank=True, default='')
    severityAdjustment = serializers.ChoiceField(
        choices=[c[0] for c in SEVERITY_CHOICES],
        required=False,
        allow_null=True,
    )


class MLModelRegistrySerializer(serializers.ModelSerializer):
    projectId = serializers.CharField(source='project_id', read_only=True)
    projectName = serializers.CharField(source='project.name', read_only=True)
    projectSlug = serializers.CharField(source='project.slug', read_only=True)
    featureSchemaVersion = serializers.CharField(source='feature_schema_version', read_only=True)
    featureCount = serializers.SerializerMethodField()
    trainingSampleCount = serializers.IntegerField(source='training_sample_count', read_only=True)
    trainingWindowsCount = serializers.IntegerField(source='training_windows_count', read_only=True)
    trainingDurationMs = serializers.IntegerField(source='training_duration_ms', read_only=True, allow_null=True)
    datasetStartTime = serializers.DateTimeField(source='dataset_start_time', read_only=True, allow_null=True)
    datasetEndTime = serializers.DateTimeField(source='dataset_end_time', read_only=True, allow_null=True)
    trainedAt = serializers.DateTimeField(source='trained_at', read_only=True, allow_null=True)
    evaluatedAt = serializers.DateTimeField(source='evaluated_at', read_only=True, allow_null=True)
    activatedAt = serializers.DateTimeField(source='activated_at', read_only=True, allow_null=True)
    evaluationSummary = serializers.JSONField(source='evaluation_summary', read_only=True)
    artifactChecksumShort = serializers.SerializerMethodField()
    isActive = serializers.BooleanField(source='is_active', read_only=True)
    createdAt = serializers.DateTimeField(source='created_at', read_only=True)

    class Meta:
        model = MLModelRegistry
        fields = [
            'id',
            'projectId',
            'projectName',
            'projectSlug',
            'name',
            'version',
            'algorithm',
            'environment',
            'status',
            'featureSchemaVersion',
            'featureCount',
            'trainingSampleCount',
            'trainingWindowsCount',
            'trainingDurationMs',
            'datasetStartTime',
            'datasetEndTime',
            'trainedAt',
            'evaluatedAt',
            'activatedAt',
            'hyperparameters',
            'metrics',
            'evaluationSummary',
            'artifactChecksumShort',
            'isActive',
            'createdAt',
        ]

    def get_featureCount(self, obj) -> int:
        return len(obj.feature_names or [])

    def get_artifactChecksumShort(self, obj) -> str:
        return obj.artifact_checksum[:16] if obj.artifact_checksum else ''


class MLInferenceRunSerializer(serializers.ModelSerializer):
    projectId = serializers.CharField(source='project_id', read_only=True)
    projectName = serializers.CharField(source='project.name', read_only=True)
    modelId = serializers.CharField(source='model_id', read_only=True, allow_null=True)
    modelVersion = serializers.CharField(source='model_version', read_only=True)
    windowMinutes = serializers.IntegerField(source='window_minutes', read_only=True)
    observationWindowStart = serializers.DateTimeField(source='observation_window_start', read_only=True, allow_null=True)
    observationWindowEnd = serializers.DateTimeField(source='observation_window_end', read_only=True, allow_null=True)
    windowsEvaluated = serializers.IntegerField(source='windows_evaluated', read_only=True)
    anomaliesDetected = serializers.IntegerField(source='anomalies_detected', read_only=True)
    anomalyScore = serializers.FloatField(source='anomaly_score', read_only=True, allow_null=True)
    rawScore = serializers.FloatField(source='raw_score', read_only=True, allow_null=True)
    isAnomaly = serializers.BooleanField(source='is_anomaly', read_only=True)
    detectionStatus = serializers.CharField(source='detection_status', read_only=True)
    featureValues = serializers.JSONField(source='feature_values', read_only=True)
    anomalyId = serializers.CharField(source='anomaly_id', read_only=True, allow_null=True)
    errorMessage = serializers.CharField(source='error_message', read_only=True)
    executionSource = serializers.CharField(source='execution_source', read_only=True)
    executedAt = serializers.DateTimeField(source='executed_at', read_only=True)

    class Meta:
        model = MLInferenceRun
        fields = [
            'id',
            'projectId',
            'projectName',
            'environment',
            'modelId',
            'modelVersion',
            'windowMinutes',
            'observationWindowStart',
            'observationWindowEnd',
            'windowsEvaluated',
            'anomaliesDetected',
            'anomalyScore',
            'rawScore',
            'isAnomaly',
            'detectionStatus',
            'featureValues',
            'anomalyId',
            'message',
            'errorMessage',
            'executionSource',
            'executedAt',
        ]


class TrainModelRequestSerializer(serializers.Serializer):
    projectId = serializers.CharField(required=False)
    environment = serializers.CharField(default='development')
    contamination = serializers.FloatField(default=0.05, min_value=0.001, max_value=0.5)
    windowMinutes = serializers.IntegerField(default=5, min_value=1, max_value=60)
    nEstimators = serializers.IntegerField(default=100, min_value=10, max_value=500)
    modelVersion = serializers.CharField(required=False, allow_null=True, allow_blank=True)


class InferRequestSerializer(serializers.Serializer):
    projectId = serializers.CharField(required=False)
    environment = serializers.CharField(default='development')
    windowMinutes = serializers.IntegerField(default=5, min_value=1, max_value=60)
    force = serializers.BooleanField(default=False)
    persistAnomalies = serializers.BooleanField(default=True)
