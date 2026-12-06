import os
from pathlib import Path
from datetime import timedelta
from dotenv import load_dotenv

# Base directory: /Users/.../CRIMSONPULSEAI/backend
BASE_DIR = Path(__file__).resolve().parent.parent.parent

# Load .env file from backend/.env or root repository .env
load_dotenv(BASE_DIR / '.env')
load_dotenv(BASE_DIR.parent / '.env')

SECRET_KEY = os.environ.get(
    'SECRET_KEY',
    'crimsonpulse-dev-secret-key-do-not-use-in-production-random-hash-2026',
)

DEBUG = os.environ.get('DEBUG', 'True') == 'True'

ALLOWED_HOSTS = [
    h.strip()
    for h in os.environ.get('ALLOWED_HOSTS', 'localhost,127.0.0.1,0.0.0.0').split(',')
    if h.strip()
]

# Custom User Model - Configured before the first migration
AUTH_USER_MODEL = 'accounts.User'

# Application definition
INSTALLED_APPS = [
    'django.contrib.admin',
    'django.contrib.auth',
    'django.contrib.contenttypes',
    'django.contrib.sessions',
    'django.contrib.messages',
    'django.contrib.staticfiles',

    # Third-party apps
    'rest_framework',
    'rest_framework_simplejwt',
    'rest_framework_simplejwt.token_blacklist',
    'corsheaders',
    'django_filters',
    'drf_spectacular',

    # Local apps
    'apps.accounts.apps.AccountsConfig',
    'apps.organizations.apps.OrganizationsConfig',
    'apps.projects.apps.ProjectsConfig',
    'apps.endpoints.apps.EndpointsConfig',
    'apps.telemetry.apps.TelemetryConfig',
    'apps.metrics.apps.MetricsConfig',
    'apps.anomalies.apps.AnomaliesConfig',
    'apps.incidents.apps.IncidentsConfig',
    'apps.integrations.apps.IntegrationsConfig',
    'apps.notifications.apps.NotificationsConfig',
    'apps.ai_assistant.apps.AiAssistantConfig',
]

MIDDLEWARE = [
    'django.middleware.security.SecurityMiddleware',
    'corsheaders.middleware.CorsMiddleware',
    'django.contrib.sessions.middleware.SessionMiddleware',
    'django.middleware.common.CommonMiddleware',
    'django.middleware.csrf.CsrfViewMiddleware',
    'django.contrib.auth.middleware.AuthenticationMiddleware',
    'django.contrib.messages.middleware.MessageMiddleware',
    'django.middleware.clickjacking.XFrameOptionsMiddleware',
]

ROOT_URLCONF = 'config.urls'

TEMPLATES = [
    {
        'BACKEND': 'django.template.backends.django.DjangoTemplates',
        'DIRS': [BASE_DIR / 'templates'],
        'APP_DIRS': True,
        'OPTIONS': {
            'context_processors': [
                'django.template.context_processors.debug',
                'django.template.context_processors.request',
                'django.contrib.auth.context_processors.auth',
                'django.contrib.messages.context_processors.messages',
            ],
        },
    },
]

WSGI_APPLICATION = 'config.wsgi.application'
ASGI_APPLICATION = 'config.asgi.application'

# Database Configuration: Neon PostgreSQL (Pooled vs Direct)
from .database import get_database_config
DATABASES = get_database_config(BASE_DIR)

# Password validation
AUTH_PASSWORD_VALIDATORS = [
    {
        'NAME': 'django.contrib.auth.password_validation.UserAttributeSimilarityValidator',
    },
    {
        'NAME': 'django.contrib.auth.password_validation.MinimumLengthValidator',
        'OPTIONS': {'min_length': 8},
    },
    {
        'NAME': 'django.contrib.auth.password_validation.CommonPasswordValidator',
    },
    {
        'NAME': 'django.contrib.auth.password_validation.NumericPasswordValidator',
    },
]

LANGUAGE_CODE = 'en-us'
TIME_ZONE = 'UTC'
USE_I18N = True
USE_TZ = True

