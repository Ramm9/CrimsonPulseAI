import json
from django.core.management.base import BaseCommand
from apps.anomalies.ml.training import train_isolation_forest_model


class Command(BaseCommand):
    help = "Trains an Isolation Forest anomaly detection model for a specific project and environment under readiness gates."

    def add_arguments(self, parser):
        parser.add_argument('--project', type=str, required=True, help='Project ID or slug (e.g. homesyncai)')
        parser.add_argument('--env', type=str, default='development', help='Environment (development, staging, production)')
        parser.add_argument('--window', type=int, default=5, help='Aggregation window in minutes (default: 5)')
        parser.add_argument('--contamination', type=float, default=0.05, help='Expected anomaly proportion (default: 0.05)')
        parser.add_argument('--n-estimators', type=int, default=100, help='Number of isolation trees (default: 100)')
        parser.add_argument('--model-version', type=str, default=None, help='Custom model version label')
        parser.add_argument('--json', action='store_true', help='Output raw JSON result')

    def handle(self, *args, **options):
        project_id = options['project']
        env = options.get('env', 'development')
        window = options.get('window', 5)
        contamination = options.get('contamination', 0.05)
        n_estimators = options.get('n_estimators', 100)
        version_label = options.get('model_version')

        if not options.get('json'):
            self.stdout.write(f"Initiating training pipeline for project '{project_id}' in '{env}'...")

        result = train_isolation_forest_model(
            project_id=project_id,
            environment=env,
            window_minutes=window,
            contamination=contamination,
            n_estimators=n_estimators,
            version_label=version_label,
        )

        if options.get('json'):
            self.stdout.write(json.dumps(result, indent=2, default=str))
            return

        if not result.get('success'):
            self.stdout.write(self.style.WARNING("TRAINING GATE REJECTED:"))
            self.stdout.write(f"  Status: {result.get('status')}")
            self.stdout.write(f"  Reason: {result.get('reason')}")
            if 'model_id' in result:
                self.stdout.write(f"  Registry Entry: {result['model_id']}")
        else:
            self.stdout.write(self.style.SUCCESS("TRAINING SUCCEEDED:"))
            self.stdout.write(f"  Model Version:     {result['model_version']}")
            self.stdout.write(f"  Model ID:          {result['model_id']}")
            self.stdout.write(f"  Schema Version:    {result.get('schema_version')}")
            self.stdout.write(f"  Duration:          {result.get('training_duration_ms')} ms")
            self.stdout.write(f"  Artifact Path:     {result['artifact_path']}")
            self.stdout.write(f"  SHA-256 Checksum:  {result['artifact_checksum']}")
            self.stdout.write(f"  Holdout Metrics:   {result.get('metrics', {})}")
            self.stdout.write(
                self.style.NOTICE(
                    "Note: Candidate registered in 'TRAINED' state (existing active model preserved). "
                    "Run 'ml_evaluate' and 'ml_activate --model-id ...' to promote."
                )
            )
