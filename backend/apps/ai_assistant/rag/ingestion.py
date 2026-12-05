import logging
import os
from pathlib import Path
from django.conf import settings
from django.db import transaction
from django.utils import timezone

from apps.ai_assistant.models import (
    DocumentChunk,
    KnowledgeDocument,
    compute_rag_source_key,
)
from apps.ai_assistant.rag.chunking import (
    chunk_document,
    classify_document,
    extract_route_hints,
    sha256_text,
)
from apps.ai_assistant.rag.embeddings import (
    embed_document_chunks,
    get_active_embedding_spec,
)
from apps.ai_assistant.rag.sanitizer import (
    is_eligible_source_file,
    redact_sensitive_text,
    should_exclude_path,
)
from apps.incidents.models import Incident

logger = logging.getLogger(__name__)

MAX_FILE_BYTES = 512 * 1024  # 512 KB cap per source document

DEFAULT_CRIMSONPULSE_INCLUDE_PATHS = (
    'backend/apps',
    'backend/config/urls.py',
    'backend/config/settings/base.py',
    'backend/config/settings/database.py',
    'sdk/python/crimsonpulse',
    'API_DOCUMENTATION.md',
    'BACKEND_ARCHITECTURE.md',
    'LOCAL_SETUP.md',
    'ML_ARCHITECTURE.md',
    'ML_DEPLOYMENT_GUIDE.md',
    'INCIDENT_MANAGEMENT_AUDIT_REPORT.md',
    'LIVE_TRAFFIC_AUDIT_REPORT.md',
    'SYSTEM_OVERVIEW_FINAL_CORRECTIONS_REPORT.md',
    'HOMESYNCAI_FULL_CODEBASE_AUDIT.md',
    'HOMESYNCAI_CRIMSONPULSE_SDK_FIX_REPORT.md',
    'CROSS_PROJECT_INTEGRATION_REPORT.md',
)


def _resolve_exact_case_subpath(repo_root: Path, rel_path: str) -> Path | None:
    """Resolves rel_path strictly matching on-disk directory entry names (prevents macOS/Windows case duplicates)."""
    if rel_path in ('.', ''):
        return repo_root
    cur = repo_root
    for part in Path(rel_path).parts:
        if not cur.is_dir():
            return None
        try:
            exact = {entry.name: entry for entry in cur.iterdir()}.get(part)
        except OSError:
            return None
        if exact is None:
            return None
        cur = exact
    return cur


def _discover_files_under_scope(repo_root: Path, include_paths: tuple[str, ...] | list[str] | None = None) -> list[Path]:
    """
    Collects permitted source & documentation files under explicit repo scope,
    enforcing secret, dependency, virtualenv, build, storage exclusions and inode deduplication.
    """
    if not repo_root.exists() or not repo_root.is_dir():
        return []

    files: set[Path] = set()
    seen_inodes: set[tuple[int, int]] = set()
    if include_paths:
        targets = [p for rel in include_paths if (p := _resolve_exact_case_subpath(repo_root, rel)) is not None]
    else:
        targets = [repo_root]

    for target in targets:
        if not target.exists():
            continue
        if target.is_file():
            rel = target.relative_to(repo_root)
            if is_eligible_source_file(rel):
                try:
                    st = target.stat()
                    inode_key = (st.st_dev, st.st_ino)
                    if inode_key not in seen_inodes:
                        seen_inodes.add(inode_key)
                        files.add(target)
                except OSError:
                    files.add(target)
            continue

        for dirpath, dirnames, filenames in os.walk(target):
            cur_dir = Path(dirpath)
            rel_dir = cur_dir.relative_to(repo_root)
            # Prune excluded directories before descending
            dirnames[:] = sorted(
                d for d in dirnames
                if not should_exclude_path(rel_dir / d)
            )
            for fname in sorted(filenames):
                full_path = cur_dir / fname
                rel_path = full_path.relative_to(repo_root)
                if is_eligible_source_file(rel_path):
                    try:
                        st = full_path.stat()
                        inode_key = (st.st_dev, st.st_ino)
                        if inode_key in seen_inodes:
                            continue
                        seen_inodes.add(inode_key)
                    except OSError:
                        pass
                    files.add(full_path)

    return sorted(files)


