import type { Incident } from '@/types'

export interface IncidentListMeta {
  total: number
  criticalActive: number
  criticalTotal: number
  openCount: number
  acknowledgedCount: number
  investigatingCount: number
  resolvedCount: number
  inWindowCount: number
  carriedOverActiveCount: number
  timeRange: string
  environment: string
  policy: string
  mlStatus?: {
    isActive: boolean
    status: string
    modelName: string
    modelVersion: string
    algorithm?: string
    activeDetector: string
    fallbackDetector: string
    detectorMode: string
  }
}

export interface IncidentFilterState {
  search: string
  severityFilter: string
  statusFilter: string
}

export interface IncidentSummaryStats {
  total: number
  criticalActive: number
  criticalTotal: number
  openCount: number
  acknowledgedCount: number
  investigatingCount: number
  resolvedCount: number
}

/**
 * Parses a time range slug ('1h', '6h', '24h', '7d', '30d') into milliseconds.
 * Returns null when unbounded ('all' or unrecognized).
 */
export function getTimeRangeDurationMs(timeRange?: string): number | null {
  const hoursMap: Record<string, number> = {
    '1h': 1,
    '6h': 6,
    '12h': 12,
    '24h': 24,
    '7d': 168,
    '30d': 720,
  }
  if (!timeRange) return null
  const hours = hoursMap[timeRange.toLowerCase()]
  return typeof hours === 'number' ? hours * 3600 * 1000 : null
}

/**
 * Determines whether an unresolved incident stays visible outside the selected historical window.
 */
export function isCarriedOverActiveIncident(
  incident: Pick<Incident, 'status' | 'lastOccurred'>,
  timeRange?: string,
  nowMs = Date.now(),
): boolean {
  if (incident.status === 'resolved') return false
  const durationMs = getTimeRangeDurationMs(timeRange)
  if (!durationMs) return false
  const occurredMs = new Date(incident.lastOccurred).getTime()
  if (Number.isNaN(occurredMs)) return false
  return occurredMs < nowMs - durationMs
}

/**
 * Filters incidents locally across search text, severity, and lifecycle status
 * using the same field coverage as backend IncidentListView.
 */
export function filterIncidents(
  incidents: Incident[],
  filters: IncidentFilterState,
): Incident[] {
  const q = filters.search.trim().toLowerCase()
  return incidents.filter((inc) => {
    if (q) {
      const hitTitle = inc.title.toLowerCase().includes(q)
      const hitEndpoint = inc.endpoint.toLowerCase().includes(q)
      const hitDesc = inc.description.toLowerCase().includes(q)
      const hitMethod = inc.method.toLowerCase().includes(q)
      const hitId = inc.id.toLowerCase().includes(q)
      const hitAssignee =
        (inc.assignee?.name.toLowerCase().includes(q) ?? false) ||
        (inc.assignee?.email.toLowerCase().includes(q) ?? false)
      if (!hitTitle && !hitEndpoint && !hitDesc && !hitMethod && !hitId && !hitAssignee) {
        return false
      }
    }
    if (filters.severityFilter !== 'all' && inc.severity !== filters.severityFilter) {
      return false
    }
    if (filters.statusFilter !== 'all' && inc.status !== filters.statusFilter) {
      return false
    }
    return true
  })
}

/**
 * Computes non-overlapping status and active severity summary counts from incidents.
 * Active critical incidents exclude already-resolved critical tickets so counts remain accurate.
 */
export function computeIncidentSummary(incidents: Incident[]): IncidentSummaryStats {
  let criticalActive = 0
  let criticalTotal = 0
  let openCount = 0
  let acknowledgedCount = 0
  let investigatingCount = 0
  let resolvedCount = 0

  for (const inc of incidents) {
    if (inc.severity === 'critical') {
      criticalTotal += 1
      if (inc.status !== 'resolved') {
        criticalActive += 1
      }
    }
    if (inc.status === 'open') openCount += 1
    else if (inc.status === 'acknowledged') acknowledgedCount += 1
    else if (inc.status === 'investigating') investigatingCount += 1
    else if (inc.status === 'resolved') resolvedCount += 1
  }

  return {
    total: incidents.length,
    criticalActive,
    criticalTotal,
    openCount,
    acknowledgedCount,
    investigatingCount,
    resolvedCount,
  }
}

export function formatAnomalyMetricValue(metric: string, value: number): string {
  const m = metric.toLowerCase()
  if (m.includes('latency')) return `${value} ms`
  if (m.includes('error')) return `${value}%`
  if (m.includes('volume') || m.includes('traffic')) return `${value} req/m`
  return String(value)
}

export function formatDetectorBadgeText(detectorSource?: string): {
  label: string
  isML: boolean
  isHybrid: boolean
} {
  if (detectorSource === 'cp-hybrid-detector-v1.0') {
    return { label: 'Hybrid (ML + Rules)', isML: true, isHybrid: true }
  }
  if (detectorSource === 'cp-isolation-forest-v1.0') {
    return { label: 'Isolation Forest ML', isML: true, isHybrid: false }
  }
  return { label: detectorSource || 'cp-rule-detector-v1.0', isML: false, isHybrid: false }
}

export function canUserMutateIncidents(role?: string | null): boolean {
  if (!role) return true
  return role.toLowerCase() !== 'viewer'
}
