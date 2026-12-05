import { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import axios from 'axios'
import { Activity, AlertCircle, Clock, AlertTriangle, RefreshCw, Wifi, WifiOff } from 'lucide-react'
import { motion } from 'framer-motion'
import { MetricCard } from '@/components/dashboard/MetricCard'
import { TrafficChart } from '@/components/dashboard/TrafficChart'
import { EndpointHealthTable } from '@/components/dashboard/EndpointHealthTable'
import { DateRangePicker } from '@/components/shared/DateRangePicker'
import { SkeletonCard, SkeletonChart } from '@/components/shared/SkeletonLoader'
import { telemetryService, type DashboardSummary } from '@/services/telemetryService'
import { endpointService } from '@/services/endpointService'
import { incidentService } from '@/services/incidentService'
import { anomalyService } from '@/services/anomalyService'
import { isDemoModeActive } from '@/services/api'
import type { MetricWindow, Endpoint, Incident, Anomaly, EnvironmentType } from '@/types'
import { useAppStore } from '@/store/appStore'
import { cn } from '@/utils/cn'
import { formatNumber, formatRelativeTime } from '@/utils/helpers'
import { resolveDashboardConnectivity } from '@/utils/dashboard'

function createEmptySummary(): DashboardSummary {
  return {
    totalRequests: 0,
    avgLatency: 0,
    p95Latency: 0,
    errorRate: 0,
    totalEndpoints: 0,
    healthyEndpoints: 0,
    requestsChange: 0,
    errorRateChange: 0,
    p95Change: 0,
    lastEventTimestamp: null,
  }
}

export function DashboardPage() {
  const demoMode = isDemoModeActive()
  const {
    timeRange,
    currentProject,
    currentEnvironment,
    projects,
    backendConnected,
    selectProject,
    setEnvironment,
  } = useAppStore()

  const [metrics, setMetrics] = useState<MetricWindow[]>([])
  const [endpoints, setEndpoints] = useState<Endpoint[]>([])
  const [incidents, setIncidents] = useState<Incident[]>([])
  const [anomalies, setAnomalies] = useState<Anomaly[]>([])
  const [summary, setSummary] = useState<DashboardSummary>(() => createEmptySummary())
  const [loading, setLoading] = useState(true)
  const [hasLoaded, setHasLoaded] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [nowMs, setNowMs] = useState<number>(() => Date.now())

  const requestSeqRef = useRef(0)
  const abortControllerRef = useRef<AbortController | null>(null)

  const activeProject = projects.find((p) => p.id === currentProject || p.slug === currentProject)

  // Periodic local tick keeps relative freshness age accurate without claiming live streaming
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now())
    }, 15_000)
    return () => clearInterval(timer)
  }, [])

  const loadDashboardData = useCallback(
    async (isManualRefresh = false) => {
      abortControllerRef.current?.abort()
      const controller = new AbortController()
      abortControllerRef.current = controller
      const seq = ++requestSeqRef.current

      if (isManualRefresh) {
        setRefreshing(true)
      } else {
        setLoading(true)
        setHasLoaded(false)
        setMetrics([])
        setEndpoints([])
        setIncidents([])
        setAnomalies([])
        setSummary(createEmptySummary())
      }
      setError(null)

      try {
        const projId = currentProject || undefined
        const reqOpts = { signal: controller.signal, throwOnError: true }

        const [metricData, endpointData, incidentData, summaryData, anomalyData] = await Promise.all([
          telemetryService.getTrafficMetrics(timeRange, projId, currentEnvironment, reqOpts),
          endpointService.getEndpoints(projId, {
            environment: currentEnvironment,
            timeRange,
            windowScoped: true,
            signal: controller.signal,
            throwOnError: true,
          }),
          incidentService.getIncidents({
            status: 'open',
            projectId: projId,
            environment: currentEnvironment,
            signal: controller.signal,
            throwOnError: true,
          }),
          telemetryService.getDashboardSummary(projId, currentEnvironment, timeRange, reqOpts),
          anomalyService.getAnomalies({
            projectId: projId,
            environment: currentEnvironment,
            status: 'active',
            timeRange,
            signal: controller.signal,
            throwOnError: true,
          }),
        ])

        if (controller.signal.aborted || seq !== requestSeqRef.current) return

        setMetrics(metricData)
        setEndpoints(endpointData)
        setIncidents(incidentData)
        setSummary(summaryData)
        setAnomalies(anomalyData)
        setHasLoaded(true)
        setNowMs(Date.now())
      } catch (err: unknown) {
        if (controller.signal.aborted || axios.isCancel(err) || seq !== requestSeqRef.current) {
          return
        }
        console.error('Failed to load dashboard data:', err)
        const errObj = err as { response?: { data?: { message?: string; detail?: string } }; message?: string }
        setError(
          errObj?.response?.data?.message ||
            errObj?.response?.data?.detail ||
            'Unable to load telemetry metrics. Please verify backend connectivity.'
        )
      } finally {
        if (!controller.signal.aborted && seq === requestSeqRef.current) {
          setLoading(false)
          setRefreshing(false)
        }
      }
    },
    [timeRange, currentProject, currentEnvironment]
  )

  useEffect(() => {
    loadDashboardData(false)
    return () => {
      abortControllerRef.current?.abort()
    }
  }, [loadDashboardData])

  const isLoadingView = loading || (!hasLoaded && !error)
  const hasTelemetry = hasLoaded && !error && summary.totalRequests > 0

  const connectivity = useMemo(
    () =>
      resolveDashboardConnectivity({
        demoMode,
        loading: isLoadingView,
        backendConnected: Boolean(backendConnected),
        error,
        summary: hasLoaded ? summary : null,
        nowMs,
      }),
    [demoMode, isLoadingView, backendConnected, error, hasLoaded, summary, nowMs]
  )

  return (
    <div className="space-y-6 pb-8">
      {/* Page Header */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-cp-text sm:text-3xl">
            System Overview
          </h1>
          <p className="text-sm text-cp-text-secondary">
            Continuous API observation, baseline validation & telemetry intelligence.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Desktop synchronized readouts matching Topbar shared state */}
          <span className="hidden md:inline-flex items-center rounded-lg border border-cp-border bg-cp-secondary px-2.5 py-1 text-xs font-medium text-cp-text">
            Project:{' '}
            <span className="ml-1 text-cp-crimson font-mono">
              {activeProject ? activeProject.name : 'All Projects'}
            </span>
          </span>

          <span className="hidden md:inline-flex items-center rounded-lg border border-cp-border bg-cp-secondary px-2.5 py-1 text-xs font-medium uppercase font-mono text-cp-text-secondary">
            Env: <span className="ml-1 text-cp-text font-semibold">{currentEnvironment}</span>
          </span>

          <span
            className="hidden md:inline-flex items-center gap-1.5 rounded-lg border border-cp-border bg-cp-secondary px-2.5 py-1 text-xs font-mono text-cp-text-secondary"
            title="Synchronized with global Time Range selector in Topbar"
          >
            <Clock size={12} className="text-cp-crimson" />
            Window: <span className="text-cp-text font-semibold">{timeRange.toUpperCase()}</span>
          </span>

          {/* Mobile-only synchronized selectors (where Topbar hides global dropdowns) */}
          <select
            aria-label="Select project"
            value={currentProject || 'all'}
            onChange={(e) => {
              const val = e.target.value
              if (val === 'all') {
                selectProject(null)
              } else {
                const chosen = projects.find((p) => p.id === val)
                selectProject(val, chosen?.environment as EnvironmentType | undefined)
              }
            }}
            className="md:hidden rounded-lg border border-cp-border bg-cp-secondary px-2.5 py-1 text-xs text-cp-text"
          >
            <option value="all">All Projects</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>

          <select
            aria-label="Select environment"
            value={currentEnvironment}
            onChange={(e) => setEnvironment(e.target.value as EnvironmentType)}
            className="md:hidden rounded-lg border border-cp-border bg-cp-secondary px-2.5 py-1 text-xs text-cp-text uppercase"
          >
            <option value="development">Development</option>
            <option value="staging">Staging</option>
            <option value="production">Production</option>
          </select>

          <DateRangePicker className="md:hidden" />

          {/* Refresh Button */}
          <button
            onClick={() => loadDashboardData(true)}
            disabled={refreshing || loading}
            title="Refresh dashboard metrics"
            className="flex items-center gap-1.5 rounded-lg border border-cp-border bg-cp-secondary px-2.5 py-1 text-xs text-cp-text-secondary hover:bg-cp-elevated hover:text-cp-text transition-colors disabled:opacity-50"
          >
            <RefreshCw size={12} className={cn(refreshing && 'animate-spin')} />
            <span className="hidden sm:inline">Refresh</span>
          </button>
        </div>
      </div>

      {/* Separated Backend Connectivity, SDK Connection & Telemetry Freshness Strip */}
      <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
        <span
          className={cn(
            'inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5',
            connectivity.backendConnected
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
              : 'border-cp-critical/40 bg-cp-critical/10 text-cp-critical'
          )}
        >
          {connectivity.backendConnected ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
          {connectivity.backendBadgeText}
        </span>

        <span
          title={summary.sdkStatus?.message || 'SDK pipeline connectivity for the selected scope'}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5',
            connectivity.sdkConnected
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
              : connectivity.freshness.isStale
                ? 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                : 'border-cp-border bg-cp-secondary text-cp-text-secondary'
          )}
        >
          <span
            className={cn(
              'h-1.5 w-1.5 rounded-full',
              connectivity.sdkConnected
                ? 'bg-emerald-400'
                : connectivity.freshness.isStale
                  ? 'bg-amber-400'
                  : 'bg-zinc-500'
            )}
          />
          {connectivity.sdkBadgeText}
        </span>

        <span
          className={cn(
            'inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5',
            connectivity.freshness.kind === 'receiving'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
              : connectivity.freshness.kind === 'connected_waiting'
                ? 'border-blue-500/30 bg-blue-500/10 text-blue-300'
                : connectivity.freshness.kind === 'stale'
                  ? 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                  : 'border-cp-border bg-cp-secondary text-cp-text-secondary'
          )}
        >
          <span className={cn('h-1.5 w-1.5 rounded-full', connectivity.freshness.dotClass)} />
          {connectivity.freshnessBadgeText}
        </span>

        <span
          className="inline-flex items-center gap-1 rounded-md border border-cp-border bg-cp-secondary px-2 py-0.5 text-cp-text-secondary"
          title={
            connectivity.lastEventTimestamp
              ? new Date(connectivity.lastEventTimestamp).toISOString()
              : 'No events ingested yet for this project & environment'
          }
        >
          <Clock className="h-3 w-3" />
          Last Telemetry:{' '}
          {isLoadingView
            ? 'Checking...'
            : connectivity.lastEventTimestamp
              ? formatRelativeTime(connectivity.lastEventTimestamp)
              : 'None'}
        </span>
      </div>

      {error && (
        <div className="rounded-lg border border-cp-critical/30 bg-cp-critical/10 p-3 text-xs text-cp-critical flex items-center justify-between">
          <span>{error}</span>
          <button
            onClick={() => loadDashboardData(true)}
            className="underline hover:opacity-80 font-medium"
          >
            Retry
          </button>
        </div>
      )}

      {/* KPI Cards Row */}
      {isLoadingView ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4" data-testid="kpi-skeletons">
          <SkeletonCard />
          <SkeletonCard />
          <SkeletonCard />
          <SkeletonCard />
        </div>
      ) : error && !hasLoaded ? (
        <div className="rounded-xl border border-cp-border bg-cp-card p-6 text-center text-xs text-cp-text-secondary">
          KPI metrics unavailable until backend connectivity is restored.
        </div>
      ) : (
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.3 }}
          className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4"
        >
          <MetricCard
            title="Total Requests"
            value={formatNumber(summary.totalRequests)}
            change={hasTelemetry ? summary.requestsChange ?? 0 : 0}
            changeLabel={
              summary.preflightRequests && summary.preflightRequests > 0
                ? `${formatNumber(summary.preflightRequests)} preflights`
                : hasTelemetry
                  ? 'vs previous window'
                  : 'no telemetry in window'
            }
            icon={Activity}
            trend={hasTelemetry ? ((summary.requestsChange ?? 0) >= 0 ? 'up' : 'down') : 'neutral'}
            polarity={hasTelemetry ? 'positive' : 'neutral'}
            tooltip={`Application Requests: ${formatNumber(summary.totalRequests)} | Preflight Requests (OPTIONS): ${formatNumber(summary.preflightRequests ?? 0)} | Total Events: ${formatNumber(summary.totalRequests + (summary.preflightRequests ?? 0))}. Policy: Preflight requests are accounted separately to avoid skewing latency and throughput curves.`}
            sparklineData={metrics.length > 0 ? metrics.map((m) => m.requests) : [0, 0, 0, 0]}
          />
          <MetricCard
            title="Error Rate"
            value={hasTelemetry ? `${summary.errorRate}%` : '—'}
            change={hasTelemetry ? summary.errorRateChange ?? 0 : 0}
            changeLabel={
              !hasTelemetry
                ? 'no telemetry in window'
                : summary.clientErrorRate !== undefined
                  ? `${summary.clientErrorRate}% 4xx · ${summary.serverErrorRate}% 5xx`
                  : 'vs previous window'
            }
            icon={AlertCircle}
            trend={hasTelemetry ? (summary.errorRate > 1.5 || (summary.errorRateChange ?? 0) > 0 ? 'up' : 'down') : 'neutral'}
            polarity={hasTelemetry ? 'inverse' : 'neutral'}
            tooltip={
              hasTelemetry
                ? `Error Rate: ${summary.errorRate}%. Breakdown: ${summary.clientErrorRate ?? 0}% client errors (HTTP 4xx) and ${summary.serverErrorRate ?? 0}% server faults (HTTP 5xx).`
                : 'No application telemetry recorded in this window.'
            }
            sparklineData={metrics.length > 0 ? metrics.map((m) => m.errorRate) : [0, 0, 0, 0]}
          />
          <MetricCard
            title="P95 Latency"
            value={hasTelemetry ? `${summary.p95Latency} ms` : '—'}
            change={hasTelemetry ? summary.p95Change ?? 0 : 0}
            changeLabel={
              !hasTelemetry
                ? 'no telemetry in window'
                : summary.p50Latency
                  ? `P50: ${summary.p50Latency}ms`
                  : 'vs previous window'
            }
            icon={Clock}
            trend={hasTelemetry ? (summary.p95Latency > 600 || (summary.p95Change ?? 0) > 0 ? 'up' : 'down') : 'neutral'}
            polarity={hasTelemetry ? 'inverse' : 'neutral'}
            tooltip={
              hasTelemetry
                ? `P95 Latency: ${summary.p95Latency}ms. Median (P50): ${summary.p50Latency ?? 0}ms. Calculated using exact percentiles across observed request timings (95% of traffic completed faster than this threshold).`
                : 'No application telemetry recorded in this window.'
            }
            sparklineData={metrics.length > 0 ? metrics.map((m) => m.p95Latency) : [0, 0, 0, 0]}
          />
          <MetricCard
            title="Open Incidents"
            value={String(incidents.length).padStart(2, '0')}
            change={incidents.length}
            changeLabel={incidents.length > 0 ? 'active now' : hasTelemetry ? 'none open' : 'no telemetry in scope'}
            icon={AlertTriangle}
            trend={incidents.length > 0 ? 'up' : 'neutral'}
            polarity={incidents.length > 0 ? 'inverse' : 'neutral'}
            tooltip={`Operational gauge: Count of currently open, unresolved incidents scoped to ${activeProject?.name || 'this project'} and environment "${currentEnvironment}" (${incidents.length} active). Represents immediate operational state.`}
          />
        </motion.div>
      )}

      {/* Third Section: Traffic & Latency Performance (Full Content Width) */}
      <div className="w-full">
        {isLoadingView ? (
          <SkeletonChart className="h-[380px] w-full" />
        ) : error && !hasLoaded ? (
          <div className="flex h-[380px] w-full items-center justify-center rounded-xl border border-cp-border bg-cp-card p-6 text-xs text-cp-text-secondary">
            Traffic &amp; latency chart unavailable while backend request failed.
          </div>
        ) : (
          <div className="w-full rounded-xl border border-cp-border bg-cp-card p-5">
            <div className="mb-4 flex items-center justify-between">
              <div>
                <h3 className="text-base font-semibold text-cp-text">Traffic &amp; Latency Performance</h3>
                <p className="text-xs text-cp-text-secondary">
                  Request throughput volume vs P95 latency curve across the {timeRange.toUpperCase()} window
                </p>
              </div>
            </div>
            <TrafficChart
              data={metrics}
              anomalies={anomalies}
              timeRange={timeRange}
              className="h-[340px] lg:h-[360px]"
            />
          </div>
        )}
      </div>

      {/* Fourth Section: Endpoint Health (Full Content Width) */}
      <div className="w-full rounded-xl border border-cp-border bg-cp-card p-5">
        <div className="mb-4 flex items-center justify-between">
          <div>
            <h3 className="text-base font-semibold text-cp-text">Endpoint Health</h3>
            <p className="text-xs text-cp-text-secondary">
              Window-scoped health telemetry across active discovery endpoints ({timeRange.toUpperCase()})
            </p>
          </div>
        </div>
        {isLoadingView ? (
          <div className="space-y-3" data-testid="endpoints-loading">
            <div className="h-10 bg-cp-elevated animate-pulse rounded" />
            <div className="h-10 bg-cp-elevated animate-pulse rounded" />
            <div className="h-10 bg-cp-elevated animate-pulse rounded" />
            <div className="h-10 bg-cp-elevated animate-pulse rounded" />
          </div>
        ) : error && !hasLoaded ? (
          <div className="py-10 text-center text-xs text-cp-text-secondary">
            Endpoint health data unavailable while backend request failed.
          </div>
        ) : (
          <EndpointHealthTable
            endpoints={endpoints}
            hasTelemetry={hasTelemetry}
            environment={currentEnvironment}
            timeRange={timeRange}
          />
        )}
      </div>
    </div>
  )
}
export default DashboardPage
