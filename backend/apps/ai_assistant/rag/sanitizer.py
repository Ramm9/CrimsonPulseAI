import re
from pathlib import Path
from apps.telemetry.sanitizer import (
    API_KEY_REGEX,
    BEARER_REGEX,
    FREE_TEXT_SECRET_REGEX,
    sanitize_error_text,
)

EXCLUDED_DIR_NAMES = {
    '.git',
    '.hg',
    '.svn',
    '.venv',
    'venv',
    'env',
    'node_modules',
    '__pycache__',
    '.pytest_cache',
    '.mypy_cache',
    '.ruff_cache',
    'dist',
    'build',
    'staticfiles',
    'storage',
    'coverage',
    '.next',
    '.turbo',
}

EXCLUDED_FILE_NAMES = {
    '.env',
    'package-lock.json',
    'yarn.lock',
    'pnpm-lock.yaml',
    'poetry.lock',
    'db.sqlite3',
    '.DS_Store',
}

EXCLUDED_EXTENSIONS = {
    '.pyc',
    '.pyo',
    '.so',
    '.dylib',
    '.dll',
    '.exe',
    '.sqlite3',
    '.db',
    '.pkl',
    '.joblib',
    '.onnx',
    '.pt',
    '.bin',
    '.pem',
    '.key',
    '.p12',
    '.pfx',
    '.crt',
    '.der',
    '.png',
    '.jpg',
    '.jpeg',
    '.gif',
    '.webp',
    '.ico',
    '.svg',
    '.woff',
    '.woff2',
    '.ttf',
    '.eot',
    '.map',
    '.zip',
    '.tar',
    '.gz',
    '.pdf',
}

ALLOWED_SOURCE_EXTENSIONS = {'.py', '.ts', '.tsx', '.js', '.jsx', '.md', '.yml', '.yaml', '.txt'}

GOOGLE_API_KEY_REGEX = re.compile(r'AIza[0-9A-Za-z\-_]{20,}')
DB_URI_REGEX = re.compile(
    r'(?i)\b(postgresql|postgres|mysql|redis|rediss|amqp|amqps|mongodb(?:\+srv)?):\/\/[^\s"\'`\)\]>]+'
)
JWT_REGEX = re.compile(r'\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b')
PRIVATE_KEY_BLOCK_REGEX = re.compile(
    r'-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----'
)
ENV_SECRET_ASSIGN_REGEX = re.compile(
    r'(?im)\b(GEMINI_API_KEY|SECRET_KEY|DATABASE_URL|DATABASE_URL_DIRECT|REDIS_URL|CELERY_BROKER_URL|CELERY_RESULT_BACKEND|AWS_SECRET_ACCESS_KEY|JWT_SIGNING_KEY|DJANGO_SECRET_KEY)\s*=\s*([^\n\r]+)'
)
PROMPT_DELIMITER_TAG_REGEX = re.compile(
    r'(?i)<\/?(untrusted_evidence|untrusted_code|untrusted_log|system_instruction|system|assistant|user)\b[^>]*>'
)


def should_exclude_path(path: Path | str) -> bool:
    """Returns True if a file path falls under sensitive, generated, or excluded directories/extensions."""
    p = Path(path)
    for part in p.parts:
        if part in EXCLUDED_DIR_NAMES:
            return True
        if part.startswith('.env'):
            return True
    name = p.name.lower()
    if name in EXCLUDED_FILE_NAMES or name.startswith('.env'):
        return True
    suffix = p.suffix.lower()
    if suffix in EXCLUDED_EXTENSIONS:
        return True
    return False


def is_eligible_source_file(path: Path | str) -> bool:
    """Checks explicit allowlist of readable code/documentation files after exclusions."""
    p = Path(path)
    if should_exclude_path(p):
        return False
    return p.suffix.lower() in ALLOWED_SOURCE_EXTENSIONS


def redact_sensitive_text(text: str | None) -> str:
    """Redacts API keys, database URIs, JWTs, bearer tokens, passwords, and private keys."""
    if not text:
        return ''
    cleaned = str(text)
    cleaned = PRIVATE_KEY_BLOCK_REGEX.sub('[REDACTED_PRIVATE_KEY]', cleaned)
    cleaned = GOOGLE_API_KEY_REGEX.sub('AIza****[REDACTED]', cleaned)
    cleaned = API_KEY_REGEX.sub(r'cpk_\1_****[REDACTED]', cleaned)
    cleaned = DB_URI_REGEX.sub(r'\1://[REDACTED_URI]', cleaned)
    cleaned = JWT_REGEX.sub('[REDACTED_JWT]', cleaned)
    cleaned = BEARER_REGEX.sub('Bearer [REDACTED]', cleaned)
    cleaned = ENV_SECRET_ASSIGN_REGEX.sub(r'\1=[REDACTED]', cleaned)
    cleaned = FREE_TEXT_SECRET_REGEX.sub(r'\1=[REDACTED]', cleaned)
    cleaned = sanitize_error_text(cleaned)
    return cleaned


def sanitize_untrusted_text(text: str | None, max_chars: int | None = None) -> str:
    """
    Redacts secrets and neutralizes tag/delimiter breakout sequences in untrusted logs,
    source snippets, or retrieved documentation before inclusion in an LLM prompt.
    """
    cleaned = redact_sensitive_text(text)
    cleaned = PROMPT_DELIMITER_TAG_REGEX.sub('[filtered_tag]', cleaned)
    if max_chars is not None and max_chars > 0 and len(cleaned) > max_chars:
        cleaned = cleaned[:max_chars].rstrip() + '\n...[truncated]'
    return cleaned
