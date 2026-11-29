import pytest
from datetime import timedelta
from django.utils import timezone
from rest_framework import status
from apps.accounts.models import User
from apps.organizations.models import Organization, OrganizationMembership
from apps.projects.models import Project
from apps.endpoints.models import Endpoint
from apps.telemetry.models import TelemetryEvent
from apps.anomalies.models import Anomaly, MLModelRegistry
from apps.anomalies.services import evaluate_endpoint_anomalies
from apps.anomalies.ml.correlation import get_or_create_incident_for_endpoint
from apps.incidents.models import Incident


@pytest.fixture
def incident_audit_setup(db):
    owner = User.objects.create_user(
        email='owner@inc-audit.internal',
        name='Owner Engineer',
        password='Password123!',
        role='owner',
    )
    developer = User.objects.create_user(
        email='dev@inc-audit.internal',
        name='Dev Triage',
        password='Password123!',
        role='developer',
    )
    viewer = User.objects.create_user(
        email='viewer@inc-audit.internal',
        name='ReadOnly Viewer',
        password='Password123!',
        role='viewer',
    )
    outsider = User.objects.create_user(
        email='outsider@other-org.internal',
        name='External User',
        password='Password123!',
        role='owner',
    )

    org = Organization.objects.create(name='Audit Org', created_by=owner)
    OrganizationMembership.objects.create(organization=org, user=owner, role='owner')
    OrganizationMembership.objects.create(organization=org, user=developer, role='developer')
    OrganizationMembership.objects.create(organization=org, user=viewer, role='viewer')

    other_org = Organization.objects.create(name='Other Org', created_by=outsider)
    OrganizationMembership.objects.create(organization=other_org, user=outsider, role='owner')

    proj_dev = Project.objects.create(
        organization=org,
        name='HomeSyncAI Dev',
        slug='homesyncai-dev',
        environment='development',
        base_url='http://127.0.0.1:8001',
    )
    proj_prod = Project.objects.create(
        organization=org,
        name='HomeSyncAI Prod',
        slug='homesyncai-prod',
        environment='production',
        base_url='https://api.homesync.ai',
    )
    proj_other = Project.objects.create(
        organization=other_org,
        name='External Project',
        slug='external-proj',
        environment='development',
        base_url='https://external.io',
    )

    ep_dev = Endpoint.objects.create(
        project=proj_dev,
        method='POST',
        path='/api/saved/add/',
        request_count=10,
        avg_latency=300.0,
        p95_latency=900.0,
        error_rate=25.0,
        health='critical',
        status_2xx=7,
        status_5xx=3,
    )
    ep_prod = Endpoint.objects.create(
        project=proj_prod,
        method='GET',
        path='/api/houses/',
        request_count=5,
        avg_latency=200.0,
        p95_latency=250.0,
        error_rate=0.0,
        health='healthy',
    )

    return {
        'owner': owner,
        'developer': developer,
        'viewer': viewer,
        'outsider': outsider,
        'org': org,
        'proj_dev': proj_dev,
        'proj_prod': proj_prod,
        'proj_other': proj_other,
        'ep_dev': ep_dev,
        'ep_prod': ep_prod,
    }


