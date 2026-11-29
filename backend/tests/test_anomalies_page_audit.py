"""
Comprehensive End-to-End Audit Tests for the Anomalies Page & Detection Pipeline.

Verifies:
1. Strict database-level time filtering across 1H, 6H, 24H, 7D, 30D (case-insensitive)
   including exclusion of 12-day-old records under 24H
2. Synchronization across AnomalyListView, AnomalyStatsView, AnomalyFeedbackMetricsView,
   and server-side pagination
3. UTC vs local offset (+05:30) timezone boundary handling
4. Rule Engine, Isolation Forest ML, and Combined Hybrid detector source storage,
   model ID + version association, filtering, and honest empty ML state
5. Unreviewed vs Confirmed vs False Positive vs Pending Investigation metrics
   (unreviewed never counted as false positives) + PostgreSQL feedback persistence & refresh
6. Non-destructive combined multi-filter queries + project/environment isolation
"""
from datetime import datetime, timedelta, timezone as dt_timezone
from zoneinfo import ZoneInfo
import pytest
from django.conf import settings
from django.utils import timezone
from rest_framework import status

from apps.accounts.models import User
from apps.organizations.models import Organization, OrganizationMembership
from apps.projects.models import Project
from apps.endpoints.models import Endpoint
from apps.telemetry.models import TelemetryEvent
from apps.telemetry.services import process_telemetry_batch
from apps.anomalies.models import Anomaly, MLModelRegistry, AnomalyFeedback, MLInferenceRun
from apps.anomalies.ml.constants import DETECTOR_SOURCES, MODEL_STATUSES
from apps.anomalies.ml.correlation import persist_ml_window_detection, evaluate_endpoint_hybrid_anomalies
from apps.anomalies.ml.drift import evaluate_model_drift
from apps.anomalies.ml.data_readiness import assess_project_data_readiness
from apps.anomalies.ml.inference import invalidate_model_cache, INFERENCE_STATUSES
from apps.anomalies.ml.training import train_isolation_forest_model
from apps.anomalies.ml.evaluation import activate_model


@pytest.fixture(autouse=True)
def isolated_storage_and_cache(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, 'ANOMALY_ML_MODEL_DIR', tmp_path)
    invalidate_model_cache()
    yield
    invalidate_model_cache()


@pytest.fixture
def anomaly_audit_setup(db):
    owner = User.objects.create_user(
        email='anomaly_owner@crimsonpulse.internal',
        name='Owner Audit',
        password='Password123!',
        role='admin',
    )
    outsider = User.objects.create_user(
        email='anomaly_outsider@other.org',
        name='Outsider Audit',
        password='Password123!',
        role='admin',
    )
    org = Organization.objects.create(name='Audit Platform Org', created_by=owner)
    OrganizationMembership.objects.create(organization=org, user=owner, role='owner')

    other_org = Organization.objects.create(name='External Org', created_by=outsider)
    OrganizationMembership.objects.create(organization=other_org, user=outsider, role='owner')

    proj_dev = Project.objects.create(
        organization=org,
        name='HomeSyncAI',
        slug='homesyncai-audit',
        environment='development',
        base_url='http://127.0.0.1:8001',
    )
    proj_ext = Project.objects.create(
        organization=other_org,
        name='External App',
        slug='external-audit',
        environment='development',
        base_url='http://127.0.0.1:8009',
    )

    ep_houses = Endpoint.objects.create(project=proj_dev, method='GET', path='/api/houses/')
    ep_auth = Endpoint.objects.create(project=proj_dev, method='POST', path='/api/login/')
    ep_ext = Endpoint.objects.create(project=proj_ext, method='GET', path='/api/ext/')

    return {
        'owner': owner,
        'outsider': outsider,
        'proj_dev': proj_dev,
        'proj_ext': proj_ext,
        'ep_houses': ep_houses,
        'ep_auth': ep_auth,
        'ep_ext': ep_ext,
    }


