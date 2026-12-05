import { apiClient, isDemoModeActive, simulateDelay, simulateMutationDelay, notifyDemoMutation } from '@/services/api'
import { filterAnomaliesLocal } from '@/utils/anomalies'
import { anomalies } from '@/mock/data'
import type { Anomaly, AnomalySeverity, MLModel, AnomalyFeedback, MLDataReadiness, MLInferenceRun, MLDriftReport } from '@/types'

export interface AnomalyFilters {
  severity?: AnomalySeverity | 'all'
  status?: Anomaly['status'] | 'all'
  detectorSource?: string | 'all'
  projectId?: string
  environment?: string
  timeRange?: string
  endpointId?: string
  search?: string
  page?: number
  pageSize?: number
  signal?: AbortSignal
  throwOnError?: boolean
}

export interface PaginatedAnomaliesResponse {
  results: Anomaly[]
  count: number
  page: number
  pageSize: number
  totalPages: number
}

export interface ActiveModelMeta {
  id?: string | null
  name: string
  version: string
  algorithm: string
  schemaVersion?: string
  status: string
  isActive: boolean
  fallbackDetector?: string
  activatedAt?: string
  trainingSampleCount?: number
  trainingWindowsCount?: number
}

export interface FeedbackMetrics {
  has_feedback: boolean
  message: string
  false_positive_rate: number | null
  total_anomalies: number
  reviewed_count: number
  unreviewed_count?: number
  confirmed_count: number
  false_positive_count: number
  expected_behavior_count?: number
  needs_investigation_count: number
}

export interface AnomalyStats {
  total: number
  active: number
  acknowledged: number
  resolved: number
  falsePositive: number
  bySeverity: Record<AnomalySeverity, number>
  byDetector?: {
    rule: number
    ml: number
    hybrid: number
  }
  availableEndpoints?: string[]
  timeRange?: string
  avgScore: number
  detectorStrategy?: string
  activeModel?: ActiveModelMeta
  feedbackMetrics?: FeedbackMetrics
  latestInferenceRun?: MLInferenceRun | null
}

/**
 * Get anomalies, optionally filtered (handles both raw array and paginated backend responses).
 */
export async function getAnomalies(filters?: AnomalyFilters): Promise<Anomaly[]> {
  try {
    const params: Record<string, string | number> = {}
    if (filters?.severity && filters.severity !== 'all') params.severity = filters.severity
    if (filters?.status && filters.status !== 'all') params.status = filters.status
    if (filters?.detectorSource && filters.detectorSource !== 'all') params.detectorSource = filters.detectorSource
    if (filters?.projectId && filters.projectId !== 'all') params.projectId = filters.projectId
    if (filters?.environment && filters.environment !== 'all') params.environment = filters.environment
    if (filters?.timeRange && filters.timeRange !== 'all') params.timeRange = filters.timeRange
    if (filters?.endpointId && filters.endpointId !== 'all') params.endpointId = filters.endpointId
    if (filters?.search && filters.search.trim()) params.search = filters.search.trim()

    const res = await apiClient.get<Anomaly[] | PaginatedAnomaliesResponse>('/anomalies/', {
      params,
      signal: filters?.signal,
    })
    if (Array.isArray(res.data)) {
      return res.data
    }
    if (res.data && Array.isArray((res.data as PaginatedAnomaliesResponse).results)) {
      return (res.data as PaginatedAnomaliesResponse).results
    }
  } catch (err) {
    if (filters?.throwOnError && !isDemoModeActive()) {
      throw err
    }
    if (!isDemoModeActive()) {
      return []
    }
  }

  if (isDemoModeActive()) {
    await simulateDelay()
    return filterAnomaliesLocal(anomalies, filters)
  }

  return []
}

/**
 * Get paginated anomalies synchronized with backend filtering.
 */
