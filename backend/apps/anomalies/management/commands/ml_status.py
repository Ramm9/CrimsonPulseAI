from django.core.management.base import BaseCommand
from django.db.models import Q
from apps.anomalies.models import MLModelRegistry, MLInferenceRun
from apps.anomalies.ml.correlation import get_detector_strategy
from apps.anomalies.ml.feedback import calculate_false_positive_metrics


class Command(BaseCommand):
    help = "Displays active ML model registry status, detector strategy, recent inference runs, and feedback metrics."

    def add_arguments(self, parser):
        parser.add_argument('--project', type=str, default=None, help='Project ID or slug')
        parser.add_argument('--env', type=str, default=None, help='Environment')

    def handle(self, *args, **options):
        project_id = options.get('project')
        env = options.get('env')

        models_qs = MLModelRegistry.objects.select_related('project').all()
        runs_qs = MLInferenceRun.objects.select_related('project').all()

        if project_id and project_id != 'all':
            models_qs = models_qs.filter(Q(project__slug=project_id) | Q(project__id=project_id))
            runs_qs = runs_qs.filter(Q(project__slug=project_id) | Q(project__id=project_id))
        if env and env != 'all':
            env_norm = env.strip().lower()
            models_qs = models_qs.filter(environment=env_norm)
            runs_qs = runs_qs.filter(environment=env_norm)

        self.stdout.write("=" * 80)
        self.stdout.write("CRIMSONPULSE AI — MACHINE LEARNING MODEL REGISTRY STATUS")
        self.stdout.write("=" * 80)
        self.stdout.write(f"Detector Strategy:     {get_detector_strategy()} (rule detector 'cp-rule-detector-v1.0' preserved)")

        active_models = list(models_qs.filter(is_active=True))
        if active_models:
            for active_model in active_models:
                self.stdout.write(self.style.SUCCESS(
                    f"ACTIVE MODEL: {active_model.name} ({active_model.version}) [{active_model.project.slug}/{active_model.environment}]"
                ))
                self.stdout.write(f"  Model ID:          {active_model.id}")
                self.stdout.write(f"  Algorithm:         {active_model.algorithm} | Schema: {active_model.feature_schema_version}")
                self.stdout.write(f"  Activated At:      {active_model.activated_at}")
                self.stdout.write(f"  Sample Count:      {active_model.training_sample_count} train / {active_model.training_windows_count} total windows")
                self.stdout.write(f"  SHA-256 Checksum:  {active_model.artifact_checksum[:16]}...")
        else:
            self.stdout.write(self.style.WARNING("ACTIVE MODEL: None (Rule detector 'cp-rule-detector-v1.0' active)"))

        self.stdout.write("-" * 80)
        self.stdout.write("REGISTERED MODEL VERSIONS:")
        if not models_qs.exists():
            self.stdout.write("  No models recorded in registry yet.")
        else:
            for m in models_qs:
                active_flag = " [ACTIVE]" if m.is_active else ""
                self.stdout.write(
                    f"  • {m.id} | {m.name}:{m.version} | {m.status}{active_flag} | "
                    f"schema={m.feature_schema_version} | {m.project.slug} [{m.environment}] | created: {m.created_at.strftime('%Y-%m-%d %H:%M')}"
                )

        self.stdout.write("-" * 80)
        self.stdout.write("RECENT INFERENCE RUNS:")
        recent_runs = list(runs_qs[:5])
        if not recent_runs:
            self.stdout.write("  No MLInferenceRun audit records recorded yet.")
        else:
            for r in recent_runs:
                self.stdout.write(
                    f"  • {r.id} | {r.project.slug} [{r.environment}] | {r.detection_status} | "
                    f"score={r.anomaly_score} | model={r.model_version or 'none'} | {r.executed_at.strftime('%Y-%m-%d %H:%M')}"
                )

        self.stdout.write("-" * 80)
        fp_report = calculate_false_positive_metrics(project_id=project_id, environment=env)
        self.stdout.write("HUMAN REVIEW & FALSE POSITIVE METRICS:")
        self.stdout.write(f"  Feedback Status:       {fp_report['message']}")
        self.stdout.write(f"  Total Anomalies:       {fp_report['total_anomalies']}")
        self.stdout.write(f"  Reviewed / Unreviewed: {fp_report['reviewed_count']} / {fp_report['unreviewed_count']}")
        self.stdout.write(f"  Confirmed Anomalies:   {fp_report['confirmed_count']}")
        self.stdout.write(f"  False Positives:       {fp_report['false_positive_count']}")
        if fp_report['false_positive_rate'] is not None:
            self.stdout.write(f"  False Positive Rate:   {fp_report['false_positive_rate']}% (of reviewed)")
        self.stdout.write("=" * 80)
