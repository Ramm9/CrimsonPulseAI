import { normalizeEndpointHealth } from './dashboard.ts'
import type { Anomaly, Endpoint, HealthStatus, MetricWindow } from '../types/index.ts'

export type ExplorerSortField =
  | 'path'
  | 'requestCount'
  | 'avgLatency'
  | 'p95Latency'
  | 'errorRate'
  | 'lastActivity'

export type ExplorerSortOrder = 'asc' | 'desc'

export interface ApiExplorerKPIs {
  totalEndpointsAllMethods: number
  appEndpointCount: number
  preflightEndpointCount: number
  uniqueAppPaths: number
  appRequests: number
  preflightRequests: number
  meanEndpointP95Ms: number
  latencySampledCount: number
  needsAttentionCount: number
  criticalCount: number
  degradedCount: number
  healthyCount: number
  insufficientDataCount: number
}

export interface HealthClassificationExplanation {
  effectiveHealth: HealthStatus
  summary: string
  rate4xxPct: number
  rate5xxPct: number
  count4xx: number
  count5xx: number
  ruleNote: string
}

/**
 * Computes consistent API Explorer KPIs separating CORS OPTIONS preflights
 * from application endpoints, and calculating unweighted endpoint mean P95 honestly.
 */
export function computeApiExplorerKPIs(endpoints: Endpoint[]): ApiExplorerKPIs {
  const appEndpoints = endpoints.filter((ep) => ep.method !== 'OPTIONS')
  const preflightEndpoints = endpoints.filter((ep) => ep.method === 'OPTIONS')

  const uniqueAppPaths = new Set(appEndpoints.map((ep) => ep.path)).size
  const appRequests = appEndpoints.reduce((sum, ep) => sum + (ep.requestCount || 0), 0)
  const preflightRequests = preflightEndpoints.reduce((sum, ep) => sum + (ep.requestCount || 0), 0)

  const latencyCandidates = appEndpoints.filter((ep) => (ep.requestCount || 0) > 0)
  const meanEndpointP95Ms =
    latencyCandidates.length > 0
      ? Math.round(
          latencyCandidates.reduce((sum, ep) => sum + (ep.p95Latency || 0), 0) /
            latencyCandidates.length,
        )
      : 0

  let criticalCount = 0
  let degradedCount = 0
  let healthyCount = 0
  let insufficientDataCount = 0

  for (const ep of appEndpoints) {
    const h = normalizeEndpointHealth(ep)
    if (h === 'critical') criticalCount += 1
    else if (h === 'degraded') degradedCount += 1
    else if (h === 'healthy') healthyCount += 1
    else insufficientDataCount += 1
  }

  return {
    totalEndpointsAllMethods: endpoints.length,
    appEndpointCount: appEndpoints.length,
    preflightEndpointCount: preflightEndpoints.length,
    uniqueAppPaths,
    appRequests,
    preflightRequests,
    meanEndpointP95Ms,
    latencySampledCount: latencyCandidates.length,
    needsAttentionCount: criticalCount + degradedCount,
    criticalCount,
    degradedCount,
    healthyCount,
    insufficientDataCount,
  }
}

/**
 * Applies method, CORS preflight visibility, normalized health, search, and column sort cleanly.
 */
export function filterAndSortExplorerEndpoints(
  endpoints: Endpoint[],
  options: {
    search: string
    methodFilter: string
    healthFilter: string
    excludeOptions: boolean
    sortField: ExplorerSortField
    sortOrder: ExplorerSortOrder
  },
): { visibleBase: Endpoint[]; filtered: Endpoint[] } {
  const visibleBase = options.excludeOptions
    ? endpoints.filter((ep) => ep.method !== 'OPTIONS')
    : endpoints

  const q = options.search.trim().toLowerCase()

  const methodNorm = options.methodFilter.trim().toUpperCase()
  const healthNorm = options.healthFilter.trim().toLowerCase()

  const filtered = visibleBase
    .filter((ep) => {
      if (q) {
        const matchesPath = ep.path.toLowerCase().includes(q)
        const matchesMethod = ep.method.toLowerCase().includes(q)
        const matchesReason = (ep.healthReason || '').toLowerCase().includes(q)
        if (!matchesPath && !matchesMethod && !matchesReason) {
          return false
        }
      }
      if (methodNorm !== 'ALL' && ep.method !== methodNorm) {
        return false
      }
      if (healthNorm !== 'all') {
        const effHealth = normalizeEndpointHealth(ep)
        if (effHealth !== healthNorm) {
          return false
        }
      }
      return true
    })
    .sort((a, b) => {
      const dir = options.sortOrder === 'asc' ? 1 : -1
      switch (options.sortField) {
        case 'path':
          return a.path.localeCompare(b.path) * dir
        case 'lastActivity': {
          const tsA = a.lastActivity ? new Date(a.lastActivity).getTime() : 0
          const tsB = b.lastActivity ? new Date(b.lastActivity).getTime() : 0
          const safeA = Number.isNaN(tsA) ? 0 : tsA
          const safeB = Number.isNaN(tsB) ? 0 : tsB
          return (safeA - safeB) * dir
        }
        case 'requestCount':
        case 'avgLatency':
        case 'p95Latency':
        case 'errorRate': {
          const numA = Number(a[options.sortField] ?? 0)
          const numB = Number(b[options.sortField] ?? 0)
          return (numA - numB) * dir
        }
      }
    })

  return { visibleBase, filtered }
}

