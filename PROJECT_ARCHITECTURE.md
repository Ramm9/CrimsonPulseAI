# CRIMSONPULSE AI — Project Architecture

**CRIMSONPULSE AI** is an API observability, anomaly detection, and AI-powered incident investigation platform built for Python/Django applications. It combines a lightweight SDK middleware, real-time telemetry ingestion, hybrid rule-based + Isolation Forest anomaly detection, deduplicated incident management, and a grounded Gemini + pgvector RAG investigator.

---

## 1. Project Overview & Technology Stack

| Layer | Technologies Used | Purpose |
|---|---|---|
| **Monitored App SDK** | Python >= 3.9, stdlib `urllib.request`, `queue`, `threading` (`sdk/python/crimsonpulse/`) | Zero-dependency middleware & async batching client |
| **Backend API** | Django `>=5.0,<5.2`, Django REST Framework `>=3.15`, SimpleJWT, `django-filter`, `drf-spectacular` | Multi-tenant REST API, JWT & API-key auth, OpenAPI Swagger docs |
| **Async Scheduler** | Celery `>=5.3.6`, Redis `>=5.0.3` (optional eager execution via `CELERY_TASK_ALWAYS_EAGER`) | Periodic ML inference & drift sweeps, endpoint aggregation |
| **Database & Vectors** | Neon Serverless PostgreSQL (`psycopg[binary]`), `pgvector >=0.3.6` | Relational storage (`cp_*` tables) + 768-dim vector similarity & FTS |
| **ML Anomaly Engine** | `scikit-learn` (`IsolationForest`), `numpy`, `pandas`, `joblib`, `scipy` | Multivariate window anomaly detection, calibration, drift checks |
| **AI & RAG** | `google-genai >=1.0.0` (`gemini-embedding-001`, `gemini-2.5-flash` + fallbacks) | Grounded root-cause analysis & multi-turn investigation chat |
| **Frontend SPA** | React 18, TypeScript, Vite 6, Tailwind CSS 3, Zustand, Axios, Recharts, React Router 6 | Observability UI, charts, ML controls, AI Investigator workspace |

---

## 2. Frontend & Backend Architecture

### Frontend (`frontend/src/`)
- **Routing (`router.tsx`)**: Separates public routes (`/`, `/landing`, `/login`, `/register`) from authenticated dashboard routes wrapped in `AppLayout.tsx` (`/dashboard`, `/projects`, `/projects/:id`, `/explorer`, `/explorer/:id`, `/traffic`, `/anomalies`, `/anomalies/:id`, `/incidents`, `/incidents/:id`, `/investigator`, `/integrations`, `/settings`).
- **Global State (`store/appStore.ts`)**: Zustand store holding active workspace scope (`currentProject`, `currentEnvironment`, `timeRange`, persisted to `localStorage`), navigation notifications, connectivity status (`backendConnected`, `isDemoMode`), theme (`dark`/`light`), and UI toast alerts.
- **API Client (`services/api.ts`)**: Axios instance (`baseURL = VITE_API_BASE_URL || http://localhost:8000/api/v1`, 30s timeout) with JWT Bearer attachment, automatic `/auth/refresh/` retry on `401`, `/health/` connectivity probing, and explicit opt-in demo mode (`VITE_DATA_MODE=demo`).

### Backend (`backend/`)
- **Configuration (`config/settings/base.py`, `database.py`)**: Configures Custom User model (`AUTH_USER_MODEL = 'accounts.User'`), DRF JWT authentication (`JWTAuthentication`), `StandardResultsSetPagination` (`PAGE_SIZE = 50`), custom exception handling (`common.exceptions.custom_exception_handler`), Celery Beat schedules, ML hyperparameters, and Gemini/RAG limits.
- **API Namespacing (`config/urls.py`)**: Exposes modular v1 endpoints under `/api/v1/*`, health probe `/api/v1/health/`, and API docs at `/api/schema/`, `/api/docs/`, and `/api/redoc/`.
- **Tenant & Role Security**: Every workspace query scopes records via `OrganizationMembership` (`project__organization__memberships__user=request.user`), while telemetry ingestion authenticates via active SHA-256 hashed project keys (`ProjectAPIKeyAuthentication` via `X-CrimsonPulse-Key` or `Authorization: Bearer cpk_...`).

