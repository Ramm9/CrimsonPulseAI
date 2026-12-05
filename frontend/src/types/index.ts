export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS' | 'HEAD'

export type EnvironmentType = 'development' | 'staging' | 'production'

export type HealthStatus = 'healthy' | 'degraded' | 'critical' | 'unknown'

export type IncidentSeverity = 'critical' | 'high' | 'medium' | 'low'

export type IncidentStatus = 'open' | 'acknowledged' | 'investigating' | 'resolved'

export type AnomalySeverity = 'critical' | 'high' | 'medium' | 'low'

export interface User {
  id: string
  name: string
  email: string
  avatar?: string
  role: 'owner' | 'admin' | 'developer' | 'viewer'
  createdAt: string
}

export interface Organization {
  id: string
  name: string
  slug: string
  plan: 'free' | 'pro' | 'enterprise'
  retentionDays?: number
  retention_days?: number
  preferences?: Record<string, any>
  createdAt: string
}

export interface Project {
  id: string
  name: string
  slug: string
  description: string
  environment: EnvironmentType
  baseUrl: string
  endpointCount: number
  totalRequests: number
  appRequests?: number
  preflightRequests?: number
  errorRate: number
  clientErrorRate?: number
  serverErrorRate?: number
  health: HealthStatus
  healthReason?: string
  apiKey: string
  fullKey?: string
  createdAt: string
  updatedAt: string
}

export interface Endpoint {
  id: string
  projectId: string
  method: HttpMethod
  path: string
  requestCount: number
  avgLatency: number
  p50Latency: number
  p95Latency: number
  p99Latency: number
  errorRate: number
  health: HealthStatus
  healthReason?: string
  lastActivity: string
  statusDistribution: StatusDistribution
}

export interface StatusDistribution {
  '2xx': number
  '3xx': number
  '4xx': number
  '5xx': number
}

export interface TelemetryEvent {
  id: string
  eventId?: string
  projectId: string
  projectName?: string
  endpoint: string
  rawPath?: string
  method: HttpMethod
  statusCode: number
  responseTime: number
  timestamp: string
  createdAt?: string
  environment: EnvironmentType
  appVersion: string
  sdkVersion?: string
  error?: string
  errorType?: string
  clientIp?: string
  userAgent?: string
  requestQuery?: string
  requestHeaders?: Record<string, string | number | boolean>
}

export interface MetricWindow {
  timestamp: string
  requests: number
  p95Latency: number
  p50Latency: number
  errorRate: number
  avgLatency: number
}

export interface Anomaly {
  id: string
  projectId: string
  endpointId: string
  endpoint: string
  method: HttpMethod
  environment?: EnvironmentType | string
  severity: AnomalySeverity
  metric: string
  baselineValue: number
  observedValue: number
  anomalyScore: number
  rawScore?: number
  normalizedScore?: number
  mlModelId?: string | null
  modelVersion: string
  detectorSource?: string
  evidence?: Record<string, any>
  description: string
  detectedAt: string
  status: 'active' | 'acknowledged' | 'resolved' | 'false_positive'
  relatedIncidentId?: string
  reviewStatus?: string
  latestFeedback?: {
    id: string
    feedbackType: string
    reason?: string
    userName?: string
    createdAt: string
  } | null
  rawDescription?: string
  telemetrySeries?: Array<{ timestamp: string; latency: number; statusCode: number }>
  metricConsistency?: {
    baselineValue: number
    observedValue: number
    endpointAvgLatencyMs?: number | null
    endpointP95LatencyMs?: number | null
    endpointRequestCount?: number
    windowSamplesCount: number
    lifetimeTelemetryCount: number
    windowAvgLatencyMs?: number | null
    windowP95LatencyMs?: number | null
    windowMaxLatencyMs?: number | null
    descriptionSynchronized?: boolean
    rawDescription?: string
    usedFallbackSeries?: boolean
    scopeNote?: string
  }
  feedbackHistory?: AnomalyFeedback[]
  detectorStrategy?: string
}

export interface MLModel {
  id: string
  projectId: string
  projectName?: string
  projectSlug?: string
  name: string
  version: string
  algorithm: string
  environment: EnvironmentType
  status: 'NOT_TRAINED' | 'COLLECTING_DATA' | 'INSUFFICIENT_DATA' | 'TRAINING' | 'TRAINED' | 'EVALUATION_FAILED' | 'READY_FOR_ACTIVATION' | 'ACTIVE' | 'RETIRED'
  featureSchemaVersion?: string
  featureCount?: number
  trainingSampleCount: number
  trainingWindowsCount: number
  trainingDurationMs?: number | null
  datasetStartTime?: string
  datasetEndTime?: string
  trainedAt?: string
  evaluatedAt?: string
  activatedAt?: string
  hyperparameters?: Record<string, any>
  metrics?: Record<string, any>
  evaluationSummary?: Record<string, any>
  artifactChecksumShort?: string
  isActive: boolean
  createdAt: string
}

