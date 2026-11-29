import pytest
import os
import tempfile
import numpy as np
import pandas as pd
from datetime import datetime, timezone, timedelta
from django.conf import settings
from rest_framework import status
from apps.accounts.models import User
from apps.organizations.models import Organization, OrganizationMembership
from apps.projects.models import Project
from apps.endpoints.models import Endpoint
from apps.telemetry.models import TelemetryEvent
from apps.anomalies.models import Anomaly, MLModelRegistry, AnomalyFeedback
from apps.anomalies.ml.constants import (
    CORE_FEATURE_NAMES,
    FEATURE_SCHEMA_VERSION,
    MODEL_STATUSES,
    DETECTOR_SOURCES,
    ANOMALY_SCORE_THRESHOLD,
)
from apps.anomalies.ml.features import (
    extract_features_from_events,
    validate_and_clean_feature_matrix,
)
from apps.anomalies.ml.data_readiness import assess_project_data_readiness
from apps.anomalies.ml.isolation_forest import CrimsonIsolationForest
from apps.anomalies.ml.training import train_isolation_forest_model
from apps.anomalies.ml.evaluation import evaluate_model_artifact, activate_model
from apps.anomalies.ml.inference import get_active_model, score_feature_vector, run_ml_inference_for_window, invalidate_model_cache
from apps.anomalies.ml.correlation import evaluate_endpoint_hybrid_anomalies
from apps.anomalies.ml.drift import evaluate_model_drift
from apps.anomalies.ml.feedback import record_anomaly_feedback, calculate_false_positive_metrics


@pytest.fixture(autouse=True)
def isolated_ml_storage_dir(monkeypatch, tmp_path):
    """Isolate test model artifacts into pytest tmp_path so repo storage/ml_models stays untouched."""
    monkeypatch.setattr(settings, 'ANOMALY_ML_MODEL_DIR', tmp_path)
    invalidate_model_cache()
    yield
    invalidate_model_cache()

@pytest.fixture
def org_and_user(db):
    user = User.objects.create_user(
        email='ml_lead@crimsonpulse.internal',
        name='ML Architect',
        password='Password123!',
        role='admin',
    )
    org = Organization.objects.create(name="ML Workspace", created_by=user)
    OrganizationMembership.objects.create(organization=org, user=user, role='owner')
    project = Project.objects.create(
        organization=org,
        name='HomeSyncAI',
        slug='homesyncai',
        environment='development',
        base_url='http://127.0.0.1:8001',
    )
    endpoint = Endpoint.objects.create(
        project=project,
        method='GET',
        path='/api/houses/',
        request_count=20,
        avg_latency=250.0,
        p95_latency=320.0,
        error_rate=0.0,
    )
    return user, org, project, endpoint

@pytest.fixture
def competitor_setup(db):
    user = User.objects.create_user(
        email='external@tenant.org',
        name='External Operator',
        password='Password123!',
        role='developer',
    )
    org = Organization.objects.create(name="Competitor Org", created_by=user)
    OrganizationMembership.objects.create(organization=org, user=user, role='owner')
    project = Project.objects.create(organization=org, name='External API', slug='external-api')
    return user, org, project