STATIC_URL = 'static/'
STATIC_ROOT = BASE_DIR / 'staticfiles'

DEFAULT_AUTO_FIELD = 'django.db.models.BigAutoField'

# Django REST Framework Settings
REST_FRAMEWORK = {
    'DEFAULT_AUTHENTICATION_CLASSES': (
        'rest_framework_simplejwt.authentication.JWTAuthentication',
    ),
    'DEFAULT_PERMISSION_CLASSES': (
        'rest_framework.permissions.IsAuthenticated',
    ),
    'DEFAULT_FILTER_BACKENDS': (
        'django_filters.rest_framework.DjangoFilterBackend',
        'rest_framework.filters.SearchFilter',
        'rest_framework.filters.OrderingFilter',
    ),
    'DEFAULT_PAGINATION_CLASS': 'common.pagination.StandardResultsSetPagination',
    'PAGE_SIZE': 50,
    'DEFAULT_SCHEMA_CLASS': 'drf_spectacular.openapi.AutoSchema',
    'EXCEPTION_HANDLER': 'common.exceptions.custom_exception_handler',
}

# Simple JWT Configuration
SIMPLE_JWT = {
    'ACCESS_TOKEN_LIFETIME': timedelta(
        minutes=int(os.environ.get('JWT_ACCESS_TOKEN_LIFETIME_MINUTES', 60))
    ),
    'REFRESH_TOKEN_LIFETIME': timedelta(
        days=int(os.environ.get('JWT_REFRESH_TOKEN_LIFETIME_DAYS', 7))
    ),
    'ROTATE_REFRESH_TOKENS': True,
    'BLACKLIST_AFTER_ROTATION': True,
    'UPDATE_LAST_LOGIN': True,
    'ALGORITHM': 'HS256',
    'SIGNING_KEY': SECRET_KEY,
    'AUTH_HEADER_TYPES': ('Bearer',),
    'USER_ID_FIELD': 'id',
    'USER_ID_CLAIM': 'user_id',
}

# CORS Configuration
CORS_ALLOW_ALL_ORIGINS = True
CORS_ALLOW_CREDENTIALS = True
CORS_ALLOWED_ORIGINS = [
    origin.strip()
    for origin in os.environ.get(
        'CORS_ALLOWED_ORIGINS',
        'http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000',
    ).split(',')
    if origin.strip()
]

# OpenAPI / Swagger Documentation via drf-spectacular
SPECTACULAR_SETTINGS = {
    'TITLE': 'CrimsonPulse AI Platform API',
    'DESCRIPTION': 'Production-grade backend for CrimsonPulse AI API monitoring, telemetry ingestion, anomaly detection and incident management.',
    'VERSION': '1.0.0',
    'SERVE_INCLUDE_SCHEMA': False,
    'COMPONENT_SPLIT_REQUEST': True,
}

# Celery Configuration
CELERY_BROKER_URL = os.environ.get('CELERY_BROKER_URL', 'redis://localhost:6379/0')
CELERY_RESULT_BACKEND = os.environ.get('CELERY_RESULT_BACKEND', 'redis://localhost:6379/0')
CELERY_ACCEPT_CONTENT = ['json']
CELERY_TASK_SERIALIZER = 'json'
CELERY_RESULT_SERIALIZER = 'json'
CELERY_TIMEZONE = 'UTC'
CELERY_TASK_ALWAYS_EAGER = os.environ.get('CELERY_TASK_ALWAYS_EAGER', 'True') == 'True'

from celery.schedules import crontab

CELERY_BEAT_SCHEDULE = {
    'ml-periodic-inference-all-active-projects': {
        'task': 'apps.anomalies.tasks.run_scheduled_ml_inference_sweep_task',
        'schedule': crontab(minute='*/5'),
    },
    'ml-hourly-drift-check': {
        'task': 'apps.anomalies.tasks.run_scheduled_drift_sweep_task',
        'schedule': crontab(minute=15),
    },
}

