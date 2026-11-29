from rest_framework import serializers
from apps.telemetry.models import TelemetryEvent
from apps.telemetry.sanitizer import sanitize_headers, sanitize_query, sanitize_error_text
from common.constants import HTTP_METHODS

class TelemetryEventSerializer(serializers.ModelSerializer):
    """Formats TelemetryEvent matching frontend TelemetryEvent interface with defense-in-depth redaction."""
    eventId = serializers.CharField(source='event_id', read_only=True)
    projectId = serializers.CharField(source='project_id', read_only=True)
    projectName = serializers.CharField(source='project.name', read_only=True)
    endpoint = serializers.CharField(source='normalized_path', read_only=True)
    rawPath = serializers.CharField(source='raw_path', read_only=True)
    statusCode = serializers.IntegerField(source='status_code', read_only=True)
    responseTime = serializers.FloatField(source='response_time_ms', read_only=True)
    appVersion = serializers.CharField(source='app_version', read_only=True)
    sdkVersion = serializers.SerializerMethodField()
    error = serializers.SerializerMethodField()
    errorType = serializers.SerializerMethodField()
    clientIp = serializers.CharField(source='client_ip', read_only=True)
    userAgent = serializers.SerializerMethodField()
    requestQuery = serializers.SerializerMethodField()
    requestHeaders = serializers.SerializerMethodField()
    timestamp = serializers.DateTimeField(read_only=True)
    createdAt = serializers.DateTimeField(source='created_at', read_only=True)

    class Meta:
        model = TelemetryEvent
        fields = [
            'id',
            'eventId',
            'projectId',
            'projectName',
            'endpoint',
            'rawPath',
            'method',
            'statusCode',
            'responseTime',
            'timestamp',
            'createdAt',
            'environment',
            'appVersion',
            'sdkVersion',
            'error',
            'errorType',
            'clientIp',
            'userAgent',
            'requestQuery',
            'requestHeaders',
        ]

    def get_sdkVersion(self, obj) -> str:
        return obj.sdk_version or ''

    def get_error(self, obj) -> str:
        return sanitize_error_text(obj.error_message) if obj.error_message else ''

    def get_errorType(self, obj) -> str:
        return sanitize_error_text(obj.error_type) if obj.error_type else ''

    def get_userAgent(self, obj) -> str:
        return sanitize_error_text(obj.user_agent) if obj.user_agent else ''

    def get_requestQuery(self, obj) -> str:
        return sanitize_query(obj.request_query) if obj.request_query else ''

    def get_requestHeaders(self, obj) -> dict:
        return sanitize_headers(obj.request_headers or {})

class IngestEventItemSerializer(serializers.Serializer):
    endpoint = serializers.CharField(required=True, max_length=512)
    method = serializers.ChoiceField(choices=HTTP_METHODS, default='GET')
    statusCode = serializers.IntegerField(required=False, default=200)
    status_code = serializers.IntegerField(required=False)
    responseTime = serializers.FloatField(required=False, default=0.0)
    response_time_ms = serializers.FloatField(required=False)
    timestamp = serializers.DateTimeField(required=False)
    environment = serializers.CharField(required=False, default='production')
    appVersion = serializers.CharField(required=False, allow_blank=True, default='')
    version = serializers.CharField(required=False, allow_blank=True, default='')
    sdkVersion = serializers.CharField(required=False, allow_blank=True, default='')
    sdk_version = serializers.CharField(required=False, allow_blank=True, default='')
    error = serializers.CharField(required=False, allow_blank=True, default='')
    errorMessage = serializers.CharField(required=False, allow_blank=True, default='')
    errorType = serializers.CharField(required=False, allow_blank=True, default='')
    errorStack = serializers.CharField(required=False, allow_blank=True, default='')
    ipAddress = serializers.CharField(required=False, allow_blank=True, default='')
    client_ip = serializers.CharField(required=False, allow_blank=True, default='')
    userAgent = serializers.CharField(required=False, allow_blank=True, default='')
    requestHeaders = serializers.DictField(required=False, default=dict)
    requestQuery = serializers.CharField(required=False, allow_blank=True, default='')