---

## 3. Main Folders & Responsibilities

```text
CRIMSONPULSEAI/
├── sdk/python/crimsonpulse/       # Standalone Python/Django telemetry SDK
│   ├── config.py                  # CrimsonPulseConfig & Django settings/env loader
│   ├── middleware.py              # CrimsonPulseMiddleware request timer & route normalizer
│   ├── scrubber.py                # Client-side sensitive header & query parameter redaction
│   └── client.py                  # Non-blocking queue, worker thread, JSON batch sender
│
├── backend/
│   ├── config/                    # Django settings (base, database, dev, prod), celery.py, root urls.py
│   ├── common/                    # Custom exceptions, pagination, permissions, ID/path utils, constants
│   ├── storage/ml_models/         # Versioned Isolation Forest .joblib artifacts (0o600, SHA-256 verified)
│   ├── tests/                     # Pytest integration, ML, RAG, tenant-isolation, and security suites
│   └── apps/
│       ├── accounts/              # Custom User model (`usr_*`), JWT register/login/logout/profile
│       ├── organizations/         # Multi-tenant Organization (`org_*`), memberships, preferences JSON
│       ├── projects/              # Project registry (`proj_*`) & SHA-256 ProjectAPIKey (`key_*`) management
│       ├── endpoints/             # Normalized (method, path) endpoint catalog (`ep_*`) & health rules
│       ├── telemetry/             # Ingestion gateway (`POST /api/v1/ingest/events/`), PII sanitizer, live feed
│       ├── metrics/               # Dashboard overview & time-bucketed traffic series (`EndpointMetricSnapshot`)
│       ├── anomalies/             # Rule engine + `ml/` (features, Isolation Forest, training, eval, drift, Celery tasks)
│       ├── incidents/             # Incident lifecycle (`open`/`acknowledged`/`investigating`/`resolved`), comments, timeline
│       └── ai_assistant/          # Investigations (`inv_*`), chat API, and `rag/` (ingest, chunk, embed, retrieve, Gemini)
│
└── frontend/
    ├── tests/                     # Node native TypeScript unit & structural regression suites (`--experimental-strip-types`)
    └── src/
        ├── pages/                 # Route-level pages (Dashboard, Projects, Explorer, LiveTraffic, Anomalies, Incidents, Investigator, Integrations, Settings)
        ├── components/            # UI modules (`dashboard/`, `explorer/`, `investigator/`, `layout/`, `shared/`)
        ├── services/              # Domain API clients (`api.ts`, `authService.ts`, `telemetryService.ts`, `anomalyService.ts`, `aiService.ts`, etc.)
        ├── store/appStore.ts      # Persisted workspace context (project, environment, time window, theme)
        ├── hooks/useScrollLock.ts # Scroll isolation lock for centered modals
        ├── utils/                 # Pure analytics, anomaly formatting, freshness state, and RAG helpers
        └── types/index.ts         # Shared TypeScript domain interfaces
```

---

## 4. Database Architecture (Neon PostgreSQL & pgvector)

- **Connection Topology (`backend/config/settings/database.py`)**:
  - **Runtime Pooled Path (`DB_USE_DIRECT_URL=false`)**: Uses `DATABASE_URL` pointing to Neon's PgBouncer `-pooler` host with `CONN_MAX_AGE=0`, `CONN_HEALTH_CHECKS=True`, and enforced `sslmode=require` to prevent connection exhaustion across web workers and Celery.
  - **Migration Direct Path (`DB_USE_DIRECT_URL=true`)**: Uses `DATABASE_URL_DIRECT` bypassing PgBouncer for schema migrations and DDL.
  - **Test Guard**: Falls back to local SQLite only when running tests or `USE_SQLITE=True`; raises `ImproperlyConfigured` if Neon PostgreSQL config is missing otherwise.

