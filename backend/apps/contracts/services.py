import json
import yaml
from django.utils import timezone
from rest_framework.exceptions import ValidationError
from apps.projects.models import Project
from apps.endpoints.models import Endpoint
from apps.contracts.models import APIContract, ContractViolation
from common.utils import normalize_path

def parse_and_validate_spec(
    project: Project,
    name: str,
    version: str,
    content_str: str,
) -> tuple[APIContract, list[ContractViolation]]:
    """
    Parses an OpenAPI / Swagger specification (JSON or YAML).
    Validates document structure, extracts routes, registers contract endpoints
    without manufacturing fake traffic, and records drift violations against live telemetry.
    """
    if not content_str or not content_str.strip():
        raise ValidationError("Specification content cannot be empty.")

    # 1. Parse JSON or YAML
    parsed = None
    try:
        parsed = json.loads(content_str)
    except Exception:
        try:
            parsed = yaml.safe_load(content_str)
        except Exception:
            pass

    if not isinstance(parsed, dict):
        raise ValidationError("Invalid specification syntax: Content must be a valid JSON or YAML object.")

    # 2. Version validation
    spec_version = parsed.get('openapi') or parsed.get('swagger')
    if not spec_version:
        raise ValidationError(
            "Invalid specification format: Document must contain an 'openapi' (e.g. 3.0.0, 3.1.0) "
            "or 'swagger' (2.0) version field."
        )

    # 3. Paths validation
    paths = parsed.get('paths')
    if not isinstance(paths, dict):
        raise ValidationError("Invalid specification format: Document must contain a 'paths' object.")

    operations_parsed = 0
    endpoints_registered = 0
    duplicates_skipped = 0
    valid_methods = {'GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS', 'HEAD'}

    # 4. Pre-register declared contract endpoints for target project
    for raw_path, route_def in paths.items():
        if not isinstance(route_def, dict):
            continue
        norm_path = normalize_path(raw_path)
        for method_key in route_def.keys():
            upper_m = method_key.upper()
            if upper_m in valid_methods:
                operations_parsed += 1
                _, created = Endpoint.objects.get_or_create(
                    project=project,
                    method=upper_m,
                    path=norm_path,
                    defaults={
                        'health': 'unknown',
                        'request_count': 0,
                        'avg_latency': 0.0,
                        'error_rate': 0.0,
                    },
                )
                if created:
                    endpoints_registered += 1
                else:
                    duplicates_skipped += 1

    # 5. Create Contract record
    contract = APIContract.objects.create(
        project=project,
        name=name.strip(),
        version=version.strip() if version else 'v1.0',
        endpoint_count=operations_parsed,
        status='pending',
        raw_content=content_str[:50000],  # Bounded raw storage
        parsed_spec=parsed,
    )

    contract.import_stats = {
        'operationsParsed': operations_parsed,
        'endpointsRegistered': endpoints_registered,
        'duplicatesSkipped': duplicates_skipped,
        'specVersion': str(spec_version),
    }

    # 6. Check for Violations against live endpoints
    violations = []
    now = timezone.now()
    declared_paths = set(normalize_path(p) for p in paths.keys())

    live_endpoints = Endpoint.objects.filter(project=project)
    for ep in live_endpoints:
        # Check if live endpoint is missing from declared contract
        if declared_paths and ep.path not in declared_paths:
            v = ContractViolation.objects.create(
                spec=contract,
                endpoint=ep.path,
                method=ep.method,
                type='breaking_change',
                field='route',
                expected=f"Documented in {contract.name} specification",
                observed=f"Undocumented active endpoint handling traffic ({ep.request_count} requests)",
                severity='warning',
                detected_at=now,
            )
            violations.append(v)

        # Check for status code violations if endpoint has high 4xx/5xx errors
        if ep.status_5xx > 0:
            v = ContractViolation.objects.create(
                spec=contract,
                endpoint=ep.path,
                method=ep.method,
                type='status_code_mismatch',
                field='status_code',
                expected="200 OK / 201 Created",
                observed=f"HTTP 500 Internal Server Error ({ep.status_5xx} occurrences)",
                severity='error',
                detected_at=now,
            )
            violations.append(v)

    # Update contract status
    contract.status = 'violations_found' if violations else 'valid'
    contract.save(update_fields=['status'])

    return contract, violations

