from django.core.management.base import BaseCommand
from apps.anomalies.models import MLModelRegistry
from apps.anomalies.ml.evaluation import activate_model, rollback_model


class Command(BaseCommand):
    help = "Promotes a verified, eligible ML model artifact to active status or rolls back to a prior valid model."

    def add_arguments(self, parser):
        parser.add_argument('--model-id', type=str, default=None, help='MLModelRegistry ID to activate or roll back to')
        parser.add_argument('--project', type=str, default=None, help='Optional expected project ID or slug guard')
        parser.add_argument('--env', type=str, default=None, help='Optional expected environment guard')
        parser.add_argument('--rollback', action='store_true', help='Allow rolling back to a RETIRED model (or automatically pick previous valid model for --project/--env)')

    def handle(self, *args, **options):
        model_id = options.get('model_id')
        project_id = options.get('project')
        env = options.get('env')
        is_rollback = bool(options.get('rollback'))

        if is_rollback and not model_id:
            if not project_id:
                self.stdout.write(self.style.ERROR("Pass --project (and optional --env) or --model-id when using --rollback."))
                return
            res = rollback_model(project_id=project_id, environment=env or 'development')
        elif not model_id:
            self.stdout.write(self.style.ERROR("--model-id is required unless performing automatic --rollback."))
            return
        else:
            model_entry = MLModelRegistry.objects.filter(id=model_id).first()
            if not model_entry:
                self.stdout.write(self.style.ERROR(f"Model ID '{model_id}' not found."))
                return

            self.stdout.write(
                f"{'Rolling back to' if is_rollback else 'Activating'} Model {model_entry.name}:{model_entry.version} "
                f"({model_entry.project.slug} [{model_entry.environment}])..."
            )
            res = activate_model(
                model_entry,
                expected_project_id=project_id,
                expected_environment=env,
                allow_rollback=is_rollback,
            )

        if res.get('success'):
            self.stdout.write(self.style.SUCCESS(f"SUCCESS: {res.get('message')}"))
        else:
            self.stdout.write(self.style.ERROR(f"FAILED: {res.get('reason')}"))