@pytest.mark.django_db
class TestIncidentManagementAudit:
    def test_single_episode_correlates_anomalies_without_duplicate_incidents_or_double_count(self, incident_audit_setup):
        ep_dev = incident_audit_setup['ep_dev']

        created = evaluate_endpoint_anomalies(ep_dev, environment='development')
        # Both Error Rate (critical) and Latency (P95) (high) fire simultaneously
        assert len(created) == 2

        open_incidents = Incident.objects.filter(endpoint=ep_dev, status='open')
        assert open_incidents.count() == 1
        inc = open_incidents.first()
        # Same evaluation pass must count as 1 occurrence, not 2
        assert inc.occurrence_count == 1
        assert inc.severity == 'critical'
        assert inc.environment == 'development'
        assert inc.anomalies.count() == 2

        # Repeated unchanged evaluation must not create duplicate anomalies or incidents
        second = evaluate_endpoint_anomalies(ep_dev, environment='development')
        assert second == []
        assert Incident.objects.filter(endpoint=ep_dev, status='open').count() == 1

        # Subsequent episode (new telemetry request count) updates active anomaly and incident correlation cleanly
        ep_dev.request_count = 15
        ep_dev.error_rate = 30.0
        ep_dev.save()
        third = evaluate_endpoint_anomalies(ep_dev, environment='development')
        assert third == []
        inc.refresh_from_db()
        assert inc.occurrence_count == 2
        assert Incident.objects.filter(endpoint=ep_dev, status='open').count() == 1

        # Direct correlation escalates lower severity -> critical without duplicating incident
        lower_inc = get_or_create_incident_for_endpoint(
            endpoint=ep_dev,
            title='Follow-up latency spike',
            description='Latency elevated',
            severity='medium',
            environment='development',
        )
        assert lower_inc.id == inc.id
        lower_inc.refresh_from_db()
        assert lower_inc.severity == 'critical'
        assert lower_inc.occurrence_count == 3

    def test_filters_time_window_policy_summary_counts_and_ml_status(self, api_client, incident_audit_setup):
        owner = incident_audit_setup['owner']
        proj_dev = incident_audit_setup['proj_dev']
        proj_prod = incident_audit_setup['proj_prod']
        proj_other = incident_audit_setup['proj_other']
        ep_dev = incident_audit_setup['ep_dev']
        ep_prod = incident_audit_setup['ep_prod']

        now = timezone.now()
        old_15d = now - timedelta(days=15)
        recent_2h = now - timedelta(hours=2)

        # 1. Carried-over open critical incident from 15 days ago (dev)
        inc_old_open = Incident.objects.create(
            project=proj_dev,
            endpoint=ep_dev,
            title='Error Rate Surge on POST /api/saved/add/',
            description='25% server errors',
            severity='critical',
            status='open',
            method='POST',
            endpoint_path='/api/saved/add/',
            environment='development',
            first_detected=old_15d,
            last_occurred=old_15d,
        )
        Anomaly.objects.create(
            project=proj_dev,
            endpoint=ep_dev,
            related_incident=inc_old_open,
            severity='critical',
            status='active',
            metric='Error Rate',
            baseline_value=0.4,
            observed_value=25.0,
            anomaly_score=0.88,
            detector_source='cp-rule-detector-v1.0',
            model_version='cp-rule-detector-v1.0',
            description='Observed 25% error rate',
            detected_at=old_15d,
        )

        # 2. Old resolved critical incident from 15 days ago (dev)
        Incident.objects.create(
            project=proj_dev,
            endpoint=ep_dev,
            title='Resolved historical DB timeout',
            description='Recovered after restart',
            severity='critical',
            status='resolved',
            method='POST',
            endpoint_path='/api/saved/add/',
            environment='development',
            first_detected=old_15d,
            last_occurred=old_15d,
            resolved_at=old_15d + timedelta(hours=1),
        )

        # 3. Recent investigating high incident (dev)
        Incident.objects.create(
            project=proj_dev,
            endpoint=ep_dev,
            title='Recent Latency Spike',
            description='P95 exceeded 900ms',
            severity='high',
            status='investigating',
            method='POST',
            endpoint_path='/api/saved/add/',
            environment='development',
            first_detected=recent_2h,
            last_occurred=recent_2h,
        )

        # 4. Production incident (must stay isolated from development)
        Incident.objects.create(
            project=proj_prod,
            endpoint=ep_prod,
            title='Prod Gateway 502',
            description='Upstream gateway error',
            severity='high',
            status='open',
            method='GET',
            endpoint_path='/api/houses/',
            environment='production',
            first_detected=recent_2h,
            last_occurred=recent_2h,
        )

        # 5. External organization incident (must never leak)
        Incident.objects.create(
            project=proj_other,
            title='External Secret Incident',
            description='Should not be accessible',
            severity='critical',
            status='open',
            method='GET',
            endpoint_path='/secret/',
            environment='development',
            first_detected=recent_2h,
            last_occurred=recent_2h,
        )

        # Unactivated ML model entry -> mlStatus must honestly report inactive + rule fallback
        MLModelRegistry.objects.create(
            project=proj_dev,
            environment='development',
            status='COLLECTING_DATA',
            version='v1.0.0-uninitialized',
            is_active=False,
        )

        api_client.force_authenticate(user=owner)

        # 24H + development filter:
        # Unresolved 15-day-old open incident MUST stay visible; 15-day-old resolved stays hidden
        res_24h = api_client.get(
            f'/api/v1/incidents/?projectId={proj_dev.id}&environment=development&timeRange=24h&includeMeta=true'
        )
        assert res_24h.status_code == status.HTTP_200_OK
        meta = res_24h.data['meta']
        ids_24h = [i['id'] for i in res_24h.data['incidents']]
        assert len(ids_24h) == 2
        assert inc_old_open.id in ids_24h
        assert meta['criticalActive'] == 1
        assert meta['openCount'] == 1
        assert meta['investigatingCount'] == 1
        assert meta['resolvedCount'] == 0
        assert meta['inWindowCount'] == 1
        assert meta['carriedOverActiveCount'] == 1
        assert meta['mlStatus']['isActive'] is False
        assert meta['mlStatus']['status'] == 'COLLECTING_DATA'
        assert meta['mlStatus']['activeDetector'] == 'cp-rule-detector-v1.0'

        # 30D + development filter includes the 15-day-old resolved incident, still excludes criticalResolved from criticalActive
        res_30d = api_client.get(
            f'/api/v1/incidents/?projectId={proj_dev.id}&environment=development&timeRange=30d&includeMeta=true'
        )
        assert res_30d.status_code == status.HTTP_200_OK
        assert res_30d.data['meta']['total'] == 3
        assert res_30d.data['meta']['criticalTotal'] == 2
        assert res_30d.data['meta']['criticalActive'] == 1
        assert res_30d.data['meta']['resolvedCount'] == 1
        assert res_30d.data['meta']['carriedOverActiveCount'] == 0

        # Environment isolation: production filter on proj_dev returns 0; on proj_prod returns 1
        res_dev_in_prod = api_client.get(f'/api/v1/incidents/?projectId={proj_dev.id}&environment=production')
        assert len(res_dev_in_prod.data) == 0
        res_prod = api_client.get(f'/api/v1/incidents/?projectId={proj_prod.id}&environment=production')
        assert len(res_prod.data) == 1
        assert res_prod.data[0]['environment'] == 'production'

        # Combined severity + status + search filters (also ignoring 'all')
        res_combo = api_client.get(
            f'/api/v1/incidents/?projectId={proj_dev.id}&environment=development&timeRange=30d&severity=critical&status=resolved&search=timeout'
        )
        assert len(res_combo.data) == 1
        assert res_combo.data[0]['status'] == 'resolved'

        res_all = api_client.get(
            f'/api/v1/incidents/?projectId={proj_dev.id}&environment=development&timeRange=30d&severity=all&status=all'
        )
        assert len(res_all.data) == 3

        # When ML model becomes active, mlStatus reflects it dynamically
        MLModelRegistry.objects.create(
            project=proj_dev,
            environment='development',
            status='ACTIVE',
            version='v1.1.0-prod',
            is_active=True,
        )
        res_ml_active = api_client.get(
            f'/api/v1/incidents/?projectId={proj_dev.id}&environment=development&includeMeta=true'
        )
        assert res_ml_active.data['meta']['mlStatus']['isActive'] is True
        assert res_ml_active.data['meta']['mlStatus']['modelVersion'] == 'v1.1.0-prod'

    def test_actions_lifecycle_evidence_and_permissions(self, api_client, incident_audit_setup):
        owner = incident_audit_setup['owner']
        developer = incident_audit_setup['developer']
        viewer = incident_audit_setup['viewer']
        outsider = incident_audit_setup['outsider']
        proj_dev = incident_audit_setup['proj_dev']
        ep_dev = incident_audit_setup['ep_dev']

        inc = Incident.objects.create(
            project=proj_dev,
            endpoint=ep_dev,
            title='Saved Endpoint Failure',
            description='Frequent 500s',
            severity='high',
            status='open',
            method='POST',
            endpoint_path='/api/saved/add/',
            environment='development',
        )
        Anomaly.objects.create(
            project=proj_dev,
            endpoint=ep_dev,
            related_incident=inc,
            severity='high',
            metric='Error Rate',
            baseline_value=0.4,
            observed_value=25.0,
            anomaly_score=0.79,
            detector_source='cp-rule-detector-v1.0',
            model_version='cp-rule-detector-v1.0',
            description='25% errors',
        )
        # Seed real telemetry for evidence verification (1 OPTIONS preflight + 2 failing app events)
        now = timezone.now()
        TelemetryEvent.objects.create(
            project=proj_dev, endpoint=ep_dev, event_id='t_opt', raw_path='/api/saved/add/',
            normalized_path='/api/saved/add/', method='OPTIONS', status_code=200,
            response_time_ms=0.2, environment='development', timestamp=now,
        )
        TelemetryEvent.objects.create(
            project=proj_dev, endpoint=ep_dev, event_id='t_err1', raw_path='/api/saved/add/',
            normalized_path='/api/saved/add/', method='POST', status_code=500,
            response_time_ms=850.0, environment='development', app_version='1.0.0',
            error_message='IntegrityError on saved_house', error_type='IntegrityError', timestamp=now,
        )

        # 1. Viewer can read detail + evidence, but CANNOT modify status, comment, or assign
        api_client.force_authenticate(user=viewer)
        detail_res = api_client.get(f'/api/v1/incidents/{inc.id}/')
        assert detail_res.status_code == status.HTTP_200_OK
        assert detail_res.data['detectorSource'] == 'cp-rule-detector-v1.0'
        assert len(detail_res.data['relatedAnomalies']) == 1
        assert len(detail_res.data['telemetryEvidence']['latencySeries']) == 1  # OPTIONS excluded
        assert detail_res.data['telemetryEvidence']['errorGroups'][0]['statusCode'] == 500
        assert detail_res.data['telemetryEvidence']['endpointMetrics']['appVersion'] == '1.0.0'

        assert api_client.patch(f'/api/v1/incidents/{inc.id}/', {'status': 'acknowledged'}, format='json').status_code == status.HTTP_403_FORBIDDEN
        assert api_client.post(f'/api/v1/incidents/{inc.id}/comments/', {'content': 'viewer note'}, format='json').status_code == status.HTTP_403_FORBIDDEN
        assert api_client.post(f'/api/v1/incidents/{inc.id}/assign/', {'userId': developer.id}, format='json').status_code == status.HTTP_403_FORBIDDEN

        # 2. Outsider cannot access or assign across organizations
        api_client.force_authenticate(user=outsider)
        assert api_client.get(f'/api/v1/incidents/{inc.id}/').status_code == status.HTTP_404_NOT_FOUND

        api_client.force_authenticate(user=owner)
        cross_org_assign = api_client.post(
            f'/api/v1/incidents/{inc.id}/assign/',
            {'userId': outsider.id},
            format='json',
        )
        assert cross_org_assign.status_code == status.HTTP_403_FORBIDDEN

        # 3. Organization member assignment, reassignment, and unassignment
        assign1 = api_client.post(f'/api/v1/incidents/{inc.id}/assign/', {'userId': developer.id}, format='json')
        assert assign1.status_code == status.HTTP_200_OK
        assert assign1.data['assignee']['id'] == developer.id

        assign2 = api_client.post(f'/api/v1/incidents/{inc.id}/assign/', {'userId': owner.id}, format='json')
        assert assign2.status_code == status.HTTP_200_OK
        assert assign2.data['assignee']['id'] == owner.id

        unassign = api_client.post(f'/api/v1/incidents/{inc.id}/assign/', {'userId': ''}, format='json')
        assert unassign.status_code == status.HTTP_200_OK
        assert unassign.data['assignee'] is None

        # 4. Developer can acknowledge, investigate, resolve, reopen, and comment (rejecting blank comments)
        api_client.force_authenticate(user=developer)
        blank_comment = api_client.post(f'/api/v1/incidents/{inc.id}/comments/', {'content': '   '}, format='json')
        assert blank_comment.status_code == status.HTTP_400_BAD_REQUEST

        c_res = api_client.post(f'/api/v1/incidents/{inc.id}/comments/', {'content': 'Checking DB indexes'}, format='json')
        assert c_res.status_code == status.HTTP_200_OK
        assert len(c_res.data['comments']) == 1

        for next_status in ('acknowledged', 'investigating', 'resolved'):
            st_res = api_client.patch(f'/api/v1/incidents/{inc.id}/', {'status': next_status}, format='json')
            assert st_res.status_code == status.HTTP_200_OK
            assert st_res.data['status'] == next_status

        inc.refresh_from_db()
        assert inc.resolved_at is not None

        # Reopen resolved incident
        reopen_res = api_client.patch(f'/api/v1/incidents/{inc.id}/', {'status': 'open'}, format='json')
        assert reopen_res.status_code == status.HTTP_200_OK
        assert reopen_res.data['status'] == 'open'
        assert reopen_res.data['resolvedAt'] is None

        # Org members list exposes userId matching User.id
        members_res = api_client.get('/api/v1/organizations/current/members/')
        assert members_res.status_code == status.HTTP_200_OK
        assert any(m['userId'] == developer.id for m in members_res.data)
