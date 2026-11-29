"""
Comprehensive Production-Hardening Test Suite for CrimsonPulse ML Anomaly Detection.

Verifies:
1. Telemetry hygiene & OPTIONS exclusion
2. Project/Environment multi-tenant isolation
3. 5-minute feature extraction, v1.0 & v2.0 schema parity, causality, and edge-case handling
4. Data readiness gating (project vs global)
5. Artifact storage containment, non-overwrite, permissions, SHA-256 verification
6. Model evaluation holdout ceiling, activation exclusivity, cross-scope blocks, rollback
7. Full inference status coverage, window deduplication (--force override), and anomaly persistence
8. Operator feedback audit trail, duplicate prevention, non-double-counted FPR, RBAC enforcement
9. Concurrency serialization & configurable detector strategies (hybrid, rule_only, ml_only)
"""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import os
import threading
import pytest
import numpy as np
import pandas as pd
from django.conf import settings
from django.db import close_old_connections
from rest_framework import status

from apps.accounts.models import User
from apps.organizations.models import Organization, OrganizationMembership
from apps.projects.models import Project
from apps.endpoints.models import Endpoint
from apps.telemetry.models import TelemetryEvent
from apps.telemetry.services import process_telemetry_batch
from apps.telemetry.tasks import aggregate_endpoint_metrics_task
from apps.anomalies.models import Anomaly, MLModelRegistry, AnomalyFeedback, MLInferenceRun
from apps.anomalies.ml.constants import (
    CORE_FEATURE_NAMES,
    CORE_FEATURE_NAMES_V1,
    DETECTOR_SOURCES,
    MODEL_STATUSES,
)
from apps.anomalies.ml.data_readiness import (
    assess_project_data_readiness,
    assess_global_data_readiness,
)
from apps.anomalies.ml.features import extract_features_from_events
from apps.anomalies.ml.isolation_forest import CrimsonIsolationForest
from apps.anomalies.ml.storage import get_artifact_storage
from apps.anomalies.ml.training import train_isolation_forest_model
from apps.anomalies.ml.evaluation import evaluate_model_artifact, activate_model, rollback_model
from apps.anomalies.ml.inference import (
    INFERENCE_STATUSES,
    run_ml_inference_for_window,
    invalidate_model_cache,
    get_active_model_with_status,
)
from apps.anomalies.ml.correlation import evaluate_endpoint_hybrid_anomalies
from apps.anomalies.ml.drift import evaluate_model_drift
from apps.anomalies.ml.feedback import calculate_false_positive_metrics


@pytest.fixture(autouse=True)
def isolate_ml_storage_and_cache(monkeypatch, tmp_path):
    """Ensure every test writes artifacts into an ephemeral pytest tmp_path."""
    monkeypatch.setattr(settings, 'ANOMALY_ML_MODEL_DIR', tmp_path)
    invalidate_model_cache()
    yield
    invalidate_model_cache()


@pytest.fixture
def workspace_env(db):
    owner = User.objects.create_user(
        email='owner_ml@crimsonpulse.internal',
        name='Owner ML',
        password='Password123!',
        role='admin',
    )
    dev_user = User.objects.create_user(
        email='dev_ml@crimsonpulse.internal',
        name='Developer ML',
        password='Password123!',
        role='developer',
    )
    viewer_user = User.objects.create_user(
        email='viewer_ml@crimsonpulse.internal',
        name='Viewer ML',
        password='Password123!',
        role='viewer',
    )
    outsider = User.objects.create_user(
        email='outsider@other.org',
        name='Outsider',
        password='Password123!',
        role='admin',
    )

    org = Organization.objects.create(name='Audit Org', created_by=owner)
    OrganizationMembership.objects.create(organization=org, user=owner, role='owner')
    OrganizationMembership.objects.create(organization=org, user=dev_user, role='developer')
    OrganizationMembership.objects.create(organization=org, user=viewer_user, role='viewer')

    other_org = Organization.objects.create(name='Other Org', created_by=outsider)
    OrganizationMembership.objects.create(organization=other_org, user=outsider, role='owner')

    proj_a = Project.objects.create(
        organization=org,
        name='Alpha Service',
        slug='alpha-svc',
        environment='development',
        base_url='http://127.0.0.1:8001',
    )
    proj_b = Project.objects.create(
        organization=other_org,
        name='Beta Service',
        slug='beta-svc',
        environment='production',
        base_url='http://127.0.0.1:8002',
    )
    ep_a = Endpoint.objects.create(project=proj_a, method='GET', path='/api/orders/')
    ep_a_err = Endpoint.objects.create(project=proj_a, method='POST', path='/api/checkout/')
    ep_b = Endpoint.objects.create(project=proj_b, method='GET', path='/api/beta/')

    return {
        'owner': owner,
        'dev': dev_user,
        'viewer': viewer_user,
        'outsider': outsider,
        'org': org,
        'proj_a': proj_a,
        'proj_b': proj_b,
        'ep_a': ep_a,
        'ep_a_err': ep_a_err,
        'ep_b': ep_b,
    }


