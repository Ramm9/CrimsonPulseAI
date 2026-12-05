import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowUpDown,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  ExternalLink,
  Filter,
  Globe,
  Info,
  RefreshCw,
} from 'lucide-react'
import type { Endpoint, HttpMethod } from '@/types'
import { endpointService } from '@/services/endpointService'
import { useAppStore } from '@/store/appStore'
import { MethodBadge } from '@/components/shared/MethodBadge'
import { HealthBadge } from '@/components/shared/HealthBadge'
import { SearchInput } from '@/components/shared/SearchInput'
import { EmptyState } from '@/components/shared/EmptyState'
import { SkeletonCard, SkeletonRow } from '@/components/shared/SkeletonLoader'
import {
  EndpointDetailModal,
  type ExplorerScopeMode,
  type ExplorerTimeWindow,
} from '@/components/explorer/EndpointDetailModal'
import {
  computeApiExplorerKPIs,
  explainEndpointHealth,
  filterAndSortExplorerEndpoints,
  type ExplorerSortField,
  type ExplorerSortOrder,
} from '@/utils/apiExplorer'
import {
  formatLatency,
  formatNumber,
  formatPercentage,
  formatRelativeTime,
  formatTimestamp,
  formatUtcTimestamp,
} from '@/utils/helpers'
import { cn } from '@/utils/cn'

const EXPLORER_SCOPE_STORAGE_KEY = 'cp_api_explorer_scope'
const METHODS: Array<'ALL' | HttpMethod> = [
  'ALL',
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
  'HEAD',
]
const HEALTH_OPTIONS = [
  { value: 'ALL', label: 'All Health States' },
  { value: 'healthy', label: 'Healthy' },
  { value: 'degraded', label: 'Degraded' },
  { value: 'critical', label: 'Critical' },
  { value: 'unknown', label: 'Insufficient Data' },
] as const

type PageSizeOption = 25 | 50 | 100 | 'ALL'

function resolveInitialScope(searchParams: URLSearchParams): ExplorerScopeMode {
  const fromUrl = searchParams.get('scope')
  if (fromUrl === 'all' || fromUrl === 'window') {
    return fromUrl
  }
  try {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(EXPLORER_SCOPE_STORAGE_KEY)
      if (saved === 'all' || saved === 'window') {
        return saved
      }
    }
  } catch {
    // Ignore storage access errors in restricted environments
  }
  return 'window'
}

