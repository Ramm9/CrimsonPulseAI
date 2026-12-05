from rest_framework import serializers
from apps.endpoints.models import Endpoint
from apps.endpoints.services import classify_endpoint_health

class StatusDistributionSerializer(serializers.Serializer):
    def to_representation(self, instance):
        return {
            '2xx': instance.status_2xx,
            '3xx': instance.status_3xx,
            '4xx': instance.status_4xx,
            '5xx': instance.status_5xx,
        }

class EndpointSerializer(serializers.ModelSerializer):
    """Formats Endpoint matching frontend Endpoint interface."""
    projectId = serializers.CharField(source='project_id', read_only=True)
    requestCount = serializers.IntegerField(source='request_count', read_only=True)
    avgLatency = serializers.FloatField(source='avg_latency', read_only=True)
    p50Latency = serializers.FloatField(source='p50_latency', read_only=True)
    p95Latency = serializers.FloatField(source='p95_latency', read_only=True)
    p99Latency = serializers.FloatField(source='p99_latency', read_only=True)
    errorRate = serializers.FloatField(source='error_rate', read_only=True)
    health = serializers.SerializerMethodField()
    lastActivity = serializers.SerializerMethodField()
    statusDistribution = serializers.SerializerMethodField()
    healthReason = serializers.SerializerMethodField()

    class Meta:
        model = Endpoint
        fields = [
            'id',
            'projectId',
            'method',
            'path',
            'requestCount',
            'avgLatency',
            'p50Latency',
            'p95Latency',
            'p99Latency',
            'errorRate',
            'health',
            'healthReason',
            'lastActivity',
            'statusDistribution',
        ]

    def get_health(self, obj) -> str:
        """Never classify an endpoint as healthy before 5 observations (unless repeated crashes)."""
        count = int(obj.request_count or 0)
        if count < 5:
            return 'critical' if int(obj.status_5xx or 0) >= 2 else 'unknown'
        return obj.health

    def get_healthReason(self, obj) -> str:
        _, reason = classify_endpoint_health(
            obj.request_count,
            obj.status_4xx,
            obj.status_5xx,
            obj.avg_latency,
        )
        return reason

    def get_lastActivity(self, obj) -> str:
        return obj.last_activity.isoformat() if obj.last_activity else obj.created_at.isoformat()

    def get_statusDistribution(self, obj) -> dict:
        return {
            '2xx': obj.status_2xx,
            '3xx': obj.status_3xx,
            '4xx': obj.status_4xx,
            '5xx': obj.status_5xx,
        }