def _detect_default_project_repo_targets(repo_root: Path) -> list[str]:
    """
    Auto-selects safe documentation and source code folders for an arbitrary project repo,
    explicitly matching exact on-disk casing so case-insensitive filesystems never double-index.
    """
    targets: list[str] = []
    for candidate in ('README.md', 'docs', 'Backend', 'backend', 'Frontend/src', 'frontend/src/services', 'frontend/src/pages', 'sdk', 'src'):
        if _resolve_exact_case_subpath(repo_root, candidate) is not None:
            targets.append(candidate)
    if not targets:
        # Fallback to scanning top-level files + Python/TS/MD directories safely
        targets = ['.']
    return targets


def upsert_knowledge_document(
    *,
    project,
    repo_name: str,
    source_path: str,
    title: str,
    raw_content: str,
    doc_type: str | None = None,
    metadata: dict | None = None,
    force_reindex: bool = False,
) -> tuple[KnowledgeDocument | None, str, list[DocumentChunk]]:
    """
    Redacts secrets, computes SHA-256 content hash, skips unchanged documents,
    or atomically creates/replaces document chunks while incrementing doc_version.
    Returns (document_or_none, status ['unchanged'|'created'|'updated'|'empty'], chunks_list).
    """
    redacted_content = redact_sensitive_text(raw_content).strip()
    if not redacted_content:
        return None, 'empty', []

    content_hash = sha256_text(redacted_content)
    source_key = compute_rag_source_key(project.id if project else None, repo_name, source_path)
    resolved_doc_type = doc_type or classify_document(source_path)
    route_hints = extract_route_hints(redacted_content, source_path)

    existing = KnowledgeDocument.objects.filter(source_key=source_key).first()
    if (
        existing is not None
        and existing.is_active
        and existing.content_hash == content_hash
        and not force_reindex
    ):
        existing_chunks = list(existing.chunks.order_by('chunk_index'))
        if existing_chunks:
            return existing, 'unchanged', existing_chunks

    chunk_specs = chunk_document(
        redacted_content,
        rel_path=source_path,
        repo_name=repo_name,
    )
    if not chunk_specs:
        return None, 'empty', []

    merged_meta = dict(metadata or {})
    if route_hints:
        merged_meta['route_paths'] = route_hints
    merged_meta['repo_name'] = repo_name
    merged_meta['chunk_count'] = len(chunk_specs)

    now = timezone.now()
    with transaction.atomic():
        if existing is None:
            doc = KnowledgeDocument.objects.create(
                source_key=source_key,
                project=project,
                repo_name=repo_name,
                source_path=source_path,
                doc_type=resolved_doc_type,
                title=title[:255],
                content_hash=content_hash,
                doc_version=1,
                is_active=True,
                metadata=merged_meta,
                last_indexed_at=now,
            )
            status_label = 'created'
        else:
            doc = existing
            doc.doc_version = existing.doc_version + 1
            doc.doc_type = resolved_doc_type
            doc.title = title[:255]
            doc.content_hash = content_hash
            doc.is_active = True
            doc.metadata = merged_meta
            doc.last_indexed_at = now
            doc.save()
            # Replace obsolete chunks for the changed/reindexed document cleanly
            doc.chunks.all().delete()
            status_label = 'updated'

        created_chunks: list[DocumentChunk] = []
        for spec in chunk_specs:
            chunk_meta = {
                'start_line': spec.get('start_line'),
                'end_line': spec.get('end_line'),
                'symbol_name': spec.get('symbol_name') or '',
                'route_paths': spec.get('route_paths') or route_hints,
                'repo_name': repo_name,
                'environment': merged_meta.get('environment', ''),
                'title': title[:255],
            }
            ch = DocumentChunk.objects.create(
                document=doc,
                project=project,
                chunk_index=spec['chunk_index'],
                chunk_text=spec['text'],
                content_hash=spec['content_hash'],
                doc_version=doc.doc_version,
                source_path=source_path,
                doc_type=resolved_doc_type or spec.get('doc_type'),
                metadata=chunk_meta,
            )
            created_chunks.append(ch)

    return doc, status_label, created_chunks


