from django.db import models
from django.utils import timezone
from apps.projects.models import Project
from apps.endpoints.models import Endpoint
from apps.incidents.models import Incident
from common.utils import generate_id
from common.constants import (
    SEVERITY_CHOICES,
    SEVERITY_MEDIUM,
    ANOMALY_STATUS_CHOICES,
    ANOMALY_STATUS_ACTIVE,
    ENVIRONMENT_CHOICES,
    MODEL_STATUS_CHOICES,
    MODEL_STATUS_NOT_TRAINED,
    FEEDBACK_TYPE_CHOICES,
    DETECTOR_SOURCE_RULE,
)


def default_anomaly_id() -> str:
    return generate_id('anom')


def default_ml_model_id() -> str:
    return generate_id('mlmod')


def default_feedback_id() -> str:
    return generate_id('fb')


def default_inference_run_id() -> str:
    return generate_id('infrun')


class Anomaly(models.Model):
    id = models.CharField(
        max_length=64,
        primary_key=True,
        default=default_anomaly_id,
        editable=False,
    )
    project = models.ForeignKey(
        Project,
        on_delete=models.CASCADE,
        related_name='anomalies',
    )
    endpoint = models.ForeignKey(
        Endpoint,
        on_delete=models.CASCADE,
        related_name='anomalies',
    )
    related_incident = models.ForeignKey(
        Incident,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='anomalies',
    )
    ml_model = models.ForeignKey(
        'anomalies.MLModelRegistry',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='detected_anomalies',
    )
    environment = models.CharField(
        max_length=32,
        choices=ENVIRONMENT_CHOICES,
        blank=True,
        default='',
    )
    severity = models.CharField(
        max_length=32,
        choices=SEVERITY_CHOICES,
        default=SEVERITY_MEDIUM,
    )
    status = models.CharField(
        max_length=32,
        choices=ANOMALY_STATUS_CHOICES,
        default=ANOMALY_STATUS_ACTIVE,
    )
    metric = models.CharField(max_length=64)  # e.g. 'Latency (P95)', 'Error Rate', 'Multidimensional Outlier'
    baseline_value = models.FloatField(default=0.0)
    observed_value = models.FloatField(default=0.0)
    anomaly_score = models.FloatField(default=0.0)  # 0.0 - 1.0 (calibrated outlier distance)
    raw_score = models.FloatField(null=True, blank=True)  # Raw decision_function value from IsolationForest
    normalized_score = models.FloatField(null=True, blank=True)  # Calibrated 0.0 - 1.0 score
    model_version = models.CharField(max_length=64, default=DETECTOR_SOURCE_RULE)
    detector_source = models.CharField(max_length=64, default=DETECTOR_SOURCE_RULE)
    description = models.TextField()
    evidence = models.JSONField(default=dict, blank=True)  # Contributing features, deviations, baseline values
    detected_at = models.DateTimeField(default=timezone.now)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = 'cp_anomalies'
        verbose_name = 'Anomaly'
        verbose_name_plural = 'Anomalies'
        ordering = ['-detected_at']
        indexes = [
            models.Index(fields=['project', 'status', '-detected_at']),
            models.Index(fields=['project', '-detected_at']),
            models.Index(fields=['project', 'detector_source', '-detected_at']),
            models.Index(fields=['endpoint', 'metric', 'status']),
        ]

    def __str__(self):
        return f"{self.endpoint.method} {self.endpoint.path} - {self.metric} ({self.severity}) [{self.anomaly_score}]"