export function APIExplorerPage() {
  const { currentProject, projects, currentEnvironment, timeRange } = useAppStore()
  const activeProject = useMemo(
    () => projects.find((p) => p.id === currentProject || p.slug === currentProject) ?? null,
    [projects, currentProject]
  )
  const activeProjectId = activeProject?.id ?? currentProject ?? undefined
  const activeProjectLabel = activeProject?.name ?? (currentProject || 'All Projects')
  const [searchParams, setSearchParams] = useSearchParams()

  const [scopeMode, setScopeMode] = useState<ExplorerScopeMode>(() =>
    resolveInitialScope(searchParams)
  )
  const [endpoints, setEndpoints] = useState<Endpoint[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [searchQuery, setSearchQuery] = useState('')
  const [methodFilter, setMethodFilter] = useState<string>('ALL')
  const [healthFilter, setHealthFilter] = useState<string>('ALL')
  const [excludeOptions, setExcludeOptions] = useState<boolean>(true)
  const [sortField, setSortField] = useState<ExplorerSortField>('requestCount')
  const [sortOrder, setSortOrder] = useState<ExplorerSortOrder>('desc')
  const [pageSize, setPageSize] = useState<PageSizeOption>(25)
  const [currentPage, setCurrentPage] = useState<number>(1)

  const [selectedEndpoint, setSelectedEndpoint] = useState<Endpoint | null>(null)

  const activeAbortRef = useRef<AbortController | null>(null)
  const requestSeqRef = useRef(0)

  const activeTimeWindow: ExplorerTimeWindow = timeRange

  const updateScopeMode = useCallback(
    (nextScope: ExplorerScopeMode) => {
      setScopeMode(nextScope)
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(EXPLORER_SCOPE_STORAGE_KEY, nextScope)
        }
      } catch {
        // Ignore storage errors
      }
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev)
          next.set('scope', nextScope)
          return next
        },
        { replace: true }
      )
    },
    [setSearchParams]
  )

  const fetchEndpoints = useCallback(
    async (options?: { isManualRefresh?: boolean }) => {
      if (activeAbortRef.current) {
        activeAbortRef.current.abort()
      }
      const controller = new AbortController()
      activeAbortRef.current = controller
      const seq = ++requestSeqRef.current
      const isWindowScoped = scopeMode === 'window'

      if (options?.isManualRefresh) {
        setRefreshing(true)
      } else {
        setLoading(true)
        setEndpoints([])
      }
      setError(null)

      try {
        const data = await endpointService.getEndpoints(activeProjectId, {
          environment: currentEnvironment,
          timeRange: isWindowScoped ? activeTimeWindow : 'all',
          ...(isWindowScoped ? { windowScoped: true } : { windowScoped: false }),
          signal: controller.signal,
          throwOnError: true,
        })

        if (controller.signal.aborted || seq !== requestSeqRef.current) {
          return
        }

        const safeData = Array.isArray(data) ? data : []
        setEndpoints(safeData)

        setSelectedEndpoint((prev) => {
          if (!prev) return null
          return safeData.find((ep) => ep.id === prev.id) ?? null
        })
      } catch (err) {
        if (controller.signal.aborted || seq !== requestSeqRef.current) {
          return
        }
        // Clear stale rows on error so outdated numbers are never mistaken for live data.
        setEndpoints([])
        setSelectedEndpoint(null)
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to fetch endpoint telemetry for the selected scope.'
        )
      } finally {
        if (!controller.signal.aborted && seq === requestSeqRef.current) {
          setLoading(false)
          setRefreshing(false)
        }
      }
    },
    [activeProjectId, currentEnvironment, activeTimeWindow, scopeMode]
  )

  useEffect(() => {
    void fetchEndpoints()
    return () => {
      activeAbortRef.current?.abort()
    }
  }, [fetchEndpoints])

  // Clear open drawer and reset pagination on scope changes.
  useEffect(() => {
    setSelectedEndpoint(null)
    setCurrentPage(1)
  }, [activeProjectId, currentEnvironment, activeTimeWindow, scopeMode])

  // Reset pagination when filters/sort change.
  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery, methodFilter, healthFilter, excludeOptions, sortField, sortOrder, pageSize])

  const kpis = useMemo(() => computeApiExplorerKPIs(endpoints), [endpoints])

  // Keep explicit application-route filter helper synchronized with UI counts.
  const applicationEndpointsCount = useMemo(
    () => endpoints.filter((ep) => ep.method !== 'OPTIONS').length,
    [endpoints]
  )

  const { visibleBase, filtered } = useMemo(
    () =>
      filterAndSortExplorerEndpoints(endpoints, {
        search: searchQuery,
        methodFilter,
        healthFilter,
        excludeOptions,
        sortField,
        sortOrder,
      }),
    [endpoints, searchQuery, methodFilter, healthFilter, excludeOptions, sortField, sortOrder]
  )

  const totalPages = useMemo(() => {
    if (pageSize === 'ALL' || filtered.length === 0) return 1
    return Math.max(1, Math.ceil(filtered.length / pageSize))
  }, [filtered.length, pageSize])

  const safeCurrentPage = Math.min(currentPage, totalPages)

  const paginatedEndpoints = useMemo(() => {
    if (pageSize === 'ALL') return filtered
    const startIdx = (safeCurrentPage - 1) * pageSize
    return filtered.slice(startIdx, startIdx + pageSize)
  }, [filtered, pageSize, safeCurrentPage])

  const handleSort = (field: ExplorerSortField) => {
    if (sortField === field) {
      setSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'))
    } else {
      setSortField(field)
      setSortOrder(field === 'path' ? 'asc' : 'desc')
    }
  }

  const renderSortIcon = (field: ExplorerSortField) => {
    if (sortField !== field) {
      return <ArrowUpDown className="h-3.5 w-3.5 text-cp-text-secondary/60" />
    }
    return sortOrder === 'asc' ? (
      <ChevronUp className="h-3.5 w-3.5 text-cp-crimson" />
    ) : (
      <ChevronDown className="h-3.5 w-3.5 text-cp-crimson" />
    )
  }

  const hasActiveFilters =
    searchQuery.trim() !== '' ||
    methodFilter !== 'ALL' ||
    healthFilter !== 'ALL' ||
    !excludeOptions

  const resetFilters = () => {
    setSearchQuery('')
    setMethodFilter('ALL')
    setHealthFilter('ALL')
    setExcludeOptions(true)
  }

  const activeScopeBadgeLabel =
    scopeMode === 'all'
      ? `All Time (${currentEnvironment})`
      : `Window (${activeTimeWindow.toUpperCase()})`

  const startItem =
    filtered.length === 0
      ? 0
      : pageSize === 'ALL'
        ? 1
        : (safeCurrentPage - 1) * pageSize + 1
  const endItem =
    filtered.length === 0
      ? 0
      : pageSize === 'ALL'
        ? filtered.length
        : Math.min(safeCurrentPage * pageSize, filtered.length)

  return (
    <>
      <div className="space-y-6 pb-12 min-w-0 w-full">
      {/* Header */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight text-cp-text">API Explorer</h1>
            <span className="inline-flex items-center rounded-md border border-cp-border bg-cp-secondary px-2.5 py-0.5 text-xs font-medium text-cp-text-secondary">
              {activeProjectLabel}
            </span>
            <span className="inline-flex items-center rounded-md border border-cp-border bg-cp-secondary px-2.5 py-0.5 text-xs font-medium capitalize text-cp-text-secondary">
              {currentEnvironment}
            </span>
            <span className="inline-flex items-center rounded-md border border-cp-crimson/30 bg-cp-crimson/10 px-2.5 py-0.5 text-xs font-medium text-cp-crimson">
              {activeScopeBadgeLabel}
            </span>
          </div>
          <p className="mt-1 text-sm text-cp-text-secondary">
            Automatic endpoint discovery, request telemetry, and endpoint health analytics.
          </p>
        </div>

        {/* Scope Mode + Manual Refresh */}
        <div className="flex flex-wrap items-center gap-2.5">
          <div
            className="inline-flex items-center rounded-lg border border-cp-border bg-cp-card p-1"
            role="group"
            aria-label="Endpoint aggregation time scope"
          >
            <button
              type="button"
              onClick={() => updateScopeMode('window')}
              className={cn(
                'rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
                scopeMode === 'window'
                  ? 'bg-cp-crimson text-white shadow-sm'
                  : 'text-cp-text-secondary hover:text-cp-text'
              )}
            >
              Window ({activeTimeWindow.toUpperCase()})
            </button>
            <button
              type="button"
              onClick={() => updateScopeMode('all')}
              className={cn(
                'rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
                scopeMode === 'all'
                  ? 'bg-cp-crimson text-white shadow-sm'
                  : 'text-cp-text-secondary hover:text-cp-text'
              )}
            >
              All Time
            </button>
          </div>

          <button
            type="button"
            onClick={() => void fetchEndpoints({ isManualRefresh: true })}
            disabled={loading || refreshing}
            className="inline-flex items-center gap-2 rounded-lg border border-cp-border bg-cp-card px-3.5 py-2 text-xs font-medium text-cp-text transition-colors hover:bg-cp-elevated disabled:opacity-50"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', (loading || refreshing) && 'animate-spin')} />
            Refresh
          </button>
        </div>
      </div>

      {/* Error Banner */}
      {error && (
        <div
          role="alert"
          className="flex flex-col justify-between gap-3 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3.5 text-sm text-red-300 sm:flex-row sm:items-center"
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
            <div>
              <p className="font-medium text-red-200">Failed to load API endpoints</p>
              <p className="text-xs text-red-300/90">{error}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void fetchEndpoints({ isManualRefresh: false })}
            className="inline-flex shrink-0 items-center gap-1.5 self-start rounded-lg border border-red-400/40 bg-red-500/20 px-3 py-1.5 text-xs font-medium text-red-100 transition-colors hover:bg-red-500/30 sm:self-auto"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Retry
          </button>
        </div>
      )}

      {/* KPI Summary Cards */}
      {loading && endpoints.length === 0 ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <SkeletonCard />
          <SkeletonCard />
          <SkeletonCard />
          <SkeletonCard />
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {/* Card 1: Endpoints */}
          <div className="rounded-xl border border-cp-border bg-cp-card p-5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium uppercase tracking-wider text-cp-text-secondary">
                Endpoints
              </span>
              <span
                title="(method, path) routes are counted individually; unique paths group multiple HTTP methods under one route."
                className="text-cp-text-secondary/70 hover:text-cp-text"
              >
                <Globe className="h-4 w-4" />
              </span>
            </div>
            <div className="mt-2 flex items-baseline gap-2">
              <p className="font-mono text-2xl font-bold text-cp-text">
                {formatNumber(filtered.length)}
              </p>
              <span className="text-xs text-cp-text-secondary">
                of {formatNumber(excludeOptions ? applicationEndpointsCount : kpis.totalEndpointsAllMethods)} visible
              </span>
            </div>
            <p className="mt-1.5 text-xs text-cp-text-secondary">
              {formatNumber(applicationEndpointsCount)} app (method, path) ·{' '}
              {formatNumber(kpis.uniqueAppPaths)} unique paths
              {kpis.preflightEndpointCount > 0 && ` · ${kpis.preflightEndpointCount} OPTIONS`}
            </p>
          </div>

          {/* Card 2: Application Traffic */}
          <div className="rounded-xl border border-cp-border bg-cp-card p-5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium uppercase tracking-wider text-cp-text-secondary">
                Application Traffic
              </span>
              <span
                title="Sum of non-OPTIONS application requests in the active scope. Remains consistent even when OPTIONS CORS preflight rows are shown in the table."
                className="text-cp-text-secondary/70 hover:text-cp-text"
              >
                <Activity className="h-4 w-4 text-cp-crimson" />
              </span>
            </div>
            <p className="mt-2 font-mono text-2xl font-bold text-cp-text">
              {formatNumber(kpis.appRequests)}
            </p>
            <p className="mt-1.5 text-xs text-cp-text-secondary">
              Excludes OPTIONS preflights ({formatNumber(kpis.preflightRequests)} OPTIONS)
            </p>
          </div>

          {/* Card 3: Mean Endpoint P95 Latency */}
          <div className="rounded-xl border border-cp-border bg-cp-card p-5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium uppercase tracking-wider text-cp-text-secondary">
                Mean Endpoint P95 Latency
              </span>
              <span
                title={`Unweighted arithmetic mean of per-endpoint P95 latency across ${kpis.latencySampledCount} active application endpoints (excludes OPTIONS and zero-request routes; distinct from a global request-weighted P95 percentile).`}
                className="cursor-help text-cp-text-secondary/80 hover:text-cp-text"
              >
                <Info className="h-4 w-4" />
              </span>
            </div>
            <p className="mt-2 font-mono text-2xl font-bold text-cp-text">
              {kpis.latencySampledCount > 0
                ? formatLatency(Math.round(kpis.meanEndpointP95Ms))
                : '—'}
            </p>
            <p className="mt-1.5 text-xs text-cp-text-secondary">
              Unweighted mean across {formatNumber(kpis.latencySampledCount)} active app routes
            </p>
          </div>

          {/* Card 4: Needs Attention */}
          <div className="rounded-xl border border-cp-border bg-cp-card p-5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium uppercase tracking-wider text-cp-text-secondary">
                Needs Attention
              </span>
              <span
                title="Count of active non-OPTIONS application endpoints classified as Critical or Degraded. Endpoints with < 5 requests and < 2 5xx faults are classified as Insufficient Data."
                className="cursor-help text-cp-text-secondary/80 hover:text-cp-text"
              >
                <AlertTriangle
                  className={cn(
                    'h-4 w-4',
                    kpis.criticalCount > 0
                      ? 'text-cp-critical'
                      : kpis.degradedCount > 0
                        ? 'text-cp-warning'
                        : 'text-cp-healthy'
                  )}
                />
              </span>
            </div>
            <p
              className={cn(
                'mt-2 font-mono text-2xl font-bold',
                kpis.criticalCount > 0
                  ? 'text-cp-critical'
                  : kpis.degradedCount > 0
                    ? 'text-cp-warning'
                    : 'text-cp-healthy'
              )}
            >
              {formatNumber(kpis.needsAttentionCount)}
            </p>
            <p className="mt-1.5 text-xs text-cp-text-secondary">
              {kpis.criticalCount} Critical · {kpis.degradedCount} Degraded ·{' '}
              {kpis.healthyCount} Healthy
              {kpis.insufficientDataCount > 0 && ` · ${kpis.insufficientDataCount} Low Sample`}
            </p>
          </div>
        </div>
      )}

      {/* Filter & Search Bar */}
      <div className="rounded-xl border border-cp-border bg-cp-card p-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-1 flex-wrap items-center gap-3">
            <SearchInput
              value={searchQuery}
              onChange={setSearchQuery}
              placeholder="Search endpoints by path or method..."
              debounceMs={150}
              className="w-full sm:w-72"
            />

            <div className="flex items-center gap-2">
              <Filter className="h-3.5 w-3.5 text-cp-text-secondary" />
              <select
                aria-label="Filter by HTTP method"
                value={methodFilter}
                onChange={(e) => {
                  const next = e.target.value
                  setMethodFilter(next)
                  if (next === 'OPTIONS') {
                    setExcludeOptions(false)
                  }
                }}
                className="rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-xs font-medium text-cp-text focus:border-cp-crimson/50 focus:outline-none"
              >
                {METHODS.map((m) => (
                  <option key={m} value={m}>
                    {m === 'ALL' ? 'All Methods' : m}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter by health state"
                value={healthFilter}
                onChange={(e) => setHealthFilter(e.target.value)}
                className="rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-xs font-medium text-cp-text focus:border-cp-crimson/50 focus:outline-none"
              >
                {HEALTH_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-xs font-medium text-cp-text-secondary select-none hover:text-cp-text">
              <input
                type="checkbox"
                checked={excludeOptions}
                onChange={(e) => setExcludeOptions(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-cp-border accent-cp-crimson"
              />
              Hide OPTIONS preflights
            </label>
          </div>

          <div className="flex items-center justify-between gap-3 text-xs text-cp-text-secondary lg:justify-end">
            <span>
              {filtered.length} of {visibleBase.length} routes shown
            </span>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="rounded-md border border-cp-border bg-cp-secondary px-2.5 py-1 text-xs font-medium text-cp-text transition-colors hover:bg-cp-elevated"
              >
                Reset filters
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Endpoints Table */}
      <div className="overflow-hidden rounded-xl border border-cp-border bg-cp-card">
        {loading && endpoints.length === 0 ? (
          <div className="space-y-3 p-4">
            <SkeletonRow />
            <SkeletonRow />
            <SkeletonRow />
            <SkeletonRow />
            <SkeletonRow />
          </div>
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={Globe}
            title={
              error
                ? 'Could not retrieve endpoints'
                : endpoints.length === 0
                  ? 'No endpoints discovered in this scope'
                  : 'No endpoints match your filters'
            }
            description={
              error
                ? 'Telemetry endpoint fetching failed. Use Retry above to try again.'
                : endpoints.length === 0
                  ? `No API traffic has been observed for ${activeProjectLabel} in ${currentEnvironment} during ${scopeMode === 'all' ? 'all recorded history' : `the last ${activeTimeWindow}`}.`
                  : 'Adjust your search query, HTTP method, health status, or OPTIONS filter to view routes.'
            }
            action={
              hasActiveFilters
                ? { label: 'Reset Filters', onClick: resetFilters }
                : undefined
            }
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-cp-border bg-cp-secondary/60 text-xs font-semibold uppercase tracking-wider text-cp-text-secondary">
                    <th className="px-4 py-3">
                      <button
                        type="button"
                        onClick={() => handleSort('path')}
                        className="inline-flex items-center gap-1.5 hover:text-cp-text"
                      >
                        Endpoint
                        {renderSortIcon('path')}
                      </button>
                    </th>
                    <th className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => handleSort('requestCount')}
                        className="inline-flex items-center justify-end gap-1.5 hover:text-cp-text"
                      >
                        Requests
                        {renderSortIcon('requestCount')}
                      </button>
                    </th>
                    <th className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => handleSort('avgLatency')}
                        className="inline-flex items-center justify-end gap-1.5 hover:text-cp-text"
                      >
                        Avg Latency
                        {renderSortIcon('avgLatency')}
                      </button>
                    </th>
                    <th className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => handleSort('p95Latency')}
                        className="inline-flex items-center justify-end gap-1.5 hover:text-cp-text"
                      >
                        P95 Latency
                        {renderSortIcon('p95Latency')}
                      </button>
                    </th>
                    <th className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => handleSort('errorRate')}
                        className="inline-flex items-center justify-end gap-1.5 hover:text-cp-text"
                      >
                        Error Rate
                        {renderSortIcon('errorRate')}
                      </button>
                    </th>
                    <th className="px-4 py-3">Health</th>
                    <th className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => handleSort('lastActivity')}
                        className="inline-flex items-center justify-end gap-1.5 hover:text-cp-text"
                      >
                        Last Activity
                        {renderSortIcon('lastActivity')}
                      </button>
                    </th>
                    <th className="px-4 py-3 text-right">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-cp-border">
                  {paginatedEndpoints.map((ep) => {
                    const healthInfo = explainEndpointHealth(ep)
                    const isSelected = selectedEndpoint?.id === ep.id
                    const hasRequests = (ep.requestCount ?? 0) > 0
                    const lastActivityLocal = ep.lastActivity
                      ? formatTimestamp(ep.lastActivity)
                      : 'Never'
                    const lastActivityUtc = ep.lastActivity
                      ? formatUtcTimestamp(ep.lastActivity)
                      : ''

                    return (
                      <tr
                        key={ep.id}
                        onClick={() => setSelectedEndpoint(ep)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            setSelectedEndpoint(ep)
                          }
                        }}
                        tabIndex={0}
                        className={cn(
                          'cursor-pointer transition-colors hover:bg-cp-elevated/60 focus:bg-cp-elevated/70 focus:outline-none',
                          isSelected && 'bg-cp-crimson/10 hover:bg-cp-crimson/15'
                        )}
                      >
                        {/* Method & Safe Truncated Path */}
                        <td className="px-4 py-3">
                          <div className="flex min-w-0 items-center gap-2.5">
                            <MethodBadge method={ep.method} className="shrink-0" />
                            <span
                              className="max-w-[220px] truncate font-mono text-xs font-medium text-cp-text sm:max-w-[300px] lg:max-w-[400px]"
                              title={ep.path}
                            >
                              {ep.path}
                            </span>
                            {ep.method === 'OPTIONS' && (
                              <span className="shrink-0 rounded border border-zinc-500/30 bg-zinc-500/10 px-1.5 py-0.5 text-[10px] uppercase text-zinc-400">
                                Preflight
                              </span>
                            )}
                          </div>
                        </td>

                        {/* Requests */}
                        <td className="whitespace-nowrap px-4 py-3 text-right font-mono text-xs font-medium text-cp-text">
                          {formatNumber(ep.requestCount)}
                        </td>

                        {/* Avg Latency */}
                        <td
                          className="whitespace-nowrap px-4 py-3 text-right font-mono text-xs text-cp-text-secondary"
                          title={hasRequests ? `${ep.avgLatency}ms` : 'No requests in active scope'}
                        >
                          {hasRequests ? formatLatency(ep.avgLatency) : '—'}
                        </td>

                        {/* P95 Latency */}
                        <td
                          className="whitespace-nowrap px-4 py-3 text-right font-mono text-xs font-medium text-cp-text"
                          title={hasRequests ? `${ep.p95Latency}ms` : 'No requests in active scope'}
                        >
                          {hasRequests ? formatLatency(ep.p95Latency) : '—'}
                        </td>

                        {/* Error Rate with 4xx / 5xx separation */}
                        <td className="whitespace-nowrap px-4 py-3 text-right">
                          <div className="font-mono text-xs">
                            <span
                              className={cn(
                                'font-semibold',
                                healthInfo.count5xx > 0 || ep.errorRate >= 20
                                  ? 'text-red-400'
                                  : ep.errorRate > 0
                                    ? 'text-amber-400'
                                    : 'text-cp-text-secondary'
                              )}
                            >
                              {formatPercentage(ep.errorRate)}
                            </span>
                            {hasRequests && (healthInfo.count4xx > 0 || healthInfo.count5xx > 0) && (
                              <div className="mt-0.5 text-[10px] text-cp-text-secondary">
                                4xx {formatPercentage(healthInfo.rate4xxPct, 1)} · 5xx{' '}
                                <span className={healthInfo.count5xx > 0 ? 'text-red-400' : ''}>
                                  {formatPercentage(healthInfo.rate5xxPct, 1)}
                                </span>
                              </div>
                            )}
                          </div>
                        </td>

                        {/* Normalized Health Badge with rule explanation tooltip */}
                        <td className="whitespace-nowrap px-4 py-3">
                          <span
                            title={`${healthInfo.summary} — ${healthInfo.ruleNote}`}
                            className="inline-flex cursor-help items-center"
                          >
                            <HealthBadge status={healthInfo.effectiveHealth} />
                          </span>
                        </td>

                        {/* Last Activity */}
                        <td className="whitespace-nowrap px-4 py-3 text-right text-xs text-cp-text-secondary">
                          <span
                            className="inline-flex items-center justify-end gap-1"
                            title={
                              ep.lastActivity
                                ? `${lastActivityLocal} (${lastActivityUtc})`
                                : 'No recorded requests'
                            }
                          >
                            <Clock className="h-3 w-3 opacity-60" />
                            {ep.lastActivity ? formatRelativeTime(ep.lastActivity) : 'Never'}
                          </span>
                        </td>

                        {/* Inspect / Full Page Link */}
                        <td className="whitespace-nowrap px-4 py-3 text-right">
                          <div className="inline-flex items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                setSelectedEndpoint(ep)
                              }}
                              className="rounded-md border border-cp-border bg-cp-secondary px-2 py-1 text-[11px] font-medium text-cp-text-secondary transition-colors hover:bg-cp-elevated hover:text-cp-text"
                              title="Inspect endpoint details in modal"
                            >
                              Inspect
                            </button>
                            <Link
                              to={`/explorer/${ep.id}`}
                              onClick={(e) => e.stopPropagation()}
                              title="Open full endpoint page"
                              className="rounded-md p-1 text-cp-text-secondary transition-colors hover:bg-cp-elevated hover:text-cp-text"
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                            </Link>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination Footer */}
            <div className="flex flex-col items-center justify-between gap-3 border-t border-cp-border bg-cp-secondary/40 px-4 py-3 text-xs text-cp-text-secondary sm:flex-row">
              <div className="flex items-center gap-3">
                <span>
                  Showing <strong className="font-mono text-cp-text">{startItem}</strong>–
                  <strong className="font-mono text-cp-text">{endItem}</strong> of{' '}
                  <strong className="font-mono text-cp-text">{filtered.length}</strong> endpoints
                </span>
                <label className="inline-flex items-center gap-1.5">
                  <span>Rows:</span>
                  <select
                    aria-label="Rows per page"
                    value={String(pageSize)}
                    onChange={(e) => {
                      const val = e.target.value
                      setPageSize(val === 'ALL' ? 'ALL' : (Number(val) as 25 | 50 | 100))
                    }}
                    className="rounded border border-cp-border bg-cp-card px-2 py-1 text-xs font-medium text-cp-text focus:outline-none"
                  >
                    <option value="25">25</option>
                    <option value="50">50</option>
                    <option value="100">100</option>
                    <option value="ALL">All</option>
                  </select>
                </label>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                  disabled={safeCurrentPage <= 1 || pageSize === 'ALL'}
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
                  disabled={safeCurrentPage >= totalPages || pageSize === 'ALL'}
                  className="inline-flex items-center gap-1 rounded-lg border border-cp-border bg-cp-card px-2.5 py-1.5 text-xs font-medium text-cp-text transition-colors hover:bg-cp-elevated disabled:opacity-40"
                >
                  Next
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </>
        )}
        </div>
      </div>

      {/* Centered Endpoint Details Modal */}
      <EndpointDetailModal
        open={Boolean(selectedEndpoint)}
        endpoint={selectedEndpoint}
        onClose={() => setSelectedEndpoint(null)}
        projectId={activeProjectId}
        projectName={activeProjectLabel}
        environment={currentEnvironment}
        timeRange={activeTimeWindow}
        scopeMode={scopeMode}
      />
    </>
  )
}

export default APIExplorerPage
