[README (1).md](https://github.com/user-attachments/files/35910383/README.1.md)
# CRIMSONPULSE AI

**API observability, anomaly detection, incident management, and AI-assisted investigation.**

CRIMSONPULSE AI monitors backend applications through SDK-collected telemetry. It turns API request data into endpoint metrics, anomaly signals, incidents, and RAG & Gemini-assisted investigations grounded in telemetry and source-code knowledge.

## Architecture at a glance

```mermaid
flowchart TB
    subgraph Apps[Monitored applications]
        A1[HomeSyncAI - Django]
        A2[SpendWise - Django]
        AN[Other Python / Django apps]
        SDK[CrimsonPulse Python SDK\nDjango middleware]
        A1 --> SDK
        A2 --> SDK
        AN --> SDK
    end

    SDK -->|Authenticated telemetry batches| INGEST[Django REST API]

    subgraph Platform[CRIMSONPULSE AI platform]
        AUTH[Project API-key authentication]
        PROCESS[Validate, sanitize, normalize]
        STORE[Persist telemetry and endpoints]
        METRICS[Metrics and endpoint health]
        RULES[Deterministic rule detector]
        ML[Isolation Forest pipeline]
        CORRELATE[Anomaly correlation]
        INCIDENTS[Incident management]
        RAG[Hybrid RAG retrieval and context builder]
        GEMINI[Google Gemini API]

        INGEST --> AUTH --> PROCESS --> STORE
        STORE --> METRICS
        STORE --> RULES
        STORE --> ML
        RULES --> CORRELATE
        ML --> CORRELATE
        CORRELATE --> INCIDENTS
        INCIDENTS --> RAG
        RAG <--> GEMINI
    end

    subgraph Storage[Neon PostgreSQL]
        DB[(Projects, telemetry, endpoints,\nanomalies, incidents, investigations)]
        VECTOR[(pgvector document embeddings)]
    end

    STORE <--> DB
    METRICS <--> DB
    RULES <--> DB
    ML <--> DB
    CORRELATE <--> DB
    INCIDENTS <--> DB
    RAG <--> DB
    RAG <--> VECTOR

    UI[React + TypeScript frontend]
    UI <-->|Authenticated REST API| Platform
```

## Main components

| Component | Responsibility |
|---|---|
| **React + TypeScript frontend** | Displays project health, endpoint analytics, live traffic, anomalies, incidents, integrations, settings, and AI investigations. |
| **Django + Django REST Framework** | Provides platform APIs, authentication, project management, telemetry processing, metrics, detection, incident workflows, and RAG services. |
| **CrimsonPulse Python SDK** | Instruments monitored Django/Python applications and sends request telemetry to the platform. |
| **Neon PostgreSQL** | Stores organizations, projects, API keys, telemetry events, endpoints, anomalies, incidents, and investigation data. |
| **pgvector** | Stores and searches document embeddings for semantic retrieval. |
| **Rule detector** | Identifies known conditions such as elevated error rates and latency. |
| **Isolation Forest** | Detects unusual patterns in telemetry using a trained machine-learning model. |
| **Google Gemini API** | Creates text embeddings and generates evidence-grounded investigation responses. |

## How data flows

### 1. Telemetry ingestion

```mermaid
sequenceDiagram
    participant App as Monitored Django app
    participant SDK as CrimsonPulse SDK
    participant API as Django ingest API
    participant DB as Neon PostgreSQL

    App->>SDK: Incoming request / response
    SDK->>SDK: Collect request metadata and latency
    SDK->>API: Send authenticated event batch
    API->>API: Validate API key and sanitize data
    API->>API: Normalize endpoint path and identify project/environment
    API->>DB: Store telemetry and endpoint information
    API-->>SDK: Ingestion response
```

Each monitored application uses its own CrimsonPulse project and ingest key. The SDK captures backend request activity; the monitored application's frontend can use any technology, including server-rendered HTML/CSS.

### 2. Metrics, anomaly detection, and incidents

```mermaid
flowchart TD
    EVENTS[Stored telemetry events] --> AGG[Traffic and latency aggregation]
    AGG --> HEALTH[Endpoint metrics and health]
    EVENTS --> RULES[Rule-based detection]
    EVENTS --> ML[Isolation Forest inference]
    RULES --> ANOM[Anomaly records]
    ML --> ANOM
    ANOM --> CORR[Correlation and deduplication]
    CORR --> INC[Incident records]
    HEALTH --> UI[Dashboard and API Explorer]
    EVENTS --> LIVE[Live Traffic]
    ANOM --> AUI[Anomaly Intelligence]
    INC --> IUI[Incident Management]
```

- Telemetry powers request counts, latency percentiles, error rates, and endpoint health.
- The rule detector evaluates configured operational conditions.
- Isolation Forest evaluates telemetry patterns for unusual behaviour.
- Detected anomalies can be correlated into incidents for investigation and resolution.

### 3. Gemini and RAG investigation

```mermaid
flowchart TD
    DOCS[Knowledge documents and source code] --> CHUNK[Document parsing and chunking]
    CHUNK --> EMBED[Gemini embedding API]
    EMBED --> VDB[(pgvector)]

    QUESTION[Incident and user question] --> QEMBED[Gemini query embedding]
    QEMBED --> RETRIEVE[Hybrid retrieval]
    VDB --> RETRIEVE
    DB[(Incident and telemetry data)] --> STRUCT[Structured evidence retrieval]
    RETRIEVE --> CONTEXT[Context builder]
    STRUCT --> CONTEXT
    CONTEXT --> GENERATE[Gemini generation API]
    GENERATE --> ANSWER[Grounded response with evidence references]
```

The RAG pipeline combines:

1. **Ingestion:** Knowledge documents and supported source files are parsed and split into chunks.
2. **Embedding:** Gemini generates vector embeddings for document chunks, which are stored in PostgreSQL using pgvector.
3. **Retrieval:** A user question is embedded and matched using vector similarity, PostgreSQL full-text search, and relevant source/route signals.
4. **Context assembly:** Retrieved chunks are combined with structured incident, endpoint, anomaly, and telemetry evidence.
5. **Generation:** The Gemini API generates a response using the assembled context. The investigator presents supporting evidence and source references alongside the answer.

Gemini credentials and database credentials belong on the backend and must not be exposed in frontend code or committed to the repository.

## Frontend pages

| Page | Purpose |
|---|---|
| **System Overview** | Workspace-level traffic, latency, error, and endpoint-health summary. |
| **Projects** | Create and manage monitored applications and project settings. |
| **API Explorer** | Discover endpoints and inspect endpoint-level metrics and telemetry. |
| **Live Traffic** | Inspect recent and historical request events. |
| **Anomalies** | Review rule-based and machine-learning detections. |
| **Incidents** | Triage, assign, investigate, and resolve correlated incidents. |
| **AI Investigator** | Ask incident-scoped questions and inspect retrieved evidence. |
| **Integrations** | Configure the Python SDK, project ingest keys, and endpoint discovery. |
| **Settings** | Manage profile, workspace, team, preferences, and platform configuration. |

## Repository layout

```text
CRIMSONPULSEAI/
├── frontend/
│   └── src/
│       ├── components/       # Shared UI components
│       ├── pages/            # Application pages
│       ├── services/         # API clients and service functions
│       ├── store/            # Shared frontend state
│       └── utils/            # Formatting and UI helpers
│
├── backend/
│   ├── config/               # Django project and settings
│   └── apps/
│       ├── organizations/    # Organizations and memberships
│       ├── projects/         # Projects and ingest API keys
│       ├── telemetry/        # Ingestion, sanitization, and traffic
│       ├── endpoints/        # Endpoint inventory and metrics
│       ├── metrics/          # Dashboard and traffic aggregations
│       ├── anomalies/        # Rule detection and ML workflows
│       ├── incidents/        # Incident lifecycle and correlation
│       └── ai_assistant/     # Gemini integration and RAG pipeline
│
├── sdk/
│   └── python/
│       └── crimsonpulse/     # Python SDK and Django middleware
│
└── README.md
```

## Technology stack

- **Frontend:** React, TypeScript, Vite, Zustand, Axios.
- **Backend:** Python, Django, Django REST Framework.
- **SDK:** CrimsonPulse Python SDK and Django middleware.
- **Database:** Neon-hosted PostgreSQL.
- **Vector search:** pgvector and PostgreSQL full-text search.
- **Machine learning:** scikit-learn Isolation Forest.
- **Generative AI:** Google Gemini API for embeddings and investigation responses.

---

*This README describes the intended high-level architecture. Exact implementation details and available workflows should be confirmed against the current source code and configuration.*