export interface AnomalyFeedback {
  id: string
  anomalyId: string
  userId?: string
  userName?: string
  feedbackType: 'confirmed_anomaly' | 'false_positive' | 'expected_behavior' | 'needs_investigation'
  reason?: string
  severityAdjustment?: AnomalySeverity
  createdAt: string
}

export interface MLDataReadiness {
  scope?: string
  project_id?: string
  project_slug?: string
  environment?: string
  status: string
  ready_for_training: boolean
  reason: string
  total_events: number
  app_events: number
  preflight_events: number
  usable_windows_count: number
  required_windows_count: number
  recommended_windows_count?: number
  endpoints_count: number
  time_coverage_hours: number
  distinct_hours_count: number
  data_quality?: {
    invalid_latency_records?: number
    invalid_status_records?: number
    options_preflights_excluded?: number
  }
  recommendations: string[]
}

export interface MLInferenceRun {
  id: string
  projectId: string
  projectName?: string
  environment: EnvironmentType | string
  modelId?: string | null
  modelVersion: string
  windowMinutes: number
  observationWindowStart?: string | null
  observationWindowEnd?: string | null
  windowsEvaluated: number
  anomaliesDetected: number
  anomalyScore?: number | null
  rawScore?: number | null
  isAnomaly: boolean
  detectionStatus: string
  featureValues?: Record<string, any>
  anomalyId?: string | null
  message?: string
  errorMessage?: string
  executionSource?: string
  executedAt: string
}

export interface MLDriftReport {
  status: string
  model_id?: string | null
  model_version?: string
  drift_detected: boolean
  drift_severity?: 'none' | 'moderate' | 'severe'
  feature_drift_severity?: 'none' | 'moderate' | 'severe'
  outlier_rate_drift_severity?: 'none' | 'moderate' | 'severe'
  max_z_score?: number
  recent_anomaly_rate_pct?: number
  high_confidence_outlier_rate_pct?: number
  flagged_windows_count?: number
  high_confidence_outliers_count?: number
  expected_contamination_pct?: number
  outlier_rate_ratio?: number
  baseline_samples_count?: number
  comparison_window_hours?: number
  drift_reasons?: string[]
  small_sample_warning?: string | null
  feature_shifts?: Record<string, {
    recent_mean: number
    baseline_mean: number
    baseline_std?: number
    z_score: number
    percent_change: number
  }>
  windows_analyzed?: number
  recent_events_count?: number
  recommendation?: string
  reason?: string
  message?: string
}

export interface IncidentAnomalyEvidence {
  id: string
  metric: string
  severity: AnomalySeverity
  status: 'active' | 'acknowledged' | 'resolved' | 'false_positive'
  baselineValue: number
  observedValue: number
  anomalyScore: number
  rawScore?: number | null
  normalizedScore?: number | null
  detectorSource: string
  modelVersion: string
  evidence?: Record<string, any>
  detectedAt: string
  description: string
}

export interface IncidentMLStatus {
  isActive: boolean
  status: string
  modelName: string
  modelVersion: string
  algorithm?: string
  activeDetector: string
  fallbackDetector: string
  detectorMode: 'hybrid_ml_and_rule' | 'rule_only' | string
}

export interface IncidentTelemetryEvidence {
  latencySeries: Array<{
    timestamp: string
    latency: number
    statusCode: number
  }>
  errorGroups: Array<{
    statusCode: number
    errorType: string
    message: string
    count: number
    latestTimestamp: string | null
  }>
  endpointMetrics: {
    requestCount: number
    avgLatency: number
    p95Latency: number
    errorRate: number
    status4xx: number
    status5xx: number
    appVersion?: string
  }
  mlStatus?: IncidentMLStatus
}

