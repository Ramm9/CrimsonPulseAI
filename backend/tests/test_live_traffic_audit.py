import pytest
from datetime import timedelta
from django.utils import timezone
from rest_framework import status
from apps.accounts.models import User
from apps.organizations.models import Organization, OrganizationMembership
from apps.projects.models import Project, ProjectAPIKey
from apps.endpoints.models import Endpoint
from apps.telemetry.models import TelemetryEvent
from apps.telemetry.services import process_telemetry_batch
from common.utils import generate_api_key

@pytest.fixture
def live_traffic_setup(db):
    user = User.objects.create_user(
        email='operator@crimsonpulse.internal',
        name='Live Operator',
        password='Password123!',
        role='admin',
    )
    org = Organization.objects.create(name='Operator Org', created_by=user)
    OrganizationMembership.objects.create(organization=org, user=user, role='owner')
    project = Project.objects.create(
        organization=org,
        name='HomeSyncAI',
        slug='homesyncai',
        environment='development',
        base_url='http://127.0.0.1:8001',
    )

    _, prefix, masked_key, hashed_key = generate_api_key('development')
    api_key = ProjectAPIKey.objects.create(
        project=project,
        name='HomeSync SDK Key',
        key_prefix=prefix,
        masked_key=masked_key,
        key_hash=hashed_key,
    )

    # Other tenant for strict isolation check
    other_user = User.objects.create_user(
        email='stranger@external.org',
        name='External User',
        password='Password123!',
        role='admin',
    )
    other_org = Organization.objects.create(name='Other Org', created_by=other_user)
    OrganizationMembership.objects.create(organization=other_org, user=other_user, role='owner')

    return user, project, other_user, hashed_key