- **Relational Tables (`cp_*`) & Vector Schema**:
  - All primary keys are prefixed string IDs (`<prefix>_<12_hex>`, e.g., `proj_*`, `ep_*`, `tel_*`, `anom_*`, `inc_*`, `ragdoc_*`, `ragchk_*`).
  - **Core Tenant & Discovery**: `cp_users`, `cp_organizations`, `cp_organization_memberships`, `cp_projects`, `cp_project_api_keys` (stores `key_hash` + `masked_key`), `cp_endpoints` (`unique_together: (project, method, path)`).
  - **Observability & ML**: `cp_telemetry_events` (`UniqueConstraint(project, event_id)` + B-tree indexes on `(project, -timestamp)`, `(project, environment, -timestamp)`, `(endpoint, -timestamp)`, `(status_code, -timestamp)`), `cp_metric_snapshots`, `cp_anomalies`, `cp_ml_models`, `cp_ml_inference_runs`, `cp_anomaly_feedback`, `cp_incidents`, `cp_incident_comments`, `cp_incident_timeline_events`.
  - **RAG Store (`0002_rag_pgvector.py`)**: Enables `VectorExtension()` and defines:
    - `cp_rag_documents` (`KnowledgeDocument`): Tracks `source_key` (unique SHA-256), `repo_name`, `source_path`, `doc_type`, `content_hash`, `doc_version`, and `is_active`.
    - `cp_rag_document_chunks` (`DocumentChunk`): Stores `chunk_index`, `source_path`, `doc_type`, `chunk_text`, `metadata` JSON (`symbol_name`, line spans, route hints), `embedding_model`, `embedding_dimensions`, `doc_version`, and `embedding = VectorField(null=True, blank=True)` (populated with 768-dim L2-normalized vectors from `gemini-embedding-001`, queried via `CosineDistance` and PostgreSQL `SearchVector`/`SearchRank`, indexed via B-tree metadata indexes).

### Diagram 1: Overall System Architecture

```mermaid
flowchart TB
    subgraph Monitored["Monitored Python / Django App"]
        AppViews["Django Views & Endpoints"]
        SDKMW["CrimsonPulseMiddleware"]
        SDKWorker["CrimsonPulseClient Worker Thread"]
        AppViews -->|"request / response"| SDKMW
        SDKMW -->|"non-blocking enqueue"| SDKWorker
    end

    subgraph Frontend["React 18 + Vite SPA (localhost:5173)"]
        Store["Zustand Store + Axios Client"]
        Pages["9 Workspace Pages (Overview, Projects, Explorer, Traffic, Anomalies, Incidents, Investigator, Integrations, Settings)"]
        Store <--> Pages
    end

    subgraph Backend["Django 5 + DRF API Server (localhost:8000)"]
        IngestAPI["Telemetry Ingest (/api/v1/ingest/events/)"]
        CoreAPIs["REST APIs (/api/v1/dashboard, metrics, projects, endpoints, traffic, anomalies, incidents, keys)"]
        MLPipeline["ML Engine and Celery Beat (correlation.py, inference.py, training.py, drift.py)"]
        RAGPipeline["AI Investigator and RAG (/api/v1/ai/, rag_ingest)"]
    end

    subgraph DataInfra["Managed Data and External AI"]
        NeonDB[("Neon PostgreSQL + pgvector (cp_* tables and chunks)")]
        RedisBroker[("Redis Broker and Result Backend")]
        ModelStorage[("Local Joblib Model Storage (storage/ml_models)")]
        GeminiAPI["Google Gemini Developer API (gemini-embedding-001, gemini-2.5-flash + fallbacks)"]
    end

    SDKWorker -->|"POST JSON batch (X-CrimsonPulse-Key)"| IngestAPI
    Store <-->|"HTTP JSON + JWT Bearer"| CoreAPIs
    Store <-->|"POST investigation chat + GET RAG status"| RAGPipeline

    IngestAPI -->|"bulk_create and endpoint stats"| NeonDB
    IngestAPI -->|"post-batch evaluation"| MLPipeline
    CoreAPIs <-->|"ORM queries and time-window aggregations"| NeonDB
    MLPipeline <-->|"telemetry windows, models, anomalies, incidents"| NeonDB
    MLPipeline <-->|"atomic save and SHA-256 load"| ModelStorage
    RedisBroker <-->|"5-min inference and hourly drift tasks"| MLPipeline
    RAGPipeline <-->|"CosineDistance + SearchRank + messages"| NeonDB
    RAGPipeline <-->|"embeddings (768-dim) and grounded generation"| GeminiAPI
```

