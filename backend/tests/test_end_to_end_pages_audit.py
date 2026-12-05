from datetime import timedelta
import pytest
from django.utils import timezone
from rest_framework import status

from apps.accounts.models import User
from apps.ai_assistant.models import (
    DebugChecklistItem,
    EvidenceCard,
    Investigation,
    InvestigationMessage,
)
from apps.anomalies.models import Anomaly
from apps.endpoints.models import Endpoint
from apps.incidents.models import Incident
from apps.organizations.models import Organization, OrganizationMembership
from apps.projects.models import Project, ProjectAPIKey
from apps.telemetry.models import TelemetryEvent


@pytest.fixture
def workspace_setup(db):
    owner = User.objects.create_user(
        email='owner@homesync.local',
        name='Owner Engineer',
        password='Password123!',
        role='owner',
    )
    viewer = User.objects.create_user(
        email='viewer@homesync.local',
        name='Viewer User',
        password='Password123!',
        role='viewer',
    )
    org = Organization.objects.create(name='HomeSync Org', created_by=owner)
    owner_mem = OrganizationMembership.objects.create(organization=org, user=owner, role='owner')
    viewer_mem = OrganizationMembership.objects.create(organization=org, user=viewer, role='viewer')
    proj = Project.objects.create(
        organization=org,
        name='HomeSyncAI',
        environment='development',
        base_url='http://127.0.0.1:8001',
    )
    proj2 = Project.objects.create(
        organization=org,
        name='BillingAPI',
        environment='staging',
        base_url='https://billing.internal',
    )
    return {
        'owner': owner,
        'viewer': viewer,
        'org': org,
        'owner_mem': owner_mem,
        'viewer_mem': viewer_mem,
        'project': proj,
        'project2': proj2,
    }