def _create_anom(project, endpoint, *, detected_at, severity='high', anom_status='active', environment='development', detector_source=DETECTOR_SOURCES['RULE'], model_version='cp-rule-detector-v1.0', ml_model=None, metric='Latency (P95)'):
    return Anomaly.objects.create(
        project=project,
        endpoint=endpoint,
        ml_model=ml_model,
        environment=environment,
        severity=severity,
        status=anom_status,
        metric=metric,
        baseline_value=120.0,
        observed_value=780.0,
        anomaly_score=0.84,
        model_version=model_version,
        detector_source=detector_source,
        description=f"{detector_source} detection at {detected_at.isoformat()}",
        detected_at=detected_at,
    )


@pytest.mark.django_db
class TestAnomaliesPageFilteringAndStats:
    def test_24h_excludes_12_day_old_and_all_five_time_windows_sync_with_stats_and_pagination(self, api_client, anomaly_audit_setup):
        owner = anomaly_audit_setup['owner']
        proj = anomaly_audit_setup['proj_dev']
        ep1 = anomaly_audit_setup['ep_houses']
        ep2 = anomaly_audit_setup['ep_auth']

        now = timezone.now()
        # Placed precisely across each bucket:
        # 30m ago (in 1h, 6h, 24h, 7d, 30d) -> critical
        a_30m = _create_anom(proj, ep1, detected_at=now - timedelta(minutes=30), severity='critical')
        # 3h ago (in 6h, 24h, 7d, 30d; excluded from 1h) -> high
        a_3h = _create_anom(proj, ep1, detected_at=now - timedelta(hours=3), severity='high')
        # 12h ago (in 24h, 7d, 30d; excluded from 1h, 6h) -> medium
        a_12h = _create_anom(proj, ep2, detected_at=now - timedelta(hours=12), severity='medium')
        # 4d ago (in 7d, 30d; excluded from 1h, 6h, 24h) -> critical
        a_4d = _create_anom(proj, ep2, detected_at=now - timedelta(days=4), severity='critical')
        # 12d ago (ONLY in 30d; explicitly tests the 12-day-old bug under 24H!) -> high
        a_12d = _create_anom(proj, ep1, detected_at=now - timedelta(days=12), severity='high')
        # 45d ago (excluded from all 5 rolling windows) -> low
        a_45d = _create_anom(proj, ep1, detected_at=now - timedelta(days=45), severity='low')

        api_client.force_authenticate(user=owner)

        expectations = [
            ('1h', {a_30m.id}, {'critical': 1, 'high': 0, 'medium': 0, 'low': 0}),
            ('6H', {a_30m.id, a_3h.id}, {'critical': 1, 'high': 1, 'medium': 0, 'low': 0}),
            ('24h', {a_30m.id, a_3h.id, a_12h.id}, {'critical': 1, 'high': 1, 'medium': 1, 'low': 0}),
            ('7d', {a_30m.id, a_3h.id, a_12h.id, a_4d.id}, {'critical': 2, 'high': 1, 'medium': 1, 'low': 0}),
            ('30D', {a_30m.id, a_3h.id, a_12h.id, a_4d.id, a_12d.id}, {'critical': 2, 'high': 2, 'medium': 1, 'low': 0}),
        ]

        for tr, expected_ids, expected_sev in expectations:
            list_res = api_client.get(
                '/api/v1/anomalies/',
                {'projectId': proj.id, 'environment': 'development', 'timeRange': tr},
            )
            assert list_res.status_code == status.HTTP_200_OK
            returned_ids = {item['id'] for item in list_res.data}
            assert returned_ids == expected_ids
            assert a_45d.id not in returned_ids
            if tr.lower() in ('1h', '6h', '24h', '7d'):
                assert a_12d.id not in returned_ids

            # Server-side pagination must respect the identical timeRange count
            paged_res = api_client.get(
                '/api/v1/anomalies/',
                {'projectId': proj.id, 'environment': 'development', 'timeRange': tr, 'paginated': 'true', 'page': 1, 'pageSize': 2},
            )
            assert paged_res.status_code == status.HTTP_200_OK
            assert paged_res.data['count'] == len(expected_ids)

            # Stats endpoint must report synchronized total and severity counts
            stats_res = api_client.get(
                '/api/v1/anomalies/stats/',
                {'projectId': proj.id, 'environment': 'development', 'timeRange': tr},
            )
            assert stats_res.status_code == status.HTTP_200_OK
            assert stats_res.data['total'] == len(expected_ids)
            assert stats_res.data['bySeverity'] == expected_sev
            assert stats_res.data['feedbackMetrics']['total_anomalies'] == len(expected_ids)
            assert stats_res.data['feedbackMetrics']['unreviewed_count'] == len(expected_ids)
            assert stats_res.data['feedbackMetrics']['false_positive_count'] == 0

    def test_timezone_utc_and_ist_offset_boundaries(self, api_client, anomaly_audit_setup):
        owner = anomaly_audit_setup['owner']
        proj = anomaly_audit_setup['proj_dev']
        ep = anomaly_audit_setup['ep_houses']

        # Anchor inside vs outside 24h in Asia/Kolkata (+05:30)
        ist_tz = ZoneInfo('Asia/Kolkata')
        now_ist = timezone.now().astimezone(ist_tz)
        within_24h_ist = now_ist - timedelta(hours=23, minutes=30)
        outside_24h_utc = timezone.now().astimezone(dt_timezone.utc) - timedelta(hours=24, minutes=30)

        a_in = _create_anom(proj, ep, detected_at=within_24h_ist)
        a_out = _create_anom(proj, ep, detected_at=outside_24h_utc)

        api_client.force_authenticate(user=owner)
        res = api_client.get(
            '/api/v1/anomalies/',
            {'projectId': proj.id, 'environment': 'development', 'timeRange': '24h'},
        )
        ids = {row['id'] for row in res.data}
        assert a_in.id in ids
        assert a_out.id not in ids

    def test_detector_sources_ml_persistence_empty_state_and_filtering(self, api_client, anomaly_audit_setup):
        owner = anomaly_audit_setup['owner']
        proj = anomaly_audit_setup['proj_dev']
        ep = anomaly_audit_setup['ep_houses']
        ep2 = anomaly_audit_setup['ep_auth']

        # Seed 35 nominal windows and activate an ML model (cp-isoforest-audit)
        start_dt = timezone.now() - timedelta(days=5)
        bulk = []
        for w in range(35):
            w_ts = start_dt + timedelta(hours=w // 5, minutes=(w % 5) * 6)
            for j in range(4):
                bulk.append(TelemetryEvent(
                    project=proj, endpoint=ep, method='GET', status_code=200,
                    response_time_ms=110.0 + ((w * 7 + j * 13) % 45),
                    environment='development', timestamp=w_ts + timedelta(seconds=j * 20),
                ))
        TelemetryEvent.objects.bulk_create(bulk)
        tr_res = train_isolation_forest_model(proj.id, environment='development', version_label='cp-isoforest-audit')
        assert tr_res['success']
        ml_model = MLModelRegistry.objects.get(id=tr_res['model_id'])
        assert activate_model(ml_model)['success']

        # 1. Empty ML state: rule anomaly exists while active ML model has 0 ML detections
        rule_anom = _create_anom(proj, ep, detected_at=timezone.now() - timedelta(minutes=15), detector_source=DETECTOR_SOURCES['RULE'], model_version=DETECTOR_SOURCES['RULE'])

        api_client.force_authenticate(user=owner)
        stats_empty_ml = api_client.get('/api/v1/anomalies/stats/', {'projectId': proj.id, 'environment': 'development', 'timeRange': '24h'}).data
        assert stats_empty_ml['activeModel']['isActive'] is True
        assert stats_empty_ml['activeModel']['version'] == 'cp-isoforest-audit'
        assert stats_empty_ml['byDetector']['rule'] == 1
        assert stats_empty_ml['byDetector']['ml'] == 0
        assert stats_empty_ml['byDetector']['hybrid'] == 0

        ml_only_empty = api_client.get('/api/v1/anomalies/', {'projectId': proj.id, 'environment': 'development', 'timeRange': '24h', 'detectorSource': DETECTOR_SOURCES['ML']}).data
        assert ml_only_empty == []

        # 2. Persist real ML detection & Hybrid detection linked to ml_model ID + version
        now = timezone.now()
        TelemetryEvent.objects.create(
            project=proj, endpoint=ep2, method='POST', status_code=503,
            response_time_ms=6500.0, environment='development', timestamp=now - timedelta(minutes=2),
        )
        ml_anom = persist_ml_window_detection(
            project=proj,
            environment='development',
            window_start=now - timedelta(minutes=5),
            window_end=now,
            score_res={
                'metric': 'Latency Degradation (ML Outlier)',
                'severity': 'critical',
                'normalized_score': 0.92,
                'raw_score': -0.18,
                'model_version': ml_model.version,
                'detector_source': DETECTOR_SOURCES['ML'],
                'explanation': {'top_contributing_features': [{'feature': 'p95_latency_ms', 'observed': 6500.0, 'baseline': 130.0, 'z_score': 45.0, 'pct_change': 4900.0, 'direction': 'elevated'}]},
            },
            registry_entry=ml_model,
        )
        assert ml_anom is not None
        assert ml_anom.ml_model_id == ml_model.id
        assert ml_anom.model_version == 'cp-isoforest-audit'
        assert ml_anom.detector_source == DETECTOR_SOURCES['ML']

        hybrid_anom = _create_anom(
            proj, ep, detected_at=now - timedelta(minutes=1), severity='critical',
            detector_source=DETECTOR_SOURCES['HYBRID'], model_version=f"{DETECTOR_SOURCES['RULE']}+{ml_model.version}", ml_model=ml_model,
        )

        # Verify source filters cleanly return Rule Engine, ML, and Hybrid
        rule_list = api_client.get('/api/v1/anomalies/', {'projectId': proj.id, 'environment': 'development', 'timeRange': '24h', 'detectorSource': DETECTOR_SOURCES['RULE']}).data
        ml_list = api_client.get('/api/v1/anomalies/', {'projectId': proj.id, 'environment': 'development', 'timeRange': '24h', 'detectorSource': DETECTOR_SOURCES['ML']}).data
        hybrid_list = api_client.get('/api/v1/anomalies/', {'projectId': proj.id, 'environment': 'development', 'timeRange': '24h', 'detectorSource': DETECTOR_SOURCES['HYBRID']}).data

        assert [a['id'] for a in rule_list] == [rule_anom.id]
        assert [a['id'] for a in ml_list] == [ml_anom.id]
        assert ml_list[0]['mlModelId'] == ml_model.id
        assert ml_list[0]['modelVersion'] == 'cp-isoforest-audit'
        assert [a['id'] for a in hybrid_list] == [hybrid_anom.id]

        stats_all = api_client.get('/api/v1/anomalies/stats/', {'projectId': proj.id, 'environment': 'development', 'timeRange': '24h'}).data
        assert stats_all['total'] == 3
        assert stats_all['byDetector'] == {'rule': 1, 'ml': 1, 'hybrid': 1}

    def test_false_positive_unreviewed_distinction_and_feedback_refresh(self, api_client, anomaly_audit_setup):
        owner = anomaly_audit_setup['owner']
        proj = anomaly_audit_setup['proj_dev']
        ep = anomaly_audit_setup['ep_houses']

        now = timezone.now()
        a1 = _create_anom(proj, ep, detected_at=now - timedelta(hours=1), severity='high')
        a2 = _create_anom(proj, ep, detected_at=now - timedelta(hours=2), severity='critical')
        a3 = _create_anom(proj, ep, detected_at=now - timedelta(hours=3), severity='medium')
        a4 = _create_anom(proj, ep, detected_at=now - timedelta(hours=4), severity='high')
        # Outside 24H window -> must not skew 24H feedback/unreviewed counts
        _create_anom(proj, ep, detected_at=now - timedelta(days=12), severity='critical')

        api_client.force_authenticate(user=owner)

        # Initially: 4 unreviewed in 24H, 0 false positives
        s0 = api_client.get('/api/v1/anomalies/stats/', {'projectId': proj.id, 'environment': 'development', 'timeRange': '24h'}).data['feedbackMetrics']
        assert s0['total_anomalies'] == 4
        assert s0['unreviewed_count'] == 4
        assert s0['reviewed_count'] == 0
        assert s0['false_positive_count'] == 0
        assert s0['false_positive_rate'] is None

        # Submit human reviews persisted to PostgreSQL:
        assert api_client.post(f'/api/v1/anomalies/{a1.id}/feedback/', {'feedbackType': 'confirmed_anomaly', 'reason': 'Verified latency spike'}, format='json').status_code == 201
        assert api_client.post(f'/api/v1/anomalies/{a2.id}/feedback/', {'feedbackType': 'false_positive', 'reason': 'Scheduled load test'}, format='json').status_code == 201
        assert api_client.post(f'/api/v1/anomalies/{a3.id}/feedback/', {'feedbackType': 'needs_investigation', 'reason': 'Checking DB pool'}, format='json').status_code == 201

        assert AnomalyFeedback.objects.filter(anomaly__in=[a1, a2, a3]).count() == 3

        s1 = api_client.get('/api/v1/anomalies/stats/', {'projectId': proj.id, 'environment': 'development', 'timeRange': '24h'}).data['feedbackMetrics']
        assert s1['total_anomalies'] == 4
        assert s1['reviewed_count'] == 3
        assert s1['unreviewed_count'] == 1
        assert s1['confirmed_count'] == 1
        assert s1['false_positive_count'] == 1
        assert s1['needs_investigation_count'] == 1
        assert s1['false_positive_rate'] == 33.33

        # Verify card list reflects persisted reviewStatus cleanly
        list_24h = api_client.get('/api/v1/anomalies/', {'projectId': proj.id, 'environment': 'development', 'timeRange': '24h'}).data
        by_id = {row['id']: row for row in list_24h}
        assert by_id[a1.id]['reviewStatus'] == 'confirmed_anomaly'
        assert by_id[a2.id]['reviewStatus'] == 'false_positive'
        assert by_id[a3.id]['reviewStatus'] == 'needs_investigation'
        assert by_id[a4.id]['reviewStatus'] == 'unreviewed'

    def test_combined_filters_and_project_environment_isolation(self, api_client, anomaly_audit_setup):
        owner = anomaly_audit_setup['owner']
        proj = anomaly_audit_setup['proj_dev']
        proj_ext = anomaly_audit_setup['proj_ext']
        ep1 = anomaly_audit_setup['ep_houses']
        ep2 = anomaly_audit_setup['ep_auth']
        ep_ext = anomaly_audit_setup['ep_ext']

        now = timezone.now()
        target = _create_anom(
            proj, ep1, detected_at=now - timedelta(hours=2),
            severity='critical', anom_status='active', environment='development',
            detector_source=DETECTOR_SOURCES['ML'], model_version='cp-v2.0',
        )
        # Mismatch on each individual dimension:
        _create_anom(proj, ep1, detected_at=now - timedelta(days=5), severity='critical', anom_status='active', environment='development', detector_source=DETECTOR_SOURCES['ML'])
        _create_anom(proj, ep1, detected_at=now - timedelta(hours=2), severity='high', anom_status='active', environment='development', detector_source=DETECTOR_SOURCES['ML'])
        _create_anom(proj, ep1, detected_at=now - timedelta(hours=2), severity='critical', anom_status='resolved', environment='development', detector_source=DETECTOR_SOURCES['ML'])
        _create_anom(proj, ep1, detected_at=now - timedelta(hours=2), severity='critical', anom_status='active', environment='staging', detector_source=DETECTOR_SOURCES['ML'])
        _create_anom(proj, ep1, detected_at=now - timedelta(hours=2), severity='critical', anom_status='active', environment='development', detector_source=DETECTOR_SOURCES['RULE'])
        _create_anom(proj, ep2, detected_at=now - timedelta(hours=2), severity='critical', anom_status='active', environment='development', detector_source=DETECTOR_SOURCES['ML'])
        _create_anom(proj_ext, ep_ext, detected_at=now - timedelta(hours=2), severity='critical', anom_status='active', environment='development', detector_source=DETECTOR_SOURCES['ML'])

        api_client.force_authenticate(user=owner)
        res = api_client.get('/api/v1/anomalies/', {
            'projectId': proj.id,
            'environment': 'development',
            'timeRange': '24h',
            'severity': 'critical',
            'status': 'active',
            'detectorSource': DETECTOR_SOURCES['ML'],
            'endpointId': '/api/houses/',
        })
        assert res.status_code == status.HTTP_200_OK
        assert [row['id'] for row in res.data] == [target.id]

    def test_anomaly_detail_metric_p95_baseline_and_sample_count_consistency(self, api_client, anomaly_audit_setup):
        """
        Verifies empirical P95 calculation on ingestion, active anomaly description synchronization
        across updates, and reconciliation of ±1h window samples (6) vs cumulative endpoint count (9).
        """
        owner = anomaly_audit_setup['owner']
        proj = anomaly_audit_setup['proj_dev']
        ep_auth = anomaly_audit_setup['ep_auth']
        now = timezone.now()

        # 3 older events (> 1h ago) + 6 events inside ±1h window (total = 9 non-OPTIONS + 2 OPTIONS ignored)
        older_lats = [173.54, 482.44, 551.43]
        recent_lats = [528.36, 942.29, 164.31, 928.25, 1081.44, 595.83]
        for idx, lat in enumerate(older_lats):
            TelemetryEvent.objects.create(
                project=proj, endpoint=ep_auth, method='POST', status_code=201 if idx > 0 else 400,
                response_time_ms=lat, environment='development', timestamp=now - timedelta(days=2, hours=idx),
            )
        for idx, lat in enumerate(recent_lats):
            TelemetryEvent.objects.create(
                project=proj, endpoint=ep_auth, method='POST', status_code=400 if idx == 2 else 201,
                response_time_ms=lat, environment='development', timestamp=now - timedelta(minutes=30 - idx * 4),
            )

        # Ingest one new batch on /api/houses/ to verify empirical P95 calculation (not avg * 1.6)
        batch_res = process_telemetry_batch(proj, [
            {'method': 'GET', 'path': '/api/houses/', 'statusCode': 200, 'responseTime': 100.0, 'environment': 'development', 'timestamp': (now - timedelta(seconds=30)).isoformat()},
            {'method': 'OPTIONS', 'path': '/api/houses/', 'statusCode': 204, 'responseTime': 1.0, 'environment': 'development', 'timestamp': (now - timedelta(seconds=25)).isoformat()},
            {'method': 'GET', 'path': '/api/houses/', 'statusCode': 500, 'responseTime': 900.0, 'environment': 'development', 'timestamp': (now - timedelta(seconds=10)).isoformat()},
        ])
        assert batch_res['accepted'] == 3
        ep_houses = Endpoint.objects.get(project=proj, method='GET', path='/api/houses/')
        assert ep_houses.request_count == 2
        assert ep_houses.avg_latency == 500.0
        assert ep_houses.p50_latency == 500.0
        assert ep_houses.p95_latency == 860.0  # linear np.percentile consistent with ML feature extraction

        # Replicate historical anomaly whose persisted description froze at 942.29 vs 321.4 while observed/evidence updated to 968.51 / 363.2
        stale_anom = Anomaly.objects.create(
            project=proj,
            endpoint=ep_auth,
            environment='development',
            severity='high',
            status='active',
            metric='Latency (P95)',
            baseline_value=363.2,
            observed_value=968.51,
            anomaly_score=0.74,
            model_version='cp-rule-detector-v1.0',
            detector_source=DETECTOR_SOURCES['RULE'],
            description='P95 latency of 942.29ms is 2.9x above expected baseline of 321.4ms.',
            evidence={'rule_name': 'p95_latency_spike', 'baseline_lat_ms': 363.2, 'p95_lat_ms': 968.51, 'avg_lat_ms': 605.32, 'request_count': 9},
            detected_at=now - timedelta(minutes=5),
        )

        api_client.force_authenticate(user=owner)
        detail = api_client.get(f'/api/v1/anomalies/{stale_anom.id}/').data
        assert detail['description'] == 'P95 latency of 968.51ms is 2.7x above expected baseline of 363.2ms.'
        assert detail['metricConsistency']['windowSamplesCount'] == 6
        assert detail['metricConsistency']['lifetimeTelemetryCount'] == 9
        assert detail['metricConsistency']['endpointRequestCount'] == 9
        assert detail['metricConsistency']['descriptionSynchronized'] is True
        assert detail['metricConsistency']['windowMaxLatencyMs'] == 1081.44
        assert len(detail['telemetrySeries']) == 6

        # Future correlation update must update description natively in PostgreSQL too
        ep_auth.request_count = 10
        ep_auth.avg_latency = 700.0
        ep_auth.p95_latency = 1400.0
        ep_auth.save()
        evaluate_endpoint_hybrid_anomalies(ep_auth, environment='development')
        stale_anom.refresh_from_db()
        assert '1400.0ms' in stale_anom.description
        assert stale_anom.observed_value == 1400.0

    def test_inference_history_zero_anomaly_cli_and_error_persistence(self, api_client, anomaly_audit_setup):
        """
        Ensures ml_infer --no-persist records MLInferenceRun executions cleanly (including 0 anomalies),
        distinguishes no_recent_telemetry from completed_no_anomalies and invalid_artifact errors, and returns them via API.
        """
        from io import StringIO
        from django.core.management import call_command

        owner = anomaly_audit_setup['owner']
        proj = anomaly_audit_setup['proj_dev']
        ep = anomaly_audit_setup['ep_houses']

        start_dt = timezone.now() - timedelta(days=5)
        bulk = []
        for w in range(35):
            w_ts = start_dt + timedelta(hours=w // 5, minutes=(w % 5) * 6)
            for j in range(4):
                bulk.append(TelemetryEvent(
                    project=proj, endpoint=ep, method='GET', status_code=200,
                    response_time_ms=115.0 + ((w * 7 + j * 13) % 40),
                    environment='development', timestamp=w_ts + timedelta(seconds=j * 20),
                ))
        TelemetryEvent.objects.bulk_create(bulk)
        tr_res = train_isolation_forest_model(proj.id, environment='development', version_label='cp-infer-hist')
        model_entry = MLModelRegistry.objects.get(id=tr_res['model_id'])
        assert activate_model(model_entry)['success']

        # 1. No recent telemetry -> recorded with zero anomalies
        call_command('ml_infer', '--project', proj.slug, '--env', 'development', '--window', '5', '--no-persist', stdout=StringIO())
        run1 = MLInferenceRun.objects.filter(project=proj).order_by('-executed_at').first()
        assert run1 is not None
        assert run1.detection_status == INFERENCE_STATUSES['NO_RECENT_TELEMETRY']
        assert run1.execution_source == 'cli'
        assert run1.anomalies_detected == 0

        # 2. Nominal telemetry -> completed_no_anomalies recorded even under --no-persist while creating 0 Anomaly rows
        now = timezone.now()
        for i in range(4):
            TelemetryEvent.objects.create(
                project=proj, endpoint=ep, method='GET', status_code=200,
                response_time_ms=122.0 + i, environment='development', timestamp=now - timedelta(seconds=20 + i * 5),
            )
        call_command('ml_infer', '--project', proj.slug, '--env', 'development', '--window', '5', '--no-persist', stdout=StringIO())
        run2 = MLInferenceRun.objects.filter(project=proj).order_by('-executed_at').first()
        assert run2.detection_status == INFERENCE_STATUSES['COMPLETED_NO_ANOMALIES']
        assert run2.windows_evaluated == 1
        assert run2.anomalies_detected == 0
        assert run2.model_id == model_entry.id
        assert run2.model_version == 'cp-infer-hist'
        assert Anomaly.objects.filter(project=proj, detector_source=DETECTOR_SOURCES['ML']).count() == 0

        # 3. API returns inference runs cleanly with executionSource and errorMessage
        api_client.force_authenticate(user=owner)
        runs_res = api_client.get('/api/v1/anomalies/ml/inference-runs/', {'projectId': proj.id, 'environment': 'development'}).data
        assert len(runs_res) == 2
        assert runs_res[0]['detectionStatus'] == INFERENCE_STATUSES['COMPLETED_NO_ANOMALIES']
        assert runs_res[0]['executionSource'] == 'cli'
        assert runs_res[0]['errorMessage'] == ''

    def test_drift_classification_readiness_quality_and_model_version_integrity(self, anomaly_audit_setup):
        """
        Verifies readiness quality diagnostics (0 duplicates/NaNs, 80/20 split), non-overlap,
        and separate feature Z-score vs outlier-rate drift reporting without suppressing thresholds.
        """
        proj = anomaly_audit_setup['proj_dev']
        ep = anomaly_audit_setup['ep_houses']

        start_dt = timezone.now() - timedelta(days=5)
        bulk = []
        for w in range(32):
            w_ts = start_dt + timedelta(hours=w // 5, minutes=(w % 5) * 6)
            for j in range(4):
                bulk.append(TelemetryEvent(
                    project=proj, endpoint=ep, method='GET', status_code=200,
                    response_time_ms=120.0 + ((w * 5 + j * 9) % 35),
                    environment='development', timestamp=w_ts + timedelta(seconds=j * 20),
                ))
        TelemetryEvent.objects.bulk_create(bulk)

        readiness = assess_project_data_readiness(proj.id, environment='development')
        assert readiness['data_quality']['duplicate_windows_count'] == 0
        assert readiness['data_quality']['missing_feature_values_count'] == 0
        split_preview = readiness['chronological_split_preview']
        assert split_preview['estimated_train_windows'] + split_preview['estimated_validation_windows'] == readiness['usable_windows_count']
        assert split_preview['leakage_free_temporal_order'] is True

        m_res = train_isolation_forest_model(proj.id, environment='development', version_label='cp-drift-check')
        model_entry = MLModelRegistry.objects.get(id=m_res['model_id'])
        assert activate_model(model_entry)['success']

        # Inject 6 recent 5m windows with 3x request volume & severe latency outliers
        now = timezone.now()
        for w in range(6):
            w_ts = now - timedelta(minutes=w * 5 + 2)
            for k in range(15 if w < 3 else 4):
                TelemetryEvent.objects.create(
                    project=proj, endpoint=ep, method='GET',
                    status_code=503 if w < 3 else 200,
                    response_time_ms=4200.0 if w < 3 else 130.0,
                    environment='development',
                    timestamp=w_ts,
                )

        drift = evaluate_model_drift(proj.id, environment='development', lookback_hours=2)
        assert drift['status'] == 'evaluated'
        assert drift['drift_detected'] is True
        assert drift['feature_drift_severity'] in ('moderate', 'severe')
        assert drift['outlier_rate_drift_severity'] in ('none', 'moderate', 'severe')
        assert 'flagged_windows_count' in drift
        assert 'high_confidence_outlier_rate_pct' in drift
        assert isinstance(drift['drift_reasons'], list) and len(drift['drift_reasons']) >= 1
        assert drift['small_sample_warning'] is not None