def ingest_repository(
    *,
    repo_root: Path | str,
    repo_name: str,
    project=None,
    include_paths: tuple[str, ...] | list[str] | None = None,
    generate_embeddings: bool = True,
    force_reindex: bool = False,
    prune_deleted: bool = True,
) -> dict:
    """
    Indexes permitted codebase & documentation files from a repository into
    KnowledgeDocument & DocumentChunk, generating embeddings only for unembedded/stale chunks.
    """
    root = Path(repo_root).resolve()
    if not root.exists() or not root.is_dir():
        return {
            'repo_name': repo_name,
            'repo_root': str(root),
            'project_id': project.id if project else None,
            'files_scanned': 0,
            'created': 0,
            'updated': 0,
            'unchanged': 0,
            'pruned': 0,
            'chunks_total': 0,
            'embedded': 0,
            'embedding_skipped': 0,
            'errors': [f'Repository directory does not exist: {root}'],
        }

    scope_paths = include_paths
    if scope_paths is None:
        if repo_name.lower() == 'crimsonpulseai':
            scope_paths = DEFAULT_CRIMSONPULSE_INCLUDE_PATHS
        else:
            scope_paths = _detect_default_project_repo_targets(root)

    files = _discover_files_under_scope(root, scope_paths)
    active_source_keys: set[str] = set()
    chunks_to_check: list[DocumentChunk] = []

    stats = {
        'repo_name': repo_name,
        'repo_root': str(root),
        'project_id': project.id if project else None,
        'files_scanned': len(files),
        'created': 0,
        'updated': 0,
        'unchanged': 0,
        'pruned': 0,
        'chunks_total': 0,
        'embedded': 0,
        'embedding_skipped': 0,
        'errors': [],
    }

    for fpath in files:
        try:
            if fpath.stat().st_size > MAX_FILE_BYTES:
                continue
            raw_text = fpath.read_text(encoding='utf-8', errors='ignore')
        except OSError as exc:
            stats['errors'].append(f"Read failed for {fpath}: {exc}")
            continue

        rel_path = fpath.relative_to(root).as_posix()
        title = f"{repo_name}: {rel_path}"
        doc, status_label, doc_chunks = upsert_knowledge_document(
            project=project,
            repo_name=repo_name,
            source_path=rel_path,
            title=title,
            raw_content=raw_text,
            force_reindex=force_reindex,
        )
        if doc is None:
            continue

        active_source_keys.add(doc.source_key)
        if status_label in stats:
            stats[status_label] += 1
        chunks_to_check.extend(doc_chunks)

    if prune_deleted:
        qs_stale = KnowledgeDocument.objects.filter(
            project=project,
            repo_name=repo_name,
            is_active=True,
        ).exclude(doc_type='incident_note')
        if active_source_keys:
            qs_stale = qs_stale.exclude(source_key__in=active_source_keys)
        stale_docs = list(qs_stale)
        for sdoc in stale_docs:
            sdoc.chunks.all().delete()
            sdoc.is_active = False
            sdoc.save(update_fields=['is_active', 'updated_at'])
            stats['pruned'] += 1

    stats['chunks_total'] = len(chunks_to_check)

    if generate_embeddings and chunks_to_check:
        emb_res = embed_document_chunks(chunks_to_check, force=force_reindex)
        stats['embedded'] += emb_res['embedded']
        stats['embedding_skipped'] += emb_res['skipped']
        stats['errors'].extend(emb_res['errors'])
    else:
        stats['embedding_skipped'] += len(chunks_to_check)

    return stats


