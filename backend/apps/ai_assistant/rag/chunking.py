import ast
import hashlib
import re
from pathlib import Path
from django.conf import settings

URL_PATH_REGEX = re.compile(r"""path\(\s*['"]([^'"]*)['"]""")
API_ROUTE_REGEX = re.compile(r"""['"](/api/[A-Za-z0-9_./{}$<>:-]*)['"]""")
REL_SAVED_ROUTE_REGEX = re.compile(r"""['"](/(?:saved|houses|preferences|auth|recommendations|endpoints|incidents|anomalies|projects|ai)/[A-Za-z0-9_./{}$<>:-]*)['"]""")


def sha256_text(text: str) -> str:
    return hashlib.sha256((text or '').encode('utf-8')).hexdigest()


def classify_document(rel_path: str) -> str:
    """Maps repository relative paths to clean KnowledgeDocument doc_type choices."""
    norm = rel_path.replace('\\', '/').lower()
    filename = Path(norm).name

    if norm.endswith('.md') or norm.endswith('.txt'):
        if 'runbook' in norm:
            return 'runbook'
        if 'troubleshoot' in norm or 'incident_management' in norm or 'live_traffic' in norm or 'system_overview' in norm or 'remediation' in norm or 'audit' in norm:
            return 'troubleshooting_doc'
        return 'architecture_doc'

    if filename.endswith(('.ts', '.tsx', '.js', '.jsx')):
        return 'api_client'

    if filename.endswith(('.yml', '.yaml')):
        return 'architecture_doc'

    if filename == 'views.py' or '/views/' in norm:
        return 'source_view'
    if filename == 'urls.py' or '/urls/' in norm:
        return 'source_url'
    if filename == 'serializers.py' or '/serializers/' in norm:
        return 'source_serializer'
    if filename == 'models.py' or '/models/' in norm:
        return 'source_model'
    if filename in ('services.py', 'tasks.py', 'middleware.py', 'sanitizer.py', 'authentication.py') or '/rag/' in norm or '/ml/' in norm:
        return 'source_service'

    return 'source_code'


def extract_route_hints(text: str, rel_path: str) -> list[str]:
    """Extracts API route hints from Django urls/views/clients and Markdown docs."""
    hints: set[str] = set()
    norm = rel_path.replace('\\', '/').lower()
    parts = [p for p in norm.split('/') if p]
    is_frontend_client = norm.endswith(('.tsx', '.jsx', '.ts', '.js'))

    for match in API_ROUTE_REGEX.findall(text):
        hints.add(match if match.startswith('/') else f'/{match}')
    # Do not map client-side router paths like <Link to="/saved"> on UI pages to backend /api/saved/
    if not is_frontend_client:
        for match in REL_SAVED_ROUTE_REGEX.findall(text):
            hints.add(match)
            if not match.startswith('/api/'):
                hints.add(f'/api{match}')

    # Infer app prefix from Django app directory (e.g., saved/urls.py, saved/views.py)
    app_folder = None
    for known_app in ('saved', 'houses', 'preferences', 'recommendations', 'accounts', 'incidents', 'anomalies', 'endpoints', 'telemetry', 'metrics', 'projects', 'ai_assistant'):
        if known_app in parts:
            app_folder = known_app
            break

    for url_seg in URL_PATH_REGEX.findall(text):
        clean_seg = url_seg.strip('/')
        if clean_seg:
            hints.add(f'/{clean_seg}/')
        if app_folder:
            if clean_seg:
                hints.add(f'/api/{app_folder}/{clean_seg}/')
            else:
                hints.add(f'/api/{app_folder}/')

    if app_folder and 'saved' in app_folder:
        hints.add('/api/saved/')

    return sorted(hints)[:30]


def _split_lines_with_overlap(
    lines: list[str],
    base_line: int,
    header_prefix: str,
    symbol_name: str,
    chunk_size: int,
    overlap: int,
) -> list[dict]:
    """Splits a slice of lines into size-bounded overlapping chunks while preserving line numbers."""
    chunks: list[dict] = []
    n = len(lines)
    if n == 0:
        return chunks

    max_body = max(250, chunk_size - len(header_prefix) - 4)
    idx = 0
    while idx < n:
        acc: list[str] = []
        char_count = 0
        end = idx
        while end < n:
            line = lines[end]
            line_len = len(line) + 1
            if acc and (char_count + line_len) > max_body:
                break
            acc.append(line)
            char_count += line_len
            end += 1

        start_ln = base_line + idx
        end_ln = base_line + end - 1
        header = f"{header_prefix} | Lines {start_ln}-{end_ln}]"
        body = "\n".join(acc).strip()
        if body:
            chunk_text = f"{header}\n{body}"
            chunks.append({
                'text': chunk_text,
                'content_hash': sha256_text(chunk_text),
                'start_line': start_ln,
                'end_line': end_ln,
                'symbol_name': symbol_name,
            })

        if end >= n:
            break
        # Compute line step honoring character overlap
        overlap_chars = 0
        back_idx = end - 1
        while back_idx > idx and overlap_chars < overlap:
            overlap_chars += len(lines[back_idx]) + 1
            back_idx -= 1
        next_idx = max(idx + 1, back_idx + 1)
        idx = next_idx

    return chunks


