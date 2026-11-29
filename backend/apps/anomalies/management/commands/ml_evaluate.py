import json
from django.core.management.base import BaseCommand
from django.db.models import Q
from apps.anomalies.models import MLModelRegistry
from apps.anomalies.ml.evaluation import evaluate_model_artifact


class Command(BaseCommand):
    help = "Evaluates a trained ML model artifact's integrity, schema parity, holdout stability, and activation eligibility."

    def add_arguments(self, parser):
        parser.add_argument('--model-id', type=str, default=None, help='Specific MLModelRegistry ID to evaluate')
        parser.add_argument('--project', type=str, default=None, help='Project ID or slug (evaluates latest trained candidate)')
        parser.add_argument('--env', type=str, default='development', help='Environment')
        parser.add_argument('--json', action='store_true', help='Output raw JSON evaluation report')

    def handle(self, *args, **options):
        model_id = options.get('model_id')
        project_id = options.get('project')
        env = (options.get('env') or 'development').strip().lower()

        if model_id:
            model_entry = MLModelRegistry.objects.filter(id=model_id).first()
        elif project_id:
            base_qs = MLModelRegistry.objects.filter(
                Q(project__slug=project_id) | Q(project__id=project_id),
                environment=env,
            ).exclude(artifact_path='')
            model_entry = (
                base_qs.filter(is_active=False).order_by('-created_at').first()
                or base_qs.order_by('-created_at').first()
            )
        else:
            model_entry = MLModelRegistry.objects.exclude(artifact_path='').order_by('-created_at').first()

        if not model_entry:
            msg = "No trained ML model artifact found matching criteria."
            if options.get('json'):
                self.stdout.write(json.dumps({'eligible': False, 'reason': msg}))
            else:
                self.stdout.write(self.style.ERROR(msg))
            return

        eval_res = evaluate_model_artifact(model_entry, persist_result=True)
        if options.get('json'):
            self.stdout.write(json.dumps(eval_res, indent=2, default=str))
            return

        self.stdout.write(f"Evaluating Model {model_entry.name}:{model_entry.version} (ID: {model_entry.id}) [{model_entry.project.slug}/{model_entry.environment}]...")
        self.stdout.write(f"Eligibility: {'ELIGIBLE' if eval_res['eligible'] else 'INELIGIBLE'}")
        self.stdout.write(f"Status:      {eval_res['status']}")
        self.stdout.write(f"Reason:      {eval_res['reason']}")
        if 'metrics' in eval_res:
            self.stdout.write(f"Metrics:     {json.dumps(eval_res['metrics'], indent=2, default=str)}")
