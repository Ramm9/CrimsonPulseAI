from django.core.management.base import BaseCommand
from django.db import connection
from django.db.models import Q

from apps.ai_assistant.rag.ingestion import get_rag_status_summary
from apps.projects.models import Project


class Command(BaseCommand):
    help = 'Displays pgvector extension status, Gemini RAG configuration, and indexed knowledge counts.'

    def add_arguments(self, parser):
        parser.add_argument('--project', type=str, default=None, help='Optional Project ID or slug to filter')

    def handle(self, *args, **options):
        project_ref = options.get('project')
        project = None
        if project_ref and project_ref != 'all':
            project = Project.objects.filter(Q(id=project_ref) | Q(slug=project_ref)).first()
            if not project:
                self.stderr.write(self.style.ERROR(f'Project "{project_ref}" not found.'))
                return

        vector_status = f"Not applicable ({connection.vendor})"
        if connection.vendor == 'postgresql':
            with connection.cursor() as cursor:
                cursor.execute("SELECT extversion FROM pg_extension WHERE extname = 'vector';")
                row = cursor.fetchone()
                vector_status = f"Enabled (pgvector {row[0]})" if row else "NOT INSTALLED"

        summary = get_rag_status_summary(project=project)

        self.stdout.write("=" * 80)
        self.stdout.write("CRIMSONPULSE AI — RAG & GEMINI INDEXING STATUS")
        self.stdout.write("=" * 80)
        self.stdout.write(f"Scope:                  {project.name + ' (' + project.id + ')' if project else 'All Projects & Shared Docs'}")
        self.stdout.write(f"Database Vector Ext:    {vector_status}")
        self.stdout.write(f"Gemini Enabled:         {summary['geminiEnabled']}")
        self.stdout.write(f"Gemini API Key Set:     {'Yes (configured in env)' if summary['geminiConfigured'] else 'No (GEMINI_API_KEY empty)'}")
        self.stdout.write(f"Generation Model:       {summary['generationModel']}")
        self.stdout.write(f"Embedding Model:        {summary['embeddingModel']} ({summary['embeddingDimensions']} dims)")
        self.stdout.write("-" * 80)
        self.stdout.write(f"Indexed Documents:      {summary['documentsCount']}")
        self.stdout.write(f"Document Chunks:        {summary['chunksCount']}")
        self.stdout.write(f"Compatible Embeddings:  {summary['embeddedCompatibleChunks']}")
        self.stdout.write(f"Pending/Stale Chunks:   {summary['unembeddedOrStaleChunks']}")

        if summary['documentsByType']:
            self.stdout.write("-" * 80)
            self.stdout.write("DOCUMENTS BY TYPE:")
            for row in summary['documentsByType']:
                self.stdout.write(f"  - {row['doc_type']:<22} {row['count']}")

        if summary['documentsByRepo']:
            self.stdout.write("-" * 80)
            self.stdout.write("DOCUMENTS BY REPOSITORY & PROJECT:")
            for row in summary['documentsByRepo']:
                proj_label = row['project_id'] or 'shared_platform'
                self.stdout.write(f"  - repo={row['repo_name'] or 'workspace':<20} project={proj_label:<22} docs={row['count']}")

        self.stdout.write("=" * 80)