def _chunk_python(text: str, rel_path: str, repo_name: str, chunk_size: int, overlap: int) -> list[dict]:
    lines = text.splitlines()
    if not lines:
        return []

    try:
        tree = ast.parse(text)
    except SyntaxError:
        header = f"[Source: {repo_name}/{rel_path}"
        return _split_lines_with_overlap(lines, 1, header, '', chunk_size, overlap)

    top_nodes = [
        node for node in tree.body
        if isinstance(node, (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef))
    ]
    if not top_nodes:
        header = f"[Source: {repo_name}/{rel_path}"
        return _split_lines_with_overlap(lines, 1, header, '', chunk_size, overlap)

    chunks: list[dict] = []
    # Keep module-level imports/routes/constants before first class/def if non-trivial
    first_start = getattr(top_nodes[0], 'lineno', 1)
    if first_start > 1:
        preamble = "\n".join(lines[: first_start - 1]).strip()
        if len(preamble) >= 40:
            chunks.extend(
                _split_lines_with_overlap(
                    lines[: first_start - 1],
                    1,
                    f"[Source: {repo_name}/{rel_path} | Module Preamble",
                    'module_preamble',
                    chunk_size,
                    overlap,
                )
            )

    for node in top_nodes:
        start_ln = getattr(node, 'lineno', 1)
        end_ln = getattr(node, 'end_lineno', start_ln)
        if getattr(node, 'decorator_list', None):
            start_ln = min(start_ln, *(getattr(d, 'lineno', start_ln) for d in node.decorator_list))

        symbol_name = getattr(node, 'name', '')
        node_lines = lines[start_ln - 1: end_ln]
        raw_block = "\n".join(node_lines).strip()
        if not raw_block:
            continue

        header_prefix = f"[Source: {repo_name}/{rel_path} | Symbol: {symbol_name}"
        if len(header_prefix) + len(raw_block) + 30 <= chunk_size:
            chunk_text = f"{header_prefix} | Lines {start_ln}-{end_ln}]\n{raw_block}"
            chunks.append({
                'text': chunk_text,
                'content_hash': sha256_text(chunk_text),
                'start_line': start_ln,
                'end_line': end_ln,
                'symbol_name': symbol_name,
            })
        else:
            chunks.extend(
                _split_lines_with_overlap(
                    node_lines,
                    start_ln,
                    header_prefix,
                    symbol_name,
                    chunk_size,
                    overlap,
                )
            )

    return chunks


def _chunk_markdown(text: str, rel_path: str, repo_name: str, chunk_size: int, overlap: int) -> list[dict]:
    lines = text.splitlines()
    if not lines:
        return []

    sections: list[tuple[str, int, int, list[str]]] = []
    cur_heading = 'Overview'
    cur_start = 1
    cur_lines: list[str] = []

    for idx, line in enumerate(lines, start=1):
        if re.match(r'^#{1,4}\s+\S+', line):
            if any(l.strip() for l in cur_lines):
                sections.append((cur_heading, cur_start, idx - 1, cur_lines))
            cur_heading = line.lstrip('#').strip()[:120]
            cur_start = idx
            cur_lines = [line]
        else:
            cur_lines.append(line)

    if any(l.strip() for l in cur_lines):
        sections.append((cur_heading, cur_start, len(lines), cur_lines))

    chunks: list[dict] = []
    for heading, start_ln, end_ln, sec_lines in sections:
        header_prefix = f"[Doc: {repo_name}/{rel_path} | Section: {heading}"
        body = "\n".join(sec_lines).strip()
        if not body:
            continue
        if len(header_prefix) + len(body) + 30 <= chunk_size:
            chunk_text = f"{header_prefix} | Lines {start_ln}-{end_ln}]\n{body}"
            chunks.append({
                'text': chunk_text,
                'content_hash': sha256_text(chunk_text),
                'start_line': start_ln,
                'end_line': end_ln,
                'symbol_name': heading,
            })
        else:
            chunks.extend(
                _split_lines_with_overlap(
                    sec_lines,
                    start_ln,
                    header_prefix,
                    heading,
                    chunk_size,
                    overlap,
                )
            )
    return chunks


def chunk_document(
    text: str,
    rel_path: str,
    repo_name: str = 'workspace',
    chunk_size: int | None = None,
    chunk_overlap: int | None = None,
) -> list[dict]:
    """Splits sanitized code or markdown into metadata-rich, deduplicatable chunks."""
    c_size = int(chunk_size or getattr(settings, 'RAG_CHUNK_SIZE', 1400))
    c_overlap = int(chunk_overlap or getattr(settings, 'RAG_CHUNK_OVERLAP', 200))

    cleaned = (text or '').strip()
    if not cleaned:
        return []

    lower_path = rel_path.lower()
    if lower_path.endswith('.py'):
        raw_chunks = _chunk_python(cleaned, rel_path, repo_name, c_size, c_overlap)
    elif lower_path.endswith('.md'):
        raw_chunks = _chunk_markdown(cleaned, rel_path, repo_name, c_size, c_overlap)
    else:
        lines = cleaned.splitlines()
        raw_chunks = _split_lines_with_overlap(
            lines,
            1,
            f"[Source: {repo_name}/{rel_path}",
            Path(rel_path).stem,
            c_size,
            c_overlap,
        )

    route_hints = extract_route_hints(cleaned, rel_path)
    doc_type = classify_document(rel_path)

    for idx, ch in enumerate(raw_chunks):
        ch['chunk_index'] = idx
        ch['doc_type'] = doc_type
        ch['route_paths'] = route_hints
        ch['repo_name'] = repo_name
    return raw_chunks