# Machine Learning Anomaly Detection Configuration
ANOMALY_ML_ENABLED = os.environ.get('ANOMALY_ML_ENABLED', 'True') == 'True'
ANOMALY_ML_MODEL_DIR = BASE_DIR / 'storage' / 'ml_models'
ANOMALY_ML_MIN_TRAINING_WINDOWS = int(os.environ.get('ANOMALY_ML_MIN_TRAINING_WINDOWS', '30'))
ANOMALY_ML_INFERENCE_ENABLED = os.environ.get('ANOMALY_ML_INFERENCE_ENABLED', 'True') == 'True'
ANOMALY_ML_WINDOW_MINUTES = int(os.environ.get('ANOMALY_ML_WINDOW_MINUTES', '5'))
ANOMALY_ML_CONTAMINATION = float(os.environ.get('ANOMALY_ML_CONTAMINATION', '0.05'))
ANOMALY_DETECTOR_STRATEGY = os.environ.get('ANOMALY_DETECTOR_STRATEGY', 'hybrid')

# Google Gemini Developer API & RAG Configuration
def _parse_repo_paths_map(raw_value: str) -> dict[str, str]:
    if not raw_value:
        return {}
    import json
    try:
        parsed = json.loads(raw_value)
        if isinstance(parsed, dict):
            return {str(k).strip(): str(v).strip() for k, v in parsed.items() if str(k).strip() and str(v).strip()}
    except Exception:
        pass
    mapping = {}
    for pair in raw_value.split(','):
        if '=' in pair:
            key, val = pair.split('=', 1)
            if key.strip() and val.strip():
                mapping[key.strip()] = val.strip()
    return mapping

def _parse_model_list(raw_value) -> list[str]:
    if not raw_value:
        return []
    if isinstance(raw_value, (list, tuple)):
        return [str(item).strip() for item in raw_value if str(item).strip()]
    import json
    raw_str = str(raw_value).strip()
    if raw_str.startswith('['):
        try:
            parsed = json.loads(raw_str)
            if isinstance(parsed, list):
                return [str(item).strip() for item in parsed if str(item).strip()]
        except Exception:
            pass
    return [part.strip() for part in raw_str.split(',') if part.strip()]


GEMINI_ENABLED = os.environ.get('GEMINI_ENABLED', 'True').lower() in ('true', '1', 't', 'yes')
GEMINI_API_KEY = os.environ.get('GEMINI_API_KEY', '').strip()
GEMINI_MODEL = os.environ.get('GEMINI_MODEL', 'gemini-2.5-flash').strip() or 'gemini-2.5-flash'
GEMINI_FALLBACK_MODELS = _parse_model_list(
    os.environ.get(
        'GEMINI_FALLBACK_MODELS',
        'gemini-3.8-flash,gemini-3.6-flash,gemini-3.1-flash-lite,gemini-3.5-flash-lite',
    )
)
GEMINI_EMBEDDING_MODEL = os.environ.get('GEMINI_EMBEDDING_MODEL', 'gemini-embedding-001').strip() or 'gemini-embedding-001'
GEMINI_EMBEDDING_DIMENSIONS = int(os.environ.get('GEMINI_EMBEDDING_DIMENSIONS', '768'))
GEMINI_TIMEOUT_SECONDS = float(os.environ.get('GEMINI_TIMEOUT_SECONDS', '30'))
GEMINI_GENERATION_DEADLINE_SECONDS = float(os.environ.get('GEMINI_GENERATION_DEADLINE_SECONDS', '45.0'))
GEMINI_MAX_OUTPUT_TOKENS = int(os.environ.get('GEMINI_MAX_OUTPUT_TOKENS', '3072'))
GEMINI_MAX_RETRIES = int(os.environ.get('GEMINI_MAX_RETRIES', '2'))
GEMINI_RETRY_BASE_SECONDS = float(os.environ.get('GEMINI_RETRY_BASE_SECONDS', '1.0'))
GEMINI_RETRY_MAX_SECONDS = float(os.environ.get('GEMINI_RETRY_MAX_SECONDS', '20.0'))
GEMINI_EMBEDDING_BATCH_SIZE = int(os.environ.get('GEMINI_EMBEDDING_BATCH_SIZE', '10'))
GEMINI_EMBEDDING_MAX_INPUTS_PER_MINUTE = int(os.environ.get('GEMINI_EMBEDDING_MAX_INPUTS_PER_MINUTE', '70'))
GEMINI_EMBEDDING_WINDOW_SECONDS = float(os.environ.get('GEMINI_EMBEDDING_WINDOW_SECONDS', '60'))
GEMINI_EMBEDDING_MAX_RETRIES = int(os.environ.get('GEMINI_EMBEDDING_MAX_RETRIES', '4'))
GEMINI_EMBEDDING_RETRY_BASE_SECONDS = float(os.environ.get('GEMINI_EMBEDDING_RETRY_BASE_SECONDS', '2.0'))
GEMINI_EMBEDDING_RETRY_MAX_SECONDS = float(os.environ.get('GEMINI_EMBEDDING_RETRY_MAX_SECONDS', '90.0'))

