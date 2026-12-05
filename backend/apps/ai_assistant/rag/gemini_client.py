from collections import deque
import logging
import math
import random
import re
import threading
import time
from typing import Callable, TypeVar

from django.conf import settings
from google import genai
from google.genai import errors as genai_errors
from google.genai import types

from apps.ai_assistant.rag.sanitizer import redact_sensitive_text

logger = logging.getLogger(__name__)
T = TypeVar('T')


class GeminiError(Exception):
    """Base error raised for Google Gemini integration issues."""

    def __init__(
        self,
        message: str,
        code: str = 'GEMINI_ERROR',
        http_status: int = 503,
        retryable: bool = False,
        fallback_eligible: bool = False,
        details: dict | None = None,
    ):
        safe_msg = redact_sensitive_text(message)
        super().__init__(safe_msg)
        self.message = safe_msg
        self.code = code
        self.http_status = http_status
        self.retryable = retryable
        self.fallback_eligible = fallback_eligible
        self.details = details or {}


class GeminiDisabledError(GeminiError):
    def __init__(self, message: str = 'Google Gemini integration is disabled (GEMINI_ENABLED=False).'):
        super().__init__(message, code='GEMINI_DISABLED', http_status=503, retryable=False, fallback_eligible=False)


class GeminiNotConfiguredError(GeminiError):
    def __init__(self, message: str = 'GEMINI_API_KEY is not configured in backend settings.'):
        super().__init__(message, code='GEMINI_NOT_CONFIGURED', http_status=503, retryable=False, fallback_eligible=False)


class GeminiRateLimitError(GeminiError):
    def __init__(self, message: str = 'Gemini API rate limit exceeded. Please retry shortly.', details: dict | None = None):
        super().__init__(message, code='GEMINI_RATE_LIMITED', http_status=429, retryable=True, fallback_eligible=True, details=details)


class GeminiUpstreamError(GeminiError):
    def __init__(self, message: str = 'Gemini API request failed.', details: dict | None = None):
        super().__init__(message, code='GEMINI_UNAVAILABLE', http_status=503, retryable=True, fallback_eligible=True, details=details)


def _normalize_model_list(raw_models) -> list[str]:
    if not raw_models:
        return []
    if isinstance(raw_models, str):
        raw_str = raw_models.strip()
        if raw_str.startswith('['):
            try:
                import json
                parsed = json.loads(raw_str)
                if isinstance(parsed, list):
                    return [str(m).strip() for m in parsed if str(m).strip()]
            except Exception:
                pass
        return [part.strip() for part in raw_str.split(',') if part.strip()]
    if isinstance(raw_models, (list, tuple)):
        return [str(m).strip() for m in raw_models if str(m).strip()]
    return []


