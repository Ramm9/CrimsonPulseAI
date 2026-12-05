import type { Anomaly, AnomalySeverity, Endpoint, HealthStatus } from '../types/index.ts'
import type { DashboardSummary, SignalAssessment } from '../services/telemetryService.ts'
import {
  DEFAULT_FRESHNESS_THRESHOLDS,
  computeTelemetryFreshnessState,
  type FreshnessThresholds,
  type TelemetryFreshnessState,
} from './liveTraffic.ts'

const SEVERITY_PRIORITY: Record<AnomalySeverity, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
}

export interface DashboardConnectivityView {
  backendConnected: boolean
  backendBadgeText: string
  sdkConnected: boolean
  sdkBadgeText: string
  freshness: TelemetryFreshnessState
  freshnessBadgeText: string
  lastEventTimestamp: string | null
}

export type AISignalDisplayMode =
  | 'loading'
  | 'error'
  | 'anomaly'
  | 'no_telemetry'
  | 'insufficient_data'
  | 'critical'
  | 'warning'
  | 'nominal'

export interface AISignalPresentation {
  mode: AISignalDisplayMode
  badgeText: string
  subtitleText: string
  headline: string
  explanation: string
  thresholdContext?: string
  anomaly: Anomaly | null
  carriedOverAnomalies: number
  openIncidents: number
}

/**
 * Selects the highest-severity anomaly in the list, breaking ties by most recent detection timestamp.
 */
export function pickPrimaryAnomaly(anomalies: Anomaly[]): Anomaly | null {
  if (!anomalies || anomalies.length === 0) return null
  return [...anomalies].sort((a, b) => {
    const sevDiff = (SEVERITY_PRIORITY[b.severity] || 0) - (SEVERITY_PRIORITY[a.severity] || 0)
    if (sevDiff !== 0) return sevDiff
    return new Date(b.detectedAt).getTime() - new Date(a.detectedAt).getTime()
  })[0]
}

/**
 * Prevents endpoints without sufficient observations (< 5 requests, < 2 5xx faults)
 * from being rendered as Healthy.
 */
export function normalizeEndpointHealth(endpoint: Endpoint): HealthStatus {
  const count = endpoint.requestCount ?? 0
  const s5xx = endpoint.statusDistribution?.['5xx'] ?? 0
  if (count < 5 && s5xx < 2) {
    return 'unknown'
  }
  return endpoint.health
}

/**
 * Separates Django backend reachability, SDK connection health, and telemetry freshness
 * strictly based on actual project/environment timestamps and server health.
 */
export function resolveDashboardConnectivity(params: {
  demoMode: boolean
  loading: boolean
  backendConnected: boolean
  error: string | null
  summary: DashboardSummary | null
  nowMs?: number
  thresholds?: FreshnessThresholds
}): DashboardConnectivityView {
  const { demoMode, loading, backendConnected, error, summary, nowMs, thresholds } = params
  const effectiveConnected = demoMode ? true : backendConnected && !error
  const lastEventTimestamp = summary?.sdkStatus?.lastSeen ?? summary?.lastEventTimestamp ?? null

  let reportedAgeSeconds = summary?.sdkStatus?.ageSeconds ?? null
  if (
    reportedAgeSeconds === null &&
    lastEventTimestamp &&
    summary?.serverTime
  ) {
    const serverMs = new Date(summary.serverTime).getTime()
    const lastMs = new Date(lastEventTimestamp).getTime()
    if (!Number.isNaN(serverMs) && !Number.isNaN(lastMs)) {
      reportedAgeSeconds = Math.max(0, Math.round((serverMs - lastMs) / 1000))
    }
  } else if (reportedAgeSeconds === null && lastEventTimestamp && typeof nowMs === 'number') {
    const lastMs = new Date(lastEventTimestamp).getTime()
    if (!Number.isNaN(lastMs)) {
      reportedAgeSeconds = Math.max(0, Math.round((nowMs - lastMs) / 1000))
    }
  }

  const backendError = error || (!demoMode && !backendConnected ? 'Backend server unreachable.' : null)
  const freshness = computeTelemetryFreshnessState({
    demoMode,
    isLive: true,
    loading,
    eventCount: summary?.totalRequests ?? 0,
    backendError,
    overallLastSeen: lastEventTimestamp,
    serverTime: summary?.serverTime ?? null,
    reportedAgeSeconds,
    thresholds: thresholds ?? DEFAULT_FRESHNESS_THRESHOLDS,
  })

  return {
    backendConnected: effectiveConnected,
    backendBadgeText: demoMode
      ? 'Demo Mode'
      : effectiveConnected
        ? 'Backend Connected'
        : 'Backend Disconnected',
    sdkConnected: freshness.sdkConnected,
    sdkBadgeText: freshness.sdkBadgeText,
    freshness,
    freshnessBadgeText: freshness.activityText,
    lastEventTimestamp,
  }
}