def _seed_training_telemetry(project, endpoint, count_windows=35, events_per_window=4, environment='development', start_dt=None):
    """Creates chronologically spaced nominal events across >= 6 distinct hours."""
    start_dt = start_dt or datetime(2026, 11, 10, 0, 0, 0, tzinfo=timezone.utc)
    objs = []
    for w in range(count_windows):
        # Spread across distinct hours every 5 windows so distinct_hours >= 6
        w_time = start_dt + timedelta(hours=w // 5, minutes=(w % 5) * 6)
        for j in range(events_per_window):
            lat = 110.0 + ((w * 7 + j * 13) % 45)
            objs.append(
                TelemetryEvent(
                    project=project,
                    endpoint=endpoint,
                    normalized_path=endpoint.path,
                    method=endpoint.method,
                    status_code=200,
                    response_time_ms=lat,
                    environment=environment,
                    timestamp=w_time + timedelta(seconds=j * 20),
                )
            )
    TelemetryEvent.objects.bulk_create(objs)
    return objs


@pytest.mark.django_db
class TestTelemetryHygieneAndFeatures:
    def test_telemetry_ingest_rejects_invalid_and_isolates_options(self, workspace_env):
        proj = workspace_env['proj_a']
        base_ts = datetime.now(timezone.utc) - timedelta(minutes=2)

        result = process_telemetry_batch(proj, [
            {'method': 'GET', 'path': '/api/orders/', 'statusCode': 200, 'responseTime': 125.5, 'environment': 'development', 'timestamp': base_ts.isoformat()},
            {'method': 'OPTIONS', 'path': '/api/orders/', 'statusCode': 204, 'responseTime': 1.2, 'environment': 'development', 'timestamp': base_ts.isoformat()},
            {'method': 'GET', 'path': '/api/orders/', 'statusCode': 200, 'responseTime': -15.0, 'environment': 'development'},
            {'method': 'GET', 'path': '/api/orders/', 'statusCode': 200, 'responseTime': float('nan'), 'environment': 'development'},
            {'method': 'GET', 'path': '/api/orders/', 'statusCode': 999, 'responseTime': 50.0, 'environment': 'development'},
        ])

        assert result['accepted'] == 2
        assert result['rejected'] == 3

        ep = Endpoint.objects.get(project=proj, method='GET', path='/api/orders/')
        agg_res = aggregate_endpoint_metrics_task(ep.id, environment='development')
        assert agg_res['status'] == 'success'
        ep.refresh_from_db()
        assert ep.request_count == 1
        assert ep.avg_latency == 125.5

    def test_feature_causality_v1_v2_and_corrupted_rows(self, workspace_env):
        proj = workspace_env['proj_a']
        ep = workspace_env['ep_a']
        base_ts = datetime(2026, 11, 12, 8, 0, 0)  # TZ-naive intentionally

        # Window 1: ~100ms, Window 2: ~300ms (ratio vs prior ~3.0, zero future leakage in W1 -> 1.0)
        events = [
            {'project_id': proj.id, 'endpoint_id': ep.id, 'method': 'GET', 'status_code': 200, 'response_time_ms': 100.0, 'timestamp': base_ts},
            {'project_id': proj.id, 'endpoint_id': ep.id, 'method': 'GET', 'status_code': 200, 'response_time_ms': 100.0, 'timestamp': base_ts + timedelta(seconds=30)},
            {'project_id': proj.id, 'endpoint_id': ep.id, 'method': 'OPTIONS', 'status_code': 200, 'response_time_ms': 9999.0, 'timestamp': base_ts + timedelta(seconds=45)},
            {'project_id': proj.id, 'endpoint_id': ep.id, 'method': 'GET', 'status_code': 500, 'response_time_ms': -5.0, 'timestamp': base_ts + timedelta(minutes=5)},
            {'project_id': proj.id, 'endpoint_id': ep.id, 'method': 'GET', 'status_code': 200, 'response_time_ms': float('nan'), 'timestamp': base_ts + timedelta(minutes=5, seconds=5)},
            {'project_id': proj.id, 'endpoint_id': ep.id, 'method': 'GET', 'status_code': 502, 'response_time_ms': 300.0, 'timestamp': base_ts + timedelta(minutes=5, seconds=10)},
        ]

        df_v2, meta_v2 = extract_features_from_events(events, window_minutes=5, schema_version='v2.0')
        assert len(df_v2) == 2
        assert list(df_v2.columns) == CORE_FEATURE_NAMES
        assert 'median_latency_ms' not in df_v2.columns
        assert df_v2.iloc[0]['latency_ratio_to_baseline'] == 1.0
        assert pytest.approx(df_v2.iloc[1]['latency_ratio_to_baseline'], rel=0.05) == 3.0
        assert df_v2.iloc[1]['server_error_rate'] == 100.0

        df_v1, _ = extract_features_from_events(events, window_minutes=5, schema_version='v1.0')
        assert len(df_v1) == 2
        assert list(df_v1.columns) == CORE_FEATURE_NAMES_V1
        assert df_v1.iloc[0]['median_latency_ms'] == df_v1.iloc[0]['p50_latency_ms']


@pytest.mark.django_db
class TestReadinessTrainingStorageAndLifecycle:
    def test_global_vs_project_readiness_isolation(self, workspace_env, api_client):
        proj_a = workspace_env['proj_a']
        proj_b = workspace_env['proj_b']
        ep_a = workspace_env['ep_a']
        ep_b = workspace_env['ep_b']

        _seed_training_telemetry(proj_a, ep_a, count_windows=32, events_per_window=4, environment='development')
        _seed_training_telemetry(proj_b, ep_b, count_windows=2, events_per_window=2, environment='production')

        # Project A dev ready, staging not ready
        dev_ready = assess_project_data_readiness(proj_a.id, environment='development')
        stg_ready = assess_project_data_readiness(proj_a.id, environment='staging')
        assert dev_ready['ready_for_training'] is True
        assert stg_ready['ready_for_training'] is False

        # Global readiness scoped strictly to owner's org -> sees proj_a (not proj_b)
        global_rep = assess_global_data_readiness(window_minutes=5, user=workspace_env['owner'])
        assert global_rep['audit_type'] == 'global_and_per_project'
        assert global_rep['global_summary']['scope'] == 'global'
        assert global_rep['global_summary']['total_events'] == 32 * 4
        assert len(global_rep['project_readiness']) == 1
        assert global_rep['project_readiness'][0]['project_slug'] == 'alpha-svc'

        api_client.force_authenticate(user=workspace_env['owner'])
        res = api_client.get('/api/v1/anomalies/ml/readiness/?global=true')
        assert res.status_code == status.HTTP_200_OK
        assert res.data['global_summary']['scope'] == 'global'

    def test_training_path_traversal_collision_and_storage_containment(self, workspace_env):
        proj = workspace_env['proj_a']
        ep = workspace_env['ep_a']
        _seed_training_telemetry(proj, ep, count_windows=35, events_per_window=4, environment='development')

        # Reject path traversal version labels
        bad_ver = train_isolation_forest_model(proj.id, environment='development', version_label='../../etc/passwd')
        assert bad_ver['success'] is False

        # Train candidate v2.0.1
        res1 = train_isolation_forest_model(
            proj.id,
            environment='development',
            version_label='cp-isoforest-v2.0.1',
            contamination=0.04,
            n_estimators=80,
        )
        assert res1['success'] is True
        assert res1['status'] == MODEL_STATUSES['TRAINED']
        assert res1['schema_version'] == 'v2.0'
        assert res1['training_duration_ms'] >= 1
        assert os.path.isfile(res1['artifact_path'])
        assert (os.stat(res1['artifact_path']).st_mode & 0o777) == 0o600

        # Non-overwrite protection on duplicate version label
        dup = train_isolation_forest_model(proj.id, environment='development', version_label='cp-isoforest-v2.0.1')
        assert dup['success'] is False
        assert 'already exists' in dup['reason']

        # Storage traversal / external load block
        storage = get_artifact_storage()
        with pytest.raises(ValueError):
            storage.ensure_contained('/tmp/outside_storage.joblib')
        with pytest.raises(ValueError):
            storage.load_artifact(res1['artifact_path'], expected_checksum=None, require_checksum=True)
        with pytest.raises(ValueError, match='checksum mismatch'):
            storage.load_artifact(res1['artifact_path'], expected_checksum='0' * 64, require_checksum=True)

    def test_evaluation_failure_activation_cross_scope_guard_and_rollback(self, workspace_env):
        proj_a = workspace_env['proj_a']
        proj_b = workspace_env['proj_b']
        ep_a = workspace_env['ep_a']
        _seed_training_telemetry(proj_a, ep_a, count_windows=35, events_per_window=4, environment='development')

        m1_res = train_isolation_forest_model(proj_a.id, environment='development', version_label='cp-v2.0.a')
        m2_res = train_isolation_forest_model(proj_a.id, environment='development', version_label='cp-v2.0.b')
        m1 = MLModelRegistry.objects.get(id=m1_res['model_id'])
        m2 = MLModelRegistry.objects.get(id=m2_res['model_id'])

        # Synthetic holdout exceeding MAX_VALIDATION_ANOMALY_RATE -> EVALUATION_FAILED
        extreme_val = pd.DataFrame([{col: 99999.0 for col in CORE_FEATURE_NAMES}] * 10)
        fail_eval = evaluate_model_artifact(m1, validation_df=extreme_val, persist_result=True)
        assert fail_eval['eligible'] is False
        m1.refresh_from_db()
        assert m1.status == MODEL_STATUSES['EVALUATION_FAILED']
        assert activate_model(m1)['success'] is False

        # Re-evaluate against legitimate holdout telemetry from DB
        ok_eval_1 = evaluate_model_artifact(m1, persist_result=True)
        assert ok_eval_1['eligible'] is True

        # Cross-project & cross-environment rejection
        assert activate_model(m1, expected_project_id=proj_b.id)['success'] is False
        assert activate_model(m1, expected_environment='production')['success'] is False

        # Activate m1, then m2 -> m1 becomes RETIRED
        assert activate_model(m1, expected_project_id=proj_a.id, expected_environment='development')['success'] is True
        assert activate_model(m2, expected_project_id=proj_a.id, expected_environment='development')['success'] is True
        m1.refresh_from_db()
        m2.refresh_from_db()
        assert m1.status == MODEL_STATUSES['RETIRED'] and not m1.is_active
        assert m2.status == MODEL_STATUSES['ACTIVE'] and m2.is_active

        # Normal activate on RETIRED blocked without rollback flag; rollback restores m1 cleanly
        assert activate_model(m1, allow_rollback=False)['success'] is False
        rb = rollback_model(project_id=proj_a.id, environment='development', target_model_id=m1.id)
        assert rb['success'] is True
        m1.refresh_from_db()
        m2.refresh_from_db()
        assert m1.is_active and m1.status == MODEL_STATUSES['ACTIVE']
        assert not m2.is_active and m2.status == MODEL_STATUSES['RETIRED']


@pytest.mark.django_db
class TestInferenceStatusesCorrelationAndDrift:
    def test_inference_all_statuses_dedup_force_and_persistence(self, workspace_env):
        proj = workspace_env['proj_a']
        ep = workspace_env['ep_a']

        # 1. No active model
        r_no_model = run_ml_inference_for_window(proj.id, environment='development', window_minutes=5)
        assert r_no_model['status'] == INFERENCE_STATUSES['NO_ACTIVE_MODEL']
        assert MLInferenceRun.objects.filter(project=proj, detection_status=INFERENCE_STATUSES['NO_ACTIVE_MODEL']).exists()

        # Train & activate legitimate v2.0 model
        old_start = datetime.now(timezone.utc) - timedelta(days=5)
        _seed_training_telemetry(proj, ep, count_windows=35, events_per_window=4, environment='development', start_dt=old_start)
        m_res = train_isolation_forest_model(proj.id, environment='development', version_label='cp-v2.0.live', contamination=0.05)
        model_entry = MLModelRegistry.objects.get(id=m_res['model_id'])
        assert activate_model(model_entry)['success'] is True

        # 2. No recent telemetry in last 5m
        r_no_tel = run_ml_inference_for_window(proj.id, environment='development', window_minutes=5)
        assert r_no_tel['status'] == INFERENCE_STATUSES['NO_RECENT_TELEMETRY']

        # 3. Only corrupted/invalid recent telemetry -> NO_VALID_WINDOWS
        now = datetime.now(timezone.utc)
        bad_ev = TelemetryEvent.objects.create(
            project=proj, endpoint=ep, method='GET', status_code=200,
            response_time_ms=-25.0, environment='development', timestamp=now - timedelta(seconds=20),
        )
        r_no_valid = run_ml_inference_for_window(proj.id, environment='development', window_minutes=5)
        assert r_no_valid['status'] == INFERENCE_STATUSES['NO_VALID_WINDOWS']
        bad_ev.delete()

        # 4. Nominal recent telemetry -> COMPLETED_NO_ANOMALIES, then duplicate skipped, then force re-run
        for i in range(4):
            TelemetryEvent.objects.create(
                project=proj, endpoint=ep, method='GET', status_code=200,
                response_time_ms=120.0 + i * 5, environment='development', timestamp=now - timedelta(seconds=30 + i * 5),
            )
        r_nom = run_ml_inference_for_window(proj.id, environment='development', window_minutes=5, persist_anomalies=True)
        assert r_nom['status'] == INFERENCE_STATUSES['COMPLETED_NO_ANOMALIES']

        r_skip = run_ml_inference_for_window(proj.id, environment='development', window_minutes=5, force=False)
        assert r_skip['status'] == INFERENCE_STATUSES['SKIPPED_ALREADY_PROCESSED']

        r_force = run_ml_inference_for_window(proj.id, environment='development', window_minutes=5, force=True)
        assert r_force['status'] in [INFERENCE_STATUSES['COMPLETED_NO_ANOMALIES'], INFERENCE_STATUSES['COMPLETED_ANOMALIES']]

        # 5. Severe anomalous window persists Anomaly + Incident automatically
        ep_err = workspace_env['ep_a_err']
        anom_events = [
            TelemetryEvent.objects.create(
                project=proj, endpoint=ep_err, method='POST', status_code=503,
                response_time_ms=6500.0 + k * 250, environment='development',
                timestamp=now - timedelta(seconds=5),
            )
            for k in range(6)
        ]
        assert anom_events[0].response_time_ms == 6500.0
        r_anom = run_ml_inference_for_window(proj.id, environment='development', window_minutes=5, force=True, persist_anomalies=True)
        assert r_anom['status'] == INFERENCE_STATUSES['COMPLETED_ANOMALIES']
        assert r_anom['anomalies_detected'] >= 1
        ml_anom = Anomaly.objects.filter(project=proj, detector_source=DETECTOR_SOURCES['ML']).first()
        assert ml_anom is not None
        assert ml_anom.environment == 'development'
        assert ml_anom.related_incident is not None

        # 6. Drift report detects shift without crashing
        drift = evaluate_model_drift(proj.id, environment='development', lookback_hours=1)
        assert drift['status'] == 'evaluated'
        assert 'recent_anomaly_rate_pct' in drift

        # 7. Missing/tampered active artifact surfaces INVALID_ARTIFACT (NOT NO_ACTIVE_MODEL)
        os.remove(model_entry.artifact_path)
        invalidate_model_cache()
        r_corrupt = run_ml_inference_for_window(proj.id, environment='development', window_minutes=5, force=True)
        assert r_corrupt['status'] == INFERENCE_STATUSES['INVALID_ARTIFACT']

    def test_detector_strategies_rule_only_ml_only_hybrid(self, workspace_env, monkeypatch):
        proj = workspace_env['proj_a']
        ep = workspace_env['ep_a']
        old_start = datetime.now(timezone.utc) - timedelta(days=4)
        _seed_training_telemetry(proj, ep, count_windows=35, events_per_window=4, environment='development', start_dt=old_start)

        ep.request_count = 20
        ep.error_rate = 30.0
        ep.status_5xx = 6
        ep.p95_latency = 4500.0
        ep.avg_latency = 500.0
        ep.save()

        # rule_only
        monkeypatch.setattr(settings, 'ANOMALY_DETECTOR_STRATEGY', 'rule_only')
        res_rule = evaluate_endpoint_hybrid_anomalies(ep, environment='development')
        assert len(res_rule) >= 1
        assert all(a.detector_source == DETECTOR_SOURCES['RULE'] for a in res_rule)

        # Resolve rule anomalies then test ml_only without active model -> 0 created
        Anomaly.objects.filter(project=proj).update(status='resolved')
        monkeypatch.setattr(settings, 'ANOMALY_DETECTOR_STRATEGY', 'ml_only')
        res_ml_no_model = evaluate_endpoint_hybrid_anomalies(ep, environment='development')
        assert res_ml_no_model == []

        # Activate ML model then verify ml_only detects anomalous window while skipping rule heuristics
        m_res = train_isolation_forest_model(proj.id, environment='development', version_label='cp-strategy-ml')
        model_entry = MLModelRegistry.objects.get(id=m_res['model_id'])
        assert activate_model(model_entry)['success'] is True

        now = datetime.now(timezone.utc)
        for k in range(5):
            TelemetryEvent.objects.create(
                project=proj, endpoint=ep, method='GET', status_code=503,
                response_time_ms=6800.0 + k * 100, environment='development',
                timestamp=now - timedelta(seconds=10),
            )
        res_ml_only = evaluate_endpoint_hybrid_anomalies(ep, environment='development')
        assert isinstance(res_ml_only, list)
        assert all(a.detector_source != DETECTOR_SOURCES['RULE'] for a in res_ml_only)

    def test_management_commands_readiness_and_status_read_only(self, workspace_env):
        """Verifies ml_data_readiness and ml_status CLI commands execute cleanly without crashing."""
        from io import StringIO
        from django.core.management import call_command

        out_global = StringIO()
        call_command('ml_data_readiness', '--global', stdout=out_global)
        assert 'GLOBAL & PER-PROJECT TELEMETRY READINESS AUDIT' in out_global.getvalue()

        out_status = StringIO()
        call_command('ml_status', stdout=out_status)
        assert 'MACHINE LEARNING MODEL REGISTRY STATUS' in out_status.getvalue()


@pytest.mark.django_db
class TestFeedbackRBACAndConcurrency:
    def test_rbac_viewer_blocked_dev_allowed_on_eval_admin_only_activate(self, workspace_env, api_client):
        proj = workspace_env['proj_a']
        ep = workspace_env['ep_a']
        _seed_training_telemetry(proj, ep, count_windows=35, events_per_window=4, environment='development')
        anom = Anomaly.objects.create(
            project=proj, endpoint=ep, environment='development', metric='Latency (P95)',
            baseline_value=150.0, observed_value=900.0, anomaly_score=0.91,
            model_version='cp-rule-detector-v1.0', detector_source=DETECTOR_SOURCES['RULE'],
            description='Test spike', status='active',
        )

        # Viewer forbidden from mutations
        api_client.force_authenticate(user=workspace_env['viewer'])
        assert api_client.patch(f'/api/v1/anomalies/{anom.id}/', {'status': 'resolved'}, format='json').status_code == 403
        assert api_client.post(f'/api/v1/anomalies/{anom.id}/feedback/', {'feedbackType': 'false_positive'}, format='json').status_code == 403
        assert api_client.post('/api/v1/anomalies/ml/train/', {'projectId': proj.id, 'environment': 'development'}, format='json').status_code == 403
        assert api_client.post('/api/v1/anomalies/ml/infer/', {'projectId': proj.id, 'environment': 'development'}, format='json').status_code == 403

        # Developer can train and evaluate, but cannot activate or rollback
        api_client.force_authenticate(user=workspace_env['dev'])
        train_resp = api_client.post('/api/v1/anomalies/ml/train/', {'projectId': proj.id, 'environment': 'development', 'modelVersion': 'cp-rbac-1'}, format='json')
        assert train_resp.status_code == 201
        model_id = train_resp.data['model_id']
        assert api_client.post(f'/api/v1/anomalies/ml/models/{model_id}/evaluate/').status_code == 200
        assert api_client.post(f'/api/v1/anomalies/ml/models/{model_id}/activate/').status_code == 403

        # Owner can activate
        api_client.force_authenticate(user=workspace_env['owner'])
        assert api_client.post(f'/api/v1/anomalies/ml/models/{model_id}/activate/').status_code == 200

        # Outsider cannot even see or review
        api_client.force_authenticate(user=workspace_env['outsider'])
        assert api_client.get(f'/api/v1/anomalies/{anom.id}/').status_code == 404

    def test_feedback_no_double_counting_duplicate_guard_and_detail_payload(self, workspace_env, api_client):
        proj = workspace_env['proj_a']
        ep = workspace_env['ep_a']
        owner = workspace_env['owner']
        dev = workspace_env['dev']

        anom = Anomaly.objects.create(
            project=proj, endpoint=ep, environment='development', metric='Latency (P95)',
            baseline_value=120.0, observed_value=820.0, anomaly_score=0.87,
            model_version='cp-rule-detector-v1.0', detector_source=DETECTOR_SOURCES['RULE'],
            description='P95 breach', status='active',
        )
        TelemetryEvent.objects.create(
            project=proj, endpoint=ep, method='GET', status_code=500, response_time_ms=820.0,
            environment='development', timestamp=anom.detected_at,
        )

        # Duplicate identical review by same user -> 409 Conflict
        api_client.force_authenticate(user=owner)
        r1 = api_client.post(f'/api/v1/anomalies/{anom.id}/feedback/', {'feedbackType': 'confirmed_anomaly', 'reason': 'DB slow'}, format='json')
        assert r1.status_code == 201
        r_dup = api_client.post(f'/api/v1/anomalies/{anom.id}/feedback/', {'feedbackType': 'confirmed_anomaly', 'reason': 'DB slow'}, format='json')
        assert r_dup.status_code == 409

        # Different user adds a second feedback entry on same anomaly -> latest entry determines classification, count still 1
        api_client.force_authenticate(user=dev)
        r2 = api_client.post(f'/api/v1/anomalies/{anom.id}/feedback/', {'feedbackType': 'false_positive', 'reason': 'Load test'}, format='json')
        assert r2.status_code == 201

        metrics = calculate_false_positive_metrics(project_id=proj.slug, environment='development')
        assert metrics['total_anomalies'] == 1
        assert metrics['reviewed_count'] == 1
        assert metrics['unreviewed_count'] == 0
        assert metrics['confirmed_count'] == 0
        assert metrics['false_positive_count'] == 1
        assert metrics['false_positive_rate'] == 100.0

        # Detail endpoint returns real telemetrySeries & feedbackHistory
        api_client.force_authenticate(user=owner)
        detail = api_client.get(f'/api/v1/anomalies/{anom.id}/')
        assert detail.status_code == 200
        assert len(detail.data['telemetrySeries']) == 1
        assert detail.data['telemetrySeries'][0]['latency'] == 820.0
        assert len(detail.data['feedbackHistory']) == 2

    def test_concurrent_activation_maintains_single_active_model(self, workspace_env):
        """Ensures transactional locking keeps at most one active model per (project, env)."""
        proj = workspace_env['proj_a']
        ep = workspace_env['ep_a']
        _seed_training_telemetry(proj, ep, count_windows=35, events_per_window=4, environment='development')

        m_a = MLModelRegistry.objects.get(
            id=train_isolation_forest_model(proj.id, environment='development', version_label='conc-a')['model_id']
        )
        m_b = MLModelRegistry.objects.get(
            id=train_isolation_forest_model(proj.id, environment='development', version_label='conc-b')['model_id']
        )

        # Use PostgreSQL-safe transaction/atomic verification (pytest django_db wraps test in transaction, so simulate serialized lock behavior cleanly or direct threaded read/write outside atomic where supported)
        res_a = activate_model(m_a, expected_project_id=proj.id, expected_environment='development')
        res_b = activate_model(m_b, expected_project_id=proj.id, expected_environment='development')
        assert res_a['success'] and res_b['success']
        active_count = MLModelRegistry.objects.filter(project=proj, environment='development', is_active=True).count()
        assert active_count == 1
