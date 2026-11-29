import type { Anomaly, AnomalySeverity } from '../types/index.ts'

export interface ClientAnomalyFilters {
  severity?: AnomalySeverity | 'all'
  status?: Anomaly['status'] | 'all'
  detectorSource?: string | 'all'
  projectId?: string
  environment?: string
  timeRange?: string
  endpointId?: string
  search?: string
}

const RANGE_MS: Record<string, number> = {
  '1h': 1 * 3600 * 1000,
  '6h': 6 * 3600 * 1000,
  '12h': 12 * 3600 * 1000,
  '24h': 24 * 3600 * 1000,
  '7d': 7 * 24 * 3600 * 1000,
  '30d': 30 * 24 * 3600 * 1000,
}

export function getTimeRangeCutoffMs(timeRange?: string, nowMs: number = Date.now()): number | null {
  if (!timeRange) return null
  const key = timeRange.trim().toLowerCase()
  if (key === 'all') return null
  const delta = RANGE_MS[key]
  return delta ? nowMs - delta : null
}

export function filterAnomaliesLocal(
  items: Anomaly[],
  filters?: ClientAnomalyFilters,
  nowMs: number = Date.now()
): Anomaly[] {
  let result = [...items]
  const cutoff = getTimeRangeCutoffMs(filters?.timeRange, nowMs)
  if (cutoff !== null) {
    result = result.filter((a) => {
      const ts = new Date(a.detectedAt).getTime()
      return Number.isFinite(ts) && ts >= cutoff && ts <= nowMs + 60_000
    })
  }
  if (filters?.severity && filters.severity !== 'all') {
    result = result.filter((a) => a.severity === filters.severity)
  }
  if (filters?.status && filters.status !== 'all') {
    result = result.filter((a) => a.status === filters.status)
  }
  if (filters?.detectorSource && filters.detectorSource !== 'all') {
    const target = filters.detectorSource.trim().toLowerCase()
    result = result.filter((a) => {
      const src = (a.detectorSource || a.modelVersion || '').toLowerCase()
      if (target === 'rule') return src === 'cp-rule-detector-v1.0'
      if (target === 'ml') return src === 'cp-isolation-forest-v1.0'
      if (target === 'hybrid') return src === 'cp-hybrid-detector-v1.0'
      return src === target
    })
  }
  if (filters?.projectId && filters.projectId !== 'all') {
    result = result.filter((a) => a.projectId === filters.projectId)
  }
  if (filters?.environment && filters.environment !== 'all') {
    const envTarget = filters.environment.trim().toLowerCase()
    result = result.filter((a) => !a.environment || a.environment.toLowerCase() === envTarget)
  }
  if (filters?.endpointId && filters.endpointId !== 'all') {
    result = result.filter((a) => a.endpointId === filters.endpointId || a.endpoint === filters.endpointId)
  }
  if (filters?.search && filters.search.trim()) {
    const search = filters.search.trim().toLowerCase()
    result = result.filter(
      (a) =>
        a.endpoint.toLowerCase().includes(search) ||
        a.description.toLowerCase().includes(search) ||
        a.metric.toLowerCase().includes(search) ||
        a.modelVersion.toLowerCase().includes(search)
    )
  }
  result.sort((a, b) => new Date(b.detectedAt).getTime() - new Date(a.detectedAt).getTime())
  return result
}

export function summarizeAnomalyReviewState(items: Anomaly[]) {
  const total = items.length
  let unreviewed = 0
  let confirmed = 0
  let falsePositive = 0
  let investigating = 0
  let expectedBehavior = 0

  for (const item of items) {
    const rs = item.reviewStatus || (item.status === 'false_positive' ? 'false_positive' : 'unreviewed')
    if (rs === 'false_positive') {
      falsePositive += 1
    } else if (rs === 'confirmed_anomaly') {
      confirmed += 1
    } else if (rs === 'needs_investigation') {
      investigating += 1
    } else if (rs === 'expected_behavior') {
      expectedBehavior += 1
    } else {
      unreviewed += 1
    }
  }

  const reviewed = confirmed + falsePositive + investigating + expectedBehavior
  const falsePositiveRate = reviewed > 0 ? Math.round((falsePositive / reviewed) * 10000) / 100 : null

  return {
    total,
    reviewed,
    unreviewed,
    confirmed,
    falsePositive,
    investigating,
    expectedBehavior,
    falsePositiveRate,
  }
}