---

## 5. End-to-End Telemetry Flow (App → SDK → Backend → DB → UI)

1. **Request Capture (`sdk/python/crimsonpulse/middleware.py`)**:
   - `CrimsonPulseMiddleware` wraps every HTTP request using `time.perf_counter()` in a `try/finally` block, capturing `status_code`, `duration_ms`, and unhandled exception metadata (`error_type`, truncated `error_message`).
   - Route patterns from Django's `request.resolver_match.route` are normalized into canonical templates (e.g., `(?P<id>...)` or `<int:pk>` → `{id}`).
   - `scrubber.py` strips sensitive headers (`Authorization`, `Cookie`, `Set-Cookie`, `X-Api-Key`, tokens, passwords) when `CAPTURE_HEADERS=True` (defaults to `False`) and masks credential query parameters with `[REDACTED]`.
2. **Async Queueing & HTTP Dispatch (`sdk/python/crimsonpulse/client.py`)**:
   - `_record_telemetry` pushes payloads via non-blocking `queue.put_nowait` (`maxsize=1000`, fails open if full).
   - A daemon thread `CrimsonPulseTelemetryWorker` batches up to `batch_size=20` events or every `flush_interval=2.0s` and sends a single `POST` request (`urllib.request`) with `X-CrimsonPulse-Key` and `User-Agent: CrimsonPulse-Python-SDK/1.0.0` to `/api/v1/ingest/events/` (5.0s timeout, no client retry on failure).
3. **Server Validation, Redaction & Storage (`backend/apps/telemetry/`)**:
   - `ProjectAPIKeyAuthentication` hashes the incoming key with SHA-256, resolves the active `ProjectAPIKey`, and binds `request.project` while updating `last_used_at`.
   - `process_telemetry_batch` (`services.py`) verifies/generates deterministic `event_id` keys (`UniqueConstraint(project, event_id)`), performs defense-in-depth scrubbing via `sanitizer.py` (`sanitize_headers`, `sanitize_query`, `sanitize_error_text`), normalizes raw paths (`common/utils.py::normalize_path`), persists rows via `TelemetryEvent.objects.bulk_create(..., ignore_conflicts=True)`, discovers/updates `Endpoint` health & latency stats inside `transaction.atomic()`, and triggers `evaluate_endpoint_anomalies` for non-`OPTIONS` routes.
4. **Frontend Consumption**:
   - **Live Traffic (`LiveTrafficPage.tsx`)**: Polls `GET /api/v1/traffic/` every `3s` with `sinceCreated` cursor deduplication, strict client/server freshness evaluation (`<=30s` Receiving, `<=900s` Connected/Waiting, `>900s` Stale), rolling 100-event buffer KPIs, and separate window DB stats.
   - **Dashboard & API Explorer**: Query `/api/v1/metrics/dashboard/`, `/api/v1/metrics/traffic/`, `/api/v1/endpoints/`, and `/api/v1/endpoints/:id/metrics/`.

### Diagram 2: Telemetry Data Flow

