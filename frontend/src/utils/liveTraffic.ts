import type { TelemetryEvent } from '@/types'

export const MAX_BUFFER_SIZE = 100
export const MAX_API_FETCH_LIMIT = 200

export interface FreshnessThresholds {
  /** Telemetry newer than this threshold is considered actively Receiving (seconds). */
  receivingMaxAgeSeconds: number
  /** Telemetry older than receivingMaxAgeSeconds up to this limit is Connected / Waiting (seconds). */
  connectedMaxAgeSeconds: number
}

function readEnvSeconds(key: string, fallback: number): number {
  const envObj = (import.meta as unknown as { env?: Record<string, string | undefined> })?.env
  const raw = envObj?.[key]
  if (!raw) return fallback
  const parsed = Number(raw)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

export const DEFAULT_FRESHNESS_THRESHOLDS: FreshnessThresholds = {
  receivingMaxAgeSeconds: readEnvSeconds('VITE_TELEMETRY_RECEIVING_MAX_AGE_SECONDS', 30),
  connectedMaxAgeSeconds: readEnvSeconds('VITE_TELEMETRY_CONNECTED_MAX_AGE_SECONDS', 900),
}

export type TelemetryFreshnessKind =
  | 'receiving'
  | 'connected_waiting'
  | 'stale'
  | 'disconnected'
  | 'paused'
  | 'connecting'
  | 'demo'

export interface TelemetryFreshnessState {
  kind: TelemetryFreshnessKind
  badgeText: string
  activityText: string
  sdkBadgeText: string
  dotClass: string
  sdkConnected: boolean
  isStale: boolean
  isActivelyStreaming: boolean
  ageSeconds: number | null
}

/**
 * Computes deterministic, non-contradictory freshness states from server-aligned timestamps
 * and configurable thresholds (`receivingMaxAgeSeconds`, `connectedMaxAgeSeconds`).
 * Guarantee: `Last Telemetry: 15 minutes ago` (> 30s) can NEVER report `Receiving Telemetry`.
 */
export function computeTelemetryFreshnessState(params: {
  demoMode: boolean
  isLive: boolean
  loading: boolean
  eventCount: number
  backendError: string | null
  overallLastSeen: string | null
  serverTime?: string | null
  reportedAgeSeconds?: number | null
  thresholds?: FreshnessThresholds
}): TelemetryFreshnessState {
  const thresholds = params.thresholds ?? DEFAULT_FRESHNESS_THRESHOLDS

  if (params.demoMode) {
    return {
      kind: 'demo',
      badgeText: params.isLive ? 'Demo Mode' : 'Paused (Demo)',
      activityText: params.isLive ? 'Demo Simulation Active' : 'Demo Paused',
      sdkBadgeText: 'Demo SDK',
      dotClass: params.isLive ? 'bg-amber-400 animate-pulse' : 'bg-cp-text-secondary',
      sdkConnected: false,
      isStale: false,
      isActivelyStreaming: params.isLive,
      ageSeconds: 0,
    }
  }

  if (params.backendError) {
    return {
      kind: 'disconnected',
      badgeText: 'Disconnected',
      activityText: 'Backend Unavailable',
      sdkBadgeText: 'SDK Status Unknown',
      dotClass: 'bg-cp-critical',
      sdkConnected: false,
      isStale: false,
      isActivelyStreaming: false,
      ageSeconds: null,
    }
  }

  if (params.loading && params.eventCount === 0 && !params.overallLastSeen) {
    return {
      kind: 'connecting',
      badgeText: 'Connecting',
      activityText: 'Connecting to Telemetry...',
      sdkBadgeText: 'Checking SDK...',
      dotClass: 'bg-amber-400 animate-pulse',
      sdkConnected: false,
      isStale: false,
      isActivelyStreaming: false,
      ageSeconds: null,
    }
  }

  let ageSeconds: number | null = null
  if (typeof params.reportedAgeSeconds === 'number' && Number.isFinite(params.reportedAgeSeconds)) {
    ageSeconds = Math.max(0, Math.round(params.reportedAgeSeconds))
  } else if (params.overallLastSeen) {
    const refNow = params.serverTime ? new Date(params.serverTime).getTime() : Date.now()
    const lastMs = new Date(params.overallLastSeen).getTime()
    if (!Number.isNaN(refNow) && !Number.isNaN(lastMs)) {
      ageSeconds = Math.max(0, Math.round((refNow - lastMs) / 1000))
    }
  }

  if (!params.overallLastSeen || ageSeconds === null) {
    return {
      kind: 'disconnected',
      badgeText: params.isLive ? 'SDK Disconnected' : 'Paused',
      activityText: params.isLive ? 'Waiting for First Telemetry' : 'Stream Paused',
      sdkBadgeText: 'SDK Disconnected',
      dotClass: 'bg-zinc-500',
      sdkConnected: false,
      isStale: false,
      isActivelyStreaming: false,
      ageSeconds: null,
    }
  }

  const withinReceiving = ageSeconds <= thresholds.receivingMaxAgeSeconds
  const withinConnected = ageSeconds <= thresholds.connectedMaxAgeSeconds

  if (!params.isLive) {
    return {
      kind: 'paused',
      badgeText: 'Paused',
      activityText: 'Stream Paused (SDK continues)',
      sdkBadgeText: withinConnected ? 'SDK Connected' : 'SDK Stale',
      dotClass: 'bg-cp-text-secondary',
      sdkConnected: withinConnected,
      isStale: !withinConnected,
      isActivelyStreaming: false,
      ageSeconds,
    }
  }

  if (withinReceiving) {
    return {
      kind: 'receiving',
      badgeText: 'Receiving',
      activityText: 'Receiving Telemetry',
      sdkBadgeText: 'SDK Connected',
      dotClass: 'bg-cp-healthy animate-pulse',
      sdkConnected: true,
      isStale: false,
      isActivelyStreaming: true,
      ageSeconds,
    }
  }

  if (withinConnected) {
    return {
      kind: 'connected_waiting',
      badgeText: 'Connected / Waiting',
      activityText: 'Connected / Waiting for Telemetry',
      sdkBadgeText: 'SDK Connected',
      dotClass: 'bg-blue-400 animate-pulse',
      sdkConnected: true,
      isStale: false,
      isActivelyStreaming: false,
      ageSeconds,
    }
  }

  return {
    kind: 'stale',
    badgeText: 'Stale',
    activityText: 'Telemetry Stale (Waiting)',
    sdkBadgeText: 'SDK Stale',
    dotClass: 'bg-amber-400',
    sdkConnected: false,
    isStale: true,
    isActivelyStreaming: false,
    ageSeconds,
  }
}

export interface ActiveTrafficFilters {
  search: string
  methodFilter: string
  statusFilter: string
  environmentFilter: string
}

export interface BufferKPIs {
  bufferedCount: number
  appCount: number
  optionsCount: number
  avgLatencyMs: number
  serverErrors5xx: number
  clientErrors4xx: number
}

/**
 * Merges incoming live telemetry events into the existing rolling buffer,
 * strictly deduplicating by event id, sorting newest-first, and bounding to capacity.
 */
export function mergeStreamEvents(
  incoming: TelemetryEvent[],
  existing: TelemetryEvent[],
  maxBuffer = MAX_BUFFER_SIZE,
): TelemetryEvent[] {
  const byId = new Map<string, TelemetryEvent>()
  for (const ev of existing) {
    byId.set(ev.id, ev)
  }
  for (const ev of incoming) {
    byId.set(ev.id, ev)
  }

  return Array.from(byId.values())
    .sort((a, b) => {
      const tDiff = new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
      if (tDiff !== 0) return tDiff
      const cA = a.createdAt ? new Date(a.createdAt).getTime() : 0
      const cB = b.createdAt ? new Date(b.createdAt).getTime() : 0
      if (cB !== cA) return cB - cA
      return b.id.localeCompare(a.id)
    })
    .slice(0, maxBuffer)
}

/**
 * Evaluates whether a telemetry event satisfies all active frontend/table filters.
 */
export function matchesActiveFilters(
  ev: TelemetryEvent,
  filters: ActiveTrafficFilters,
): boolean {
  if (filters.search) {
    const q = filters.search.toLowerCase()
    const pathHit = ev.endpoint.toLowerCase().includes(q)
    const rawHit = ev.rawPath?.toLowerCase().includes(q) ?? false
    const errHit = ev.error?.toLowerCase().includes(q) ?? false
    const methodHit = ev.method.toLowerCase().includes(q)
    if (!pathHit && !rawHit && !errHit && !methodHit) return false
  }
  if (filters.methodFilter !== 'all' && ev.method !== filters.methodFilter) {
    return false
  }
  if (filters.environmentFilter !== 'all' && ev.environment !== filters.environmentFilter) {
    return false
  }
  if (filters.statusFilter !== 'all') {
    const codeStr = ev.statusCode.toString()
    if (filters.statusFilter === '2xx' && !codeStr.startsWith('2')) return false
    if (filters.statusFilter === '3xx' && !codeStr.startsWith('3')) return false
    if (filters.statusFilter === '4xx' && !codeStr.startsWith('4')) return false
    if (filters.statusFilter === '5xx' && !codeStr.startsWith('5')) return false
  }
  return true
}

/**
 * Computes Live Traffic KPI cards from matching buffered events.
 * Strictly excludes CORS OPTIONS preflight requests from application average latency
 * while tracking their count separately.
 */
export function computeBufferKPIs(events: TelemetryEvent[]): BufferKPIs {
  const appEvents = events.filter((e) => e.method !== 'OPTIONS')
  const optionsCount = events.length - appEvents.length
  const serverErrors5xx = events.filter((e) => e.statusCode >= 500).length
  const clientErrors4xx = events.filter((e) => e.statusCode >= 400 && e.statusCode < 500).length
  const avgLatencyMs =
    appEvents.length > 0
      ? Math.round((appEvents.reduce((acc, e) => acc + e.responseTime, 0) / appEvents.length) * 10) / 10
      : 0

  return {
    bufferedCount: events.length,
    appCount: appEvents.length,
    optionsCount,
    avgLatencyMs,
    serverErrors5xx,
    clientErrors4xx,
  }
}

/**
 * Computes a safe incremental polling cursor (`sinceCreated`).
 * Never dips prior to an explicit Clear Buffer watermark.
 */
export function computeIncrementalSinceCreated(
  clearedAfterCreatedAt: string | null,
  highWaterCreatedAt: string | null,
  overlapMs = 5000,
): string | undefined {
  const clearedMs = clearedAfterCreatedAt ? new Date(clearedAfterCreatedAt).getTime() : NaN
  const highWaterMs = highWaterCreatedAt ? new Date(highWaterCreatedAt).getTime() : NaN

  if (!Number.isNaN(clearedMs) && !Number.isNaN(highWaterMs)) {
    const overlapped = highWaterMs - overlapMs
    return new Date(Math.max(clearedMs, overlapped)).toISOString()
  }
  if (!Number.isNaN(clearedMs)) {
    return new Date(clearedMs).toISOString()
  }
  if (!Number.isNaN(highWaterMs)) {
    return new Date(highWaterMs - overlapMs).toISOString()
  }
  return undefined
}

/**
 * Formats average latency without conflating missing/zero application observations
 * with a genuine 0 ms latency measurement.
 */
export function formatAvgLatencyDisplay(avgLatencyMs: number, appCount: number): string {
  if (!Number.isFinite(appCount) || appCount <= 0) {
    return '—'
  }
  if (!Number.isFinite(avgLatencyMs)) {
    return '—'
  }
  return `${avgLatencyMs} ms`
}

/**
 * Condenses a multi-line or verbose error string into a clean single-line row summary
 * so the table row never duplicates the full expanded error block.
 */
export function summarizeEventError(
  error?: string | null,
  maxLength = 96,
): { summary: string; isTruncated: boolean } {
  const normalized = (error || '').replace(/\s+/g, ' ').trim()
  if (!normalized) {
    return { summary: '', isTruncated: false }
  }
  if (normalized.length <= maxLength) {
    return { summary: normalized, isTruncated: false }
  }
  return {
    summary: `${normalized.slice(0, Math.max(12, maxLength - 3)).trimEnd()}...`,
    isTruncated: true,
  }
}