/**
 * Explains the exact backend classify_endpoint_health verdict for an endpoint,
 * separating HTTP 4xx client errors from HTTP 5xx server faults and latency thresholds.
 */
export function explainEndpointHealth(ep: Endpoint): HealthClassificationExplanation {
  const count = Number(ep.requestCount || 0)
  const count4xx = Number(ep.statusDistribution?.['4xx'] || 0)
  const count5xx = Number(ep.statusDistribution?.['5xx'] || 0)
  const rate4xxPct = count > 0 ? Number(((count4xx / count) * 100).toFixed(2)) : 0
  const rate5xxPct = count > 0 ? Number(((count5xx / count) * 100).toFixed(2)) : 0
  const avgLat = Number(ep.avgLatency || 0)
  const effectiveHealth = normalizeEndpointHealth(ep)

  if (count <= 0) {
    return {
      effectiveHealth,
      summary: ep.healthReason || 'No telemetry recorded in the active scope.',
      rate4xxPct,
      rate5xxPct,
      count4xx,
      count5xx,
      ruleNote: 'Requires at least 5 requests (or >= 2 server 5xx faults) to evaluate health.',
    }
  }

  if (count < 5) {
    if (count5xx >= 2) {
      return {
        effectiveHealth: 'critical',
        summary: ep.healthReason || `Critical — repeated server errors (${count5xx}x 5xx in ${count} requests)`,
        rate4xxPct,
        rate5xxPct,
        count4xx,
        count5xx,
        ruleNote: 'Critical threshold triggered early because >= 2 HTTP 5xx server errors occurred.',
      }
    }
    return {
      effectiveHealth: 'unknown',
      summary:
        ep.healthReason ||
        `Insufficient data (${count} reqs${count5xx ? `, ${count5xx}x 5xx` : ''}${count4xx ? `, ${count4xx}x 4xx` : ''}) — baseline establishing`,
      rate4xxPct,
      rate5xxPct,
      count4xx,
      count5xx,
      ruleNote: `Minimum 5 requests required before marking Healthy/Degraded (${count}/5 observed).`,
    }
  }

  if (count5xx >= 3 || rate5xxPct >= 5.0) {
    return {
      effectiveHealth,
      summary: ep.healthReason || `Critical — elevated server errors (${rate5xxPct}% 5xx)`,
      rate4xxPct,
      rate5xxPct,
      count4xx,
      count5xx,
      ruleNote: 'Critical: HTTP 5xx server error rate >= 5% or >= 3 server faults.',
    }
  }

  if (avgLat > 2000) {
    return {
      effectiveHealth,
      summary: ep.healthReason || `Critical — severe average latency degradation (${Math.round(avgLat)}ms > 2000ms)`,
      rate4xxPct,
      rate5xxPct,
      count4xx,
      count5xx,
      ruleNote: 'Critical: Mean latency exceeded 2000ms threshold.',
    }
  }

  if (count5xx > 0) {
    return {
      effectiveHealth,
      summary: ep.healthReason || `Degraded — intermittent server errors (${rate5xxPct}% 5xx)`,
      rate4xxPct,
      rate5xxPct,
      count4xx,
      count5xx,
      ruleNote: `Degraded: ${count5xx} server 5xx error(s) detected below Critical (>=5% / >=3) cutoff.`,
    }
  }

  if (rate4xxPct >= 20.0) {
    return {
      effectiveHealth,
      summary: ep.healthReason || `Degraded — elevated client error rate (${rate4xxPct}% 4xx)`,
      rate4xxPct,
      rate5xxPct,
      count4xx,
      count5xx,
      ruleNote: `Degraded (not Critical): ${rate4xxPct}% are HTTP 4xx client rejections (>=20% Degraded threshold) with 0% HTTP 5xx faults and avg latency ${Math.round(avgLat)}ms <= 2000ms.`,
    }
  }

  if (avgLat > 600) {
    return {
      effectiveHealth,
      summary: ep.healthReason || `Degraded — elevated latency (${Math.round(avgLat)}ms > 600ms)`,
      rate4xxPct,
      rate5xxPct,
      count4xx,
      count5xx,
      ruleNote: 'Degraded: Average latency exceeded 600ms warning threshold.',
    }
  }

  return {
    effectiveHealth,
    summary: ep.healthReason || 'Operating within expected baseline tolerances',
    rate4xxPct,
    rate5xxPct,
    count4xx,
    count5xx,
    ruleNote: 'Healthy: >=5 samples, 0% 5xx, <20% 4xx, and average latency <=600ms.',
  }
}

export type AnomalyMetricUnitType = 'latency' | 'percentage' | 'count' | 'score' | 'number'

export interface FormattedAnomalyMetrics {
  unitType: AnomalyMetricUnitType
  metricLabel: string
  baselineText: string
  observedText: string
  scoreText: string
}

