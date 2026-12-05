import { useState, useEffect, useRef, useCallback, useMemo, Fragment } from 'react'
import { Link } from 'react-router-dom'
import {
  Radio,
  Play,
  Pause,
  Trash2,
  AlertTriangle,
  RefreshCw,
  Wifi,
  WifiOff,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ShieldCheck,
  Clock,
  RotateCcw,
  Database,
  Info,
} from 'lucide-react'
import { motion, AnimatePresence } from 'framer-motion'
import { telemetryService, type LiveTrafficMeta } from '@/services/telemetryService'
import { isDemoModeActive } from '@/services/api'
import type { TelemetryEvent } from '@/types'
import { MethodBadge } from '@/components/shared/MethodBadge'
import { SearchInput } from '@/components/shared/SearchInput'
import { DateRangePicker } from '@/components/shared/DateRangePicker'
import { ConfirmDialog } from '@/components/shared/ConfirmDialog'
import {
  formatNumber,
  formatRelativeTime,
  formatTimestamp,
  formatUtcTimestamp,
} from '@/utils/helpers'
import { useAppStore } from '@/store/appStore'
import { cn } from '@/utils/cn'
import {
  MAX_BUFFER_SIZE,
  MAX_API_FETCH_LIMIT,
  DEFAULT_FRESHNESS_THRESHOLDS,
  mergeStreamEvents,
  matchesActiveFilters,
  computeBufferKPIs,
  computeIncrementalSinceCreated,
  computeTelemetryFreshnessState,
  formatAvgLatencyDisplay,
  summarizeEventError,
} from '@/utils/liveTraffic'

const POLL_INTERVAL_MS = 3000
const LONG_ERROR_THRESHOLD = 240
type TrafficPageSize = 25 | 50 | 100

function formatEventTime(isoTs: string): string {
  const dt = new Date(isoTs)
  if (Number.isNaN(dt.getTime())) return isoTs
  const now = new Date()
  const sameDay =
    dt.getFullYear() === now.getFullYear() &&
    dt.getMonth() === now.getMonth() &&
    dt.getDate() === now.getDate()

  if (sameDay) {
    return dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  }
  return dt.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

function getLocalTzLabel(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local'
  } catch {
    return 'Local'
  }
}