def get_gemini_config() -> dict:
    max_inputs = max(1, int(getattr(settings, 'GEMINI_EMBEDDING_MAX_INPUTS_PER_MINUTE', 70) or 70))
    batch_size = max(1, min(int(getattr(settings, 'GEMINI_EMBEDDING_BATCH_SIZE', 10) or 10), max_inputs))
    primary_model = (getattr(settings, 'GEMINI_MODEL', 'gemini-2.5-flash') or 'gemini-2.5-flash').strip()
    raw_fallbacks = getattr(settings, 'GEMINI_FALLBACK_MODELS', ())
    fallback_models: list[str] = []
    seen = {primary_model}
    for m in _normalize_model_list(raw_fallbacks):
        if m not in seen:
            seen.add(m)
            fallback_models.append(m)

    return {
        'enabled': bool(getattr(settings, 'GEMINI_ENABLED', True)),
        'api_key': (getattr(settings, 'GEMINI_API_KEY', '') or '').strip(),
        'model': primary_model,
        'fallback_models': fallback_models,
        'embedding_model': (getattr(settings, 'GEMINI_EMBEDDING_MODEL', 'gemini-embedding-001') or 'gemini-embedding-001').strip(),
        'embedding_dimensions': int(getattr(settings, 'GEMINI_EMBEDDING_DIMENSIONS', 768) or 768),
        'timeout_seconds': float(getattr(settings, 'GEMINI_TIMEOUT_SECONDS', 30.0) or 30.0),
        'generation_deadline_seconds': float(getattr(settings, 'GEMINI_GENERATION_DEADLINE_SECONDS', 45.0) or 45.0),
        'max_output_tokens': max(256, int(getattr(settings, 'GEMINI_MAX_OUTPUT_TOKENS', 3072) or 3072)),
        'max_retries': int(getattr(settings, 'GEMINI_MAX_RETRIES', 2)),
        'retry_base_seconds': float(getattr(settings, 'GEMINI_RETRY_BASE_SECONDS', 1.0) or 1.0),
        'retry_max_seconds': float(getattr(settings, 'GEMINI_RETRY_MAX_SECONDS', 20.0) or 20.0),
        'embedding_batch_size': batch_size,
        'embedding_max_inputs_per_minute': max_inputs,
        'embedding_window_seconds': float(getattr(settings, 'GEMINI_EMBEDDING_WINDOW_SECONDS', 60.0) or 60.0),
        'embedding_max_retries': int(getattr(settings, 'GEMINI_EMBEDDING_MAX_RETRIES', 4)),
        'embedding_retry_base_seconds': float(getattr(settings, 'GEMINI_EMBEDDING_RETRY_BASE_SECONDS', 2.0) or 2.0),
        'embedding_retry_max_seconds': float(getattr(settings, 'GEMINI_EMBEDDING_RETRY_MAX_SECONDS', 90.0) or 90.0),
    }


def get_generation_model_candidates(cfg: dict | None = None) -> list[str]:
    """Returns deduplicated ordered text-generation model chain: [primary] + fallbacks."""
    resolved = cfg or get_gemini_config()
    candidates = [resolved['model']]
    for fb in resolved.get('fallback_models', []):
        if fb and fb not in candidates:
            candidates.append(fb)
    return candidates


_DURATION_STR_REGEX = re.compile(r'^\s*(\d+(?:\.\d+)?)\s*(ms|s)?\s*$', re.IGNORECASE)
_TEXT_RETRY_IN_REGEX = re.compile(
    r'(?:retry\s+in|retrydelay["\']?\s*[:=]\s*["\']?)\s*(\d+(?:\.\d+)?)\s*(ms|s)\b',
    re.IGNORECASE,
)
_PROTO_RETRY_REGEX = re.compile(r'retry_delay\s*\{\s*seconds\s*:\s*(\d+)', re.IGNORECASE)


def _parse_duration_seconds(value) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        val = float(value)
        return val if math.isfinite(val) and val > 0 else None
    if isinstance(value, str):
        m = _DURATION_STR_REGEX.match(value)
        if not m:
            return None
        num = float(m.group(1))
        unit = (m.group(2) or 's').lower()
        sec = num / 1000.0 if unit == 'ms' else num
        return sec if math.isfinite(sec) and sec > 0 else None
    if isinstance(value, dict):
        secs = float(value.get('seconds', 0) or 0)
        nanos = float(value.get('nanos', 0) or 0)
        total = secs + (nanos / 1_000_000_000.0)
        return total if math.isfinite(total) and total > 0 else None
    secs_attr = getattr(value, 'seconds', None)
    nanos_attr = getattr(value, 'nanos', 0) or 0
    if secs_attr is not None:
        total = float(secs_attr) + (float(nanos_attr) / 1_000_000_000.0)
        return total if math.isfinite(total) and total > 0 else None
    return None