/**
 * Resolves the appropriate physical unit and formats baseline, observed, and score values
 * consistently without altering the underlying numeric telemetry.
 */
export function formatAnomalyMetricDetails(
  anomaly: Pick<
    Anomaly,
    'metric' | 'detectorSource' | 'baselineValue' | 'observedValue' | 'anomalyScore' | 'normalizedScore'
  >,
): FormattedAnomalyMetrics {
  const metricRaw = (anomaly.metric || '').trim()
  const m = metricRaw.toLowerCase()
  const detector = (anomaly.detectorSource || '').trim().toLowerCase()

  const baseNum = Number(anomaly.baselineValue)
  const obsNum = Number(anomaly.observedValue)
  const scoreNum =
    typeof anomaly.normalizedScore === 'number' && Number.isFinite(anomaly.normalizedScore)
      ? anomaly.normalizedScore
      : Number(anomaly.anomalyScore)

  const scoreText = Number.isFinite(scoreNum) ? scoreNum.toFixed(2) : '—'

  const formatScorePair = (v: number) => (Number.isFinite(v) ? v.toFixed(2) : '—')

  let unitType: AnomalyMetricUnitType = 'number'
  if (
    detector === 'cp-isolation-forest-v1.0' ||
    m.includes('outlier') ||
    m.includes('score') ||
    m.includes('multidimensional')
  ) {
    unitType = 'score'
  } else if (
    m.includes('error') ||
    m.includes('rate') ||
    m.includes('pct') ||
    m.includes('percent') ||
    m.includes('ratio')
  ) {
    unitType = 'percentage'
  } else if (
    m.includes('latency') ||
    m.includes('p95') ||
    m.includes('p99') ||
    m.includes('p50') ||
    m.includes('duration') ||
    m.includes('response_time')
  ) {
    unitType = 'latency'
  } else if (
    m.includes('volume') ||
    m.includes('request') ||
    m.includes('traffic') ||
    m.includes('count') ||
    m.includes('throughput')
  ) {
    unitType = 'count'
  }

  let baselineText: string
  let observedText: string

  if (unitType === 'score') {
    baselineText = formatScorePair(baseNum)
    observedText = formatScorePair(obsNum)
  } else if (unitType === 'percentage') {
    const fmtPct = (v: number) => (Number.isFinite(v) ? `${Number(v.toFixed(2))}%` : '—')
    baselineText = fmtPct(baseNum)
    observedText = fmtPct(obsNum)
  } else if (unitType === 'latency') {
    const useSeconds =
      (Number.isFinite(baseNum) && Math.abs(baseNum) >= 1000) ||
      (Number.isFinite(obsNum) && Math.abs(obsNum) >= 1000)
    const fmtLat = (v: number) => {
      if (!Number.isFinite(v)) return '—'
      return useSeconds ? `${(v / 1000).toFixed(2)}s` : `${Number(v.toFixed(1))}ms`
    }
    baselineText = fmtLat(baseNum)
    observedText = fmtLat(obsNum)
  } else if (unitType === 'count') {
    const fmtCount = (v: number) =>
      Number.isFinite(v) ? `${Math.round(v).toLocaleString()} reqs` : '—'
    baselineText = fmtCount(baseNum)
    observedText = fmtCount(obsNum)
  } else {
    const fmtNum = (v: number) => (Number.isFinite(v) ? String(Number(v.toFixed(2))) : '—')
    baselineText = fmtNum(baseNum)
    observedText = fmtNum(obsNum)
  }

  return {
    unitType,
    metricLabel: metricRaw || 'Metric',
    baselineText,
    observedText,
    scoreText,
  }
}

export interface ExplorerChartPoint {
  timestamp: string
  requests: number
  hasObservations: boolean
  p95LatencyPlot: number | null
  p50LatencyPlot: number | null
  avgLatencyPlot: number | null
  errorRatePlot: number | null
}

/**
 * Prepares API Explorer time-series points preserving original timestamps
 * while keeping empty observation buckets (requests === 0) null for latency/error
 * curves instead of fabricating misleading 0ms measurements.
 */
export function prepareExplorerChartSeries(metrics: MetricWindow[]): ExplorerChartPoint[] {
  if (!Array.isArray(metrics)) return []
  return metrics.map((m) => {
    const reqs = Number.isFinite(m.requests) ? Math.max(0, m.requests) : 0
    const hasObservations = reqs > 0
    return {
      timestamp: m.timestamp,
      requests: reqs,
      hasObservations,
      p95LatencyPlot: hasObservations && Number.isFinite(m.p95Latency) ? m.p95Latency : null,
      p50LatencyPlot: hasObservations && Number.isFinite(m.p50Latency) ? m.p50Latency : null,
      avgLatencyPlot: hasObservations && Number.isFinite(m.avgLatency) ? m.avgLatency : null,
      errorRatePlot: hasObservations && Number.isFinite(m.errorRate) ? m.errorRate : null,
    }
  })
}

export function getLocalTimeZoneLabel(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local'
  } catch {
    return 'Local'
  }
}