```mermaid
flowchart LR
    Req["Incoming HTTP Request"] --> DjangoView["Monitored Django View"]
    DjangoView --> MW["CrimsonPulseMiddleware (timer + exception + route normalize)"]
    MW --> Scrubber["SDK Scrubber (strip secrets, query redact, CAPTURE_HEADERS=False)"]
    Scrubber -->|"put_nowait (max 1000)"| Queue["Bounded In-Memory Queue"]
    Queue -->|"batch 20 or 2.0s"| Worker["Daemon Worker Thread (_send_batch)"]
    Worker -->|"POST /api/v1/ingest/events/ (X-CrimsonPulse-Key)"| Auth["ProjectAPIKeyAuthentication (SHA-256 key lookup)"]
    Auth --> BatchSvc["process_telemetry_batch (idempotency + sanitizer.py)"]
    BatchSvc -->|"bulk_create (202 Accepted)"| TelDB[("cp_telemetry_events")]
    BatchSvc -->|"upsert metrics and health"| EpDB[("cp_endpoints")]
    BatchSvc -->|"non-OPTIONS triggers"| AnomTrigger["evaluate_endpoint_anomalies"]
    TelDB --> ReadAPIs["DRF Read APIs (/traffic, /metrics, /endpoints)"]
    EpDB --> ReadAPIs
    ReadAPIs -->|"GET /api/v1/traffic/ (sinceCreated cursor)"| LiveUI["Frontend LiveTrafficPage"]
    ReadAPIs -->|"GET /api/v1/metrics/ and /api/v1/endpoints/"| DashUI["Frontend Overview and API Explorer"]
```

---

## 6. Anomaly Detection, Isolation Forest & Incident Management

CrimsonPulse runs a **hybrid detection architecture** (`ANOMALY_DETECTOR_STRATEGY = 'hybrid'`, configurable to `'rule_only'` or `'ml_only'`):

1. **Deterministic Rule Engine (`cp-rule-detector-v1.0` in `backend/apps/anomalies/ml/correlation.py`)**:
   - Evaluates immediately after telemetry batch ingestion when `endpoint.request_count >= 5`:
     - **Error Rate Surge**: Fires if `error_rate >= 5.0%` against a `0.4%` baseline (`>=20%` critical, `>=10%` high, else medium).
     - **P95 Latency Spike**: Fires if `p95_latency >= 2.2 * max(avg_latency * 0.6, 120ms)` (`>=4.0x` critical, `>=2.5x` high, else medium).

2. **Isolation Forest ML Pipeline (`backend/apps/anomalies/ml/`)**:
   - **Data Readiness (`data_readiness.py`)**: Aggregates non-`OPTIONS` telemetry into 5-minute UTC buckets and gates training at `>= 30` windows, `>= 100` app events, and `>= 4` distinct hours.
   - **Feature Engineering (`features.py`)**: Extracts the 22-feature `v2.0` schema (request counts/growth/drop ratios, min/avg/p50/p95/p99/max latency, std dev, IQR, causal `latency_ratio_to_baseline`, 2xx/4xx/5xx rates, UTC `hour_of_day`, `day_of_week`).
   - **Training & Evaluation (`training.py`, `evaluation.py`, `storage.py`)**: Splits data 80/20 chronologically, trains `sklearn.ensemble.IsolationForest` (`n_estimators=100, contamination=0.05`), saves versioned `.joblib` bundles (`0o600` + SHA-256), validates holdout false-alarm rate (`<= 0.35`) and synthetic latency/error fault injection before activating (`POST /api/v1/anomalies/ml/models/:id/activate/`) or retiring prior models with rollback support.
   - **Scoring & Safeguards (`isolation_forest.py`, `inference.py`)**: Applies sigmoid calibration (`1 / (1 + exp(15 * decision_function))`) plus a z-score Out-Of-Distribution upward boost for extreme latency/error surges; flags windows as anomalous when `predict == -1` or `normalized_score >= 0.65`, with baseline z-score feature attribution.
   - **Scheduled Sweeps (`tasks.py`)**: Celery Beat executes `run_scheduled_ml_inference_sweep_task` every **5 minutes** (deduplicating via `MLInferenceRun`) and `run_scheduled_drift_sweep_task` **hourly** (`drift.py`, checking 24h feature z-score shift and outlier-rate surge).

