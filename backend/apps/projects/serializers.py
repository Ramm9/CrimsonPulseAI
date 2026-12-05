import re
from urllib.parse import urlparse
from rest_framework import serializers
from apps.projects.models import Project, ProjectAPIKey
from common.constants import ENVIRONMENT_CHOICES

class ProjectSerializer(serializers.ModelSerializer):
    """Formats Project payload matching frontend Project interface in types/index.ts."""
    baseUrl = serializers.URLField(source='base_url')
    endpointCount = serializers.SerializerMethodField()
    totalRequests = serializers.SerializerMethodField()
    appRequests = serializers.SerializerMethodField()
    preflightRequests = serializers.SerializerMethodField()
    errorRate = serializers.SerializerMethodField()
    clientErrorRate = serializers.SerializerMethodField()
    serverErrorRate = serializers.SerializerMethodField()
    health = serializers.SerializerMethodField()
    healthReason = serializers.SerializerMethodField()
    apiKey = serializers.SerializerMethodField()
    createdAt = serializers.DateTimeField(source='created_at', read_only=True)
    updatedAt = serializers.DateTimeField(source='updated_at', read_only=True)

    class Meta:
        model = Project
        fields = [
            'id',
            'name',
            'slug',
            'description',
            'environment',
            'baseUrl',
            'endpointCount',
            'totalRequests',
            'appRequests',
            'preflightRequests',
            'errorRate',
            'clientErrorRate',
            'serverErrorRate',
            'health',
            'healthReason',
            'apiKey',
            'createdAt',
            'updatedAt',
        ]
        read_only_fields = [
            'id',
            'slug',
            'endpointCount',
            'totalRequests',
            'appRequests',
            'preflightRequests',
            'errorRate',
            'clientErrorRate',
            'serverErrorRate',
            'health',
            'healthReason',
            'apiKey',
            'createdAt',
            'updatedAt',
        ]

    def get_endpointCount(self, obj) -> int:
        return obj.endpoints.count() if hasattr(obj, 'endpoints') else 0

    def get_totalRequests(self, obj) -> int:
        if hasattr(obj, 'telemetry_events'):
            return obj.telemetry_events.count()
        return 0

    def get_appRequests(self, obj) -> int:
        if hasattr(obj, 'telemetry_events'):
            return obj.telemetry_events.exclude(method='OPTIONS').count()
        return 0

    def get_preflightRequests(self, obj) -> int:
        if hasattr(obj, 'telemetry_events'):
            return obj.telemetry_events.filter(method='OPTIONS').count()
        return 0

    def get_errorRate(self, obj) -> float:
        if hasattr(obj, 'telemetry_events'):
            total = obj.telemetry_events.count()
            if total > 0:
                errors = obj.telemetry_events.filter(status_code__gte=400).count()
                return round((errors / total) * 100, 2)
        return 0.0

    def get_clientErrorRate(self, obj) -> float:
        if hasattr(obj, 'telemetry_events'):
            total = obj.telemetry_events.count()
            if total > 0:
                err_4xx = obj.telemetry_events.filter(status_code__gte=400, status_code__lt=500).count()
                return round((err_4xx / total) * 100, 2)
        return 0.0

    def get_serverErrorRate(self, obj) -> float:
        if hasattr(obj, 'telemetry_events'):
            total = obj.telemetry_events.count()
            if total > 0:
                err_5xx = obj.telemetry_events.filter(status_code__gte=500).count()
                return round((err_5xx / total) * 100, 2)
        return 0.0

    def get_health(self, obj) -> str:
        """
        Derives real operational health from endpoint statuses and telemetry error rates.
        Does not assume healthy when endpoints are degraded or experiencing high errors.
        """
        total = obj.telemetry_events.count() if hasattr(obj, 'telemetry_events') else 0
        if total == 0:
            return 'unknown'

        err_5xx = obj.telemetry_events.filter(status_code__gte=500).count()
        server_err_rate = (err_5xx / total) * 100 if total > 0 else 0.0
        has_critical_endpoint = obj.endpoints.filter(health='critical').exists() if hasattr(obj, 'endpoints') else False

        if server_err_rate >= 5.0 or has_critical_endpoint:
            return 'critical'

        errors = obj.telemetry_events.filter(status_code__gte=400).count()
        err_rate = (errors / total) * 100 if total > 0 else 0.0
        has_degraded_endpoint = obj.endpoints.filter(health='degraded').exists() if hasattr(obj, 'endpoints') else False

        if err_rate > 5.0 or has_degraded_endpoint:
            return 'degraded'

        return 'healthy'

    def get_healthReason(self, obj) -> str:
        total = obj.telemetry_events.count() if hasattr(obj, 'telemetry_events') else 0
        if total == 0:
            return "No telemetry recorded — baseline establishing"

        err_5xx = obj.telemetry_events.filter(status_code__gte=500).count()
        server_err_rate = round((err_5xx / total) * 100, 2)
        crit_eps = obj.endpoints.filter(health='critical').count() if hasattr(obj, 'endpoints') else 0
        deg_eps = obj.endpoints.filter(health='degraded').count() if hasattr(obj, 'endpoints') else 0

        if server_err_rate >= 5.0:
            return f"Critical — elevated server faults ({server_err_rate}% 5xx)"
        if crit_eps > 0:
            return f"Critical — {crit_eps} critical endpoint(s) detected"

        errors = obj.telemetry_events.filter(status_code__gte=400).count()
        err_rate = round((errors / total) * 100, 2)
        if err_rate > 5.0 or deg_eps > 0:
            return f"Degraded — {err_rate}% error rate ({deg_eps} degraded endpoint(s))"

        return "Operating nominally within baseline tolerances"

    def get_apiKey(self, obj) -> str:
        first_key = obj.api_keys.filter(status='active').first()
        return first_key.masked_key if first_key else 'cpk_none'

