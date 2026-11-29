from celery import shared_task
import logging
from apps.endpoints.models import Endpoint
from apps.anomalies.models import MLModelRegistry
from apps.anomalies.services import evaluate_endpoint_anomalies
from apps.anomalies.ml.inference import run_ml_inference_for_window
from apps.anomalies.ml.drift import evaluate_model_drift
from apps.anomalies.ml.training import train_isolation_forest_model
from apps.anomalies.ml.data_readiness import assess_project_data_readiness

logger = logging.getLogger(__name__)


@shared_task(bind=True, max_retries=3, default_retry_delay=15)
def evaluate_endpoint_anomalies_task(self, endpoint_id: str, environment: str | None = None):
    """
    Asynchronously evaluates an endpoint against rolling baselines and generates
    deduplicated anomaly and incident records.
    """
    try:
        endpoint = Endpoint.objects.select_related('project').filter(id=endpoint_id).first()
        if not endpoint:
            return {'status': 'skipped', 'reason': f'Endpoint {endpoint_id} not found'}
        if endpoint.method == 'OPTIONS':
            return {'status': 'skipped', 'reason': 'OPTIONS preflight endpoint excluded'}

        target_env = environment or endpoint.project.environment
        created = evaluate_endpoint_anomalies(endpoint, environment=target_env)
        return {
            'status': 'success',
            'endpoint_id': endpoint_id,
            'environment': target_env,
            'anomalies_created': len(created),
            'anomaly_ids': [a.id for a in created],
        }
    except Exception as exc:
        logger.error("Error evaluating anomalies for %s: %s", endpoint_id, exc)
        raise self.retry(exc=exc)


@shared_task(bind=True, max_retries=2, default_retry_delay=30)
def run_ml_inference_task(
    self,
    project_id: str,
    environment: str = 'development',
    window_minutes: int = 5,
    force: bool = False,
):
    """
    Asynchronously evaluates recent telemetry against the isolated project+environment
    active Isolation Forest model, persisting anomalies and MLInferenceRun audit logs.
    """
    try:
        return run_ml_inference_for_window(
            project_id=project_id,
            environment=environment,
            window_minutes=window_minutes,
            force=force,
            persist_anomalies=True,
            record_audit=True,
            source='celery',
        )
    except Exception as exc:
        logger.error("Error running ML inference for project %s [%s]: %s", project_id, environment, exc)
        raise self.retry(exc=exc)


@shared_task(bind=True, max_retries=2, default_retry_delay=60)
def monitor_ml_drift_task(self, project_id: str, environment: str = 'development'):
    """
    Asynchronously monitors distribution drift between recent telemetry and the active model baseline.
    """
    try:
        report = evaluate_model_drift(project_id=project_id, environment=environment)
        if report.get('drift_detected'):
            logger.warning(
                "Telemetry drift detected for %s [%s]: %s (max z-score: %s)",
                project_id,
                environment,
                report.get('drift_severity'),
                report.get('max_z_score'),
            )
        return report
    except Exception as exc:
        logger.error("Error monitoring drift for project %s [%s]: %s", project_id, environment, exc)
        raise self.retry(exc=exc)


@shared_task(bind=True, max_retries=1)
def scheduled_ml_retrain_task(self, project_id: str, environment: str = 'development'):
    """
    Checks project+environment readiness and trains a new candidate artifact without
    replacing the currently active model until explicitly evaluated and promoted.
    """
    try:
        readiness = assess_project_data_readiness(project_id=project_id, environment=environment)
        if not readiness.get('ready_for_training'):
            return {
                'status': 'skipped',
                'reason': readiness.get('reason'),
                'readiness': readiness,
            }

        return train_isolation_forest_model(project_id=project_id, environment=environment)
    except Exception as exc:
        logger.error("Error in scheduled retrain task for project %s [%s]: %s", project_id, environment, exc)
        return {'status': 'error', 'message': str(exc)}


@shared_task
def run_scheduled_ml_inference_sweep_task():
    """Periodic beat task iterating independently over each active project/env model."""
    active_entries = list(
        MLModelRegistry.objects.select_related('project')
        .filter(is_active=True)
        .values('project_id', 'environment', 'hyperparameters')
    )
    results = []
    for entry in active_entries:
        win = int((entry.get('hyperparameters') or {}).get('window_minutes', 5))
        res = run_ml_inference_for_window(
            project_id=entry['project_id'],
            environment=entry['environment'],
            window_minutes=win,
            force=False,
            persist_anomalies=True,
            record_audit=True,
            source='celery_beat',
        )
        results.append({
            'project_id': entry['project_id'],
            'environment': entry['environment'],
            'status': res.get('status'),
        })
    return {'evaluated_scopes': len(results), 'results': results}


@shared_task
def run_scheduled_drift_sweep_task():
    """Hourly beat task checking telemetry distribution drift per active project/env model."""
    active_entries = list(
        MLModelRegistry.objects.filter(is_active=True).values('project_id', 'environment')
    )
    results = []
    for entry in active_entries:
        rep = evaluate_model_drift(
            project_id=entry['project_id'],
            environment=entry['environment'],
        )
        results.append({
            'project_id': entry['project_id'],
            'environment': entry['environment'],
            'status': rep.get('status'),
            'drift_detected': rep.get('drift_detected'),
        })
    return {'checked_scopes': len(results), 'results': results}
