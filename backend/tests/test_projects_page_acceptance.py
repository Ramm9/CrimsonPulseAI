import pytest
import json
import yaml
from datetime import timedelta
from django.utils import timezone
from rest_framework import status
from apps.accounts.models import User
from apps.organizations.models import Organization, OrganizationMembership
from apps.projects.models import Project, ProjectAPIKey
from apps.endpoints.models import Endpoint
from apps.telemetry.models import TelemetryEvent
from apps.contracts.models import APIContract

@pytest.fixture
def org_and_user(db):
    user = User.objects.create_user(
        email='lead@nexus.internal',
        name='Lead Engineer',
        password='Password123!',
        role='admin',
    )
    org = Organization.objects.create(name="Lead Engineer's Workspace", created_by=user)
    OrganizationMembership.objects.create(organization=org, user=user, role='owner')
    return org, user

@pytest.fixture
def competitor_org_and_user(db):
    user = User.objects.create_user(
        email='attacker@external.org',
        name='Attacker User',
        password='Password123!',
        role='developer',
    )
    org = Organization.objects.create(name="External Workspace", created_by=user)
    OrganizationMembership.objects.create(organization=org, user=user, role='owner')
    return org, user

@pytest.mark.django_db
class TestProjectsPageAcceptance:
    """Acceptance test suite for CrimsonPulse AI Projects page requirements."""

    # 1. Project Name Validation
    def test_project_name_validation(self, api_client, org_and_user):
        org, user = org_and_user
        api_client.force_authenticate(user=user)

        # 1a. Empty name rejected
        res = api_client.post('/api/v1/projects/', data={'name': '', 'baseUrl': 'https://api.nexus.io'}, format='json')
        assert res.status_code == status.HTTP_400_BAD_REQUEST

        # 1b. Whitespace-only name rejected
        res = api_client.post('/api/v1/projects/', data={'name': '   ', 'baseUrl': 'https://api.nexus.io'}, format='json')
        assert res.status_code == status.HTTP_400_BAD_REQUEST

        # 1c. Name under 2 characters rejected
        res = api_client.post('/api/v1/projects/', data={'name': 'A', 'baseUrl': 'https://api.nexus.io'}, format='json')
        assert res.status_code == status.HTTP_400_BAD_REQUEST

        # 1d. Name over 255 characters rejected
        res = api_client.post('/api/v1/projects/', data={'name': 'X' * 256, 'baseUrl': 'https://api.nexus.io'}, format='json')
        assert res.status_code == status.HTTP_400_BAD_REQUEST

        # 1e. Whitespace trimmed automatically
        res = api_client.post('/api/v1/projects/', data={'name': '   Clean Trim Service   ', 'baseUrl': 'https://api.nexus.io'}, format='json')
        assert res.status_code == status.HTTP_201_CREATED
        assert res.data['name'] == 'Clean Trim Service'
        assert res.data['slug'] == 'clean-trim-service'

    # 2. Base URL Validation
    def test_base_url_validation(self, api_client, org_and_user):
        org, user = org_and_user
        api_client.force_authenticate(user=user)

        # 2a. Loopback / localhost allowed in development
        res = api_client.post('/api/v1/projects/', data={
            'name': 'Dev HomeSync Service',
            'baseUrl': 'http://127.0.0.1:8001',
            'environment': 'development',
        }, format='json')
        assert res.status_code == status.HTTP_201_CREATED
        assert res.data['baseUrl'] == 'http://127.0.0.1:8001'

        res_local = api_client.post('/api/v1/projects/', data={
            'name': 'Localhost Service',
            'baseUrl': 'http://localhost:3000',
            'environment': 'development',
        }, format='json')
        assert res_local.status_code == status.HTTP_201_CREATED

        # 2b. Missing scheme rejected
        res_noscheme = api_client.post('/api/v1/projects/', data={
            'name': 'Invalid No Scheme',
            'baseUrl': 'api.nexus.io',
            'environment': 'development',
        }, format='json')
        assert res_noscheme.status_code == status.HTTP_400_BAD_REQUEST
        assert 'baseUrl' in res_noscheme.data or 'baseUrl' in res_noscheme.data.get('detail', {})

        # 2c. Embedded credentials (@) rejected
        res_creds = api_client.post('/api/v1/projects/', data={
            'name': 'Insecure Creds URL',
            'baseUrl': 'https://admin:secretPass123@api.nexus.io',
            'environment': 'development',
        }, format='json')
        assert res_creds.status_code == status.HTTP_400_BAD_REQUEST

        # 2d. Production requires HTTPS unless loopback
        res_prod_http = api_client.post('/api/v1/projects/', data={
            'name': 'Prod Insecure',
            'baseUrl': 'http://insecure-api.nexus.io',
            'environment': 'production',
        }, format='json')
        assert res_prod_http.status_code == status.HTTP_400_BAD_REQUEST

        res_prod_https = api_client.post('/api/v1/projects/', data={
            'name': 'Prod Secure',
            'baseUrl': 'https://secure-api.nexus.io',
            'environment': 'production',
        }, format='json')
        assert res_prod_https.status_code == status.HTTP_201_CREATED

    # 3. Multi-tenant Isolation
    def test_multi_tenant_isolation(self, api_client, org_and_user, competitor_org_and_user):
        org1, user1 = org_and_user
        org2, user2 = competitor_org_and_user

        proj1 = Project.objects.create(organization=org1, name='Tenant1 API', base_url='https://tenant1.io')
        proj2 = Project.objects.create(organization=org2, name='Tenant2 API', base_url='https://tenant2.io')

        # User 1 cannot access Tenant 2 project
        api_client.force_authenticate(user=user1)
        res_get = api_client.get(f'/api/v1/projects/{proj2.id}/')
        assert res_get.status_code in [status.HTTP_404_NOT_FOUND, status.HTTP_403_FORBIDDEN]

        res_delete = api_client.delete(f'/api/v1/projects/{proj2.id}/')
        assert res_delete.status_code in [status.HTTP_404_NOT_FOUND, status.HTTP_403_FORBIDDEN]

        res_rotate = api_client.post(f'/api/v1/projects/{proj2.id}/keys/some_key/rotate/')
        assert res_rotate.status_code in [status.HTTP_404_NOT_FOUND, status.HTTP_403_FORBIDDEN]

    # 4. Project Health & Operational Derivation
    def test_project_health_derivation(self, api_client, org_and_user):
        org, user = org_and_user
        api_client.force_authenticate(user=user)

        # 4a. Project with 0 requests reports healthy or unknown
        proj_empty = Project.objects.create(organization=org, name='Brand New Empty API', base_url='https://empty.io')
        res_empty = api_client.get(f'/api/v1/projects/{proj_empty.id}/')
        assert res_empty.status_code == status.HTTP_200_OK
        assert res_empty.data['health'] in ['healthy', 'unknown']
        assert res_empty.data['totalRequests'] == 0

        # 4b. Project with critical endpoint reports 'critical'
        proj_crit = Project.objects.create(organization=org, name='Degraded Microservice', base_url='https://crit.io')
        ep_crit = Endpoint.objects.create(
            project=proj_crit,
            method='GET',
            path='/api/houses/',
            request_count=50,
            status_2xx=40,
            status_4xx=5,
            status_5xx=5,
            health='critical',
        )
        now = timezone.now()
        for i in range(10):
            TelemetryEvent.objects.create(
                project=proj_crit,
                endpoint=ep_crit,
                method='GET',
                status_code=500 if i < 2 else 200,
                response_time_ms=200.0,
                timestamp=now - timedelta(minutes=i),
            )
        res_crit = api_client.get(f'/api/v1/projects/{proj_crit.id}/')
        assert res_crit.status_code == status.HTTP_200_OK
        assert res_crit.data['health'] == 'critical'
        assert 'healthReason' in res_crit.data
        assert 'critical' in res_crit.data['healthReason'].lower() or 'error' in res_crit.data['healthReason'].lower()

    # 5. OPTIONS Preflight Accounting
    def test_options_preflight_accounting(self, api_client, org_and_user):
        org, user = org_and_user
        api_client.force_authenticate(user=user)

        now = timezone.now()
        proj = Project.objects.create(organization=org, name='CORS Monitored API', base_url='https://cors.io')
        # Standard application endpoint
        ep_app = Endpoint.objects.create(
            project=proj,
            method='GET',
            path='/api/devices/',
            request_count=100,
            status_2xx=100,
            health='healthy',
        )
        for i in range(100):
            TelemetryEvent.objects.create(
                project=proj,
                endpoint=ep_app,
                method='GET',
                status_code=200,
                response_time_ms=50.0,
                timestamp=now - timedelta(seconds=i * 2),
            )
        # OPTIONS preflight endpoint
        ep_opt = Endpoint.objects.create(
            project=proj,
            method='OPTIONS',
            path='/api/devices/',
            request_count=45,
            status_2xx=45,
            health='healthy',
        )
        for i in range(45):
            TelemetryEvent.objects.create(
                project=proj,
                endpoint=ep_opt,
                method='OPTIONS',
                status_code=200,
                response_time_ms=0.5,
                timestamp=now - timedelta(seconds=i * 3),
            )

        res = api_client.get(f'/api/v1/projects/{proj.id}/')
        assert res.status_code == status.HTTP_200_OK
        assert res.data['totalRequests'] == 145
        assert res.data['appRequests'] == 100
        assert res.data['preflightRequests'] == 45

    # 6. Search and Environment Filters
    def test_project_search_and_filter(self, api_client, org_and_user):
        org, user = org_and_user
        api_client.force_authenticate(user=user)

        proj_dev = Project.objects.create(
            organization=org,
            name='HomeSyncAI IoT Gateway',
            slug='homesyncai-iot-gateway',
            description='Smart home automation bridge',
            environment='development',
            base_url='http://127.0.0.1:8001',
        )
        proj_prod = Project.objects.create(
            organization=org,
            name='Cloud Payments Core',
            slug='cloud-payments-core',
            description='Card processing backend',
            environment='production',
            base_url='https://pay.crimsonpulse.com',
        )

        # Filter by environment
        res_dev = api_client.get('/api/v1/projects/?environment=development')
        assert res_dev.status_code == status.HTTP_200_OK
        dev_ids = [p['id'] for p in res_dev.data]
        assert proj_dev.id in dev_ids
        assert proj_prod.id not in dev_ids

        res_prod = api_client.get('/api/v1/projects/?environment=production')
        assert res_prod.status_code == status.HTTP_200_OK
        prod_ids = [p['id'] for p in res_prod.data]
        assert proj_prod.id in prod_ids
        assert proj_dev.id not in prod_ids

        # Search by name
        res_search_name = api_client.get('/api/v1/projects/?search=HomeSyncAI')
        assert len(res_search_name.data) == 1
        assert res_search_name.data[0]['id'] == proj_dev.id

        # Search by description
        res_search_desc = api_client.get('/api/v1/projects/?search=automation')
        assert len(res_search_desc.data) == 1
        assert res_search_desc.data[0]['id'] == proj_dev.id

        # Search by base_url
        res_search_url = api_client.get('/api/v1/projects/?search=127.0.0.1')
        assert len(res_search_url.data) == 1
        assert res_search_url.data[0]['id'] == proj_dev.id

    # 7. OpenAPI Spec Import
    def test_openapi_spec_import_json_and_yaml(self, api_client, org_and_user):
        org, user = org_and_user
        api_client.force_authenticate(user=user)

        proj = Project.objects.create(organization=org, name='Contract Test API', base_url='https://contract.io')

        # 7a. OpenAPI 3.0 JSON
        spec_json = json.dumps({
            "openapi": "3.0.0",
            "info": {"title": "Contract Spec", "version": "1.0.0"},
            "paths": {
                "/api/v1/users/": {
                    "get": {"summary": "Get users", "responses": {"200": {"description": "OK"}}},
                    "post": {"summary": "Create user", "responses": {"201": {"description": "Created"}}},
                },
                "/api/v1/orders/": {
                    "get": {"summary": "Get orders", "responses": {"200": {"description": "OK"}}},
                }
            }
        })
        res_json = api_client.post('/api/v1/contracts/specs/', data={
            'projectId': proj.id,
            'name': 'E-Commerce Spec JSON',
            'version': '1.0.0',
            'content': spec_json,
        }, format='json')
        assert res_json.status_code == status.HTTP_201_CREATED
        assert res_json.data['operationsParsed'] == 3
        assert res_json.data['endpointsRegistered'] == 3

        # Verify endpoints were registered in cp_endpoints with request_count = 0 and health = 'unknown'
        endpoints = Endpoint.objects.filter(project=proj)
        assert endpoints.count() == 3
        for ep in endpoints:
            assert ep.request_count == 0
            assert ep.health == 'unknown'

        # 7b. OpenAPI 3.0 YAML
        spec_yaml = """
openapi: 3.0.0
info:
  title: Analytics API
  version: 2.1.0
paths:
  /api/v1/metrics/:
    get:
      summary: Retrieve metrics
      responses:
        '200':
          description: OK
"""
        res_yaml = api_client.post('/api/v1/contracts/specs/', data={
            'projectId': proj.id,
            'name': 'Analytics Spec YAML',
            'version': '2.1.0',
            'content': spec_yaml,
        }, format='json')
        assert res_yaml.status_code == status.HTTP_201_CREATED
        assert res_yaml.data['endpointsRegistered'] == 1

        # 7c. Invalid Spec Syntax rejected
        res_invalid_syntax = api_client.post('/api/v1/contracts/specs/', data={
            'projectId': proj.id,
            'name': 'Broken JSON',
            'version': '1.0.0',
            'content': '{ invalid json without quotes: ',
        }, format='json')
        assert res_invalid_syntax.status_code == status.HTTP_400_BAD_REQUEST

        # 7d. Missing paths dictionary rejected
        res_no_paths = api_client.post('/api/v1/contracts/specs/', data={
            'projectId': proj.id,
            'name': 'Spec Without Paths',
            'version': '1.0.0',
            'content': json.dumps({"openapi": "3.0.0", "info": {"title": "No paths", "version": "1.0"}}),
        }, format='json')
        assert res_no_paths.status_code == status.HTTP_400_BAD_REQUEST

    # 8. API Key Lifecycle & Security
    def test_api_key_lifecycle_and_rotation(self, api_client, org_and_user):
        org, user = org_and_user
        api_client.force_authenticate(user=user)

        # 8a. Creation provisions key and returns fullKey once
        res_create = api_client.post('/api/v1/projects/', data={
            'name': 'Security Audit Service',
            'baseUrl': 'https://audit.io',
        }, format='json')
        assert res_create.status_code == status.HTTP_201_CREATED
        proj_id = res_create.data['id']
        full_key = res_create.data['fullKey']
        assert full_key.startswith('cpk_live_')

        # Verify key hash in DB
        db_key = ProjectAPIKey.objects.get(project_id=proj_id)
        assert db_key.status == 'active'
        assert db_key.key_hash is not None
        assert full_key not in db_key.key_hash  # Hashed with sha256

        # 8b. Subsequent project list or detail does not expose fullKey
        res_detail = api_client.get(f'/api/v1/projects/{proj_id}/')
        assert 'fullKey' not in res_detail.data
        assert '****' in res_detail.data['apiKey']

        # 8c. Rotate key
        res_rotate = api_client.post(f'/api/v1/projects/{proj_id}/keys/{db_key.id}/rotate/')
        assert res_rotate.status_code in [status.HTTP_200_OK, status.HTTP_201_CREATED]
        new_full_key = res_rotate.data['fullKey']
        assert new_full_key.startswith('cpk_live_')
        assert new_full_key != full_key

        # Verify old key is revoked and new key is active
        db_key.refresh_from_db()
        assert db_key.status == 'revoked'
        assert db_key.revoked_at is not None

        new_db_key = ProjectAPIKey.objects.filter(project_id=proj_id, status='active').first()
        assert new_db_key is not None
        assert new_db_key.id != db_key.id