class CreateProjectSerializer(serializers.Serializer):
    name = serializers.CharField(max_length=255, required=True)
    description = serializers.CharField(required=False, allow_blank=True, default='')
    environment = serializers.ChoiceField(choices=ENVIRONMENT_CHOICES, default='production')
    baseUrl = serializers.CharField(required=True, max_length=512)

    def validate_name(self, value):
        val = value.strip()
        if len(val) < 2:
            raise serializers.ValidationError("Project name must be at least 2 characters long.")
        if len(val) > 255:
            raise serializers.ValidationError("Project name cannot exceed 255 characters.")
        return val

    def validate_baseUrl(self, value):
        val = value.strip()
        parsed = urlparse(val)
        if not parsed.scheme or parsed.scheme.lower() not in ('http', 'https'):
            raise serializers.ValidationError("Base URL must include http:// or https:// scheme.")
        if not parsed.netloc:
            raise serializers.ValidationError("Base URL must include a valid host or domain name.")
        if '@' in parsed.netloc:
            raise serializers.ValidationError("Base URL must not contain embedded user credentials.")

        env = self.initial_data.get('environment', 'production')
        # Production projects require https unless localhost/loopback
        is_loopback = parsed.hostname in ('localhost', '127.0.0.1', '::1', '0.0.0.0')
        if env == 'production' and parsed.scheme.lower() != 'https' and not is_loopback:
            raise serializers.ValidationError("Production projects must use a secure HTTPS base URL.")

        return val

class ProjectAPIKeySerializer(serializers.ModelSerializer):
    """Formats API key object matching frontend ApiKey interface."""
    key = serializers.CharField(source='masked_key', read_only=True)
    prefix = serializers.CharField(source='key_prefix', read_only=True)
    projectId = serializers.CharField(source='project_id', read_only=True)
    projectName = serializers.CharField(source='project.name', read_only=True)
    createdAt = serializers.DateTimeField(source='created_at', read_only=True)
    lastUsed = serializers.DateTimeField(source='last_used_at', read_only=True)

    class Meta:
        model = ProjectAPIKey
        fields = ['id', 'name', 'key', 'prefix', 'projectId', 'projectName', 'createdAt', 'lastUsed', 'status']
        read_only_fields = ['id', 'key', 'prefix', 'projectId', 'projectName', 'createdAt', 'lastUsed', 'status']

class GenerateKeySerializer(serializers.Serializer):
    name = serializers.CharField(max_length=255, required=True)
    projectId = serializers.CharField(required=False, allow_blank=True, allow_null=True)