def _scan_details_for_retry_delay(node, depth: int = 0) -> float | None:
    if node is None or depth > 6:
        return None
    if isinstance(node, dict):
        # Prioritize explicit google.rpc.RetryInfo fields
        for key in ('retryDelay', 'retry_delay'):
            if key in node:
                parsed = _parse_duration_seconds(node[key])
                if parsed is not None:
                    return parsed
        for val in node.values():
            found = _scan_details_for_retry_delay(val, depth + 1)
            if found is not None:
                return found
    elif isinstance(node, (list, tuple)):
        for item in node:
            found = _scan_details_for_retry_delay(item, depth + 1)
            if found is not None:
                return found
    elif hasattr(node, 'retry_delay') or hasattr(node, 'retryDelay'):
        raw_val = getattr(node, 'retry_delay', None) or getattr(node, 'retryDelay', None)
        return _parse_duration_seconds(raw_val)
    return None


def extract_retry_delay_seconds(exc: Exception) -> float | None:
    """
    Extracts server-requested retry wait duration (in seconds) from Google APIError
    RetryInfo details, HTTP Retry-After headers, or error message text.
    """
    details_delay = _scan_details_for_retry_delay(getattr(exc, 'details', None))
    if details_delay is not None:
        return details_delay

    resp = getattr(exc, 'response', None)
    headers = getattr(resp, 'headers', None) if resp is not None else None
    if headers and hasattr(headers, 'get'):
        retry_after = headers.get('Retry-After') or headers.get('retry-after')
        header_delay = _parse_duration_seconds(retry_after)
        if header_delay is not None:
            return header_delay

    for candidate in (getattr(exc, 'message', None), str(exc)):
        if not candidate:
            continue
        m = _TEXT_RETRY_IN_REGEX.search(str(candidate))
        if m:
            num = float(m.group(1))
            unit = m.group(2).lower()
            sec = num / 1000.0 if unit == 'ms' else num
            if sec > 0:
                return sec
        pm = _PROTO_RETRY_REGEX.search(str(candidate))
        if pm:
            sec = float(pm.group(1))
            if sec > 0:
                return sec
    return None


class RollingWindowRateLimiter:
    """
    Thread-safe rolling-window rate limiter counting individual embedding inputs
    (not HTTP call count) over a configurable window (default: 70 inputs / 60s).
    """

    def __init__(
        self,
        max_units: int = 70,
        window_seconds: float = 60.0,
        clock: Callable[[], float] | None = None,
        sleeper: Callable[[float], None] | None = None,
        safety_margin_seconds: float = 0.05,
    ):
        self.max_units = max(1, int(max_units))
        self.window_seconds = max(1.0, float(window_seconds))
        self._clock = clock or (lambda: time.monotonic())
        self._sleeper = sleeper or (lambda s: time.sleep(s))
        self._safety_margin = max(0.0, float(safety_margin_seconds))
        self._events: deque[tuple[float, int]] = deque()
        self._lock = threading.Lock()

    def configure(self, max_units: int, window_seconds: float):
        with self._lock:
            self.max_units = max(1, int(max_units))
            self.window_seconds = max(1.0, float(window_seconds))

    def reset(self):
        with self._lock:
            self._events.clear()

    def _prune_locked(self, now: float):
        cutoff = now - self.window_seconds
        while self._events and self._events[0][0] <= cutoff:
            self._events.popleft()

    def current_usage(self) -> int:
        with self._lock:
            self._prune_locked(self._clock())
            return sum(count for _, count in self._events)

    def acquire(self, units: int) -> float:
        """
        Blocks until `units` individual inputs fit within the rolling window without
        exceeding `max_units`, then reserves them and returns total seconds waited.
        """
        requested = max(1, int(units))
        if requested > self.max_units:
            raise ValueError(
                f'Requested units ({requested}) exceed rolling window capacity ({self.max_units}).'
            )

        waited_total = 0.0
        while True:
            wait_seconds = 0.0
            with self._lock:
                now = self._clock()
                self._prune_locked(now)
                used = sum(count for _, count in self._events)
                if used + requested <= self.max_units:
                    self._events.append((now, requested))
                    return waited_total

                needed_to_free = (used + requested) - self.max_units
                freed = 0
                expiry_ts = now + self.window_seconds
                for ev_ts, ev_count in self._events:
                    freed += ev_count
                    if freed >= needed_to_free:
                        expiry_ts = ev_ts + self.window_seconds
                        break
                wait_seconds = max(0.01, (expiry_ts - now) + self._safety_margin)

            logger.info(
                'Embedding rate limiter waiting %.2fs (%s/%s inputs used in %.0fs window, reserving %s)',
                wait_seconds,
                used,
                self.max_units,
                self.window_seconds,
                requested,
            )
            self._sleeper(wait_seconds)
            waited_total += wait_seconds