@pytest.mark.django_db
class TestEndToEndPagesAudit:
    def test_organization_preferences_persist_and_member_removal(self, api_client, workspace_setup):
        owner = workspace_setup['owner']
        viewer = workspace_setup['viewer']
        owner_mem = workspace_setup['owner_mem']
        viewer_mem = workspace_setup['viewer_mem']

        # Viewer cannot patch org settings
        api_client.force_authenticate(user=viewer)
        denied = api_client.patch(
            '/api/v1/organizations/current/',
            data={'name': 'Hijacked'},
            format='json',
        )
        assert denied.status_code == status.HTTP_403_FORBIDDEN

        # Owner updates org name, retentionDays, and deep-merged preferences across two saves
        api_client.force_authenticate(user=owner)
        res1 = api_client.patch(
            '/api/v1/organizations/current/',
            data={
                'name': 'HomeSync Production Org',
                'retentionDays': 90,
                'preferences': {
                    'notifications': {'criticalIncidents': True, 'weeklyDigest': True},
                    'workspace': {'defaultEnvironment': 'development'},
                },
            },
            format='json',
        )
        assert res1.status_code == status.HTTP_200_OK
        assert res1.data['name'] == 'HomeSync Production Org'
        assert res1.data['retentionDays'] == 90

        res2 = api_client.patch(
            '/api/v1/organizations/current/',
            data={
                'preferences': {
                    'alerts': {'latencyCeilingMs': 750, 'errorRateThreshold': 2.5},
                },
            },
            format='json',
        )
        assert res2.status_code == status.HTTP_200_OK
        # First section's preferences remain intact after second partial update
        assert res2.data['preferences']['notifications']['weeklyDigest'] is True
        assert res2.data['preferences']['alerts']['latencyCeilingMs'] == 750

        # Invite & remove team member
        invite_res = api_client.post(
            '/api/v1/organizations/current/members/',
            data={'email': 'sre@homesync.local', 'role': 'developer'},
            format='json',
        )
        assert invite_res.status_code == status.HTTP_201_CREATED
        new_mem_id = invite_res.data['id']

        del_res = api_client.delete(f'/api/v1/organizations/current/members/{new_mem_id}/')
        assert del_res.status_code == status.HTTP_204_NO_CONTENT

        # Cannot remove owner
        owner_del = api_client.delete(f'/api/v1/organizations/current/members/{owner_mem.id}/')
        assert owner_del.status_code == status.HTTP_400_BAD_REQUEST
        # Viewer still cannot remove owner
        api_client.force_authenticate(user=viewer)
        viewer_del = api_client.delete(f'/api/v1/organizations/current/members/{viewer_mem.id}/')
        assert viewer_del.status_code == status.HTTP_403_FORBIDDEN

    def test_manual_endpoint_registration_and_scoped_metrics(self, api_client, workspace_setup):
        owner = workspace_setup['owner']
        viewer = workspace_setup['viewer']
        proj = workspace_setup['project']

        api_client.force_authenticate(user=viewer)
        viewer_post = api_client.post(
            '/api/v1/endpoints/',
            data={'projectId': proj.id, 'method': 'GET', 'path': '/api/v1/healthz/'},
            format='json',
        )
        assert viewer_post.status_code == status.HTTP_403_FORBIDDEN

        api_client.force_authenticate(user=owner)
        create_res = api_client.post(
            '/api/v1/endpoints/',
            data={'projectId': proj.id, 'method': 'POST', 'path': '/api/houses/42/'},
            format='json',
        )
        assert create_res.status_code == status.HTTP_201_CREATED
        assert create_res.data['path'] == '/api/houses/{id}/'
        assert create_res.data['health'] == 'unknown'
        ep_id = create_res.data['id']

        # Duplicate returns 200 without creating second row
        dup_res = api_client.post(
            '/api/v1/endpoints/',
            data={'projectId': proj.id, 'method': 'POST', 'path': '/api/houses/99/'},
            format='json',
        )
        assert dup_res.status_code == status.HTTP_200_OK
        assert dup_res.data['id'] == ep_id

        # Visible in windowScoped when includeZeroEvents=true
        scoped_list = api_client.get(
            f'/api/v1/endpoints/?projectId={proj.id}&environment=development&timeRange=24h&windowScoped=true&includeZeroEvents=true'
        )
        assert scoped_list.status_code == status.HTTP_200_OK
        assert any(e['id'] == ep_id for e in scoped_list.data)

        # Endpoint with historical latency does NOT return flat fake latency in empty metric buckets
        ep_live = Endpoint.objects.create(
            project=proj,
            method='POST',
            path='/api/auth/signup/',
            request_count=20,
            avg_latency=300.0,
            p50_latency=280.0,
            p95_latency=950.0,
            error_rate=10.0,
            health='degraded',
            last_activity=timezone.now(),
        )
        TelemetryEvent.objects.create(
            project=proj,
            endpoint=ep_live,
            method='POST',
            raw_path='/api/auth/signup/',
            normalized_path='/api/auth/signup/',
            status_code=500,
            response_time_ms=950.0,
            environment='development',
            app_version='1.0.0',
            error_type='ValueError',
            error_message='Email already registered',
            timestamp=timezone.now() - timedelta(minutes=2),
        )

        metrics_res = api_client.get(f'/api/v1/endpoints/{ep_live.id}/metrics/?timeRange=30d&environment=development')
        assert metrics_res.status_code == status.HTTP_200_OK
        assert len(metrics_res.data) == 30
        zero_buckets = [b for b in metrics_res.data if b['requests'] == 0]
        assert len(zero_buckets) >= 28
        assert all(b['p95Latency'] == 0.0 and b['avgLatency'] == 0.0 for b in zero_buckets)

        # Scoped endpoint detail & endpointId traffic stream
        staging_detail = api_client.get(f'/api/v1/endpoints/{ep_live.id}/?environment=staging&timeRange=24h')
        assert staging_detail.status_code == status.HTTP_200_OK
        assert staging_detail.data['requestCount'] == 0
        assert staging_detail.data['health'] == 'unknown'

        stream_res = api_client.get(
            f'/api/v1/traffic/?projectId={proj.id}&environment=development&endpointId={ep_live.id}&includeMeta=true'
        )
        assert stream_res.status_code == status.HTTP_200_OK
        assert len(stream_res.data['events']) == 1
        assert stream_res.data['events'][0]['error'] == 'Email already registered'

    def test_ai_investigator_real_telemetry_and_stale_refresh(self, api_client, workspace_setup, monkeypatch):
        owner = workspace_setup['owner']
        proj = workspace_setup['project']

        def _fake_generate(system_instruction, user_prompt, **kwargs):
            # Assert structured RAG context carries real DB telemetry, deployment & detector facts
            assert 'configured=False' in user_prompt
            assert 'sdk_app_version=1.0.0' in user_prompt
            assert 'cp-rule-detector-v1.0' in user_prompt
            assert 'null value in column owner_id' in user_prompt
            return {
                'text': (
                    '1. **Problem Summary**\n'
                    'CI/CD deployment metadata is not configured (configured=False); latest observed SDK app_version is 1.0.0.\n'
                    '2. **Verified Evidence**\n'
                    'Detected by anomaly detector cp-rule-detector-v1.0 with PostgreSQL IntegrityError telemetry: '
                    'null value in column owner_id violates not-null constraint.'
                ),
                'model': 'gemini-2.5-flash',
                'usage': {'promptTokens': 220, 'candidatesTokens': 45, 'totalTokens': 265},
                'response_id': 'mock_resp_e2e_1',
            }

        monkeypatch.setattr(
            'apps.ai_assistant.rag.assistant.generate_grounded_content',
            _fake_generate,
        )

        ep = Endpoint.objects.create(
            project=proj,
            method='POST',
            path='/api/houses/create/',
            request_count=8,
            avg_latency=190.0,
            p95_latency=610.0,
            error_rate=25.0,
            status_5xx=2,
            health='critical',
            last_activity=timezone.now(),
        )
        TelemetryEvent.objects.create(
            project=proj,
            endpoint=ep,
            method='POST',
            raw_path='/api/houses/create/',
            normalized_path='/api/houses/create/',
            status_code=500,
            response_time_ms=610.0,
            environment='development',
            app_version='1.0.0',
            error_type='IntegrityError',
            error_message='null value in column owner_id violates not-null constraint',
            timestamp=timezone.now() - timedelta(minutes=3),
        )
        inc = Incident.objects.create(
            project=proj,
            endpoint=ep,
            title='Server Error Spike on POST /api/houses/create/',
            description='2 HTTP 500 errors observed',
            severity='critical',
            status='open',
            method='POST',
            endpoint_path='/api/houses/create/',
            environment='development',
            occurrence_count=2,
        )
        Anomaly.objects.create(
            project=proj,
            endpoint=ep,
            related_incident=inc,
            environment='development',
            severity='critical',
            metric='Error Rate (%)',
            baseline_value=0.0,
            observed_value=25.0,
            anomaly_score=0.92,
            detector_source='cp-rule-detector-v1.0',
            description='Spike in 5xx responses',
        )

        # Simulate stale legacy Investigation record saved before audit fix
        inv = Investigation.objects.create(incident=inc, suggested_actions=['Old action'])
        EvidenceCard.objects.create(
            investigation=inv,
            title='Deployment Context (2.4.1)',
            card_type='deployment',
            content='Release 2.4.1 Commit a8f9c2d',
            source='CI/CD Deployment Feed',
            verified=True,
        )
        DebugChecklistItem.objects.create(
            investigation=inv,
            label='Validate API response schema against uploaded OpenAPI contract',
            completed=False,
        )
        InvestigationMessage.objects.create(
            investigation=inv,
            role='assistant',
            content='Connection pool saturation caused by long-running transactions introduced in commit a8f9c2d.',
        )

        api_client.force_authenticate(user=owner)
        res = api_client.get(f'/api/v1/ai/investigations/{inc.id}/')
        assert res.status_code == status.HTTP_200_OK

        cards = res.data['evidenceCards']
        assert any('null value in column owner_id' in c['content'] for c in cards)
        assert not any(c['source'] == 'CI/CD Deployment Feed' for c in cards)
        assert not any('OpenAPI contract' in c['label'] for c in res.data['debugChecklist'])
        assert len(res.data['hypotheses']) >= 1
        assert len(res.data['suggestedQuestions']) >= 4
        assert 'Connection pool saturation' not in res.data['messages'][0]['content']

        # Intent-aware follow-up answers cite real unconfigured CI/CD + SDK app version
        dep_reply = api_client.post(
            f"/api/v1/ai/investigations/{res.data['id']}/messages/",
            data={'message': 'Which deployment commit triggered this?'},
            format='json',
        )
        assert dep_reply.status_code == status.HTTP_201_CREATED
        assert 'not configured' in dep_reply.data['content'].lower()
        assert '1.0.0' in dep_reply.data['content']

        anom_reply = api_client.post(
            f"/api/v1/ai/investigations/{res.data['id']}/messages/",
            data={'message': 'Which anomalies triggered this incident?'},
            format='json',
        )
        assert anom_reply.status_code == status.HTTP_201_CREATED
        assert 'cp-rule-detector-v1.0' in anom_reply.data['content']

    def test_api_key_creation_targets_specific_project(self, api_client, workspace_setup):
        owner = workspace_setup['owner']
        proj2 = workspace_setup['project2']

        api_client.force_authenticate(user=owner)
        res = api_client.post(
            '/api/v1/keys/',
            data={'name': 'Billing Staging Key', 'projectId': proj2.id},
            format='json',
        )
        assert res.status_code == status.HTTP_201_CREATED
        assert res.data['projectId'] == proj2.id
        assert res.data['projectName'] == 'BillingAPI'
        key_obj = ProjectAPIKey.objects.get(id=res.data['id'])
        assert key_obj.project_id == proj2.id
