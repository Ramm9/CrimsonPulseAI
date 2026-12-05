from pathlib import Path
from django.conf import settings
from django.core.management.base import BaseCommand
from django.db.models import Q

from apps.ai_assistant.rag.embeddings import embed_document_chunks, find_stale_or_unembedded_chunks
from apps.ai_assistant.rag.ingestion import (
    ingest_repository,
    ingest_verified_incident_notes,
)
from apps.projects.models import Project


class Command(BaseCommand):
    help = (
        'Ingests permitted source code, documentation, and verified incident notes into Neon pgvector, '
        'skipping unchanged documents and removing obsolete chunks safely.'
    )

    def add_arguments(self, parser):
        parser.add_argument('--project', type=str, default=None, help='Project ID or slug to bind repository sources')
        parser.add_argument('--repo-path', type=str, default=None, help='Explicit repository directory path to index')
        parser.add_argument('--repo-name', type=str, default=None, help='Human-readable repository name')
        parser.add_argument(
            '--include-platform-docs',
            action='store_true',
            help='Also ingest CrimsonPulseAI architecture/troubleshooting docs under shared scope',
        )
        parser.add_argument(
            '--include-incident-notes',
            action='store_true',
            help='Ingest resolved or engineer-verified incident notes from PostgreSQL',
        )
        parser.add_argument(
            '--skip-embeddings',
            action='store_true',
            help='Extract, redact, chunk, and hash documents without calling Gemini embedding API',
        )
        parser.add_argument(
            '--reindex',
            action='store_true',
            help='Force re-chunking and re-embedding even when content hash is unchanged',
        )
        parser.add_argument(
            '--no-prune',
            action='store_true',
            help='Do not remove chunks for deleted repository files',
        )
        parser.add_argument(
            '--embed-pending-only',
            action='store_true',
            help='Only generate embeddings for existing unembedded/stale chunks without rescanning files',
        )

    def handle(self, *args, **options):
        project_ref = options.get('project')
        repo_path = options.get('repo_path')
        repo_name = options.get('repo_name')
        skip_embeddings = bool(options.get('skip_embeddings'))
        force_reindex = bool(options.get('reindex'))
        prune_deleted = not bool(options.get('no_prune'))
        include_platform_docs = bool(options.get('include_platform_docs'))
        include_incident_notes = bool(options.get('include_incident_notes'))
        embed_pending_only = bool(options.get('embed_pending_only'))

        project = None
        if project_ref and project_ref != 'all':
            project = Project.objects.filter(Q(id=project_ref) | Q(slug=project_ref)).first()
            if not project:
                self.stderr.write(self.style.ERROR(f'Project "{project_ref}" not found.'))
                return

        if embed_pending_only:
            pending = list(find_stale_or_unembedded_chunks(project=project, force=force_reindex))
            self.stdout.write(f'Found {len(pending)} chunk(s) requiring embeddings...')

            def _on_progress(batch_num: int, total_batches: int, done_count: int, total_count: int):
                self.stdout.write(
                    f'  [batch {batch_num}/{total_batches}] saved {done_count}/{total_count} chunk embeddings'
                )

            res = embed_document_chunks(pending, force=force_reindex, progress_callback=_on_progress)
            self._print_section('EMBEDDING BACKFILL RESULT', res)
            return

        # Resolve configured repo path map if --repo-path wasn't passed explicitly
        if not repo_path and project is not None:
            repo_map = getattr(settings, 'RAG_PROJECT_REPO_PATHS', {}) or {}
            repo_path = repo_map.get(project.id) or repo_map.get(project.slug) or repo_map.get(project.name)

        if repo_path:
            resolved_path = Path(repo_path).resolve()
            resolved_name = repo_name or (project.name if project else resolved_path.name)
            res = ingest_repository(
                repo_root=resolved_path,
                repo_name=resolved_name,
                project=project,
                generate_embeddings=not skip_embeddings,
                force_reindex=force_reindex,
                prune_deleted=prune_deleted,
            )
            self._print_section(f'REPOSITORY INGESTION ({resolved_name})', res)
        elif not include_platform_docs and not include_incident_notes:
            # Default safe behavior: index CrimsonPulseAI workspace scoped files under shared docs/code
            workspace_root = Path(settings.BASE_DIR).parent
            res = ingest_repository(
                repo_root=workspace_root,
                repo_name='CrimsonPulseAI',
                project=project,
                generate_embeddings=not skip_embeddings,
                force_reindex=force_reindex,
                prune_deleted=prune_deleted,
            )
            self._print_section('CRIMSONPULSEAI WORKSPACE INGESTION', res)

        if include_platform_docs:
            workspace_root = Path(settings.BASE_DIR).parent
            platform_doc_paths = [
                p.name for p in workspace_root.glob('*.md')
                if p.is_file()
            ]
            res_docs = ingest_repository(
                repo_root=workspace_root,
                repo_name='CrimsonPulseAI',
                project=None,
                include_paths=platform_doc_paths,
                generate_embeddings=not skip_embeddings,
                force_reindex=force_reindex,
                prune_deleted=False,
            )
            self._print_section('PLATFORM ARCHITECTURE & AUDIT DOCS', res_docs)

        if include_incident_notes:
            notes_res = ingest_verified_incident_notes(
                project=project,
                generate_embeddings=not skip_embeddings,
                force_reindex=force_reindex,
            )
            self._print_section('VERIFIED INCIDENT NOTES', notes_res)

    def _print_section(self, title: str, data: dict):
        self.stdout.write("=" * 80)
        self.stdout.write(title)
        self.stdout.write("=" * 80)
        for key in ('repo_name', 'repo_root', 'project_id', 'files_scanned', 'created', 'updated', 'unchanged', 'pruned', 'chunks_total', 'embedded', 'embedding_skipped', 'skipped', 'remaining', 'batch_size', 'embedding_model', 'embedding_dimensions'):
            if key in data:
                self.stdout.write(f"  {key:<22}: {data[key]}")
        errors = data.get('errors') or []
        if errors:
            self.stderr.write(self.style.WARNING(f"  errors ({len(errors)}):"))
            for err in errors:
                self.stderr.write(self.style.ERROR(f"    - {err}"))
        else:
            self.stdout.write(self.style.SUCCESS("  errors                : 0"))