_embedding_rate_limiter = RollingWindowRateLimiter(max_units=70, window_seconds=60.0)


def get_embedding_rate_limiter() -> RollingWindowRateLimiter:
    cfg = get_gemini_config()
    _embedding_rate_limiter.configure(
        max_units=cfg['embedding_max_inputs_per_minute'],
        window_seconds=cfg['embedding_window_seconds'],
    )
    return _embedding_rate_limiter


def reset_embedding_rate_limiter():
    _embedding_rate_limiter.reset()


def is_gemini_configured() -> bool:
    cfg = get_gemini_config()
    return bool(cfg['enabled'] and cfg['api_key'])


def _build_client(cfg: dict) -> genai.Client:
    if not cfg['enabled']:
        raise GeminiDisabledError()
    if not cfg['api_key']:
        raise GeminiNotConfiguredError()

    # google-genai HttpOptions.timeout expects milliseconds; attempts=1 avoids overlapping SDK/app retries
    timeout_ms = max(1000, int(cfg['timeout_seconds'] * 1000))
    return genai.Client(
        api_key=cfg['api_key'],
        http_options=types.HttpOptions(
            timeout=timeout_ms,
            retry_options=types.HttpRetryOptions(attempts=1),
        ),
    )


def _classify_exception(exc: Exception) -> GeminiError:
    if isinstance(exc, GeminiError):
        return exc

    status_code = getattr(exc, 'code', None) or getattr(exc, 'status_code', None)
    status_label = str(getattr(exc, 'status', '') or '').upper()
    raw_msg = str(exc) or exc.__class__.__name__
    safe_msg = redact_sensitive_text(raw_msg)
    lower = safe_msg.lower()

    if (
        status_code == 429
        or status_label == 'RESOURCE_EXHAUSTED'
        or 'resource_exhausted' in lower
        or 'rate limit' in lower
        or 'quota' in lower
    ):
        return GeminiRateLimitError(f'Gemini rate limit / quota exceeded: {safe_msg[:220]}')

    # Never fall back on authentication, permission, or invalid request errors
    if (
        status_code == 401
        or status_label == 'UNAUTHENTICATED'
        or 'api key not valid' in lower
        or 'api_key_invalid' in lower
        or 'invalid api key' in lower
    ):
        return GeminiError(
            'Gemini API authentication failed. Verify GEMINI_API_KEY in backend/.env.',
            code='GEMINI_AUTH_ERROR',
            http_status=503,
            retryable=False,
            fallback_eligible=False,
        )

    if (
        status_code == 403
        or status_label == 'PERMISSION_DENIED'
        or 'permission denied' in lower
        or 'permission_denied' in lower
    ):
        return GeminiError(
            f'Gemini API permission denied: {safe_msg[:220]}',
            code='GEMINI_PERMISSION_ERROR',
            http_status=503,
            retryable=False,
            fallback_eligible=False,
        )

    if (
        status_code == 400
        or status_label == 'INVALID_ARGUMENT'
        or 'invalid argument' in lower
        or 'invalid_argument' in lower
    ):
        return GeminiError(
            f'Gemini invalid request: {safe_msg[:220]}',
            code='GEMINI_INVALID_REQUEST',
            http_status=400,
            retryable=False,
            fallback_eligible=False,
        )

    if (
        status_code == 404
        or status_label == 'NOT_FOUND'
        or ('model' in lower and 'not found' in lower)
        or 'no longer available' in lower
    ):
        return GeminiError(
            f'Configured Gemini model is unavailable: {safe_msg[:220]}',
            code='GEMINI_MODEL_UNAVAILABLE',
            http_status=503,
            retryable=False,
            fallback_eligible=True,
        )

    is_transient = (
        status_code in (408, 500, 502, 503, 504)
        or status_label in ('UNAVAILABLE', 'DEADLINE_EXCEEDED', 'INTERNAL', 'ABORTED')
        or 'unavailable' in lower
        or 'high demand' in lower
        or 'deadline_exceeded' in lower
        or 'timeout' in lower
        or 'timed out' in lower
        or 'connection' in lower
    )
    if is_transient:
        return GeminiUpstreamError(f'Transient Gemini service error: {safe_msg[:220]}')

    if isinstance(exc, genai_errors.APIError):
        return GeminiError(
            f'Gemini API error: {safe_msg[:220]}',
            code='GEMINI_API_ERROR',
            http_status=502,
            retryable=False,
            fallback_eligible=False,
        )

    return GeminiUpstreamError(f'Gemini request failed: {safe_msg[:220]}')