RAG_TOP_K = int(os.environ.get('RAG_TOP_K', '6'))
RAG_MAX_CONTEXT_CHARS = int(os.environ.get('RAG_MAX_CONTEXT_CHARS', '24000'))
RAG_CHUNK_SIZE = int(os.environ.get('RAG_CHUNK_SIZE', '1400'))
RAG_CHUNK_OVERLAP = int(os.environ.get('RAG_CHUNK_OVERLAP', '200'))
RAG_MIN_SIMILARITY = float(os.environ.get('RAG_MIN_SIMILARITY', '0.20'))
RAG_PROJECT_REPO_PATHS = _parse_repo_paths_map(os.environ.get('RAG_PROJECT_REPO_PATHS', ''))

# Email / Gmail SMTP Configuration (credentials read strictly from environment / .env)
EMAIL_BACKEND = os.environ.get('EMAIL_BACKEND', 'django.core.mail.backends.smtp.EmailBackend').strip()
EMAIL_HOST = os.environ.get('EMAIL_HOST', 'smtp.gmail.com').strip()
EMAIL_PORT = int(os.environ.get('EMAIL_PORT', '587'))
EMAIL_USE_SSL = os.environ.get('EMAIL_USE_SSL', 'False').lower() in ('true', '1', 't', 'yes')
EMAIL_USE_TLS = (
    False
    if EMAIL_USE_SSL
    else os.environ.get('EMAIL_USE_TLS', 'True').lower() in ('true', '1', 't', 'yes')
)
EMAIL_TIMEOUT = int(os.environ.get('EMAIL_TIMEOUT', '10'))
EMAIL_HOST_USER = os.environ.get('EMAIL_HOST_USER', '').strip()
EMAIL_HOST_PASSWORD = os.environ.get('EMAIL_HOST_PASSWORD', '').strip()
DEFAULT_FROM_EMAIL = (
    os.environ.get('DEFAULT_FROM_EMAIL', '').strip()
    or EMAIL_HOST_USER
    or 'CrimsonPulse AI <noreply@crimsonpulse.local>'
)

# Password Reset OTP Security Configuration (clamped within 5-10 minute expiry window)
PASSWORD_RESET_OTP_EXPIRY_MINUTES = max(
    5,
    min(10, int(os.environ.get('PASSWORD_RESET_OTP_EXPIRY_MINUTES', '10'))),
)
PASSWORD_RESET_OTP_COOLDOWN_SECONDS = max(
    10,
    int(os.environ.get('PASSWORD_RESET_OTP_COOLDOWN_SECONDS', '60')),
)
PASSWORD_RESET_OTP_MAX_ATTEMPTS = max(
    1,
    int(os.environ.get('PASSWORD_RESET_OTP_MAX_ATTEMPTS', '5')),
)
PASSWORD_RESET_OTP_MAX_REQUESTS_PER_HOUR = max(
    1,
    int(os.environ.get('PASSWORD_RESET_OTP_MAX_REQUESTS_PER_HOUR', '5')),
)
PASSWORD_RESET_TOKEN_EXPIRY_MINUTES = max(
    5,
    min(15, int(os.environ.get('PASSWORD_RESET_TOKEN_EXPIRY_MINUTES', '10'))),
)