class MLModelRegistry(models.Model):
    """
    Tracks trained ML anomaly detection models, their hyperparameters, validation
    metrics, artifact checksums, and lifecycle status.
    """
    id = models.CharField(
        max_length=64,
        primary_key=True,
        default=default_ml_model_id,
        editable=False,
    )
    project = models.ForeignKey(
        Project,
        on_delete=models.CASCADE,
        related_name='ml_models',
    )
    name = models.CharField(max_length=128, default='cp-isolation-forest')
    version = models.CharField(max_length=64, default='v1.0.0')
    algorithm = models.CharField(max_length=64, default='IsolationForest')
    environment = models.CharField(max_length=32, choices=ENVIRONMENT_CHOICES, default='development')
    status = models.CharField(
        max_length=32,
        choices=MODEL_STATUS_CHOICES,
        default=MODEL_STATUS_NOT_TRAINED,
    )
    feature_schema_version = models.CharField(max_length=32, default='v1.0')
    feature_names = models.JSONField(default=list, blank=True)
    training_sample_count = models.IntegerField(default=0)
    training_windows_count = models.IntegerField(default=0)
    training_duration_ms = models.IntegerField(null=True, blank=True)
    dataset_start_time = models.DateTimeField(null=True, blank=True)
    dataset_end_time = models.DateTimeField(null=True, blank=True)
    trained_at = models.DateTimeField(null=True, blank=True)
    evaluated_at = models.DateTimeField(null=True, blank=True)
    activated_at = models.DateTimeField(null=True, blank=True)
    hyperparameters = models.JSONField(default=dict, blank=True)
    metrics = models.JSONField(default=dict, blank=True)
    evaluation_summary = models.JSONField(default=dict, blank=True)
    artifact_path = models.CharField(max_length=512, blank=True, default='')
    artifact_checksum = models.CharField(max_length=128, blank=True, default='')
    is_active = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = 'cp_ml_models'
        verbose_name = 'ML Model'
        verbose_name_plural = 'ML Models'
        ordering = ['-created_at']
        indexes = [
            models.Index(fields=['project', 'environment', 'is_active']),
        ]

    def __str__(self):
        return f"{self.name}:{self.version} [{self.project.name} - {self.environment}] ({self.status})"


class MLInferenceRun(models.Model):
    """
    Auditable execution record for ML anomaly detection runs, storing project/env
    isolation context, observation window boundaries, extracted feature vector,
    detector scores, and deduplicated status outcome.
    """
    id = models.CharField(
        max_length=64,
        primary_key=True,
        default=default_inference_run_id,
        editable=False,
    )
    project = models.ForeignKey(
        Project,
        on_delete=models.CASCADE,
        related_name='ml_inference_runs',
    )
    environment = models.CharField(max_length=32, choices=ENVIRONMENT_CHOICES, default='development')
    model = models.ForeignKey(
        MLModelRegistry,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='inference_runs',
    )
    model_version = models.CharField(max_length=64, blank=True, default='')
    window_minutes = models.IntegerField(default=5)
    observation_window_start = models.DateTimeField(null=True, blank=True)
    observation_window_end = models.DateTimeField(null=True, blank=True)
    windows_evaluated = models.IntegerField(default=0)
    anomalies_detected = models.IntegerField(default=0)
    anomaly_score = models.FloatField(null=True, blank=True)
    raw_score = models.FloatField(null=True, blank=True)
    is_anomaly = models.BooleanField(default=False)
    detection_status = models.CharField(max_length=64, db_index=True)
    feature_values = models.JSONField(default=dict, blank=True)
    anomaly = models.ForeignKey(
        Anomaly,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='inference_runs',
    )
    message = models.TextField(blank=True, default='')
    error_message = models.TextField(blank=True, default='')
    execution_source = models.CharField(max_length=32, default='manual')
    executed_at = models.DateTimeField(default=timezone.now, db_index=True)

    class Meta:
        db_table = 'cp_ml_inference_runs'
        verbose_name = 'ML Inference Run'
        verbose_name_plural = 'ML Inference Runs'
        ordering = ['-executed_at']
        indexes = [
            models.Index(fields=['project', 'environment', '-executed_at']),
            models.Index(fields=['project', 'environment', 'model', 'observation_window_start']),
        ]

    def __str__(self):
        return f"Infer [{self.project.slug}:{self.environment}] {self.detection_status} ({self.model_version or 'none'})"


class AnomalyFeedback(models.Model):
    """
    Human review feedback on detected anomalies for false-positive tracking,
    model evaluation, and progressive retraining validation.
    """
    id = models.CharField(
        max_length=64,
        primary_key=True,
        default=default_feedback_id,
        editable=False,
    )
    anomaly = models.ForeignKey(
        Anomaly,
        on_delete=models.CASCADE,
        related_name='feedback_entries',
    )
    user = models.ForeignKey(
        'accounts.User',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='anomaly_feedback',
    )
    feedback_type = models.CharField(
        max_length=32,
        choices=FEEDBACK_TYPE_CHOICES,
    )
    reason = models.TextField(blank=True, default='')
    severity_adjustment = models.CharField(
        max_length=32,
        choices=SEVERITY_CHOICES,
        null=True,
        blank=True,
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = 'cp_anomaly_feedback'
        verbose_name = 'Anomaly Feedback'
        verbose_name_plural = 'Anomaly Feedback'
        ordering = ['-created_at']

    def __str__(self):
        return f"Feedback on {self.anomaly_id}: {self.feedback_type}"