def _execute_with_retries(
    operation_name: str,
    fn: Callable[[], T],
    max_retries: int,
    base_delay: float = 0.75,
    max_backoff: float = 120.0,
    retry_info_ceiling: float = 180.0,
    deadline_ts: float | None = None,
) -> T:
    last_err: GeminiError | None = None
    attempts = max(1, max_retries + 1)

    for attempt in range(attempts):
        if deadline_ts is not None and time.monotonic() >= deadline_ts:
            raise last_err or GeminiUpstreamError(f'Gemini {operation_name} stopped: total deadline exceeded.')
        try:
            return fn()
        except Exception as exc:
            classified = _classify_exception(exc)
            last_err = classified
            if not classified.retryable or attempt >= attempts - 1:
                logger.warning(
                    'Gemini %s failed (code=%s, attempt=%s/%s): %s',
                    operation_name,
                    classified.code,
                    attempt + 1,
                    attempts,
                    classified.message,
                )
                raise classified from exc

            exp_backoff = min(max_backoff, base_delay * (2 ** attempt)) + random.uniform(0.1, 0.55)
            retry_info_delay = extract_retry_delay_seconds(exc)
            if retry_info_delay is not None:
                # Honor Google RetryInfo / Retry-After delay (+ small jitter) within safe upper bound
                ceiling = max(max_backoff, retry_info_ceiling)
                backoff = min(ceiling, max(exp_backoff, retry_info_delay + random.uniform(0.1, 0.5)))
            else:
                backoff = exp_backoff

            if deadline_ts is not None:
                remaining = deadline_ts - time.monotonic()
                if remaining <= 0.25 or backoff >= remaining:
                    logger.warning(
                        'Gemini %s aborting retries before %.2fs sleep (remaining=%.2fs <= backoff)',
                        operation_name,
                        backoff,
                        max(0.0, remaining),
                    )
                    raise classified from exc

            logger.info(
                'Retrying Gemini %s after %.2fs due to %s (retry_info=%s, attempt %s/%s)',
                operation_name,
                backoff,
                classified.code,
                f'{retry_info_delay:.2f}s' if retry_info_delay is not None else 'none',
                attempt + 1,
                attempts,
            )
            time.sleep(backoff)

    assert last_err is not None
    raise last_err


def _extract_usage_dict(usage_obj) -> dict:
    if usage_obj is None:
        return {}
    usage = {}
    for attr, out_key in (
        ('prompt_token_count', 'promptTokens'),
        ('candidates_token_count', 'candidatesTokens'),
        ('thoughts_token_count', 'thoughtsTokens'),
        ('total_token_count', 'totalTokens'),
    ):
        val = getattr(usage_obj, attr, None)
        if val is not None:
            usage[out_key] = int(val)
    return usage


