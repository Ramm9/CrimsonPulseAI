from celery import shared_task
import logging
import numpy as np
from django.utils import timezone
from datetime import timedelta
from apps.endpoints.models import Endpoint
from apps.telemetry.models import TelemetryEvent

logger = logging.getLogger(__name__)


@shared_task(bind=True, max_retries=3, default_retry_delay=10)
def aggregate_endpoint_metrics_task(self, endpoint_id: str, environment: str | None = None):
    """
    Recalculates latency distributions and error rates for an endpoint from valid
    application TelemetryEvent records (strictly excluding OPTIONS preflights and
    malformed negative/null response times).
    """
    try:
        endpoint = Endpoint.objects.filter(id=endpoint_id).first()
        if not endpoint:
            return {'status': 'skipped', 'reason': f'Endpoint {endpoint_id} not found'}

        since = timezone.now() - timedelta(hours=24)
        events = (
            TelemetryEvent.objects.filter(
                endpoint=endpoint,
                timestamp__gte=since,
                response_time_ms__gte=0,
            )
            .exclude(method='OPTIONS')
        )
        if environment and environment != 'all':
            events = events.filter(environment=environment)

        count = events.count()
        if count == 0:
            return {'status': 'noop', 'endpoint_id': endpoint_id}

        durations = list(events.order_by('response_time_ms').values_list('response_time_ms', flat=True))
        status_5xx = events.filter(status_code__gte=500).count()
        status_4xx = events.filter(status_code__gte=400, status_code__lt=500).count()

        p50 = float(np.percentile(durations, 50)) if durations else 0.0
        p95 = float(np.percentile(durations, 95)) if durations else 0.0
        p99 = float(np.percentile(durations, 99)) if durations else 0.0
        avg_lat = round(sum(durations) / count, 2) if count else 0.0
        # Consistent overall error rate (4xx + 5xx) / count aligned with ingestion
        error_rate = round(((status_4xx + status_5xx) / count) * 100.0, 2) if count else 0.0

        if status_5xx >= 3 or (count > 0 and (status_5xx / count) >= 0.05) or avg_lat > 2000.0:
            health = 'critical'
        elif status_5xx > 0 or (count > 0 and (status_4xx / count) >= 0.20) or avg_lat > 600.0:
            health = 'degraded'
        else:
            health = 'healthy'

        endpoint.request_count = count
        endpoint.avg_latency = avg_lat
        endpoint.p50_latency = round(p50, 2)
        endpoint.p95_latency = round(p95, 2)
        endpoint.p99_latency = round(p99, 2)
        endpoint.error_rate = error_rate
        endpoint.health = health
        endpoint.status_5xx = status_5xx
        endpoint.status_4xx = status_4xx
        endpoint.save()

        return {
            'status': 'success',
            'endpoint_id': endpoint_id,
            'request_count': count,
            'error_rate': error_rate,
            'p95': endpoint.p95_latency,
            'health': health,
        }
    except Exception as exc:
        logger.error("Error aggregating endpoint metrics for %s: %s", endpoint_id, exc)
        raise self.retry(exc=exc)