export async function getAnomaliesPaged(filters?: AnomalyFilters): Promise<PaginatedAnomaliesResponse> {
  const page = filters?.page ?? 1
  const pageSize = filters?.pageSize ?? 10
  try {
    const params: Record<string, string | number> = {
      paginated: 'true',
      page,
      pageSize,
    }
    if (filters?.severity && filters.severity !== 'all') params.severity = filters.severity
    if (filters?.status && filters.status !== 'all') params.status = filters.status
    if (filters?.detectorSource && filters.detectorSource !== 'all') params.detectorSource = filters.detectorSource
    if (filters?.projectId && filters.projectId !== 'all') params.projectId = filters.projectId
    if (filters?.environment && filters.environment !== 'all') params.environment = filters.environment
    if (filters?.timeRange && filters.timeRange !== 'all') params.timeRange = filters.timeRange
    if (filters?.endpointId && filters.endpointId !== 'all') params.endpointId = filters.endpointId
    if (filters?.search && filters.search.trim()) params.search = filters.search.trim()

    const res = await apiClient.get<PaginatedAnomaliesResponse | Anomaly[]>('/anomalies/', { params })
    if (res.data && !Array.isArray(res.data) && Array.isArray(res.data.results)) {
      return res.data
    }
    if (Array.isArray(res.data)) {
      const start = (page - 1) * pageSize
      return {
        results: res.data.slice(start, start + pageSize),
        count: res.data.length,
        page,
        pageSize,
        totalPages: Math.max(1, Math.ceil(res.data.length / pageSize)),
      }
    }
  } catch {
    if (!isDemoModeActive()) {
      return { results: [], count: 0, page: 1, pageSize, totalPages: 1 }
    }
  }

  const all = await getAnomalies(filters)
  const start = (page - 1) * pageSize
  return {
    results: all.slice(start, start + pageSize),
    count: all.length,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(all.length / pageSize)),
  }
}

/**
 * Get a single anomaly by ID.
 */
export async function getAnomaly(id: string): Promise<Anomaly> {
  try {
    const res = await apiClient.get<Anomaly>(`/anomalies/${id}/`)
    if (res.data && res.data.id) {
      return res.data
    }
  } catch (err: any) {
    if (!isDemoModeActive()) {
      throw new Error(err.response?.data?.message || `Anomaly not found: ${id}`)
    }
  }

  if (isDemoModeActive()) {
    await simulateDelay()
    const anomaly = anomalies.find((a) => a.id === id)
    if (!anomaly) throw new Error(`Anomaly not found: ${id}`)
    return { ...anomaly }
  }

  throw new Error(`Anomaly not found: ${id}`)
}

/**
 * Update the status of an anomaly.
 */
export async function updateAnomalyStatus(
  id: string,
  status: Anomaly['status'],
): Promise<Anomaly> {
  try {
    const res = await apiClient.patch<Anomaly>(`/anomalies/${id}/`, { status })
    if (res.data && res.data.id) {
      return res.data
    }
  } catch (err: any) {
    if (!isDemoModeActive()) {
      throw new Error(err.response?.data?.message || 'Failed to update anomaly status.')
    }
  }

  if (isDemoModeActive()) {
    await simulateMutationDelay()
    const index = anomalies.findIndex((a) => a.id === id)
    if (index === -1) throw new Error(`Anomaly not found: ${id}`)
    anomalies[index] = { ...anomalies[index], status }
    return { ...anomalies[index] }
  }

  throw new Error('Failed to update anomaly status.')
}

/**
 * Get aggregate anomaly statistics including active ML model and feedback metrics,
 * strictly synchronized with project, environment, and timeRange.
 */