export function LiveTrafficPage() {
  const demoMode = isDemoModeActive()
  const currentProject = useAppStore((s) => s.currentProject)
  const currentEnvironment = useAppStore((s) => s.currentEnvironment)
  const setGlobalEnvironment = useAppStore((s) => s.setEnvironment)
  const timeRange = useAppStore((s) => s.timeRange)
  const setTimeRange = useAppStore((s) => s.setTimeRange)
  const projects = useAppStore((s) => s.projects)
  const addToast = useAppStore((s) => s.addToast)

  const [events, setEvents] = useState<TelemetryEvent[]>([])
  const [meta, setMeta] = useState<LiveTrafficMeta | null>(null)
  const [isLive, setIsLive] = useState(true)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [backendError, setBackendError] = useState<string | null>(null)
  const [bufferCleared, setBufferCleared] = useState(false)
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false)
  const [expandedEventId, setExpandedEventId] = useState<string | null>(null)
  const [expandedLongErrorIds, setExpandedLongErrorIds] = useState<Record<string, boolean>>({})
  const [nowTickMs, setNowTickMs] = useState<number>(() => Date.now())

  const [search, setSearch] = useState('')
  const [methodFilter, setMethodFilter] = useState<string>('all')
  const [statusFilter, setStatusFilter] = useState<string>('all')
  const [environmentFilter, setEnvironmentFilter] = useState<string>(currentEnvironment || 'all')

  const [fetchLimit, setFetchLimit] = useState<number>(MAX_BUFFER_SIZE)
  const [pageSize, setPageSize] = useState<TrafficPageSize>(25)
  const [currentPage, setCurrentPage] = useState<number>(1)

  const intervalRef = useRef<number | null>(null)
  const fullAbortRef = useRef<AbortController | null>(null)
  const pollAbortRef = useRef<AbortController | null>(null)
  const requestSeqRef = useRef(0)
  const inFlightPollRef = useRef(false)
  const isLiveRef = useRef(isLive)
  const fetchLimitRef = useRef(fetchLimit)
  const seenEventIdsRef = useRef<Set<string>>(new Set())
  const clearedAfterCreatedAtRef = useRef<string | null>(null)
  const highWaterCreatedAtRef = useRef<string | null>(null)
  const lastServerTimeRef = useRef<string | null>(null)
  const lastMetaSyncClientMsRef = useRef<number | null>(null)
  const hadBackendErrorRef = useRef(false)
  const wasLiveRef = useRef(isLive)

  const localTz = useMemo(() => getLocalTzLabel(), [])

  useEffect(() => {
    isLiveRef.current = isLive
  }, [isLive])

  useEffect(() => {
    fetchLimitRef.current = fetchLimit
  }, [fetchLimit])

  // Keep page environment filter synchronized when Topbar project/environment changes
  useEffect(() => {
    setEnvironmentFilter(currentEnvironment)
  }, [currentEnvironment])

  // Periodic local clock tick keeps relative freshness age accurate even when paused
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowTickMs(Date.now())
    }, 5000)
    return () => clearInterval(timer)
  }, [])

  const activeProject = projects.find((p) => p.id === currentProject || p.slug === currentProject)

  const handleEnvironmentChange = (nextEnv: string) => {
    setEnvironmentFilter(nextEnv)
    if (nextEnv === 'production' || nextEnv === 'staging' || nextEnv === 'development') {
      setGlobalEnvironment(nextEnv)
    }
  }

  const updateHighWaterMarks = useCallback((incomingEvents: TelemetryEvent[], serverTime?: string) => {
    lastMetaSyncClientMsRef.current = Date.now()
    if (serverTime) {
      lastServerTimeRef.current = serverTime
    }
    let newestCreatedMs = highWaterCreatedAtRef.current
      ? new Date(highWaterCreatedAtRef.current).getTime()
      : 0

    for (const ev of incomingEvents) {
      const candidate = ev.createdAt || ev.timestamp
      if (candidate) {
        const ms = new Date(candidate).getTime()
        if (!Number.isNaN(ms) && ms > newestCreatedMs) {
          newestCreatedMs = ms
          highWaterCreatedAtRef.current = candidate
        }
      }
    }
  }, [])

  // Full fetch on initial mount or when query filters / window / project change.
  const fetchFullBuffer = useCallback(async () => {
    fullAbortRef.current?.abort()
    pollAbortRef.current?.abort()

    const controller = new AbortController()
    fullAbortRef.current = controller
    const seq = ++requestSeqRef.current

    // Prevent stale previous-window rows from masquerading as current results during load or failure.
    setLoading(true)
    setLoadingMore(false)
    setBackendError(null)
    setEvents([])
    setMeta(null)
    setExpandedEventId(null)
    setCurrentPage(1)
    setFetchLimit(MAX_BUFFER_SIZE)
    fetchLimitRef.current = MAX_BUFFER_SIZE
    clearedAfterCreatedAtRef.current = null
    highWaterCreatedAtRef.current = null
    seenEventIdsRef.current = new Set()
    setBufferCleared(false)

    try {
      const res = await telemetryService.getLiveTrafficStream({
        limit: MAX_BUFFER_SIZE,
        projectId: currentProject || undefined,
        environment: environmentFilter,
        timeRange,
        method: methodFilter,
        status: statusFilter,
        search,
        signal: controller.signal,
      })

      if (controller.signal.aborted || seq !== requestSeqRef.current) return

      const initialSlice = mergeStreamEvents(res.events, [], MAX_BUFFER_SIZE)
      seenEventIdsRef.current = new Set(initialSlice.map((e) => e.id))
      setEvents(initialSlice)
      setMeta(res.meta)
      setNowTickMs(Date.now())
      updateHighWaterMarks(initialSlice, res.meta.serverTime)

      if (hadBackendErrorRef.current) {
        hadBackendErrorRef.current = false
        addToast({
          type: 'success',
          title: 'Telemetry Stream Reconnected',
          message: 'Live Neon PostgreSQL connection restored.',
        })
      }
    } catch (err: any) {
      if (controller.signal.aborted || seq !== requestSeqRef.current) return
      hadBackendErrorRef.current = true
      setEvents([])
      setMeta(null)
      const detail =
        err?.response?.data?.message ||
        err?.response?.data?.detail ||
        err?.message ||
        'Unable to reach CrimsonPulse telemetry backend.'
      setBackendError(detail)
    } finally {
      if (!controller.signal.aborted && seq === requestSeqRef.current) {
        setLoading(false)
      }
    }
  }, [currentProject, environmentFilter, timeRange, methodFilter, statusFilter, search, updateHighWaterMarks, addToast])

  useEffect(() => {
    void fetchFullBuffer()
    return () => {
      fullAbortRef.current?.abort()
    }
  }, [fetchFullBuffer])

  // Load up to the backend endpoint ceiling (200 newest matching records) without duplicates
  const handleLoadMoreHistory = async () => {
    if (loading || loadingMore || demoMode) return
    fullAbortRef.current?.abort()
    const controller = new AbortController()
    fullAbortRef.current = controller
    const seq = ++requestSeqRef.current

    setLoadingMore(true)
    setBackendError(null)
    try {
      const res = await telemetryService.getLiveTrafficStream({
        limit: MAX_API_FETCH_LIMIT,
        projectId: currentProject || undefined,
        environment: environmentFilter,
        timeRange,
        method: methodFilter,
        status: statusFilter,
        search,
        signal: controller.signal,
      })
      if (controller.signal.aborted || seq !== requestSeqRef.current) return

      const nextCap = MAX_API_FETCH_LIMIT
      setFetchLimit(nextCap)
      fetchLimitRef.current = nextCap
      setEvents((prev) => {
        const merged = mergeStreamEvents(res.events, prev, nextCap)
        seenEventIdsRef.current = new Set(merged.map((e) => e.id))
        return merged
      })
      setMeta(res.meta)
      setBufferCleared(false)
      setNowTickMs(Date.now())
      updateHighWaterMarks(res.events, res.meta.serverTime)
    } catch (err: any) {
      if (controller.signal.aborted || seq !== requestSeqRef.current) return
      const detail =
        err?.response?.data?.message ||
        err?.response?.data?.detail ||
        err?.message ||
        'Failed to load additional matching events.'
      setBackendError(detail)
      addToast({
        type: 'error',
        title: 'Load More Failed',
        message: detail,
      })
    } finally {
      if (!controller.signal.aborted && seq === requestSeqRef.current) {
        setLoadingMore(false)
      }
    }
  }

  // Incremental poll without wiping buffer, duplicating events, or updating UI when paused
  const pollIncremental = useCallback(async () => {
    if (!isLiveRef.current || inFlightPollRef.current) return
    inFlightPollRef.current = true
    pollAbortRef.current?.abort()
    const controller = new AbortController()
    pollAbortRef.current = controller
    const seqAtStart = requestSeqRef.current

    try {
      if (demoMode) {
        const newEvent = telemetryService.generateLiveEvent(currentProject || undefined)
        if (!isLiveRef.current || controller.signal.aborted || seqAtStart !== requestSeqRef.current) return
        seenEventIdsRef.current.add(newEvent.id)
        setEvents((prev) => mergeStreamEvents([newEvent], prev, fetchLimitRef.current))
        setNowTickMs(Date.now())
        return
      }

      const sinceCreatedCursor = computeIncrementalSinceCreated(
        clearedAfterCreatedAtRef.current,
        highWaterCreatedAtRef.current,
        5000,
      )

      const res = await telemetryService.getLiveTrafficStream({
        limit: MAX_BUFFER_SIZE,
        projectId: currentProject || undefined,
        environment: environmentFilter,
        timeRange,
        method: methodFilter,
        status: statusFilter,
        search,
        sinceCreated: sinceCreatedCursor,
        signal: controller.signal,
      })

      if (!isLiveRef.current || controller.signal.aborted || seqAtStart !== requestSeqRef.current) return

      setMeta(res.meta)
      setBackendError(null)
      setNowTickMs(Date.now())
      updateHighWaterMarks(res.events, res.meta.serverTime)

      // Only treat genuinely unseen event IDs as newly arrived telemetry
      const unseenEvents = res.events.filter((ev) => !seenEventIdsRef.current.has(ev.id))
      if (unseenEvents.length > 0) {
        for (const ev of unseenEvents) {
          seenEventIdsRef.current.add(ev.id)
        }
        setBufferCleared(false)
        setEvents((prev) => mergeStreamEvents(unseenEvents, prev, fetchLimitRef.current))
      }

      if (hadBackendErrorRef.current) {
        hadBackendErrorRef.current = false
        addToast({
          type: 'success',
          title: 'Telemetry Stream Reconnected',
          message: 'Backend connection restored and live traffic polling resumed.',
        })
      }
    } catch (err: any) {
      if (!isLiveRef.current || controller.signal.aborted || seqAtStart !== requestSeqRef.current) return
      hadBackendErrorRef.current = true
      const detail =
        err?.response?.data?.message ||
        err?.response?.data?.detail ||
        err?.message ||
        'Unable to reach CrimsonPulse telemetry backend.'
      setBackendError(detail)
    } finally {
      inFlightPollRef.current = false
    }
  }, [
    demoMode,
    currentProject,
    environmentFilter,
    timeRange,
    methodFilter,
    statusFilter,
    search,
    updateHighWaterMarks,
    addToast,
  ])

  // Streaming interval lifecycle + immediate incremental poll upon Resume Stream
  useEffect(() => {
    const resumed = !wasLiveRef.current && isLive
    wasLiveRef.current = isLive

    if (!isLive) {
      if (intervalRef.current) {
        clearInterval(intervalRef.current)
        intervalRef.current = null
      }
      pollAbortRef.current?.abort()
      return
    }

    if (resumed) {
      void pollIncremental()
    }

    const intervalMs = demoMode ? 1800 : POLL_INTERVAL_MS
    intervalRef.current = window.setInterval(() => {
      void pollIncremental()
    }, intervalMs)

    return () => {
      if (intervalRef.current) {
        clearInterval(intervalRef.current)
        intervalRef.current = null
      }
      pollAbortRef.current?.abort()
    }
  }, [isLive, demoMode, pollIncremental])

  // Clear ONLY frontend in-memory buffer without deleting Neon PostgreSQL rows
  const confirmClearBuffer = () => {
    try {
      const cutoff = lastServerTimeRef.current || highWaterCreatedAtRef.current || new Date().toISOString()
      clearedAfterCreatedAtRef.current = cutoff
      highWaterCreatedAtRef.current = cutoff
      seenEventIdsRef.current = new Set()
      setEvents([])
      setExpandedEventId(null)
      setExpandedLongErrorIds({})
      setCurrentPage(1)
      setFetchLimit(MAX_BUFFER_SIZE)
      fetchLimitRef.current = MAX_BUFFER_SIZE
      setBufferCleared(true)
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Buffer Clear Error',
        message: err?.message || 'Unable to clear local event buffer.',
      })
    }
  }

  const resetFilters = () => {
    setSearch('')
    setStatusFilter('all')
    setMethodFilter('all')
    setEnvironmentFilter(currentEnvironment)
    setCurrentPage(1)
  }

  // Rolling live buffer slice (strictly bounded at MAX_BUFFER_SIZE = 100 for buffer KPI consistency)
  const rollingBufferSlice = useMemo(() => events.slice(0, MAX_BUFFER_SIZE), [events])

  const filteredBufferEvents = useMemo(
    () =>
      rollingBufferSlice.filter((ev) =>
        matchesActiveFilters(ev, { search, methodFilter, statusFilter, environmentFilter }),
      ),
    [rollingBufferSlice, search, methodFilter, statusFilter, environmentFilter],
  )

  // Table rows across all currently loaded events (up to MAX_BUFFER_SIZE or MAX_API_FETCH_LIMIT)
  const filteredEvents = useMemo(
    () =>
      events.filter((ev) =>
        matchesActiveFilters(ev, { search, methodFilter, statusFilter, environmentFilter }),
      ),
    [events, search, methodFilter, statusFilter, environmentFilter],
  )

  useEffect(() => {
    setCurrentPage(1)
  }, [search, methodFilter, statusFilter, environmentFilter, pageSize])

  const totalPages = useMemo(
    () => Math.max(1, Math.ceil(filteredEvents.length / pageSize)),
    [filteredEvents.length, pageSize],
  )
  const safeCurrentPage = Math.min(currentPage, totalPages)

  const paginatedEvents = useMemo(() => {
    const start = (safeCurrentPage - 1) * pageSize
    return filteredEvents.slice(start, start + pageSize)
  }, [filteredEvents, safeCurrentPage, pageSize])

  const startItem = filteredEvents.length === 0 ? 0 : (safeCurrentPage - 1) * pageSize + 1
  const endItem = Math.min(safeCurrentPage * pageSize, filteredEvents.length)

  // KPI calculations strictly scoped to the rolling 100-event buffer slice
  const {
    appCount,
    optionsCount,
    avgLatencyMs: avgResponse,
    serverErrors5xx,
    clientErrors4xx,
  } = useMemo(() => computeBufferKPIs(filteredBufferEvents), [filteredBufferEvents])

  const overallLastSeen = meta?.overallLastEventTimestamp || null
  const hasFiltersActive = Boolean(search || statusFilter !== 'all' || methodFilter !== 'all')
  const dbHasAppLatency = Boolean(meta && (meta.appRequests ?? 0) > 0)
  const canLoadMoreUpToLimit = Boolean(
    !demoMode &&
      !loading &&
      !backendError &&
      meta &&
      meta.totalMatching > events.length &&
      fetchLimit < MAX_API_FETCH_LIMIT,
  )
  const hitBackendLimit = Boolean(
    !demoMode &&
      meta &&
      meta.totalMatching > MAX_API_FETCH_LIMIT &&
      events.length >= MAX_API_FETCH_LIMIT,
  )

  // Compute server-synchronized age (advancing accurately between polls / while paused)
  const baseAge = meta?.sdkStatus?.ageSeconds
  const elapsedSinceSync =
    lastMetaSyncClientMsRef.current !== null
      ? Math.max(0, Math.floor((nowTickMs - lastMetaSyncClientMsRef.current) / 1000))
      : 0
  const effectiveAgeSeconds = typeof baseAge === 'number' ? baseAge + elapsedSinceSync : null

  const freshness = computeTelemetryFreshnessState({
    demoMode,
    isLive,
    loading,
    eventCount: events.length,
    backendError,
    overallLastSeen,
    serverTime: meta?.serverTime || null,
    reportedAgeSeconds: effectiveAgeSeconds,
    thresholds: DEFAULT_FRESHNESS_THRESHOLDS,
  })

  return (
    <>
      <div className="space-y-6 pb-12 min-w-0 w-full">
        {/* Header Row */}
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between min-w-0">
            <div className="flex flex-wrap items-center gap-3 min-w-0">
              <h1 className="text-2xl font-bold tracking-tight text-cp-text sm:text-3xl flex items-center gap-2.5">
                <Radio className="h-7 w-7 text-cp-crimson shrink-0" />
                <span>Live Traffic Stream</span>
              </h1>
              <div
                className="flex items-center gap-1.5 rounded-full bg-cp-elevated px-2.5 py-1 text-xs border border-cp-border shrink-0"
                title={
                  freshness.kind === 'stale'
                    ? 'Backend API reachable, but no SDK telemetry arrived in the last 15 minutes'
                    : freshness.activityText
                }
              >
                <span className={cn('h-2 w-2 rounded-full', freshness.dotClass)} />
                <span className="font-mono uppercase font-semibold text-cp-text">
                  {freshness.badgeText}
                </span>
              </div>
            </div>

            {/* Action Controls */}
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <span
                className="hidden md:inline-flex items-center gap-1.5 rounded-lg border border-cp-border bg-cp-secondary px-2.5 py-2 text-xs font-mono text-cp-text-secondary"
                title="Controlled by global Time Range selector in Topbar"
              >
                <Clock className="h-3.5 w-3.5 text-cp-crimson" />
                Window: <strong className="text-cp-text">{timeRange.toUpperCase()}</strong>
              </span>

              <DateRangePicker className="md:hidden" />

              <button
                type="button"
                onClick={() => void fetchFullBuffer()}
                disabled={loading || loadingMore}
                title="Reload latest matching events from Neon PostgreSQL"
                className="inline-flex items-center gap-1.5 rounded-lg border border-cp-border bg-cp-card px-3 py-2 text-xs font-medium text-cp-text-secondary hover:text-cp-text hover:bg-cp-elevated transition-colors disabled:opacity-50"
              >
                <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
                <span>Refresh</span>
              </button>

              <button
                type="button"
                onClick={() => setIsLive((prev) => !prev)}
                className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${
                  isLive
                    ? 'bg-cp-elevated border border-cp-border text-cp-text hover:bg-cp-border'
                    : 'bg-cp-crimson text-white hover:bg-cp-red'
                }`}
              >
                {isLive ? (
                  <>
                    <Pause className="h-3.5 w-3.5" /> Pause Stream
                  </>
                ) : (
                  <>
                    <Play className="h-3.5 w-3.5" /> Resume Stream
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => setClearConfirmOpen(true)}
                disabled={events.length === 0}
                className="inline-flex items-center gap-1.5 rounded-lg border border-cp-border bg-cp-card px-3 py-2 text-xs font-medium text-cp-text-secondary hover:text-cp-text hover:bg-cp-elevated transition-colors disabled:opacity-40"
                title="Clear in-memory buffer only (preserves Neon database records)"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Clear Buffer</span>
              </button>
            </div>
          </div>

          {/* Subtitle & Freshness Status Strip */}
          <div className="space-y-2">
            <p className="text-xs text-cp-text-secondary">
              {demoMode
                ? 'Demo telemetry simulation mode • Connect live backend for Neon PostgreSQL ingress'
                : `Real-time Neon PostgreSQL telemetry stream • ${activeProject ? activeProject.name : 'All Workspace Projects'}`}
            </p>

            {!demoMode && (
              <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
                <span
                  title="API server & Neon PostgreSQL reachability"
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5',
                    backendError
                      ? 'border-cp-critical/40 bg-cp-critical/10 text-cp-critical'
                      : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
                  )}
                >
                  {backendError ? <WifiOff className="h-3 w-3" /> : <Wifi className="h-3 w-3" />}
                  {backendError ? 'Backend Disconnected' : 'Backend Connected'}
                </span>

                <span
                  title={
                    meta?.sdkStatus?.message ||
                    'SDK telemetry ingress freshness (Connected <= 15m; Stale > 15m)'
                  }
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5',
                    freshness.sdkConnected
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                      : freshness.isStale
                        ? 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                        : 'border-cp-border bg-cp-secondary text-cp-text-secondary',
                  )}
                >
                  <span
                    className={cn(
                      'h-1.5 w-1.5 rounded-full',
                      freshness.sdkConnected
                        ? 'bg-emerald-400'
                        : freshness.isStale
                          ? 'bg-amber-400'
                          : 'bg-zinc-500',
                    )}
                  />
                  {freshness.sdkBadgeText}
                </span>

                <span
                  className="inline-flex items-center gap-1 rounded-md border border-cp-border bg-cp-secondary px-2 py-0.5 text-cp-text-secondary"
                  title={
                    overallLastSeen
                      ? `${formatTimestamp(overallLastSeen)} (${localTz}) · ${formatUtcTimestamp(overallLastSeen)}`
                      : 'No telemetry events recorded yet'
                  }
                >
                  <Clock className="h-3 w-3" />
                  Last Telemetry:{' '}
                  {overallLastSeen
                    ? `${formatRelativeTime(overallLastSeen)} (${formatTimestamp(overallLastSeen)})`
                    : 'None recorded'}
                </span>

                <span
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5',
                    freshness.kind === 'receiving'
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                      : freshness.kind === 'connected_waiting'
                        ? 'border-blue-500/30 bg-blue-500/10 text-blue-300'
                        : freshness.kind === 'stale'
                          ? 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                          : 'border-cp-border bg-cp-secondary text-cp-text-secondary',
                  )}
                >
                  <span className={cn('h-1.5 w-1.5 rounded-full', freshness.dotClass)} />
                  {freshness.activityText}
                </span>
              </div>
            )}

            {/* Clear Operational Note when Stale or Paused */}
            {!demoMode && !backendError && freshness.kind === 'stale' && overallLastSeen && (
              <p className="flex items-center gap-1.5 text-[11px] text-amber-300/90">
                <Info className="h-3.5 w-3.5 shrink-0" />
                <span>
                  Backend API is reachable, but no new SDK events have arrived since{' '}
                  <strong>{formatRelativeTime(overallLastSeen)}</strong> (&gt;15m ago). Status will
                  automatically transition to <strong>Receiving</strong> when fresh telemetry arrives.
                </span>
              </p>
            )}

            {!isLive && !backendError && (
              <div className="flex items-center gap-2 rounded-lg border border-cp-border bg-cp-secondary/70 px-3 py-2 text-xs text-cp-text-secondary">
                <Pause className="h-3.5 w-3.5 text-cp-crimson shrink-0" />
                <span>
                  Live UI stream polling is <strong>paused</strong>. SDK telemetry ingestion into Neon
                  PostgreSQL continues normally in the background; click <strong>Resume Stream</strong>{' '}
                  to resume updates without duplicates.
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Backend Error / Reconnecting Alert */}
        {backendError && (
          <div
            role="alert"
            className="rounded-xl border border-cp-critical/40 bg-cp-critical/10 px-4 py-3 text-xs text-cp-critical flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>
                <strong>Backend Error:</strong> {backendError}{' '}
                {events.length > 0 && 'Last loaded events retained while paused/reconnecting.'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => (events.length === 0 ? void fetchFullBuffer() : void pollIncremental())}
              className="inline-flex items-center gap-1.5 self-start sm:self-auto rounded-lg border border-cp-critical/40 bg-cp-bg/60 px-3 py-1 font-semibold hover:bg-cp-critical/20 transition-colors"
            >
              <RefreshCw className="h-3 w-3" /> Retry Now
            </button>
          </div>
        )}

        {/* Stale Window Notice when recent timeRange is empty while older Neon history exists */}
        {!loading &&
          !backendError &&
          !bufferCleared &&
          filteredEvents.length === 0 &&
          !hasFiltersActive &&
          overallLastSeen && (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div>
                No telemetry arrived in the selected{' '}
                <span className="font-mono font-bold uppercase">{timeRange}</span> window. Latest
                recorded telemetry was <strong>{formatRelativeTime(overallLastSeen)}</strong> (
                {formatTimestamp(overallLastSeen)}).
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {timeRange !== '24h' && (
                  <button
                    type="button"
                    onClick={() => setTimeRange('24h')}
                    className="rounded-md border border-amber-400/40 bg-cp-bg/50 px-2.5 py-1 font-mono hover:bg-amber-500/20"
                  >
                    View 24H
                  </button>
                )}
                {timeRange !== '30d' && (
                  <button
                    type="button"
                    onClick={() => setTimeRange('30d')}
                    className="rounded-md border border-amber-400/40 bg-cp-bg/50 px-2.5 py-1 font-mono hover:bg-amber-500/20"
                  >
                    View 30D
                  </button>
                )}
              </div>
            </div>
          )}

        {/* KPI Stats Strip: Clear separation between rolling <=100 live buffer vs DB window */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {/* Card 1: Buffer vs DB Volume */}
          <div className="rounded-xl border border-cp-border bg-cp-card p-4">
            <div className="flex items-center justify-between gap-1">
              <span className="text-xs text-cp-text-secondary uppercase">LIVE BUFFER (MAX 100)</span>
              <span
                className="cursor-help text-cp-text-secondary/70 hover:text-cp-text"
                title="The in-memory live stream buffer retains up to 100 latest events for instant KPIs; Neon PostgreSQL preserves complete historical traffic."
              >
                <Info className="h-3.5 w-3.5" />
              </span>
            </div>
            <div className="mt-1 text-xl font-bold font-mono text-cp-text">
              {filteredBufferEvents.length} / {MAX_BUFFER_SIZE}
            </div>
            <div className="mt-0.5 text-[10px] text-cp-text-secondary">
              {bufferCleared && filteredEvents.length === 0
                ? 'In-memory buffer cleared (Neon DB untouched)'
                : `${appCount} app · ${optionsCount} OPTIONS (in buffer)`}
            </div>
            {meta && (
              <div className="mt-1.5 border-t border-cp-border/50 pt-1 text-[10px] text-cp-text-secondary/90 font-mono">
                {timeRange.toUpperCase()} DB: {formatNumber(meta.totalMatching)} · All-time DB:{' '}
                {formatNumber(meta.totalHistorical ?? meta.totalMatching)}
              </div>
            )}
          </div>

          {/* Card 2: Buffer Avg Latency vs Window DB Avg Latency */}
          <div className="rounded-xl border border-cp-border bg-cp-card p-4">
            <div className="flex items-center justify-between gap-1">
              <span className="text-xs text-cp-text-secondary uppercase">
                BUFFER AVG LATENCY (≤100)
              </span>
              <span
                className="cursor-help text-cp-text-secondary/70 hover:text-cp-text"
                title="Arithmetic mean of non-OPTIONS requests in the rolling 100-event buffer. Compared separately below against the SQL average across all matching database rows in the active window."
              >
                <Info className="h-3.5 w-3.5" />
              </span>
            </div>
            <div
              className={cn(
                'mt-1 text-xl font-bold font-mono',
                appCount === 0
                  ? 'text-cp-text-secondary'
                  : avgResponse > 800
                    ? 'text-cp-critical'
                    : avgResponse > 300
                      ? 'text-cp-warning'
                      : 'text-cp-healthy',
              )}
            >
              {formatAvgLatencyDisplay(avgResponse, appCount)}
            </div>
            <div
              className={cn(
                'mt-0.5 text-[10px]',
                appCount === 0
                  ? 'text-cp-text-secondary'
                  : avgResponse > 800
                    ? 'text-cp-critical'
                    : avgResponse > 300
                      ? 'text-cp-warning'
                      : 'text-cp-healthy',
              )}
            >
              {appCount === 0
                ? optionsCount > 0
                  ? `Excludes ${optionsCount} OPTIONS preflights — no app latency samples`
                  : 'No requests observed — latency unavailable'
                : `${avgResponse > 800 ? 'Elevated' : avgResponse > 300 ? 'Moderate' : 'Nominal'} across ${appCount} buffered app reqs`}
            </div>
            {meta && (
              <div className="mt-1.5 border-t border-cp-border/50 pt-1 text-[10px] text-cp-text-secondary/90 font-mono">
                {timeRange.toUpperCase()} DB Avg ({formatNumber(meta.appRequests ?? 0)} app):{' '}
                {dbHasAppLatency ? `${meta.avgLatencyMs} ms` : '—'}
              </div>
            )}
          </div>

          {/* Card 3: 5xx */}
          <div className="rounded-xl border border-cp-border bg-cp-card p-4">
            <div className="text-xs text-cp-text-secondary uppercase">BUFFER 5XX FAULTS (≤100)</div>
            <div
              className={cn(
                'mt-1 text-xl font-bold font-mono',
                serverErrors5xx > 0 ? 'text-cp-critical' : 'text-cp-text',
              )}
            >
              {serverErrors5xx}
            </div>
            <div
              className={cn(
                'mt-0.5 text-[10px]',
                serverErrors5xx > 0 ? 'text-cp-critical' : 'text-cp-text-secondary',
              )}
            >
              {serverErrors5xx > 0
                ? `${serverErrors5xx} server faults in rolling buffer`
                : 'Zero server faults in rolling buffer'}
            </div>
            {meta && (
              <div className="mt-1.5 border-t border-cp-border/50 pt-1 text-[10px] text-cp-text-secondary/90 font-mono">
                {timeRange.toUpperCase()} DB 5xx: {formatNumber(meta.serverErrors5xx)} · All-time:{' '}
                {formatNumber(meta.historicalServerErrors5xx ?? meta.serverErrors5xx)}
              </div>
            )}
          </div>

          {/* Card 4: 4xx */}
          <div className="rounded-xl border border-cp-border bg-cp-card p-4">
            <div className="text-xs text-cp-text-secondary uppercase">BUFFER 4XX ERRORS (≤100)</div>
            <div
              className={cn(
                'mt-1 text-xl font-bold font-mono',
                clientErrors4xx > 0 ? 'text-cp-warning' : 'text-cp-text',
              )}
            >
              {clientErrors4xx}
            </div>
            <div className="mt-0.5 text-[10px] text-cp-text-secondary">
              {clientErrors4xx > 0
                ? `${clientErrors4xx} client errors in rolling buffer`
                : 'Zero client errors in rolling buffer'}
            </div>
            {meta && (
              <div className="mt-1.5 border-t border-cp-border/50 pt-1 text-[10px] text-cp-text-secondary/90 font-mono">
                {timeRange.toUpperCase()} DB 4xx: {formatNumber(meta.clientErrors4xx)} · All-time:{' '}
                {formatNumber(meta.historicalClientErrors4xx ?? meta.clientErrors4xx)}
              </div>
            )}
          </div>
        </div>

        {/* Filter Bar */}
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-1 flex-col sm:flex-row sm:items-center gap-3 flex-wrap">
            <SearchInput
              value={search}
              onChange={setSearch}
              placeholder="Filter by path, method, or error..."
              className="w-full sm:w-72"
            />

            <select
              aria-label="Filter by status code"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-xs text-cp-text focus:outline-none focus:border-cp-crimson"
            >
              <option value="all">All Status Codes</option>
              <option value="2xx">2xx Success</option>
              <option value="3xx">3xx Redirect</option>
              <option value="4xx">4xx Client Error</option>
              <option value="5xx">5xx Server Error</option>
            </select>

            <select
              aria-label="Filter by HTTP method"
              value={methodFilter}
              onChange={(e) => setMethodFilter(e.target.value)}
              className="rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-xs text-cp-text focus:outline-none focus:border-cp-crimson"
            >
              <option value="all">All Methods</option>
              <option value="GET">GET</option>
              <option value="POST">POST</option>
              <option value="PUT">PUT</option>
              <option value="PATCH">PATCH</option>
              <option value="DELETE">DELETE</option>
              <option value="OPTIONS">OPTIONS</option>
              <option value="HEAD">HEAD</option>
            </select>

            <select
              aria-label="Filter by environment"
              value={environmentFilter}
              onChange={(e) => handleEnvironmentChange(e.target.value)}
              className="rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-xs text-cp-text focus:outline-none focus:border-cp-crimson"
            >
              <option value="all">All Environments</option>
              <option value="production">Production</option>
              <option value="staging">Staging</option>
              <option value="development">Development</option>
            </select>

            {hasFiltersActive && (
              <button
                type="button"
                onClick={resetFilters}
                className="inline-flex items-center gap-1 rounded-lg border border-cp-border bg-cp-card px-2.5 py-2 text-xs text-cp-text-secondary hover:text-cp-text hover:bg-cp-elevated transition-colors"
              >
                <RotateCcw className="h-3 w-3" /> Reset
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5 text-xs text-cp-text-secondary font-mono">
            <span>
              Loaded {filteredEvents.length}
              {meta && meta.totalMatching > filteredEvents.length
                ? ` of ${formatNumber(meta.totalMatching)} matching in ${timeRange.toUpperCase()}`
                : ` matching`}
            </span>
            {canLoadMoreUpToLimit && (
              <button
                type="button"
                onClick={() => void handleLoadMoreHistory()}
                disabled={loadingMore}
                className="inline-flex items-center gap-1.5 rounded-lg border border-cp-border bg-cp-card px-2.5 py-1 text-[11px] font-sans font-medium text-cp-text hover:bg-cp-elevated transition-colors disabled:opacity-50"
              >
                <Database className="h-3 w-3 text-cp-crimson" />
                {loadingMore ? 'Loading...' : `Load up to ${MAX_API_FETCH_LIMIT}`}
              </button>
            )}
          </div>
        </div>

        {/* Honest Backend API Cap Notice when totalMatching > 200 */}
        {hitBackendLimit && meta && (
          <div className="flex items-center gap-2 rounded-lg border border-cp-border bg-cp-card px-3.5 py-2 text-xs text-cp-text-secondary">
            <Info className="h-4 w-4 shrink-0 text-cp-crimson" />
            <span>
              Showing up to the newest <strong>{MAX_API_FETCH_LIMIT}</strong> of{' '}
              <strong>{formatNumber(meta.totalMatching)}</strong> matching {timeRange.toUpperCase()}{' '}
              events (the current <code className="font-mono text-cp-text">/api/v1/traffic/</code>{' '}
              endpoint caps results at 200 without offset/cursor pagination). Narrow the time range
              or filters above to search older slices.
            </span>
          </div>
        )}

        {/* Live Table */}
        <div className="rounded-xl border border-cp-border bg-cp-card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs font-mono">
              <thead className="bg-cp-secondary/80 text-cp-text-secondary uppercase select-none border-b border-cp-border">
                <tr>
                  <th className="py-2.5 pl-4 pr-1 w-6" />
                  <th className="py-2.5 px-3">Time</th>
                  <th className="py-2.5 px-4">Method</th>
                  <th className="py-2.5 px-4">Endpoint</th>
                  <th className="py-2.5 px-4 text-center">Status</th>
                  <th className="py-2.5 px-4 text-right">Latency</th>
                  <th className="py-2.5 px-4 text-center">Environment</th>
                  <th className="py-2.5 px-4">SDK Version</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-cp-border/30">
                {loading && filteredEvents.length === 0 ? (
                  Array.from({ length: 6 }).map((_, idx) => (
                    <tr key={`skeleton-${idx}`} className="animate-pulse">
                      <td colSpan={8} className="py-3 px-4">
                        <div className="h-5 rounded bg-cp-elevated/70" />
                      </td>
                    </tr>
                  ))
                ) : filteredEvents.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-12 px-6 text-center font-sans">
                      {backendError ? (
                        <div className="space-y-2">
                          <p className="text-sm font-semibold text-cp-critical">
                            Backend Telemetry Unavailable
                          </p>
                          <p className="text-xs text-cp-text-secondary max-w-md mx-auto">
                            Could not load live traffic from Neon PostgreSQL ({backendError}).
                          </p>
                          <button
                            type="button"
                            onClick={() => void fetchFullBuffer()}
                            className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-cp-crimson px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-cp-red"
                          >
                            <RefreshCw className="h-3.5 w-3.5" /> Reconnect &amp; Reload
                          </button>
                        </div>
                      ) : bufferCleared ? (
                        <div className="space-y-2">
                          <p className="text-sm font-semibold text-cp-text">
                            In-Memory Buffer Cleared
                          </p>
                          <p className="text-xs text-cp-text-secondary max-w-md mx-auto">
                            Waiting for new incoming telemetry events. Historical telemetry in Neon
                            PostgreSQL was preserved.
                          </p>
                          <button
                            type="button"
                            onClick={() => void fetchFullBuffer()}
                            className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-cp-border bg-cp-secondary px-3.5 py-1.5 text-xs font-semibold text-cp-text hover:bg-cp-elevated"
                          >
                            <RotateCcw className="h-3.5 w-3.5" /> Load Recent History
                          </button>
                        </div>
                      ) : hasFiltersActive ? (
                        <div className="space-y-2">
                          <p className="text-sm font-semibold text-cp-text">
                            No Matching Telemetry Events
                          </p>
                          <p className="text-xs text-cp-text-secondary">
                            No requests in the selected {timeRange.toUpperCase()} window matched your
                            search, method, status, or environment filters.
                          </p>
                          <button
                            type="button"
                            onClick={resetFilters}
                            className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-cp-border bg-cp-secondary px-3.5 py-1.5 text-xs font-semibold text-cp-text hover:bg-cp-elevated"
                          >
                            <RotateCcw className="h-3.5 w-3.5" /> Reset Filters
                          </button>
                        </div>
                      ) : freshness.kind === 'disconnected' ? (
                        <div className="space-y-2">
                          <p className="text-sm font-semibold text-cp-text">
                            SDK Disconnected — No Telemetry Recorded
                          </p>
                          <p className="text-xs text-cp-text-secondary max-w-md mx-auto">
                            No telemetry events exist in Neon PostgreSQL for this project/environment
                            scope yet. Ensure <code className="text-cp-crimson">CrimsonPulseMiddleware</code>{' '}
                            is active and sending events.
                          </p>
                          <Link
                            to="/integrations"
                            className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-cp-border bg-cp-secondary px-3.5 py-1.5 text-xs font-semibold text-cp-text hover:bg-cp-elevated"
                          >
                            Inspect SDK Setup
                          </Link>
                        </div>
                      ) : (
                        <div className="space-y-2">
                          <p className="text-sm font-semibold text-cp-text">
                            No Events in Selected Time Range ({timeRange.toUpperCase()})
                          </p>
                          <p className="text-xs text-cp-text-secondary">
                            Send requests through the monitored service or switch to a wider time window.
                          </p>
                        </div>
                      )}
                    </td>
                  </tr>
                ) : (
                  <AnimatePresence initial={false}>
                    {paginatedEvents.map((ev) => {
                      const is5xx = ev.statusCode >= 500
                      const is4xx = ev.statusCode >= 400 && ev.statusCode < 500
                      const is2xx = ev.statusCode >= 200 && ev.statusCode < 300
                      const isOptions = ev.method === 'OPTIONS'
                      const isExpanded = expandedEventId === ev.id
                      const hasSdkVersion = Boolean(ev.sdkVersion && ev.sdkVersion.trim())
                      const versionLabel = hasSdkVersion ? ev.sdkVersion : 'Not reported'
                      const errorSummary = summarizeEventError(ev.error)
                      const showFullErrorText = Boolean(expandedLongErrorIds[ev.id])
                      const isLongError = Boolean(ev.error && ev.error.length > LONG_ERROR_THRESHOLD)

                      return (
                        <Fragment key={ev.id}>
                          <motion.tr
                            initial={{ opacity: 0, y: -6, backgroundColor: 'rgba(230, 57, 70, 0.15)' }}
                            animate={{ opacity: 1, y: 0, backgroundColor: 'rgba(0,0,0,0)' }}
                            exit={{ opacity: 0 }}
                            transition={{ duration: 0.25 }}
                            onClick={() => setExpandedEventId(isExpanded ? null : ev.id)}
                            aria-expanded={isExpanded}
                            className={cn(
                              'cursor-pointer hover:bg-cp-elevated/40 transition-colors',
                              isExpanded && 'bg-cp-elevated/50',
                            )}
                          >
                            <td className="py-2 pl-4 pr-1 text-cp-text-secondary">
                              {isExpanded ? (
                                <ChevronDown className="h-3.5 w-3.5" />
                              ) : (
                                <ChevronRight className="h-3.5 w-3.5" />
                              )}
                            </td>
                            <td
                              className="py-2 px-3 text-cp-text-secondary whitespace-nowrap"
                              title={`${formatTimestamp(ev.timestamp)} (${localTz}) · ${formatUtcTimestamp(ev.timestamp)}`}
                            >
                              {formatEventTime(ev.timestamp)}
                            </td>
                            <td className="py-2 px-4 whitespace-nowrap">
                              <MethodBadge method={ev.method} />
                            </td>
                            <td className="py-2 px-4 font-semibold text-cp-text max-w-[320px] lg:max-w-[440px]">
                              <div className="flex items-center gap-2 min-w-0">
                                <span className="truncate" title={ev.endpoint}>
                                  {ev.endpoint}
                                </span>
                                {ev.rawPath && ev.rawPath !== ev.endpoint && (
                                  <span
                                    className="text-[10px] font-normal text-cp-text-secondary truncate max-w-[160px]"
                                    title={ev.rawPath}
                                  >
                                    ({ev.rawPath})
                                  </span>
                                )}
                              </div>
                              {ev.error && (
                                <div
                                  className={`mt-0.5 text-[10px] font-normal truncate ${
                                    is5xx ? 'text-cp-critical font-medium' : 'text-cp-warning'
                                  }`}
                                  title={isExpanded ? undefined : ev.error}
                                >
                                  {isExpanded
                                    ? `${ev.errorType || (is4xx ? 'Client Error' : 'Fault')} recorded — see full error below`
                                    : `${is4xx ? 'Client' : 'Fault'}: ${errorSummary.summary}`}
                                </div>
                              )}
                            </td>
                            <td className="py-2 px-4 text-center whitespace-nowrap">
                              <span
                                title={
                                  is5xx
                                    ? 'HTTP 5xx: Server fault'
                                    : is4xx
                                      ? 'HTTP 4xx: Client request error'
                                      : 'HTTP 2xx: Success'
                                }
                                className={`inline-block px-2 py-0.5 rounded font-bold text-[11px] ${
                                  is5xx
                                    ? 'bg-cp-critical/15 text-cp-critical border border-cp-critical/30'
                                    : is4xx
                                      ? 'bg-cp-warning/15 text-cp-warning'
                                      : is2xx
                                        ? 'bg-cp-healthy/15 text-cp-healthy'
                                        : 'bg-blue-400/15 text-blue-400'
                                }`}
                              >
                                {ev.statusCode}
                              </span>
                            </td>
                            <td className="py-2 px-4 text-right font-medium whitespace-nowrap">
                              {isOptions ? (
                                <span
                                  className="text-zinc-400"
                                  title="CORS preflight (excluded from app average latency)"
                                >
                                  {ev.responseTime} ms{' '}
                                  <span className="text-[9px] uppercase">(preflight)</span>
                                </span>
                              ) : (
                                <span
                                  className={
                                    ev.responseTime > 800
                                      ? 'text-cp-critical font-bold'
                                      : ev.responseTime > 300
                                        ? 'text-cp-warning'
                                        : 'text-cp-healthy'
                                  }
                                >
                                  {ev.responseTime} ms
                                </span>
                              )}
                            </td>
                            <td className="py-2 px-4 text-center font-sans whitespace-nowrap">
                              <span className="rounded-full bg-cp-elevated px-2 py-0.5 text-[10px] text-cp-text-secondary capitalize">
                                {ev.environment}
                              </span>
                            </td>
                            <td
                              className={cn(
                                'py-2 px-4 text-[11px] whitespace-nowrap',
                                hasSdkVersion ? 'text-cp-text-secondary' : 'text-cp-text-secondary/60 italic',
                              )}
                              title={`SDK: ${ev.sdkVersion || 'Not reported'} | App Version: ${ev.appVersion || 'Not reported'}`}
                            >
                              {versionLabel}
                            </td>
                          </motion.tr>

                          {isExpanded && (
                            <tr className="bg-cp-secondary/50">
                              <td colSpan={8} className="px-6 py-4">
                                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 text-[11px]">
                                  <div className="min-w-0">
                                    <div className="text-cp-text-secondary uppercase text-[10px]">
                                      Event Metadata
                                    </div>
                                    <div className="mt-1 space-y-1 text-cp-text">
                                      <div className="break-all">
                                        <span className="text-cp-text-secondary">ID:</span>{' '}
                                        {ev.eventId || ev.id}
                                      </div>
                                      <div>
                                        <span className="text-cp-text-secondary">Project:</span>{' '}
                                        {ev.projectName || ev.projectId} ({ev.projectId}) ·{' '}
                                        <span className="capitalize">{ev.environment}</span>
                                      </div>
                                      <div>
                                        <span className="text-cp-text-secondary">Timestamp (UTC):</span>{' '}
                                        {new Date(ev.timestamp).toISOString()}
                                      </div>
                                      <div>
                                        <span className="text-cp-text-secondary">
                                          Status &amp; Latency:
                                        </span>{' '}
                                        HTTP {ev.statusCode} · {ev.responseTime} ms
                                      </div>
                                    </div>
                                  </div>

                                  <div className="min-w-0">
                                    <div className="text-cp-text-secondary uppercase text-[10px]">
                                      Routing &amp; SDK
                                    </div>
                                    <div className="mt-1 space-y-1 text-cp-text">
                                      <div className="break-all">
                                        <span className="text-cp-text-secondary">Normalized Path:</span>{' '}
                                        {ev.endpoint}
                                      </div>
                                      <div className="break-all">
                                        <span className="text-cp-text-secondary">Raw Path:</span>{' '}
                                        {ev.rawPath || ev.endpoint}
                                      </div>
                                      <div>
                                        <span className="text-cp-text-secondary">SDK Version:</span>{' '}
                                        {ev.sdkVersion || 'Not reported'}
                                      </div>
                                      <div>
                                        <span className="text-cp-text-secondary">App Version:</span>{' '}
                                        {ev.appVersion || 'Not reported'}
                                      </div>
                                    </div>
                                  </div>

                                  <div className="min-w-0">
                                    <div className="text-cp-text-secondary uppercase text-[10px]">
                                      Client Context
                                    </div>
                                    <div className="mt-1 space-y-1 text-cp-text">
                                      <div>
                                        <span className="text-cp-text-secondary">Client IP:</span>{' '}
                                        {ev.clientIp || '—'}
                                      </div>
                                      <div className="break-words" title={ev.userAgent || ''}>
                                        <span className="text-cp-text-secondary">User-Agent:</span>{' '}
                                        {ev.userAgent || '—'}
                                      </div>
                                      <div className="break-all">
                                        <span className="text-cp-text-secondary">Query Params:</span>{' '}
                                        {ev.requestQuery || '(none)'}
                                      </div>
                                    </div>
                                  </div>

                                  <div className="md:col-span-2 lg:col-span-3 border-t border-cp-border/50 pt-3 flex flex-col gap-2">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <span className="text-cp-text-secondary uppercase text-[10px]">
                                        Sanitized Request Headers
                                      </span>
                                      <span className="inline-flex items-center gap-1 text-[10px] text-emerald-400">
                                        <ShieldCheck className="h-3 w-3" />
                                        Authorization headers, cookies, tokens &amp; passwords redacted
                                      </span>
                                    </div>
                                    <pre className="rounded-lg border border-cp-border bg-cp-bg/70 p-2.5 text-[11px] text-cp-text-secondary overflow-x-auto">
                                      {ev.requestHeaders && Object.keys(ev.requestHeaders).length > 0
                                        ? JSON.stringify(ev.requestHeaders, null, 2)
                                        : '{} (Sensitive headers stripped and CAPTURE_HEADERS=False by default)'}
                                    </pre>
                                    {ev.error && (
                                      <div className="rounded-lg border border-cp-critical/30 bg-cp-critical/10 p-3 text-cp-critical space-y-1.5">
                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                          <strong className="font-sans text-xs">
                                            {ev.errorType || 'Error'}
                                          </strong>
                                          {isLongError && (
                                            <button
                                              type="button"
                                              onClick={(e) => {
                                                e.stopPropagation()
                                                setExpandedLongErrorIds((prev) => ({
                                                  ...prev,
                                                  [ev.id]: !prev[ev.id],
                                                }))
                                              }}
                                              className="font-sans text-[11px] font-medium underline hover:opacity-80"
                                            >
                                              {showFullErrorText ? 'Collapse error' : 'Show full error'}
                                            </button>
                                          )}
                                        </div>
                                        <div className="whitespace-pre-wrap break-words leading-relaxed">
                                          {isLongError && !showFullErrorText
                                            ? `${ev.error.slice(0, LONG_ERROR_THRESHOLD)}...`
                                            : ev.error}
                                        </div>
                                      </div>
                                    )}
                                  </div>
                                </div>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      )
                    })}
                  </AnimatePresence>
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination Footer */}
          {filteredEvents.length > 0 && (
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3 border-t border-cp-border bg-cp-secondary/40 px-4 py-3 text-xs text-cp-text-secondary">
              <div className="flex flex-wrap items-center gap-3">
                <span>
                  Showing <strong className="font-mono text-cp-text">{startItem}</strong>–
                  <strong className="font-mono text-cp-text">{endItem}</strong> of{' '}
                  <strong className="font-mono text-cp-text">{filteredEvents.length}</strong> loaded
                  {meta && meta.totalMatching > filteredEvents.length
                    ? ` (${formatNumber(meta.totalMatching)} in ${timeRange.toUpperCase()} DB)`
                    : ''}
                </span>
                <label className="inline-flex items-center gap-1.5">
                  <span>Rows:</span>
                  <select
                    aria-label="Rows per page"
                    value={pageSize}
                    onChange={(e) => setPageSize(Number(e.target.value) as TrafficPageSize)}
                    className="rounded border border-cp-border bg-cp-card px-2 py-1 text-xs font-medium text-cp-text focus:outline-none"
                  >
                    <option value={25}>25</option>
                    <option value={50}>50</option>
                    <option value={100}>100</option>
                  </select>
                </label>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                  disabled={safeCurrentPage <= 1}
                  className="inline-flex items-center gap-1 rounded-lg border border-cp-border bg-cp-card px-2.5 py-1.5 text-xs font-medium text-cp-text transition-colors hover:bg-cp-elevated disabled:opacity-40"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  Previous
                </button>
                <span className="font-mono text-xs text-cp-text">
                  Page {safeCurrentPage} of {totalPages}
                </span>
                <button
                  type="button"
                  onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                  disabled={safeCurrentPage >= totalPages}
                  className="inline-flex items-center gap-1 rounded-lg border border-cp-border bg-cp-card px-2.5 py-1.5 text-xs font-medium text-cp-text transition-colors hover:bg-cp-elevated disabled:opacity-40"
                >
                  Next
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Clear Buffer Confirmation Dialog (kept outside .space-y-6 wrapper cleanly) */}
      <ConfirmDialog
        open={clearConfirmOpen}
        onClose={() => setClearConfirmOpen(false)}
        onConfirm={confirmClearBuffer}
        title="Clear In-Memory Live Buffer?"
        message={`This will clear only the ${events.length} events currently loaded in your browser's in-memory buffer. All historical telemetry records stored in Neon PostgreSQL remain completely untouched and can be reloaded anytime.`}
        confirmText="Clear Buffer"
      />
    </>
  )
}

export default LiveTrafficPage