3. **Fusion, Deduplication & Incident Lifecycle (`correlation.py`, `anomalies/views.py`, `incidents/views.py`)**:
   - Concurrent Rule + ML detections fuse into `cp-hybrid-detector-v1.0` (`Anomaly`).
   - Active anomalies on `(endpoint, metric, environment, status='active')` update in place when new telemetry advances; human feedback (`POST /api/v1/anomalies/:id/feedback/`) maps reviews cleanly (`false_positive`, `confirmed_anomaly` → acknowledged, `expected_behavior` → resolved).
   - `get_or_create_incident_for_endpoint` links active anomalies into an existing open/acknowledged/investigating `Incident` (incrementing `occurrence_count`, escalating severity, appending `IncidentTimelineEvent`) or opens a new `Incident`.

### Diagram 3: Anomaly & Incident Pipeline

```mermaid
flowchart TD
    TelIn["Ingested Non-OPTIONS Telemetry"] --> RuleCheck{"Rule Engine (request_count >= 5)"}
    TelIn --> WinAgg["5-Min Feature Extractor (22 v2.0 features)"]

    RuleCheck -->|"error_rate >= 5% or P95 >= 2.2x baseline"| RuleHit["Rule Detection (cp-rule-detector-v1.0)"]
    WinAgg --> Readiness{"Data Readiness (>=30 windows, >=100 events)"}
    Readiness -->|"Train & Eval API"| TrainJob["Chronological 80/20 Train + Fault Probe"]
    TrainJob -->|"SHA-256 verify"| Artifact[("Joblib Model Artifact + MLModelRegistry")]

    Artifact -->|"Celery 5-min Sweep or Inline Scoring"| Scorer["CrimsonIsolationForest (sigmoid + OOD boost >= 0.65)"]
    Artifact -->|"Celery Hourly Sweep"| DriftCheck["Drift Monitor (z-score >= 2.0 or outlier ratio >= 2x)"]
    Scorer -->|"Outlier detected"| MLHit["ML Detection (cp-isolation-forest-v1.0)"]

    RuleHit --> Correlator["Hybrid Correlator (correlation.py)"]
    MLHit --> Correlator
    Correlator -->|"Both hit -> Hybrid, single -> Rule or ML"| AnomDB[("cp_anomalies + cp_ml_inference_runs")]
    AnomDB -->|"Active incident check (open/ack/investigating)"| IncMgr["Incident Correlator and Escalation"]
    IncMgr --> IncDB[("cp_incidents + cp_incident_timeline_events")]
    IncDB <-->|"PATCH status / POST comments and assign"| UIInc["Incidents and Anomaly UI + AI Investigator"]
```

---

## 7. Complete Gemini API & RAG Pipeline (`backend/apps/ai_assistant/rag/`)

1. **Document Ingestion & Secret Redaction (`management/commands/rag_ingest.py`, `ingestion.py`, `sanitizer.py`)**:
   - Indexes project source files (`.py`, `.ts`, `.tsx`, `.js`, `.jsx`, `.md`, `.yml`, `.yaml`, `.txt`, capped at 512 KB, excluding `.env`/node_modules/`.venv`/secrets) plus verified `Incident` notes (`status='resolved'`, comments, or `ai_summary`).
   - Redacts private keys, Gemini API keys, `cpk_*` tokens, DB/Redis URIs, JWTs, and Bearer headers before storing `KnowledgeDocument` (`cp_rag_documents`) and versioning `DocumentChunk` (`cp_rag_document_chunks`).
2. **AST & Heading-Aware Chunking (`chunking.py`)**:
   - Python files are parsed with `ast.parse` into top-level functions, async functions, and classes (preserving decorators and module preambles, chunk target `1400` chars / `200` overlap); Markdown splits on headings `#`–`####`; doc roles (`source_view`, `source_url`, `source_model`, `architecture_doc`, etc.) and route hints are attached.
3. **Rolling-Window Rate-Limited Embeddings (`embeddings.py`, `gemini_client.py`)**:
   - Uses `gemini-embedding-001` (`768` dimensions, `batch_size = 10`) protected by a thread-safe `RollingWindowRateLimiter` (`70` individual texts per `60s`) plus exponential backoff honoring `RetryInfo` delays.
   - Vectors are L2-normalized and saved per batch inside `transaction.atomic()` for resumable `--embed-pending-only` execution.