def ingest_verified_incident_notes(
    *,
    project=None,
    generate_embeddings: bool = True,
    force_reindex: bool = False,
) -> dict:
    """
    Indexes resolved incidents and incidents with verified engineer comments or resolution notes
    as deduplicated `incident_note` KnowledgeDocuments scoped strictly to their project.
    """
    qs = Incident.objects.select_related('project', 'endpoint').prefetch_related('comments__user', 'anomalies')
    if project is not None:
        qs = qs.filter(project=project)

    stats = {
        'created': 0,
        'updated': 0,
        'unchanged': 0,
        'chunks_total': 0,
        'embedded': 0,
        'embedding_skipped': 0,
        'errors': [],
    }
    chunks_to_check: list[DocumentChunk] = []

    for inc in qs:
        comments = list(inc.comments.all())
        if inc.status != 'resolved' and not comments and not (inc.ai_summary or '').strip():
            continue

        env = inc.environment or inc.project.environment or 'production'
        comment_lines = "\n".join(
            f"- [{c.created_at.strftime('%Y-%m-%d %H:%M UTC')}] {(c.user.name if c.user else 'Engineer')}: {c.content}"
            for c in comments
        ) or "- No manual resolution comments recorded."
        anom_lines = "\n".join(
            f"- {a.id} ({a.detector_source}): {a.metric} baseline={a.baseline_value} observed={a.observed_value}"
            for a in inc.anomalies.all()[:5]
        ) or "- None linked."

        note_text = (
            f"# Verified Incident Note: {inc.title}\n"
            f"Incident ID: {inc.id}\n"
            f"Project: {inc.project.name} ({inc.project_id}) | Environment: {env}\n"
            f"Endpoint: {inc.method} {inc.endpoint_path}\n"
            f"Severity: {inc.severity} | Status: {inc.status} | Occurrences: {inc.occurrence_count}\n"
            f"First Detected: {inc.first_detected.isoformat()}\n"
            f"Last Occurred: {inc.last_occurred.isoformat()}\n"
            f"Resolved At: {inc.resolved_at.isoformat() if inc.resolved_at else 'Unresolved'}\n\n"
            f"## Observed Description\n{inc.description}\n\n"
            f"## Linked Anomalies\n{anom_lines}\n\n"
            f"## Resolution / Engineer Notes\n{comment_lines}\n"
        )
        if inc.ai_summary:
            note_text += f"\n## Incident Summary\n{inc.ai_summary}\n"

        doc, status_label, doc_chunks = upsert_knowledge_document(
            project=inc.project,
            repo_name=inc.project.slug or 'incidents',
            source_path=f"incident:{inc.id}",
            title=f"Incident {inc.id}: {inc.method} {inc.endpoint_path} ({inc.status})",
            raw_content=note_text,
            doc_type='incident_note',
            metadata={
                'incident_id': inc.id,
                'environment': env,
                'method': inc.method,
                'endpoint_path': inc.endpoint_path,
                'route_paths': [inc.endpoint_path],
                'timestamp': inc.last_occurred.isoformat(),
            },
            force_reindex=force_reindex,
        )
        if doc is None:
            continue
        if status_label in stats:
            stats[status_label] += 1
        chunks_to_check.extend(doc_chunks)

    stats['chunks_total'] = len(chunks_to_check)
    if generate_embeddings and chunks_to_check:
        emb_res = embed_document_chunks(chunks_to_check, force=force_reindex)
        stats['embedded'] += emb_res['embedded']
        stats['embedding_skipped'] += emb_res['skipped']
        stats['errors'].extend(emb_res['errors'])
    else:
        stats['embedding_skipped'] += len(chunks_to_check)

    return stats


def get_rag_status_summary(project=None) -> dict:
    """Returns safe non-secret RAG indexing and Gemini configuration diagnostics."""
    from django.db.models import Count
    from apps.ai_assistant.rag.gemini_client import get_gemini_config, is_gemini_configured

    cfg = get_gemini_config()
    embed_model, embed_dims = get_active_embedding_spec()

    doc_qs = KnowledgeDocument.objects.filter(is_active=True)
    chunk_qs = DocumentChunk.objects.filter(document__is_active=True)
    if project is not None:
        doc_qs = doc_qs.filter(project=project)
        chunk_qs = chunk_qs.filter(project=project)

    embedded_compatible = chunk_qs.filter(
        embedding__isnull=False,
        embedding_model=embed_model,
        embedding_dimensions=embed_dims,
    ).count()

    by_doc_type = list(doc_qs.values('doc_type').annotate(count=Count('id')).order_by('-count'))
    by_repo = list(doc_qs.values('repo_name', 'project_id').annotate(count=Count('id')).order_by('repo_name'))

    return {
        'geminiEnabled': cfg['enabled'],
        'geminiConfigured': is_gemini_configured(),
        'generationModel': cfg['model'],
        'fallbackModels': cfg['fallback_models'],
        'embeddingModel': embed_model,
        'embeddingDimensions': embed_dims,
        'documentsCount': doc_qs.count(),
        'chunksCount': chunk_qs.count(),
        'embeddedCompatibleChunks': embedded_compatible,
        'unembeddedOrStaleChunks': max(0, chunk_qs.count() - embedded_compatible),
        'documentsByType': by_doc_type,
        'documentsByRepo': by_repo,
    }