export async function getAnomalyStats(
  projectId?: string,
  environment?: string,
  timeRange?: string,
  filters?: Pick<AnomalyFilters, 'severity' | 'status' | 'detectorSource' | 'endpointId'>
): Promise<AnomalyStats> {
  try {
    const params: Record<string, string> = {}
    if (projectId && projectId !== 'all') params.projectId = projectId
    if (environment && environment !== 'all') params.environment = environment
    if (timeRange && timeRange !== 'all') params.timeRange = timeRange
    if (filters?.severity && filters.severity !== 'all') params.severity = filters.severity
    if (filters?.status && filters.status !== 'all') params.status = filters.status
    if (filters?.detectorSource && filters.detectorSource !== 'all') params.detectorSource = filters.detectorSource
    if (filters?.endpointId && filters.endpointId !== 'all') params.endpointId = filters.endpointId

    const res = await apiClient.get<AnomalyStats>('/anomalies/stats/', { params })
    if (res.data && typeof res.data.total === 'number') {
      return res.data
    }
  } catch {
    if (!isDemoModeActive()) {
      return {
        total: 0,
        active: 0,
        acknowledged: 0,
        resolved: 0,
        falsePositive: 0,
        bySeverity: { critical: 0, high: 0, medium: 0, low: 0 },
        avgScore: 0,
        activeModel: {
          name: 'cp-isolation-forest',
          version: 'None',
          algorithm: 'IsolationForest (scikit-learn)',
          status: 'NOT_TRAINED',
          isActive: false,
          fallbackDetector: 'cp-rule-detector-v1.0',
        },
        feedbackMetrics: {
          has_feedback: false,
          message: 'No feedback recorded',
          false_positive_rate: null,
          total_anomalies: 0,
          reviewed_count: 0,
          confirmed_count: 0,
          false_positive_count: 0,
          needs_investigation_count: 0,
        },
      }
    }
  }

  return {
    total: anomalies.length,
    active: anomalies.filter((a) => a.status === 'active').length,
    acknowledged: anomalies.filter((a) => a.status === 'acknowledged').length,
    resolved: anomalies.filter((a) => a.status === 'resolved').length,
    falsePositive: anomalies.filter((a) => a.status === 'false_positive').length,
    bySeverity: { critical: 2, high: 4, medium: 2, low: 0 },
    avgScore: 0.76,
    activeModel: {
      name: 'cp-isolation-forest',
      version: 'None',
      algorithm: 'IsolationForest (scikit-learn)',
      status: 'NOT_TRAINED',
      isActive: false,
      fallbackDetector: 'cp-rule-detector-v1.0',
    },
    feedbackMetrics: {
      has_feedback: false,
      message: 'No feedback recorded',
      false_positive_rate: null,
      total_anomalies: anomalies.length,
      reviewed_count: 0,
      confirmed_count: 0,
      false_positive_count: 0,
      needs_investigation_count: 0,
    },
  }
}

/**
 * Submit human review feedback on an anomaly.
 */
export async function submitAnomalyFeedback(
  anomalyId: string,
  data: {
    feedbackType: AnomalyFeedback['feedbackType']
    reason?: string
    severityAdjustment?: AnomalySeverity
  }
): Promise<{ success: boolean; new_status: string }> {
  try {
    const res = await apiClient.post(`/anomalies/${anomalyId}/feedback/`, data)
    return res.data
  } catch (err: any) {
    if (!isDemoModeActive()) {
      throw new Error(err.response?.data?.error || err.response?.data?.message || 'Failed to submit feedback')
    }
    return { success: true, new_status: data.feedbackType === 'false_positive' ? 'false_positive' : 'acknowledged' }
  }
}

/**
 * Assess telemetry data readiness for ML training.
 */
export async function getMLDataReadiness(projectId?: string, environment?: string): Promise<MLDataReadiness> {
  try {
    const params: Record<string, string> = {}
    if (projectId && projectId !== 'all') params.projectId = projectId
    if (environment && environment !== 'all') params.environment = environment

    const res = await apiClient.get<MLDataReadiness>('/anomalies/ml/readiness/', { params })
    return res.data
  } catch (err: any) {
    throw new Error(err.response?.data?.message || 'Failed to check ML data readiness.')
  }
}

/**
 * Get registered ML models.
 */
export async function getMLModels(projectId?: string, environment?: string): Promise<MLModel[]> {
  try {
    const params: Record<string, string> = {}
    if (projectId && projectId !== 'all') params.projectId = projectId
    if (environment && environment !== 'all') params.environment = environment

    const res = await apiClient.get<MLModel[]>('/anomalies/ml/models/', { params })
    return Array.isArray(res.data) ? res.data : []
  } catch {
    return []
  }
}

/**
 * Request ML model training.
 */
export async function trainMLModel(params: {
  projectId?: string
  environment?: string
  contamination?: number
  windowMinutes?: number
}): Promise<{
  success: boolean
  status: string
  reason?: string
  model_id?: string
  model_version?: string
  training_duration_ms?: number
  schema_version?: string
}> {
  try {
    const res = await apiClient.post('/anomalies/ml/train/', params)
    return res.data
  } catch (err: any) {
    if (err.response?.data) {
      return {
        success: false,
        status: err.response.data.status || 'ERROR',
        reason: err.response.data.reason || err.response.data.message || err.message,
        ...err.response.data,
      }
    }
    throw new Error(err.message || 'Failed to train ML model.')
  }
}