4. **Hybrid Retrieval (`retrieval.py`)**:
   - **Structured Live Context**: Pulls live `TelemetryEvent` error/slow samples, exact HTTP status distributions, active `Anomaly` records, active `MLModelRegistry` metadata, and related `Incident` rows.
   - **Vector + Lexical Search**: Generates a `RETRIEVAL_QUERY` embedding and combines PostgreSQL pgvector `CosineDistance`, backend view/URL source pools, PostgreSQL full-text `SearchVector`/`SearchRank`, and URL-to-View symbol resolution. Scores combine `0.55 * semantic + 0.30 * lexical + route_bonus + role_adj + project_bonus`, enforcing minimum similarity (`0.20`), excluding the current incident's own `incident_note`, and capping duplicate files/incident notes.
5. **Context Assembly & Intent-Guided Prompting (`context_builder.py`, `assistant.py`)**:
   - Enforces a `24,000`-char context budget prioritizing `[1-4]` live PostgreSQL telemetry/errors/anomalies wrapped in `<untrusted_telemetry_log>` before `[5]` Source Code → `[6]` Architecture Docs → `[7]` Verified Historical Notes wrapped in `<untrusted_retrieved_chunk>`.
   - Classifies user intent into 8 adaptive modes (e.g., `simple_factual`, `source_code`, `root_cause`, `remediation`, `incident_investigation`) so short questions receive concise answers instead of rigid report templates.
6. **Gemini Generation with Fallback & Deadline (`gemini_client.py`, `views.py`)**:
   - Executes against primary `gemini-2.5-flash` and deduplicated `GEMINI_FALLBACK_MODELS` (`gemini-3.8-flash`, `gemini-3.6-flash`, `gemini-3.1-flash-lite`, `gemini-3.5-flash-lite`) under a bounded `45.0s` total deadline and `30.0s` per-call timeout (`max_output_tokens = 3072`, `HttpRetryOptions(attempts=1)`).
   - Non-retryable client errors (`400`/`401`/`403`) surface immediately without silent fake answers; transient `429`/`503`/timeouts retry with jitter or advance along the fallback chain. Messages persist atomically in `cp_investigation_messages` only on valid generation.

### Diagram 4: Gemini RAG Pipeline

```mermaid
flowchart LR
    Sources["Repo Files + Resolved Incident Notes"] --> Redact["rag/sanitizer.py (strip tokens, keys, URIs)"]
    Redact --> Chunker["rag/chunking.py (Python AST, Markdown headers, 1400/200)"]
    Chunker --> DocsDB[("cp_rag_documents and cp_rag_document_chunks")]
    DocsDB -->|"pending batches of 10 + 70 texts/60s limiter"| EmbedAPI["Gemini API (gemini-embedding-001, 768-dim L2)"]
    EmbedAPI -->|"atomic vector update"| DocsDB

    UserQ["Engineer Question (POST /api/v1/ai/investigations/:id/messages/)"] --> Intent["rag/assistant.py (8-mode intent + 6 chat turns)"]
    UserQ --> QueryEmbed["Gemini API (RETRIEVAL_QUERY 768-dim)"]
    UserQ --> StructDB[("Live Telemetry, Anomalies, Incidents, ML Registry")]

    QueryEmbed --> HybRet["rag/retrieval.py (pgvector CosineDistance + SearchRank + URL to View boost)"]
    DocsDB --> HybRet
    StructDB --> CtxBuild["rag/context_builder.py (24K char budget + untrusted-content wrappers)"]
    HybRet --> CtxBuild
    Intent --> Prompt["Grounded System Instruction + Prompt"]
    CtxBuild --> Prompt

    Prompt -->|"45s total deadline + backoff"| GenPrimary["Primary: gemini-2.5-flash"]
    GenPrimary -->|"429 / 404 / 503 fallback"| GenFallback["Fallbacks: gemini-3.8-flash, 3.6-flash, 3.1/3.5-flash-lite"]
    GenPrimary -->|"Valid answer"| SaveMsg["Save User and Assistant Messages and Evidence Refs"]
    GenFallback -->|"Valid answer"| SaveMsg
    SaveMsg --> UIResp["AIInvestigatorPage (Markdown + Evidence Drawer + Error Banner)"]
```

