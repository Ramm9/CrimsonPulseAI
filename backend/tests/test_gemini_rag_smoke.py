import math
import os
import pytest
from django.conf import settings

from apps.ai_assistant.rag.embeddings import embed_query_text, l2_normalize_vector
from apps.ai_assistant.rag.gemini_client import generate_grounded_content

RUN_REAL_SMOKE = os.getenv('RUN_REAL_GEMINI_SMOKE', '').strip() == '1'


@pytest.mark.skipif(
    not RUN_REAL_SMOKE,
    reason='Opt-in real Gemini API smoke test skipped unless RUN_REAL_GEMINI_SMOKE=1.',
)
def test_real_gemini_embedding_and_grounded_generation_smoke():
    """
    Real end-to-end Google Gemini Developer API smoke verification.
    Requires GEMINI_API_KEY in backend/.env and RUN_REAL_GEMINI_SMOKE=1.
    """
    api_key = (getattr(settings, 'GEMINI_API_KEY', '') or '').strip()
    if not api_key:
        pytest.fail('RUN_REAL_GEMINI_SMOKE=1 was set, but GEMINI_API_KEY is empty.')

    expected_dims = int(getattr(settings, 'GEMINI_EMBEDDING_DIMENSIONS', 768) or 768)

    q_vec = embed_query_text('GET /api/saved/ Django DRF ListCreateAPIView HTTP 405 troubleshooting')
    doc_match = embed_query_text('SavedHouseListCreateView handles GET and POST on /api/saved/')
    doc_unrelated = embed_query_text('PostgreSQL vacuum freeze tuning for analytics warehouse tables')

    assert len(q_vec) == expected_dims
    assert len(doc_match) == expected_dims
    assert math.isclose(math.sqrt(sum(v * v for v in q_vec)), 1.0, rel_tol=1e-3)

    sim_match = sum(a * b for a, b in zip(l2_normalize_vector(q_vec), l2_normalize_vector(doc_match)))
    sim_unrelated = sum(a * b for a, b in zip(l2_normalize_vector(q_vec), l2_normalize_vector(doc_unrelated)))
    assert sim_match > sim_unrelated

    gen = generate_grounded_content(
        system_instruction='You are a factual troubleshooting assistant. State only provided context.',
        user_prompt=(
            'VERIFIED TELEMETRY: endpoint GET /api/saved/ observed 375x HTTP 200, 4x HTTP 401, 1x HTTP 500, and 0x HTTP 405.\n'
            'RETRIEVED CODE: HomeSyncAI/Backend/saved/views.py defines SavedHouseListCreateView(generics.ListCreateAPIView).\n'
            'Question: Briefly summarize whether HTTP 405 occurred in verified telemetry.'
        ),
        max_output_tokens=250,
    )
    assert gen['text']
    assert '405' in gen['text']
    assert gen['model']