export interface Incident {
  id: string
  projectId: string
  projectName?: string
  environment?: EnvironmentType | string
  title: string
  description: string
  severity: IncidentSeverity
  status: IncidentStatus
  endpoint: string
  method: HttpMethod
  occurrenceCount: number
  firstDetected: string
  lastOccurred: string
  resolvedAt?: string | null
  assignee?: User
  detectorSource?: string
  relatedAnomalyIds: string[]
  relatedAnomalies?: IncidentAnomalyEvidence[]
  aiSummary?: string
  comments: IncidentComment[]
  timeline: IncidentTimelineEvent[]
  deploymentInfo?: DeploymentInfo & { configured?: boolean }
  mlStatus?: IncidentMLStatus
  telemetryEvidence?: IncidentTelemetryEvidence
}

export interface IncidentComment {
  id: string
  userId: string
  userName: string
  content: string
  createdAt: string
}

export interface IncidentTimelineEvent {
  id: string
  type: 'created' | 'status_change' | 'comment' | 'assignment' | 'ai_analysis' | 'anomaly_detected' | 'resolved'
  description: string
  timestamp: string
  userId?: string
  userName?: string
  metadata?: Record<string, string>
}

export interface DeploymentInfo {
  version: string
  deployedAt: string
  deployedBy: string
  commitHash: string
  changelog: string
}

export interface ContractSpec {
  id: string
  projectId: string
  name: string
  version: string
  uploadedAt: string
  endpointCount: number
  status: 'valid' | 'violations_found' | 'pending'
}

export interface ContractViolation {
  id: string
  specId: string
  endpoint: string
  method: HttpMethod
  type: 'missing_field' | 'unexpected_field' | 'type_mismatch' | 'status_code_mismatch' | 'breaking_change'
  field: string
  expected: string
  observed: string
  severity: 'error' | 'warning'
  detectedAt: string
}

export interface AIHypothesis {
  id: string
  title: string
  confidence: number
  description: string
  evidence: string[]
  status: 'confirmed' | 'investigating' | 'ruled_out'
}

export interface RAGSourceRef {
  type: 'rag_chunk' | 'telemetry_event' | 'anomaly' | string
  chunkId?: string
  documentId?: string
  docType?: string
  repoName?: string
  sourcePath?: string
  location?: string
  symbolName?: string
  similarity?: number
  eventId?: string
  statusCode?: number
  anomalyId?: string
  detectorSource?: string
  timestamp?: string
  origin?: string
}

export interface RAGIndexedSource {
  documentId: string
  title: string
  repoName: string
  sourcePath: string
  docType: string
  docVersion: number
  projectId?: string | null
  lastIndexedAt?: string | null
  chunkCount: number
}

export interface RAGStatusSummary {
  geminiEnabled: boolean
  geminiConfigured: boolean
  generationModel: string
  embeddingModel: string
  embeddingDimensions: number
  documentsCount: number
  chunksCount: number
  embeddedCompatibleChunks: number
  unembeddedOrStaleChunks: number
}

export interface AIInvestigation {
  id: string
  incidentId: string
  messages: AIMessage[]
  evidenceCards: EvidenceCard[]
  suggestedActions: string[]
  debugChecklist: DebugChecklistItem[]
  hypotheses?: AIHypothesis[]
  suggestedQuestions?: string[]
  indexedSources?: RAGIndexedSource[]
  ragStatus?: RAGStatusSummary
  createdAt: string
}

export interface AIMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  timestamp: string
  evidenceRefs?: Array<string | RAGSourceRef>
  modelUsed?: string
  tokenUsage?: {
    promptTokens?: number
    candidatesTokens?: number
    totalTokens?: number
    thoughtsTokens?: number
  }
  retrievalMetadata?: Record<string, any>
}

export interface EvidenceCard {
  id: string
  title: string
  type: 'metric' | 'log' | 'deployment' | 'pattern' | 'correlation'
  content: string
  source?: string
  verified?: boolean
  data?: Record<string, string | number>
  severity?: 'info' | 'warning' | 'critical'
}

export interface DebugChecklistItem {
  id: string
  label: string
  completed: boolean
  priority: 'high' | 'medium' | 'low'
}

export interface Notification {
  id: string
  type: 'incident' | 'anomaly' | 'deployment' | 'contract' | 'system'
  title: string
  message: string
  read: boolean
  createdAt: string
  link?: string
}

export interface ApiKey {
  id: string
  name: string
  key: string
  prefix: string
  projectId?: string
  projectName?: string
  createdAt: string
  lastUsed?: string
  status: 'active' | 'revoked'
}

export interface TeamMember {
  id: string
  userId?: string
  name: string
  email: string
  role: 'owner' | 'admin' | 'developer' | 'viewer'
  avatar?: string
  joinedAt: string
  lastActive: string
}

