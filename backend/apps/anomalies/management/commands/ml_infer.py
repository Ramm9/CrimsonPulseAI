import json
from django.core.management.base import BaseCommand
from apps.anomalies.ml.inference import run_ml_inference_for_window


class Command(BaseCommand):
    help = "Executes isolated ML inference across recent application telemetry for a project/environment."

    def add_arguments(self, parser):
        parser.add_argument('--project', type=str, required=True, help='Project ID or slug')
        parser.add_argument('--env', type=str, default='development', help='Environment')
        parser.add_argument('--window', type=int, default=5, help='Window duration in minutes')
        parser.add_argument('--force', action='store_true', help='Re-score window even if already evaluated for the current model')
        parser.add_argument('--no-persist', action='store_true', help='Dry run: evaluate without creating Anomaly/Incident records (still logs MLInferenceRun execution audit)')
        parser.add_argument('--no-audit', action='store_true', help='Read-only mode: also skip persisting MLInferenceRun audit records')
        parser.add_argument('--json', action='store_true', help='Output structured JSON inference summary')

    def handle(self, *args, **options):
        project_id = options['project']
        env = options.get('env', 'development')
        window = options.get('window', 5)
        force = bool(options.get('force'))
        persist = not bool(options.get('no_persist'))
        record_audit = not bool(options.get('no_audit'))

        if not options.get('json'):
            self.stdout.write(f"Executing ML inference on {project_id} [{env}] (window: {window}m, force={force})...")

        res = run_ml_inference_for_window(
            project_id=project_id,
            environment=env,
            window_minutes=window,
            force=force,
            persist_anomalies=persist,
            record_audit=record_audit,
            source='cli',
        )

        if options.get('json'):
            self.stdout.write(json.dumps(res, indent=2, default=str))
            return

        self.stdout.write(f"Inference Status:    {res.get('status')}")
        self.stdout.write(f"Model Active:        {res.get('model_active')}")
        self.stdout.write(f"Model Version:       {res.get('model_version')}")
        if res.get('inference_run_id'):
            self.stdout.write(f"Inference Run ID:    {res.get('inference_run_id')}")
        self.stdout.write(f"Message:             {res.get('message', '')}")
        if 'anomalies_detected' in res:
            self.stdout.write(f"Windows Evaluated:   {res.get('windows_evaluated')} (skipped: {res.get('windows_skipped', 0)})")
            self.stdout.write(f"Anomalies Detected:  {res.get('anomalies_detected')}")
            for d in res.get('detections', []):
                self.stdout.write(f"  • Score: {d['normalized_score']} | Severity: {d['severity']} | Metric: {d['metric']}")
                for exp in d.get('explanation', {}).get('top_contributing_features', []):
                    self.stdout.write(f"     - {exp['feature']}: {exp['observed']} (baseline {exp['baseline']}, z={exp['z_score']})")