---

## 8. Component Communication Summary

- **Monitored App → Backend**: Asynchronous batched HTTP `POST /api/v1/ingest/events/` authenticated by hashed `X-CrimsonPulse-Key` (`ProjectAPIKeyAuthentication`); never blocks application request threads.
- **Backend → ML & Async Workers**: Synchronous post-ingest `evaluate_endpoint_anomalies` evaluates fast hybrid rules + inline Isolation Forest scoring; Celery Beat (`Redis` broker) triggers 5-minute window inference (`run_scheduled_ml_inference_sweep_task`) and hourly drift checks (`run_scheduled_drift_sweep_task`).
- **Backend ↔ Neon PostgreSQL**: Single source of truth for multi-tenant entities, time-series telemetry, ML registry/runs, incidents, and pgvector embeddings via pooled `DATABASE_URL` (`CONN_MAX_AGE=0`) at runtime and `DATABASE_URL_DIRECT` for migrations.
- **Frontend SPA ↔ Backend**: Axios client (`apiClient`) attaches JWT Bearer access tokens, silently rotates expired tokens via `POST /api/v1/auth/refresh/`, scopes dashboard/explorer/traffic/anomaly/incident views by selected `project`, `environment`, and `timeRange`, and renders surfaced Gemini errors or evidence cards faithfully without synthetic live fallbacks.

### Diagram 5: Complete Cross-Component Data Flow

```mermaid
sequenceDiagram
    participant ClientApp as Monitored Django App + SDK
    participant Backend as Django REST API (/api/v1/*)
    participant DB as Neon PostgreSQL + pgvector
    participant ML as Hybrid ML Engine + Celery
    participant Gemini as Google Gemini API
    participant UI as React 18 SPA

    ClientApp->>Backend: POST /api/v1/ingest/events/ (X-CrimsonPulse-Key, scrubbed JSON batch)
    Backend->>DB: SHA-256 key lookup, bulk_create TelemetryEvent, upsert Endpoint
    Backend->>ML: evaluate_endpoint_anomalies(endpoint, env)
    ML->>DB: Read 5-min windows and MLModelRegistry, upsert Anomaly and Incident

    Note over ML,DB: Celery Beat runs 5-min ML inference and hourly drift checks

    UI->>Backend: GET /api/v1/metrics/dashboard/, /endpoints/, /traffic/ (JWT Bearer)
    Backend->>DB: Query windowed TelemetryEvent, Endpoint, and MetricSnapshot
    DB-->>Backend: Aggregated latency percentiles, counts, and event rows
    Backend-->>UI: JSON telemetry feed, SDK freshness metadata, and KPIs

    UI->>Backend: GET /api/v1/anomalies/, /incidents/ (JWT Bearer)
    Backend->>DB: Query Anomaly, MLModelRegistry, and Incident timelines
    DB-->>Backend: Active anomalies, readiness, and incidents
    Backend-->>UI: Workspace anomaly and incident state

    UI->>Backend: POST /api/v1/ai/investigations/:id/messages/
    Backend->>Gemini: Embed query (gemini-embedding-001, 768-dim)
    Gemini-->>Backend: L2 query embedding vector
    Backend->>DB: Hybrid CosineDistance + FTS retrieval + live telemetry and anomalies
    DB-->>Backend: Structured evidence and top ranked chunks
    Backend->>Gemini: Grounded prompt (gemini-2.5-flash with fallback chain, 45s deadline)
    Gemini-->>Backend: Grounded root-cause answer
    Backend->>DB: Persist user and assistant InvestigationMessage
    Backend-->>UI: Return AIMessage, evidence cards, and retrieval metadata
```