/**
 * Derives an honest, non-misleading AI Signal card state across loading, error,
 * empty telemetry, insufficient observations, anomaly, warning, and genuine nominal states.
 */
export function resolveAISignalPresentation(params: {
  loading: boolean
  hasLoaded: boolean
  error: string | null
  summary: DashboardSummary | null
  anomalies: Anomaly[]
  endpoints: Endpoint[]
  openIncidentsCount: number
  timeRange: string
  projectName?: string
  environment: string
}): AISignalPresentation {
  const {
    loading,
    hasLoaded,
    error,
    summary,
    anomalies,
    endpoints,
    openIncidentsCount,
    timeRange,
    projectName,
    environment,
  } = params

  if (loading || (!hasLoaded && !error)) {
    return {
      mode: 'loading',
      badgeText: 'Evaluating',
      subtitleText: 'Analyzing Scope...',
      headline: 'Evaluating Telemetry Baselines',
      explanation: `Loading ${timeRange.toUpperCase()} metrics and anomaly detections for ${projectName || 'selected scope'} (${environment}).`,
      anomaly: null,
      carriedOverAnomalies: 0,
      openIncidents: 0,
    }
  }

  if (error) {
    return {
      mode: 'error',
      badgeText: 'Unavailable',
      subtitleText: 'Backend Unreachable',
      headline: 'Signal Evaluation Unavailable',
      explanation: error,
      anomaly: null,
      carriedOverAnomalies: 0,
      openIncidents: 0,
    }
  }

  const primaryAnomaly = pickPrimaryAnomaly(anomalies)
  if (primaryAnomaly) {
    return {
      mode: 'anomaly',
      badgeText: primaryAnomaly.severity || 'Active',
      subtitleText: primaryAnomaly.modelVersion || 'Rule-Based Engine',
      headline: 'Anomaly Detected',
      explanation: primaryAnomaly.description || `${primaryAnomaly.endpoint || 'Endpoint'} deviated from baseline.`,
      anomaly: primaryAnomaly,
      carriedOverAnomalies: 0,
      openIncidents: openIncidentsCount,
    }
  }

  const totalRequests = summary?.totalRequests ?? 0
  const backendSig: SignalAssessment | undefined = summary?.signalAssessment

  if (totalRequests === 0) {
    return {
      mode: 'no_telemetry',
      badgeText: backendSig?.badge || 'No Data',
      subtitleText: backendSig?.detectorSummary || 'Awaiting Telemetry',
      headline: backendSig?.headline || 'No Telemetry Available',
      explanation:
        backendSig?.explanation ||
        `No application telemetry recorded for ${projectName || 'this scope'} (${environment}) in the ${timeRange.toUpperCase()} window. Health baselines cannot be evaluated without data.`,
      thresholdContext: backendSig?.thresholdContext,
      anomaly: null,
      carriedOverAnomalies: backendSig?.carriedOverAnomalies ?? 0,
      openIncidents: backendSig?.openIncidents ?? openIncidentsCount,
    }
  }

  if (backendSig) {
    if (backendSig.status === 'insufficient_data') {
      return {
        mode: 'insufficient_data',
        badgeText: backendSig.badge,
        subtitleText: backendSig.detectorSummary || 'Baseline Establishing',
        headline: backendSig.headline,
        explanation: backendSig.explanation,
        thresholdContext: backendSig.thresholdContext,
        anomaly: null,
        carriedOverAnomalies: backendSig.carriedOverAnomalies,
        openIncidents: backendSig.openIncidents,
      }
    }
    if (backendSig.status === 'critical' || backendSig.status === 'warning') {
      return {
        mode: backendSig.status,
        badgeText: backendSig.badge,
        subtitleText: backendSig.detectorSummary || 'Baseline Watch',
        headline: backendSig.headline,
        explanation: backendSig.explanation,
        thresholdContext: backendSig.thresholdContext,
        anomaly: null,
        carriedOverAnomalies: backendSig.carriedOverAnomalies,
        openIncidents: backendSig.openIncidents,
      }
    }
  }

  const p95 = summary?.p95Latency ?? 0
  const errorRate = summary?.errorRate ?? 0
  const hasUnhealthyEp = endpoints.some((ep) => {
    const h = normalizeEndpointHealth(ep)
    return h === 'critical' || h === 'degraded'
  })
  const allInsufficient =
    endpoints.length > 0 &&
    endpoints.every((ep) => (ep.requestCount ?? 0) < 5) &&
    p95 <= 600 &&
    errorRate < 5 &&
    openIncidentsCount === 0

  if (allInsufficient) {
    return {
      mode: 'insufficient_data',
      badgeText: 'Insufficient Data',
      subtitleText: 'Baseline Establishing',
      headline: 'Insufficient Data for Baseline Assessment',
      explanation: `Observed ${totalRequests} application request(s) in ${timeRange.toUpperCase()}, below the 5-request per-endpoint minimum required for Healthy classification.`,
      anomaly: null,
      carriedOverAnomalies: 0,
      openIncidents: openIncidentsCount,
    }
  }

  if (p95 > 600 || errorRate >= 5 || openIncidentsCount > 0 || hasUnhealthyEp) {
    const isCrit = p95 > 2000 || errorRate >= 20
    return {
      mode: isCrit ? 'critical' : 'warning',
      badgeText: p95 > 2000 ? 'Critical Latency' : p95 > 600 ? 'Elevated Latency' : 'Attention Needed',
      subtitleText: backendSig?.detectorSummary || 'Baseline Watch',
      headline:
        p95 > 600
          ? 'Elevated Latency — Anomaly Criteria Not Met'
          : 'Active Operational Alerts in Scope',
      explanation:
        p95 > 600
          ? `Window P95 latency is ${p95} ms (${errorRate}% error rate), above the 600 ms watch threshold, while no new formal anomaly was emitted in ${timeRange.toUpperCase()} under configured rule/ML criteria (min 5 reqs & >=2.2x endpoint baseline).`
          : `${openIncidentsCount} open incident(s) or degraded endpoint(s) remain active in ${projectName || 'this scope'} (${environment}).`,
      thresholdContext: backendSig?.thresholdContext,
      anomaly: null,
      carriedOverAnomalies: backendSig?.carriedOverAnomalies ?? 0,
      openIncidents: openIncidentsCount,
    }
  }

  return {
    mode: 'nominal',
    badgeText: backendSig?.badge || 'Nominal',
    subtitleText: backendSig?.detectorSummary || 'Continuous Monitoring',
    headline: backendSig?.headline || 'All Baselines Healthy',
    explanation:
      backendSig?.explanation ||
      'No active performance anomalies or error rate deviations detected in the selected project scope and environment.',
    thresholdContext: backendSig?.thresholdContext,
    anomaly: null,
    carriedOverAnomalies: 0,
    openIncidents: 0,
  }
}