@pytest.mark.django_db
class TestLiveTrafficAudit:
    """Comprehensive backend tests for the Live Traffic Stream API & SDK integration."""

    def test_sdk_user_agent_and_version_persisted_without_duplicates(self, api_client, live_traffic_setup):
        user, project, _, _ = live_traffic_setup
        raw_key, prefix, masked, hashed = generate_api_key('development')
        ProjectAPIKey.objects.create(
            project=project,
            name='Key 2',
            key_prefix=prefix,
            masked_key=masked,
            key_hash=hashed,
        )

        # Simulate SDK ingestion using header User-Agent fallback and explicit sdkVersion
        payload = [
            {
                'event_id': 'evt_sdk_test_001',
                'endpoint': '/api/houses/42/',
                'method': 'GET',
                'statusCode': 200,
                'responseTime': 180.0,
                'environment': 'development',
                'appVersion': '1.0.0',
            },
            {
                'event_id': 'evt_sdk_test_002',
                'endpoint': '/api/saved/add/',
                'method': 'POST',
                'statusCode': 201,
                'responseTime': 320.0,
                'environment': 'development',
                'appVersion': '1.0.0',
                'sdkVersion': 'crimsonpulse-python/1.0.0',
            },
        ]

        # Test HTTP ingestion endpoint extracting User-Agent header fallback into canonical format
        res_ingest = api_client.post(
            '/api/v1/ingest/events/',
            data=payload,
            format='json',
            HTTP_X_CRIMSONPULSE_KEY=raw_key,
            HTTP_USER_AGENT='CrimsonPulse-Python-SDK/1.0.0 (Env: development)',
        )
        assert res_ingest.status_code == status.HTTP_202_ACCEPTED
        assert res_ingest.data['accepted'] == 2
        assert res_ingest.data['duplicates'] == 0

        # Duplicate batch submission must NOT create duplicate rows or double counts
        stats2 = process_telemetry_batch(project, payload, default_sdk_version='CrimsonPulse-Python-SDK/1.0.0')
        assert stats2['accepted'] == 0
        assert stats2['duplicates'] == 2

        api_client.force_authenticate(user=user)
        res = api_client.get(f'/api/v1/traffic/?projectId={project.id}&includeMeta=true')
        assert res.status_code == status.HTTP_200_OK
        events = res.data['events']
        assert len(events) == 2

        versions = {ev['eventId']: ev['sdkVersion'] for ev in events}
        assert versions['evt_sdk_test_001'] == 'crimsonpulse-python/1.0.0'
        assert versions['evt_sdk_test_002'] == 'crimsonpulse-python/1.0.0'

    def test_sensitive_data_never_exposed_in_live_traffic_feed(self, api_client, live_traffic_setup):
        user, project, _, _ = live_traffic_setup

        # Create a raw TelemetryEvent with simulated dirty values (bypassing ingestion sanitizer)
        # to prove serializer enforces defense-in-depth redaction
        TelemetryEvent.objects.create(
            project=project,
            event_id='evt_dirty_security_test',
            raw_path='/api/auth/profile/',
            normalized_path='/api/auth/profile/',
            method='POST',
            status_code=401,
            response_time_ms=42.0,
            environment='development',
            app_version='1.0.0',
            sdk_version='crimsonpulse-python/1.0.0',
            error_message='Auth failed for Bearer supersecretjwt123 with password=MySecretPass! and cpk_live_abcdefghijklmnopqrstuv',
            request_query='city=Hyderabad&token=oauth_secret_999&password=rawpass',
            request_headers={
                'Authorization': 'Bearer top_secret_bearer_token',
                'Cookie': 'sessionid=secret_session_cookie',
                'Set-Cookie': 'csrftoken=xyz',
                'X-CrimsonPulse-Key': 'cpk_live_secret_1234567890123456',
                'X-Api-Key': 'secret_api_key',
                'Content-Type': 'application/json',
            },
            timestamp=timezone.now(),
        )

        api_client.force_authenticate(user=user)
        res = api_client.get(f'/api/v1/traffic/?projectId={project.id}')
        assert res.status_code == status.HTTP_200_OK
        assert len(res.data) == 1
        row = res.data[0]

        # Sensitive headers must be stripped completely
        assert 'Authorization' not in row['requestHeaders']
        assert 'Cookie' not in row['requestHeaders']
        assert 'Set-Cookie' not in row['requestHeaders']
        assert 'X-CrimsonPulse-Key' not in row['requestHeaders']
        assert 'X-Api-Key' not in row['requestHeaders']
        assert row['requestHeaders'].get('Content-Type') == 'application/json'

        # Sensitive query params and error values must be redacted
        assert 'oauth_secret_999' not in row['requestQuery']
        assert 'rawpass' not in row['requestQuery']
        assert 'token=[REDACTED]' in row['requestQuery']
        assert 'password=[REDACTED]' in row['requestQuery']
        assert 'city=Hyderabad' in row['requestQuery']

        assert 'supersecretjwt123' not in row['error']
        assert 'MySecretPass!' not in row['error']
        assert 'abcdefghijklmnopqrstuv' not in row['error']

    def test_filters_and_options_latency_exclusion(self, api_client, live_traffic_setup):
        user, project, other_user, _ = live_traffic_setup
        now = timezone.now()

        events_batch = [
            # App GET 200 (100ms, development, recent 10m ago)
            TelemetryEvent(
                project=project, event_id='e1', raw_path='/api/houses/', normalized_path='/api/houses/',
                method='GET', status_code=200, response_time_ms=100.0, environment='development',
                timestamp=now - timedelta(minutes=10),
            ),
            # App POST 500 (500ms, development, 30m ago)
            TelemetryEvent(
                project=project, event_id='e2', raw_path='/api/houses/add/', normalized_path='/api/houses/add/',
                method='POST', status_code=500, response_time_ms=500.0, environment='development',
                error_message='DB crash', timestamp=now - timedelta(minutes=30),
            ),
            # App GET 404 (200ms, staging, 20m ago)
            TelemetryEvent(
                project=project, event_id='e3', raw_path='/api/saved/', normalized_path='/api/saved/',
                method='GET', status_code=404, response_time_ms=200.0, environment='staging',
                timestamp=now - timedelta(minutes=20),
            ),
            # OPTIONS preflight (0.2ms, development, 5m ago) - MUST appear in feed, MUST be excluded from avgLatencyMs
            TelemetryEvent(
                project=project, event_id='e4', raw_path='/api/houses/', normalized_path='/api/houses/',
                method='OPTIONS', status_code=200, response_time_ms=0.2, environment='development',
                timestamp=now - timedelta(minutes=5),
            ),
            # Historical GET 200 (3 days ago, development) - outside 1h and 24h, inside 7d
            TelemetryEvent(
                project=project, event_id='e5', raw_path='/api/auth/profile/', normalized_path='/api/auth/profile/',
                method='GET', status_code=200, response_time_ms=300.0, environment='development',
                timestamp=now - timedelta(days=3),
            ),
        ]
        TelemetryEvent.objects.bulk_create(events_batch)

        # Tenant isolation: external user must receive zero events
        api_client.force_authenticate(user=other_user)
        res_ext = api_client.get(f'/api/v1/traffic/?projectId={project.id}&includeMeta=true')
        assert res_ext.status_code == status.HTTP_200_OK
        assert res_ext.data['events'] == []
        assert res_ext.data['meta']['totalMatching'] == 0

        # Authorized user: development + 1h window
        api_client.force_authenticate(user=user)
        res_dev_1h = api_client.get(
            f'/api/v1/traffic/?projectId={project.id}&environment=development&timeRange=1h&includeMeta=true'
        )
        assert res_dev_1h.status_code == status.HTTP_200_OK
        data = res_dev_1h.data
        assert len(data['events']) == 3  # e4 OPTIONS, e1 GET, e2 POST
        assert data['meta']['totalMatching'] == 3
        assert data['meta']['totalHistorical'] == 4  # 3 recent + e5 historical in dev
        assert data['meta']['appRequests'] == 2
        assert data['meta']['preflightRequests'] == 1
        # Avg latency of e1 (100ms) & e2 (500ms) MUST be 300.0ms, excluding e4 OPTIONS (0.2ms)!
        assert data['meta']['avgLatencyMs'] == 300.0
        assert data['meta']['serverErrors5xx'] == 1
        assert data['meta']['clientErrors4xx'] == 0
        assert data['meta']['historicalServerErrors5xx'] == 1
        assert data['meta']['historicalClientErrors4xx'] == 0

        # Combined filter: method=POST & status=5xx & search=/houses/add/ & environment=development
        res_combo = api_client.get(
            f'/api/v1/traffic/?projectId={project.id}&environment=development&timeRange=1h&method=POST&status=5xx&search=houses&includeMeta=true'
        )
        assert len(res_combo.data['events']) == 1
        assert res_combo.data['events'][0]['eventId'] == 'e2'

        # Time range 7d captures e5 (3d ago) while 24h excludes e5
        res_24h = api_client.get(
            f'/api/v1/traffic/?projectId={project.id}&environment=development&timeRange=24h'
        )
        res_7d = api_client.get(
            f'/api/v1/traffic/?projectId={project.id}&environment=development&timeRange=7d'
        )
        assert 'e5' not in [e['eventId'] for e in res_24h.data]
        assert 'e5' in [e['eventId'] for e in res_7d.data]

        # Staging environment filter captures only e3
        res_stg = api_client.get(
            f'/api/v1/traffic/?projectId={project.id}&environment=staging&timeRange=1h&includeMeta=true'
        )
        assert len(res_stg.data['events']) == 1
        assert res_stg.data['events'][0]['eventId'] == 'e3'
        assert res_stg.data['meta']['clientErrors4xx'] == 1

        # Incremental sinceCreated cursor returns only newly created events (preserving old DB rows)
        cutoff = now.isoformat()
        new_ev = TelemetryEvent.objects.create(
            project=project, event_id='e6_new', raw_path='/api/houses/', normalized_path='/api/houses/',
            method='GET', status_code=200, response_time_ms=90.0, environment='development',
            timestamp=timezone.now(),
        )
        res_since = api_client.get(
            f'/api/v1/traffic/?projectId={project.id}&environment=development&sinceCreated={cutoff}'
        )
        # Note: cutoff was before new_ev creation, older events were created earlier in bulk_create
        ids_since = [e['eventId'] for e in res_since.data]
        assert 'e6_new' in ids_since
        assert TelemetryEvent.objects.filter(project=project).count() == 6

    def test_sdk_status_connected_stale_and_disconnected(self, api_client, live_traffic_setup):
        user, project, _, _ = live_traffic_setup
        api_client.force_authenticate(user=user)

        # Disconnected when no events exist
        res_disc = api_client.get(f'/api/v1/traffic/?projectId={project.id}&includeMeta=true')
        assert res_disc.data['meta']['sdkStatus']['status'] == 'disconnected'
        assert res_disc.data['meta']['sdkStatus']['connected'] is False

        # Stale (> 15 mins old) -> inactive + stale=True
        TelemetryEvent.objects.create(
            project=project, event_id='e_stale', raw_path='/api/old/', normalized_path='/api/old/',
            method='GET', status_code=200, response_time_ms=50.0, environment='development',
            timestamp=timezone.now() - timedelta(minutes=25),
        )
        res_stale = api_client.get(f'/api/v1/traffic/?projectId={project.id}&environment=development&timeRange=1h&includeMeta=true')
        assert res_stale.data['meta']['sdkStatus']['status'] == 'inactive'
        assert res_stale.data['meta']['sdkStatus']['stale'] is True
        assert res_stale.data['meta']['sdkStatus']['connected'] is False

        # Active (<= 15 mins old) -> connected + stale=False
        TelemetryEvent.objects.create(
            project=project, event_id='e_fresh', raw_path='/api/fresh/', normalized_path='/api/fresh/',
            method='GET', status_code=200, response_time_ms=50.0, environment='development',
            timestamp=timezone.now(),
        )
        res_fresh = api_client.get(f'/api/v1/traffic/?projectId={project.id}&environment=development&timeRange=1h&includeMeta=true')
        assert res_fresh.data['meta']['sdkStatus']['status'] == 'connected'
        assert res_fresh.data['meta']['sdkStatus']['stale'] is False
        assert res_fresh.data['meta']['sdkStatus']['connected'] is True