def generate_grounded_content(
    system_instruction: str,
    user_prompt: str,
    max_output_tokens: int | None = None,
    temperature: float = 0.2,
) -> dict:
    """
    Calls Google Gemini generate_content using google-genai SDK with strict timeouts,
    SDK-level retry disabling (no overlap), bounded exponential backoff with jitter,
    RetryInfo support, an overall bounded wall-clock deadline, and ordered fallback.
    Never switches models for authentication, permission, or invalid request errors.
    """
    cfg = get_gemini_config()
    client = _build_client(cfg)
    model_candidates = get_generation_model_candidates(cfg)
    primary_model = model_candidates[0]
    resolved_max_tokens = int(max_output_tokens or cfg['max_output_tokens'])
    timeout_ms = max(1000, int(cfg['timeout_seconds'] * 1000))
    deadline_seconds = max(1.0, float(cfg['generation_deadline_seconds']))
    deadline_ts = time.monotonic() + deadline_seconds

    attempt_failures: list[dict] = []
    last_fallback_err: GeminiError | None = None
    deadline_exceeded = False

    for idx, candidate_model in enumerate(model_candidates):
        remaining_sec = deadline_ts - time.monotonic()
        if remaining_sec <= 0.25:
            deadline_exceeded = True
            logger.warning(
                'Stopping Gemini fallback chain before model "%s": total deadline (%.1fs) exceeded.',
                candidate_model,
                deadline_seconds,
            )
            break

        if idx > 0:
            logger.warning(
                'Gemini primary/previous model failed temporarily; falling back to candidate model "%s" (%s/%s, remaining=%.2fs)',
                candidate_model,
                idx + 1,
                len(model_candidates),
                remaining_sec,
            )

        def _call_for_model(target_model: str = candidate_model) -> dict:
            cur_remaining = deadline_ts - time.monotonic()
            if cur_remaining <= 0.25:
                raise GeminiUpstreamError(
                    f'Total generation deadline ({deadline_seconds:.1f}s) exceeded before calling "{target_model}".'
                )
            call_timeout_ms = max(1000, min(timeout_ms, int(cur_remaining * 1000)))
            response = client.models.generate_content(
                model=target_model,
                contents=user_prompt,
                config=types.GenerateContentConfig(
                    system_instruction=system_instruction,
                    temperature=temperature,
                    max_output_tokens=resolved_max_tokens,
                    http_options=types.HttpOptions(
                        timeout=call_timeout_ms,
                        retry_options=types.HttpRetryOptions(attempts=1),
                    ),
                ),
            )
            text = (getattr(response, 'text', None) or '').strip()
            if not text:
                raise GeminiUpstreamError(f'Gemini model "{target_model}" returned an empty response.')
            candidates_list = getattr(response, 'candidates', None) or []
            finish_reason = str(getattr(candidates_list[0], 'finish_reason', '') or '') if candidates_list else ''
            return {
                'text': text,
                'model': getattr(response, 'model_version', None) or target_model,
                'configured_model': target_model,
                'primary_model': primary_model,
                'fallback_used': target_model != primary_model,
                'finish_reason': finish_reason,
                'usage': _extract_usage_dict(getattr(response, 'usage_metadata', None)),
                'response_id': getattr(response, 'response_id', None) or '',
            }

        try:
            result = _execute_with_retries(
                f'generate_content[{candidate_model}]',
                _call_for_model,
                max_retries=cfg['max_retries'],
                base_delay=cfg['retry_base_seconds'],
                max_backoff=cfg['retry_max_seconds'],
                retry_info_ceiling=min(deadline_seconds, max(cfg['retry_max_seconds'], 45.0)),
                deadline_ts=deadline_ts,
            )
            result['attempted_models'] = attempt_failures + [
                {'model': candidate_model, 'status': 'succeeded'}
            ]
            return result
        except GeminiError as exc:
            if not exc.fallback_eligible:
                raise

            last_fallback_err = exc
            attempt_failures.append({
                'model': candidate_model,
                'code': exc.code,
                'httpStatus': exc.http_status,
                'message': exc.message,
            })
            if time.monotonic() >= deadline_ts:
                deadline_exceeded = True
                break

    summary_details = {
        'primaryModel': primary_model,
        'attemptedModels': attempt_failures,
        'deadlineExceeded': deadline_exceeded,
    }
    models_str = ', '.join(item['model'] for item in attempt_failures) or primary_model
    if not deadline_exceeded and attempt_failures and all(item['code'] == 'GEMINI_RATE_LIMITED' for item in attempt_failures):
        raise GeminiRateLimitError(
            f'All configured Gemini generation models hit rate limits ({models_str}). Please retry shortly.',
            details=summary_details,
        ) from last_fallback_err

    last_msg = last_fallback_err.message if last_fallback_err else 'Service unavailable.'
    prefix = (
        f'Gemini generation exceeded {deadline_seconds:.1f}s total deadline'
        if deadline_exceeded
        else 'All configured Gemini generation models are currently unavailable'
    )
    raise GeminiUpstreamError(
        f'{prefix} ({models_str}): {last_msg}',
        details=summary_details,
    ) from last_fallback_err