/**
 * Evaluate a candidate or retired model artifact for integrity, schema parity, and stability.
 */
export async function evaluateMLModel(modelId: string): Promise<{
  eligible: boolean
  status: string
  reason?: string
  metrics?: Record<string, any>
}> {
  try {
    const res = await apiClient.post(`/anomalies/ml/models/${modelId}/evaluate/`)
    return res.data
  } catch (err: any) {
    if (err.response?.data) {
      return {
        eligible: false,
        status: err.response.data.status || 'EVALUATION_FAILED',
        reason: err.response.data.reason || err.response.data.message || err.message,
        ...err.response.data,
      }
    }
    return { eligible: false, status: 'ERROR', reason: err.message }
  }
}

/**
 * Promote a model to active status.
 */
export async function activateMLModel(modelId: string): Promise<{ success: boolean; message?: string; reason?: string }> {
  try {
    const res = await apiClient.post(`/anomalies/ml/models/${modelId}/activate/`)
    return res.data
  } catch (err: any) {
    return {
      success: false,
      reason: err.response?.data?.reason || err.response?.data?.message || err.message,
    }
  }
}

/**
 * Roll back active inference to a verified RETIRED model version.
 */
export async function rollbackMLModel(modelId: string): Promise<{ success: boolean; message?: string; reason?: string }> {
  try {
    const res = await apiClient.post(`/anomalies/ml/models/${modelId}/rollback/`)
    return res.data
  } catch (err: any) {
    return {
      success: false,
      reason: err.response?.data?.reason || err.response?.data?.message || err.message,
    }
  }
}

/**
 * Manually trigger windowed ML inference for a project and environment.
 */
export async function triggerMLInference(params: {
  projectId?: string
  environment?: string
  windowMinutes?: number
  force?: boolean
}): Promise<{
  status: string
  model_active?: boolean
  model_version?: string
  windows_evaluated?: number
  anomalies_detected?: number
  message?: string
}> {
  try {
    const res = await apiClient.post('/anomalies/ml/infer/', params)
    return res.data
  } catch (err: any) {
    if (err.response?.data) {
      return {
        status: err.response.data.status || 'inference_failed',
        message: err.response.data.message || err.response.data.reason || err.message,
        ...err.response.data,
      }
    }
    throw new Error(err.message || 'Failed to run ML inference.')
  }
}

/**
 * Get recent ML inference audit logs.
 */
export async function getMLInferenceRuns(
  projectId?: string,
  environment?: string,
  limit = 10
): Promise<MLInferenceRun[]> {
  try {
    const params: Record<string, string | number> = { limit }
    if (projectId && projectId !== 'all') params.projectId = projectId
    if (environment && environment !== 'all') params.environment = environment

    const res = await apiClient.get<MLInferenceRun[]>('/anomalies/ml/inference-runs/', { params })
    return Array.isArray(res.data) ? res.data : []
  } catch {
    return []
  }
}

/**
 * Get drift status relative to active model baseline.
 */
export async function getMLDrift(projectId?: string, environment?: string): Promise<MLDriftReport | null> {
  try {
    const params: Record<string, string> = {}
    if (projectId && projectId !== 'all') params.projectId = projectId
    if (environment && environment !== 'all') params.environment = environment

    const res = await apiClient.get<MLDriftReport>('/anomalies/ml/drift/', { params })
    return res.data
  } catch {
    return null
  }
}

/**
 * Fetch feedback review history for an anomaly.
 */
export async function getAnomalyFeedback(anomalyId: string): Promise<AnomalyFeedback[]> {
  try {
    const res = await apiClient.get<AnomalyFeedback[]>(`/anomalies/${anomalyId}/feedback/`)
    return Array.isArray(res.data) ? res.data : []
  } catch {
    return []
  }
}

export const anomalyService = {
  getAnomalies,
  getAnomaliesPaged,
  getAnomaly,
  updateAnomalyStatus,
  getAnomalyStats,
  submitAnomalyFeedback,
  getAnomalyFeedback,
  getMLDataReadiness,
  getMLModels,
  trainMLModel,
  evaluateMLModel,
  activateMLModel,
  rollbackMLModel,
  triggerMLInference,
  getMLInferenceRuns,
  getMLDrift,
}

export default anomalyService