@pytest.mark.django_db
class TestMLAnomalyEngine:
    """Comprehensive test suite for the Machine Learning Anomaly Detection Engine."""

    # 1. Feature Engineering Tests
    def test_feature_engineering_aggregation_and_options_exclusion(self, org_and_user):
        user, org, project, endpoint = org_and_user
        base_time = datetime(2026, 11, 17, 10, 0, 0, tzinfo=timezone.utc)

        # Create 10 normal GET events and 5 OPTIONS events in a 5-minute window
        events = []
        for i in range(10):
            events.append(TelemetryEvent(
                project=project,
                endpoint=endpoint,
                method='GET',
                status_code=200,
                response_time_ms=100.0 + i * 10,
                timestamp=base_time + timedelta(seconds=i * 20),
            ))
        for i in range(5):
            events.append(TelemetryEvent(
                project=project,
                endpoint=endpoint,
                method='OPTIONS',
                status_code=200,
                response_time_ms=0.5,
                timestamp=base_time + timedelta(seconds=i * 15),
            ))

        features_df, metadata = extract_features_from_events(events, window_minutes=5, exclude_preflight=True)

        assert len(features_df) == 1
        row = features_df.iloc[0]
        assert row['request_count'] == 10.0  # OPTIONS strictly excluded
        assert row['status_2xx_count'] == 10.0
        assert row['status_5xx_count'] == 0.0
        assert row['overall_error_rate'] == 0.0
        assert 140.0 <= row['avg_latency_ms'] <= 150.0
        assert row['p50_latency_ms'] == 145.0
        assert row['p95_latency_ms'] >= 180.0

        # Validate columns strictly adhere to canonical schema
        assert list(features_df.columns) == CORE_FEATURE_NAMES

    # 2. Isolation Forest Model & Score Calibration Tests
    def test_isolation_forest_fitting_and_score_calibration(self):
        # Generate 40 normal baseline feature rows
        np.random.seed(42)
        normal_data = []
        for _ in range(40):
            normal_data.append({
                'request_count': float(np.random.normal(50, 5)),
                'requests_per_minute': float(np.random.normal(10, 1)),
                'unique_endpoint_count': 3.0,
                'traffic_growth_ratio': float(np.random.uniform(0.0, 0.2)),
                'traffic_drop_ratio': 0.0,
                'min_latency_ms': float(np.random.normal(110, 10)),
                'avg_latency_ms': float(np.random.normal(200, 20)),
                'p50_latency_ms': float(np.random.normal(195, 20)),
                'p95_latency_ms': float(np.random.normal(280, 25)),
                'p99_latency_ms': float(np.random.normal(320, 30)),
                'max_latency_ms': float(np.random.normal(350, 40)),
                'latency_std_dev': float(np.random.normal(30, 5)),
                'latency_iqr_ms': float(np.random.normal(55, 8)),
                'latency_ratio_to_baseline': float(np.random.normal(1.0, 0.05)),
                'status_2xx_count': float(np.random.normal(48, 5)),
                'status_4xx_count': float(np.random.choice([0, 1, 2])),
                'status_5xx_count': 0.0,
                'client_error_rate': float(np.random.uniform(0.0, 2.0)),
                'server_error_rate': 0.0,
                'overall_error_rate': float(np.random.uniform(0.0, 2.0)),
                'hour_of_day': 14.0,
                'day_of_week': 2.0,
            })
        train_df = pd.DataFrame(normal_data)

        model = CrimsonIsolationForest(contamination=0.05, random_state=42)
        model.fit(train_df)
        assert model.is_fitted
        assert model.training_sample_count == 40

        # Normal sample should not be flagged
        normal_sample = train_df.iloc[:1].copy()
        is_anom_norm, raw_dec_norm, norm_score_norm = model.score(normal_sample)
        assert not is_anom_norm[0]
        assert norm_score_norm[0] < ANOMALY_SCORE_THRESHOLD

        # Injected extreme anomaly sample (latency spike + error surge + growth)
        anom_row = train_df.iloc[0].copy()
        for col in train_df.columns:
            if 'latency' in col or 'error' in col or 'growth' in col:
                anom_row[col] = anom_row[col] * 8.0
        anom_df = pd.DataFrame([anom_row])

        is_anom_spike, raw_dec_spike, norm_score_spike = model.score(anom_df)
        assert is_anom_spike[0]
        assert norm_score_spike[0] > 0.50
        assert norm_score_spike[0] > norm_score_norm[0]
        assert raw_dec_spike[0] < 0.0  # Raw decision is negative for outliers

        # Test Explainability attribution
        explanation = model.explain_sample(anom_row)
        top_feats = [f['feature'] for f in explanation['top_contributing_features']]
        assert 'p95_latency_ms' in top_feats or 'server_error_rate' in top_feats or 'avg_latency_ms' in top_feats

    # 3. Model Serialization, SHA-256 Checksum, and Tamper Detection
    def test_model_serialization_and_checksum_verification(self):
        train_df = pd.DataFrame([{col: 10.0 for col in CORE_FEATURE_NAMES}] * 10)
        model = CrimsonIsolationForest(random_state=42).fit(train_df)

        with tempfile.TemporaryDirectory() as tmp_dir:
            artifact_file = os.path.join(tmp_dir, "test_model.joblib")
            checksum = model.save(artifact_file)
            assert os.path.exists(artifact_file)
            assert len(checksum) == 64  # SHA-256 hex length

            # Clean load with valid checksum
            loaded = CrimsonIsolationForest.load(artifact_file, expected_checksum=checksum)
            assert loaded.is_fitted
            assert loaded.training_sample_count == 10

            # Corrupted / tampered checksum should be rejected
            with pytest.raises(ValueError, match="checksum mismatch"):
                CrimsonIsolationForest.load(artifact_file, expected_checksum="invalid_tampered_hash_000000000000000000000000000000000000000000000")

    # 4. Data Readiness Audit and Training Gate
    def test_data_readiness_audit_and_training_gate_rejection(self, org_and_user):
        user, org, project, endpoint = org_and_user

        # Initially, with 0 telemetry events
        report_empty = assess_project_data_readiness(project_id=project.id)
        assert report_empty['status'] == MODEL_STATUSES['NOT_TRAINED']
        assert not report_empty['ready_for_training']

        # Add 15 events in a single 5-minute burst (1 window < 30 required)
        now = datetime.now(timezone.utc)
        for i in range(15):
            TelemetryEvent.objects.create(
                project=project,
                endpoint=endpoint,
                method='GET',
                status_code=200,
                response_time_ms=150.0,
                timestamp=now + timedelta(seconds=i * 5),
            )

        report_sparse = assess_project_data_readiness(project_id=project.id)
        assert not report_sparse['ready_for_training']
        assert report_sparse['usable_windows_count'] < 30

        # Attempt to train model: must be rejected at the readiness gate
        train_res = train_isolation_forest_model(project_id=project.id)
        assert not train_res['success']
        assert train_res['status'] in [MODEL_STATUSES['COLLECTING_DATA'], MODEL_STATUSES['INSUFFICIENT_DATA'], MODEL_STATUSES['NOT_TRAINED']]

    # 5. Model Evaluation and Activation Lifecycle
    def test_model_evaluation_and_activation(self, org_and_user):
        user, org, project, endpoint = org_and_user

        # Create a trained candidate model using synthetic feature data fixture
        synth_data = pd.DataFrame([{col: float(np.random.normal(50, 5)) for col in CORE_FEATURE_NAMES}] * 25)
        train_res = train_isolation_forest_model(
            project_id=project.id,
            environment='development',
            force_train_on_custom_df=synth_data,
            version_label='v1.0.test-candidate',
        )
        assert train_res['success']
        model_id = train_res['model_id']

        model_entry = MLModelRegistry.objects.get(id=model_id)
        assert model_entry.status == MODEL_STATUSES['TRAINED']
        assert not model_entry.is_active

        # Evaluate model artifact
        eval_res = evaluate_model_artifact(model_entry)
        assert eval_res['eligible']
        assert eval_res['status'] == MODEL_STATUSES['READY_FOR_ACTIVATION']

        # Promote to active
        act_res = activate_model(model_entry)
        assert act_res['success']
        model_entry.refresh_from_db()
        assert model_entry.is_active
        assert model_entry.status == MODEL_STATUSES['ACTIVE']

        # Verify active model is retrieved during inference
        active = get_active_model(project, 'development')
        assert active is not None
        assert active.version == 'v1.0.test-candidate'

    # 6. Hybrid Correlation and Incident Deduplication
    def test_hybrid_correlation_layer(self, org_and_user):
        user, org, project, endpoint = org_and_user

        # Set endpoint conditions that trigger rule-based error surge
        endpoint.request_count = 20
        endpoint.error_rate = 25.0
        endpoint.status_5xx = 5
        endpoint.save()

        # Run hybrid evaluation
        created = evaluate_endpoint_hybrid_anomalies(endpoint)
        assert len(created) >= 1
        anom = created[0]
        assert anom.severity == 'critical'
        assert anom.detector_source in [DETECTOR_SOURCES['RULE'], DETECTOR_SOURCES['HYBRID']]
        assert anom.related_incident is not None

        # Running evaluation again should NOT create duplicate active anomalies
        second_run = evaluate_endpoint_hybrid_anomalies(endpoint)
        assert len(second_run) == 0

    # 7. Anomaly Feedback and False Positive Metrics
    def test_anomaly_feedback_and_false_positive_calculation(self, api_client, org_and_user, competitor_setup):
        user, org, project, endpoint = org_and_user
        comp_user, comp_org, comp_proj = competitor_setup

        anomaly = Anomaly.objects.create(
            project=project,
            endpoint=endpoint,
            metric='Latency (P95)',
            baseline_value=200.0,
            observed_value=850.0,
            anomaly_score=0.88,
            model_version='cp-isolation-forest-v1.0',
            detector_source=DETECTOR_SOURCES['ML'],
            description='Severe P95 latency outlier',
            status='active',
        )

        # Before any feedback: must honestly report no feedback
        initial_fp = calculate_false_positive_metrics(project_id=project.id)
        assert not initial_fp['has_feedback']
        assert initial_fp['false_positive_rate'] is None
        assert initial_fp['message'] == 'No feedback recorded'

        # Multi-tenant isolation: Competitor cannot review this anomaly
        api_client.force_authenticate(user=comp_user)
        res_unauth = api_client.post(
            f'/api/v1/anomalies/{anomaly.id}/feedback/',
            data={'feedbackType': 'false_positive', 'reason': 'Malicious attempt'},
            format='json',
        )
        assert res_unauth.status_code in [status.HTTP_400_BAD_REQUEST, status.HTTP_403_FORBIDDEN, status.HTTP_404_NOT_FOUND]

        # Authorized user submits false positive review
        api_client.force_authenticate(user=user)
        res_review = api_client.post(
            f'/api/v1/anomalies/{anomaly.id}/feedback/',
            data={'feedbackType': 'false_positive', 'reason': 'Known load test scenario'},
            format='json',
        )
        assert res_review.status_code == status.HTTP_201_CREATED

        anomaly.refresh_from_db()
        assert anomaly.status == 'false_positive'

        # Check updated metrics
        updated_fp = calculate_false_positive_metrics(project_id=project.id)
        assert updated_fp['has_feedback']
        assert updated_fp['false_positive_count'] == 1
        assert updated_fp['false_positive_rate'] == 100.0