def embed_texts_with_gemini(
    texts: list[str],
    task_type: str = 'RETRIEVAL_DOCUMENT',
    title: str | None = None,
) -> list[list[float]]:
    """
    Generates embeddings using Gemini's configured pretrained embedding model
    via the official google-genai SDK, guarded by a conservative rolling-window
    rate limiter (counting individual input texts) and RetryInfo-aware backoff.
    """
    if not texts:
        return []

    cfg = get_gemini_config()
    client = _build_client(cfg)
    embed_model = cfg['embedding_model']
    dims = cfg['embedding_dimensions']
    timeout_ms = max(1000, int(cfg['timeout_seconds'] * 1000))
    limiter = get_embedding_rate_limiter()
    max_per_call = max(1, limiter.max_units)

    def _embed_subbatch(sub_texts: list[str]) -> list[list[float]]:
        def _call():
            limiter.acquire(len(sub_texts))
            embed_cfg_kwargs = {
                'output_dimensionality': dims,
                'task_type': task_type,
                'http_options': types.HttpOptions(
                    timeout=timeout_ms,
                    retry_options=types.HttpRetryOptions(attempts=1),
                ),
            }
            if title and task_type == 'RETRIEVAL_DOCUMENT':
                embed_cfg_kwargs['title'] = title[:120]

            response = client.models.embed_content(
                model=embed_model,
                contents=sub_texts if len(sub_texts) > 1 else sub_texts[0],
                config=types.EmbedContentConfig(**embed_cfg_kwargs),
            )
            raw_embeddings = getattr(response, 'embeddings', None) or []
            if len(raw_embeddings) != len(sub_texts):
                raise GeminiUpstreamError(
                    f'Embedding count mismatch: expected {len(sub_texts)}, got {len(raw_embeddings)}.'
                )

            vectors: list[list[float]] = []
            for emb in raw_embeddings:
                vals = [float(v) for v in (getattr(emb, 'values', None) or [])]
                if len(vals) != dims:
                    raise GeminiUpstreamError(
                        f'Embedding dimension mismatch: expected {dims}, got {len(vals)}.'
                    )
                vectors.append(vals)
            return vectors

        return _execute_with_retries(
            'embed_content',
            _call,
            max_retries=cfg['embedding_max_retries'],
            base_delay=cfg['embedding_retry_base_seconds'],
            max_backoff=cfg['embedding_retry_max_seconds'],
        )

    all_vectors: list[list[float]] = []
    for start in range(0, len(texts), max_per_call):
        sub_texts = texts[start: start + max_per_call]
        all_vectors.extend(_embed_subbatch(sub_texts))
    return all_vectors
