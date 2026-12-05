import logging
import math
from typing import Callable
from django.db import transaction
from django.db.models import Q
from django.utils import timezone

from apps.ai_assistant.models import DocumentChunk
from apps.ai_assistant.rag.gemini_client import (
    GeminiError,
    GeminiUpstreamError,
    embed_texts_with_gemini,
    get_gemini_config,
)

logger = logging.getLogger(__name__)


def l2_normalize_vector(values: list[float]) -> list[float]:
    """Normalizes an embedding vector to unit L2 norm for cosine similarity stability."""
    if not values:
        return []
    floats = [float(v) for v in values]
    if not all(math.isfinite(v) for v in floats):
        raise ValueError('Embedding vector contains non-finite values.')
    norm = math.sqrt(sum(v * v for v in floats))
    if norm <= 1e-12:
        return floats
    return [v / norm for v in floats]


def get_active_embedding_spec() -> tuple[str, int]:
    cfg = get_gemini_config()
    return cfg['embedding_model'], cfg['embedding_dimensions']


def embed_query_text(query: str) -> list[float]:
    """Embeds a runtime retrieval query with the active Gemini embedding model and dimensions."""
    vectors = embed_texts_with_gemini([query], task_type='RETRIEVAL_QUERY')
    return l2_normalize_vector(vectors[0])


def find_stale_or_unembedded_chunks(project=None, force: bool = False):
    model_name, dims = get_active_embedding_spec()
    qs = DocumentChunk.objects.select_related('document').filter(document__is_active=True)
    if project is not None:
        qs = qs.filter(project=project)
    if not force:
        qs = qs.filter(
            Q(embedding__isnull=True)
            | ~Q(embedding_model=model_name)
            | ~Q(embedding_dimensions=dims)
        )
    return qs.order_by('document_id', 'chunk_index')


def embed_document_chunks(
    chunks: list[DocumentChunk],
    batch_size: int | None = None,
    force: bool = False,
    progress_callback: Callable[[int, int, int, int], None] | None = None,
) -> dict:
    """
    Generates and persists embeddings ONLY for chunks missing compatible vectors
    for the currently configured embedding model and dimensionality.
    Persists each batch atomically upon completion so failed batches never mark
    unembedded chunks complete and subsequent --embed-pending-only runs resume safely.
    """
    cfg = get_gemini_config()
    model_name = cfg['embedding_model']
    dims = cfg['embedding_dimensions']
    max_inputs = cfg['embedding_max_inputs_per_minute']
    resolved_batch_size = max(1, min(int(batch_size or cfg['embedding_batch_size']), max_inputs))

    eligible: list[DocumentChunk] = []
    skipped = 0

    for chunk in chunks:
        emb_val = chunk.embedding
        valid_len = (emb_val is not None) and (not hasattr(emb_val, '__len__') or len(emb_val) == dims)
        needs_embed = (
            force
            or not valid_len
            or chunk.embedding_model != model_name
            or chunk.embedding_dimensions != dims
        )
        if needs_embed:
            eligible.append(chunk)
        else:
            skipped += 1

    embedded = 0
    errors: list[str] = []
    total_eligible = len(eligible)
    total_batches = (total_eligible + resolved_batch_size - 1) // resolved_batch_size if total_eligible else 0

    for start in range(0, total_eligible, resolved_batch_size):
        batch_num = (start // resolved_batch_size) + 1
        batch = eligible[start: start + resolved_batch_size]
        texts = [ch.chunk_text for ch in batch]
        try:
            vectors = embed_texts_with_gemini(texts, task_type='RETRIEVAL_DOCUMENT')
            if len(vectors) != len(batch):
                raise GeminiUpstreamError(
                    f'Embedding count mismatch: expected {len(batch)}, got {len(vectors)}.'
                )
            prepared: list[tuple[DocumentChunk, list[float]]] = []
            for chunk, raw_vec in zip(batch, vectors):
                norm_vec = l2_normalize_vector(raw_vec)
                if len(norm_vec) != dims:
                    raise GeminiUpstreamError(
                        f'Embedding dimension mismatch: expected {dims}, got {len(norm_vec)}.'
                    )
                prepared.append((chunk, norm_vec))
        except GeminiError as exc:
            err_msg = f"Batch {batch_num}/{total_batches} failed ({exc.code}): {exc.message}"
            logger.warning(err_msg)
            errors.append(err_msg)
            break

        now = timezone.now()
        with transaction.atomic():
            for chunk, norm_vec in prepared:
                chunk.embedding = norm_vec
                chunk.embedding_model = model_name
                chunk.embedding_dimensions = dims
                chunk.embedded_at = now
                chunk.save(update_fields=['embedding', 'embedding_model', 'embedding_dimensions', 'embedded_at', 'updated_at'])
                embedded += 1

        if progress_callback is not None:
            progress_callback(batch_num, total_batches, embedded, total_eligible)

    remaining = max(0, total_eligible - embedded)
    return {
        'embedded': embedded,
        'skipped': skipped,
        'remaining': remaining,
        'errors': errors,
        'embedding_model': model_name,
        'embedding_dimensions': dims,
        'batch_size': resolved_batch_size,
    }
