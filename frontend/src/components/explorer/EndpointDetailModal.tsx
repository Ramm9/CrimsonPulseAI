import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import {
  X,
  ExternalLink,
  RefreshCw,
  AlertCircle,
  Clock,
  ShieldAlert,
  Activity,
  Zap,
  Info,
  Terminal,
} from 'lucide-react'
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  Line,
  ComposedChart,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from 'recharts'
import type {
  Anomaly,
  Endpoint,
  EnvironmentType,
  Incident,
  MetricWindow,
  TelemetryEvent,
} from '@/types'
import { endpointService } from '@/services/endpointService'
import { telemetryService } from '@/services/telemetryService'
import { anomalyService } from '@/services/anomalyService'
import { incidentService } from '@/services/incidentService'
import { useScrollLock } from '@/hooks/useScrollLock'
import { MethodBadge } from '@/components/shared/MethodBadge'
import { HealthBadge } from '@/components/shared/HealthBadge'
import { SeverityBadge } from '@/components/shared/SeverityBadge'
import { StatusBadge } from '@/components/shared/StatusBadge'
import { Skeleton } from '@/components/shared/SkeletonLoader'
import {
  explainEndpointHealth,
  formatAnomalyMetricDetails,
  getLocalTimeZoneLabel,
  prepareExplorerChartSeries,
  type ExplorerChartPoint,
} from '@/utils/apiExplorer'
import {
  formatAnalyticsAxisTick,
  formatAnalyticsTooltipTime,
} from '@/utils/projects'
import {
  formatLatency,
  formatNumber,
  formatPercentage,
  formatRelativeTime,
  formatTimestamp,
  formatUtcTimestamp,
} from '@/utils/helpers'
import { cn } from '@/utils/cn'

export type ExplorerTimeWindow = '1h' | '6h' | '12h' | '24h' | '7d' | '30d'
export type ExplorerScopeMode = 'window' | 'all'

interface EndpointDetailModalProps {
  open: boolean
  endpoint: Endpoint | null
  onClose: () => void
  projectId?: string
  projectName?: string
  environment: EnvironmentType
  timeRange: ExplorerTimeWindow
  scopeMode: ExplorerScopeMode
}

function getStatusCodeBadgeClass(code: number): string {
  if (code >= 500) return 'bg-red-500/15 text-red-400 border-red-500/30'
  if (code >= 400) return 'bg-amber-500/15 text-amber-400 border-amber-500/30'
  if (code >= 300) return 'bg-blue-500/15 text-blue-400 border-blue-500/30'
  return 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
}

export function EndpointDetailModal({
  open,
  endpoint,
  onClose,
  projectId,
  projectName,
  environment,
  timeRange,
  scopeMode,
}: EndpointDetailModalProps) {
  const [metrics, setMetrics] = useState<MetricWindow[]>([])
  const [recentEvents, setRecentEvents] = useState<TelemetryEvent[]>([])
  const [anomalies, setAnomalies] = useState<Anomaly[]>([])
  const [incidents, setIncidents] = useState<Incident[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [chartMetric, setChartMetric] = useState<'requests' | 'latency'>('requests')

  const activeRequestSeqRef = useRef(0)
  const localTz = useMemo(() => getLocalTimeZoneLabel(), [])

  // Lock background document and main workspace scrolling cleanly while modal is open.
  useScrollLock(Boolean(open && endpoint))

  const loadModalDetails = useCallback(async () => {
    if (!open || !endpoint) return

    const requestSeq = ++activeRequestSeqRef.current
    const controller = new AbortController()
    const effectiveRange = scopeMode === 'all' ? undefined : timeRange

    setLoading(true)
    setError(null)
    setMetrics([])
    setRecentEvents([])
    setAnomalies([])
    setIncidents([])

    try {
      const [metricsRes, streamRes, anomaliesRes, incidentsRes] = await Promise.allSettled([
        endpointService.getEndpointMetrics(endpoint.id, timeRange, environment),
        telemetryService.getLiveTrafficStream({
          endpointId: endpoint.id,
          projectId,
          environment,
          timeRange: effectiveRange,
          limit: 12,
        }),
        anomalyService.getAnomalies({
          endpointId: endpoint.id,
          projectId,
          environment,
          timeRange: effectiveRange,
          signal: controller.signal,
          throwOnError: true,
        }),
        incidentService.getIncidents({
          projectId,
          environment,
          timeRange: effectiveRange,
          signal: controller.signal,
          throwOnError: true,
        }),
      ])

      if (controller.signal.aborted || requestSeq !== activeRequestSeqRef.current) {
        return
      }

      if (metricsRes.status === 'fulfilled') {
        setMetrics(Array.isArray(metricsRes.value) ? metricsRes.value : [])
      }
      if (streamRes.status === 'fulfilled') {
        const events = streamRes.value?.events
        setRecentEvents(Array.isArray(events) ? events : [])
      }
      if (anomaliesRes.status === 'fulfilled') {
        const items = Array.isArray(anomaliesRes.value) ? anomaliesRes.value : []
        setAnomalies(
          items.filter(
            (a) =>
              a.endpointId === endpoint.id ||
              (a.endpoint === endpoint.path && a.method === endpoint.method)
          )
        )
      }
      if (incidentsRes.status === 'fulfilled') {
        const items = Array.isArray(incidentsRes.value) ? incidentsRes.value : []
        setIncidents(
          items.filter(
            (inc) => inc.endpoint === endpoint.path && inc.method === endpoint.method
          )
        )
      }

      const rejectedCount = [metricsRes, streamRes, anomaliesRes, incidentsRes].filter(
        (r) => r.status === 'rejected'
      ).length
      if (rejectedCount === 4) {
        setError('Unable to load detailed telemetry, anomalies, or incidents for this endpoint.')
      }
    } catch (err) {
      if (controller.signal.aborted || requestSeq !== activeRequestSeqRef.current) {
        return
      }
      setError(err instanceof Error ? err.message : 'Failed to load endpoint telemetry details.')
    } finally {
      if (!controller.signal.aborted && requestSeq === activeRequestSeqRef.current) {
        setLoading(false)
      }
    }
  }, [open, endpoint, projectId, environment, timeRange, scopeMode])

  useEffect(() => {
    if (!open || !endpoint) {
      activeRequestSeqRef.current += 1
      return
    }
    void loadModalDetails()
  }, [open, endpoint, loadModalDetails])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  const healthExplanation = useMemo(
    () => (endpoint ? explainEndpointHealth(endpoint) : null),
    [endpoint]
  )

  const chartSeries = useMemo(() => prepareExplorerChartSeries(metrics), [metrics])

  const statusBreakdown = useMemo(() => {
    if (!endpoint) return []
    const dist = endpoint.statusDistribution || { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 }
    const total = dist['2xx'] + dist['3xx'] + dist['4xx'] + dist['5xx']
    return [
      { key: '2xx', label: '2xx Success', count: dist['2xx'], barClass: 'bg-emerald-500', textClass: 'text-emerald-400' },
      { key: '3xx', label: '3xx Redirect', count: dist['3xx'], barClass: 'bg-blue-500', textClass: 'text-blue-400' },
      { key: '4xx', label: '4xx Client Err', count: dist['4xx'], barClass: 'bg-amber-500', textClass: 'text-amber-400' },
      { key: '5xx', label: '5xx Server Err', count: dist['5xx'], barClass: 'bg-red-500', textClass: 'text-red-400' },
    ].map((item) => ({
      ...item,
      pct: total > 0 ? (item.count / total) * 100 : 0,
    }))
  }, [endpoint])

  if (!open || !endpoint || !healthExplanation) {
    return null
  }

  const scopeBadgeText =
    scopeMode === 'all' ? 'All Time' : `Window (${timeRange.toUpperCase()})`
  const lastActivityLocal = endpoint.lastActivity ? formatTimestamp(endpoint.lastActivity) : 'Never'
  const lastActivityUtc = endpoint.lastActivity ? formatUtcTimestamp(endpoint.lastActivity) : ''

  const modalContent = (
    <div
      className="fixed inset-0 z-[100] m-0 w-screen h-screen h-[100dvh] flex items-center justify-center bg-black/65 backdrop-blur-sm p-2 sm:p-4 lg:p-6 overscroll-none"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`Endpoint details for ${endpoint.method} ${endpoint.path}`}
    >
      <div
        className="relative flex w-[96vw] sm:w-[90vw] xl:w-[88vw] max-w-[1160px] h-[94vh] h-[94dvh] sm:h-auto sm:max-h-[90vh] flex-col overflow-hidden rounded-xl border border-cp-border bg-cp-bg shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Sticky / Fixed Modal Header */}
        <div className="shrink-0 flex items-start justify-between gap-4 border-b border-cp-border bg-cp-card px-4 py-3.5 sm:px-6 sm:py-4">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <MethodBadge method={endpoint.method} />
              {endpoint.method === 'OPTIONS' && (
                <span className="rounded border border-zinc-500/30 bg-zinc-500/10 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-zinc-400">
                  CORS Preflight
                </span>
              )}
              <HealthBadge status={healthExplanation.effectiveHealth} />
              <span className="rounded-md border border-cp-border bg-cp-secondary px-2 py-0.5 text-[11px] font-medium text-cp-text-secondary">
                {scopeBadgeText}
              </span>
              <span className="rounded-md border border-cp-border bg-cp-secondary px-2 py-0.5 text-[11px] capitalize text-cp-text-secondary">
                {environment}
              </span>
              {projectName && (
                <span className="rounded-md border border-cp-border bg-cp-secondary px-2 py-0.5 text-[11px] text-cp-text-secondary">
                  {projectName}
                </span>
              )}
            </div>
            <h2
              className="mt-2 break-all font-mono text-base font-semibold text-cp-text sm:text-lg"
              title={endpoint.path}
            >
              {endpoint.path}
            </h2>
            <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-cp-text-secondary">
              <span className="inline-flex items-center gap-1" title={`${lastActivityLocal} (${localTz}) | ${lastActivityUtc}`}>
                <Clock className="h-3.5 w-3.5" />
                Last activity: {endpoint.lastActivity ? formatRelativeTime(endpoint.lastActivity) : 'No activity'}
              </span>
              {endpoint.lastActivity && (
                <span className="font-mono text-[11px] text-cp-text-secondary/80">
                  {lastActivityLocal} ({localTz}) · {lastActivityUtc}
                </span>
              )}
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => void loadModalDetails()}
              disabled={loading}
              title="Refresh endpoint modal"
              className="inline-flex items-center gap-1.5 rounded-lg border border-cp-border bg-cp-secondary px-2.5 py-1.5 text-xs font-medium text-cp-text-secondary transition-colors hover:bg-cp-elevated hover:text-cp-text disabled:opacity-50"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
              <span className="hidden sm:inline">Refresh</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close endpoint details modal"
              className="rounded-lg border border-cp-border bg-cp-secondary p-1.5 text-cp-text-secondary transition-colors hover:bg-cp-elevated hover:text-cp-text"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Independently Scrollable Modal Content */}
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain space-y-5 p-4 sm:p-6">
          {error && (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-300">
              <div className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
                <span>{error}</span>
              </div>
              <button
                type="button"
                onClick={() => void loadModalDetails()}
                className="shrink-0 rounded-md border border-red-400/40 bg-red-500/20 px-2.5 py-1 font-medium text-red-200 hover:bg-red-500/30"
              >
                Retry
              </button>
            </div>
          )}

          {/* Health Classification Explanation */}
          <div className="rounded-xl border border-cp-border bg-cp-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Info className="h-4 w-4 text-cp-crimson" />
                <h3 className="text-xs font-semibold uppercase tracking-wider text-cp-text">
                  Health Classification Breakdown
                </h3>
              </div>
              <HealthBadge status={healthExplanation.effectiveHealth} />
            </div>
            <p className="mt-2 text-xs leading-relaxed text-cp-text-secondary">
              {healthExplanation.summary}
            </p>
            <div className="mt-3 grid grid-cols-2 gap-2.5 text-xs sm:grid-cols-4">
              <div className="rounded-lg border border-cp-border bg-cp-secondary px-3 py-2">
                <span className="text-[11px] text-cp-text-secondary">Client 4xx Rate</span>
                <p className="mt-0.5 font-mono font-semibold text-amber-400">
                  {formatPercentage(healthExplanation.rate4xxPct)}
                </p>
                <span className="text-[10px] text-cp-text-secondary">
                  {formatNumber(healthExplanation.count4xx)} responses
                </span>
              </div>
              <div className="rounded-lg border border-cp-border bg-cp-secondary px-3 py-2">
                <span className="text-[11px] text-cp-text-secondary">Server 5xx Rate</span>
                <p
                  className={cn(
                    'mt-0.5 font-mono font-semibold',
                    healthExplanation.count5xx > 0 ? 'text-red-400' : 'text-cp-text'
                  )}
                >
                  {formatPercentage(healthExplanation.rate5xxPct)}
                </p>
                <span className="text-[10px] text-cp-text-secondary">
                  {formatNumber(healthExplanation.count5xx)} responses
                </span>
              </div>
              <div className="rounded-lg border border-cp-border bg-cp-secondary px-3 py-2">
                <span className="text-[11px] text-cp-text-secondary">Total Error Rate</span>
                <p
                  className={cn(
                    'mt-0.5 font-mono font-semibold',
                    endpoint.errorRate > 5
                      ? 'text-red-400'
                      : endpoint.errorRate > 1
                        ? 'text-amber-400'
                        : 'text-cp-text'
                  )}
                >
                  {formatPercentage(endpoint.errorRate)}
                </p>
                <span className="text-[10px] text-cp-text-secondary">4xx + 5xx combined</span>
              </div>
              <div className="rounded-lg border border-cp-border bg-cp-secondary px-3 py-2">
                <span className="text-[11px] text-cp-text-secondary">Sample Volume</span>
                <p className="mt-0.5 font-mono font-semibold text-cp-text">
                  {formatNumber(endpoint.requestCount)}
                </p>
                <span className="text-[10px] text-cp-text-secondary">
                  {endpoint.requestCount < 5 ? '< 5 min threshold' : 'Threshold met'}
                </span>
              </div>
            </div>
            <p className="mt-2.5 text-[11px] text-cp-text-secondary/90">
              Policy: {healthExplanation.ruleNote}
            </p>
          </div>

          {/* Latency & Traffic KPIs */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <div className="rounded-xl border border-cp-border bg-cp-card p-3.5">
              <span className="text-[11px] uppercase tracking-wider text-cp-text-secondary">
                Requests
              </span>
              <p className="mt-1 font-mono text-lg font-bold text-cp-text">
                {formatNumber(endpoint.requestCount)}
              </p>
              <span className="text-[10px] text-cp-text-secondary">{scopeBadgeText}</span>
            </div>
            <div className="rounded-xl border border-cp-border bg-cp-card p-3.5">
              <span className="text-[11px] uppercase tracking-wider text-cp-text-secondary">
                Avg Latency
              </span>
              <p className="mt-1 font-mono text-lg font-bold text-cp-text">
                {endpoint.requestCount > 0 ? formatLatency(endpoint.avgLatency) : '—'}
              </p>
              <span className="text-[10px] text-cp-text-secondary">Arithmetic mean</span>
            </div>
            <div className="rounded-xl border border-cp-border bg-cp-card p-3.5">
              <span className="text-[11px] uppercase tracking-wider text-cp-text-secondary">
                P50 Latency
              </span>
              <p className="mt-1 font-mono text-lg font-bold text-cp-healthy">
                {endpoint.requestCount > 0 ? formatLatency(endpoint.p50Latency) : '—'}
              </p>
              <span className="text-[10px] text-cp-text-secondary">Median duration</span>
            </div>
            <div className="rounded-xl border border-cp-border bg-cp-card p-3.5">
              <span className="text-[11px] uppercase tracking-wider text-cp-text-secondary">
                P95 Latency
              </span>
              <p className="mt-1 font-mono text-lg font-bold text-cp-crimson">
                {endpoint.requestCount > 0 ? formatLatency(endpoint.p95Latency) : '—'}
              </p>
              <span className="text-[10px] text-cp-text-secondary">95th percentile</span>
            </div>
            <div className="rounded-xl border border-cp-border bg-cp-card p-3.5">
              <span className="text-[11px] uppercase tracking-wider text-cp-text-secondary">
                P99 Latency
              </span>
              <p className="mt-1 font-mono text-lg font-bold text-purple-400">
                {endpoint.requestCount > 0 ? formatLatency(endpoint.p99Latency) : '—'}
              </p>
              <span className="text-[10px] text-cp-text-secondary">99th percentile</span>
            </div>
            <div className="rounded-xl border border-cp-border bg-cp-card p-3.5">
              <span className="text-[11px] uppercase tracking-wider text-cp-text-secondary">
                Last Activity
              </span>
              <p className="mt-1 text-sm font-semibold text-cp-text">
                {endpoint.lastActivity ? formatRelativeTime(endpoint.lastActivity) : 'Never'}
              </p>
              <span className="text-[10px] text-cp-text-secondary truncate block" title={lastActivityUtc}>
                {lastActivityLocal}
              </span>
            </div>
          </div>

          {/* HTTP Status Code Breakdown */}
          <div className="rounded-xl border border-cp-border bg-cp-card p-4">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-cp-text">
                Status Code Distribution
              </h3>
              <span className="text-[11px] text-cp-text-secondary">
                {scopeBadgeText}
              </span>
            </div>
            <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-cp-secondary">
              {statusBreakdown.map((item) =>
                item.pct > 0 ? (
                  <div
                    key={item.key}
                    className={item.barClass}
                    style={{ width: `${item.pct}%` }}
                    title={`${item.label}: ${formatNumber(item.count)} (${item.pct.toFixed(1)}%)`}
                  />
                ) : null
              )}
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
              {statusBreakdown.map((item) => (
                <div
                  key={item.key}
                  className="flex items-center justify-between rounded-lg border border-cp-border bg-cp-secondary px-2.5 py-1.5 text-xs"
                >
                  <span className={cn('font-medium', item.textClass)}>{item.key}</span>
                  <span className="font-mono text-cp-text">
                    {formatNumber(item.count)}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Request & Latency History Chart */}
          <div className="min-w-0 rounded-xl border border-cp-border bg-cp-card p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-cp-text">
                  <Activity className="h-3.5 w-3.5 text-cp-crimson" />
                  Request & Latency History
                </h3>
                <p className="mt-0.5 text-[11px] text-cp-text-secondary">
                  {scopeMode === 'all'
                    ? `Rolling ${timeRange.toUpperCase()} time-series buckets · Local time (${localTz})`
                    : `Buckets across active ${timeRange.toUpperCase()} window (${environment}) · Local time (${localTz})`}
                </p>
              </div>
              <div className="flex items-center rounded-lg border border-cp-border bg-cp-secondary p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setChartMetric('requests')}
                  className={cn(
                    'rounded-md px-2.5 py-1 font-medium transition-colors',
                    chartMetric === 'requests'
                      ? 'bg-cp-card text-cp-text shadow-sm'
                      : 'text-cp-text-secondary hover:text-cp-text'
                  )}
                >
                  Requests
                </button>
                <button
                  type="button"
                  onClick={() => setChartMetric('latency')}
                  className={cn(
                    'rounded-md px-2.5 py-1 font-medium transition-colors',
                    chartMetric === 'latency'
                      ? 'bg-cp-card text-cp-text shadow-sm'
                      : 'text-cp-text-secondary hover:text-cp-text'
                  )}
                >
                  Latency (P95 / P50)
                </button>
              </div>
            </div>

            {loading ? (
              <Skeleton className="h-52 w-full rounded-lg" />
            ) : chartSeries.length === 0 ? (
              <p className="py-8 text-center text-xs text-cp-text-secondary">
                No time-series buckets recorded for this endpoint in the {timeRange.toUpperCase()} window.
              </p>
            ) : (
              <div className="h-52 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  {chartMetric === 'requests' ? (
                    <AreaChart data={chartSeries} margin={{ top: 6, right: 8, left: 0, bottom: 0 }}>
                      <defs>
                        <linearGradient id="modalReqFill" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#e11d48" stopOpacity={0.3} />
                          <stop offset="95%" stopColor="#e11d48" stopOpacity={0} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.12)" />
                      <XAxis
                        dataKey="timestamp"
                        tickFormatter={(val) => formatAnalyticsAxisTick(String(val), timeRange)}
                        tick={{ fontSize: 10, fill: '#94a3b8' }}
                        minTickGap={34}
                        interval="preserveStartEnd"
                        tickLine={false}
                      />
                      <YAxis
                        tick={{ fontSize: 10, fill: '#94a3b8' }}
                        width={42}
                        allowDecimals={false}
                        tickFormatter={(v) => formatNumber(Number(v))}
                        tickLine={false}
                      />
                      <Tooltip
                        content={({ active, payload }) => {
                          if (!active || !payload?.length) return null
                          const point = payload[0].payload as ExplorerChartPoint
                          const timeFmt = formatAnalyticsTooltipTime(point.timestamp)
                          return (
                            <div className="rounded-lg border border-cp-border bg-cp-card px-3 py-2 text-xs shadow-lg">
                              <p className="font-medium text-cp-text">
                                {timeFmt.localLabel} ({localTz})
                              </p>
                              <p className="text-[10px] text-cp-text-secondary">{timeFmt.utcLabel}</p>
                              <div className="mt-1.5 space-y-0.5 font-mono">
                                <p className="text-cp-text">
                                  Requests: {formatNumber(point.requests)}
                                </p>
                                {point.hasObservations && point.p95LatencyPlot !== null ? (
                                  <>
                                    <p className="text-cp-text-secondary">
                                      P95 Latency: {formatLatency(point.p95LatencyPlot)}
                                    </p>
                                    <p className="text-cp-text-secondary">
                                      Error Rate: {formatPercentage(point.errorRatePlot ?? 0)}
                                    </p>
                                  </>
                                ) : (
                                  <p className="text-cp-text-secondary/80 italic">
                                    No observations in this bucket
                                  </p>
                                )}
                              </div>
                            </div>
                          )
                        }}
                      />
                      <Area
                        type="monotone"
                        dataKey="requests"
                        stroke="#e11d48"
                        strokeWidth={2}
                        fill="url(#modalReqFill)"
                        isAnimationActive={false}
                      />
                    </AreaChart>
                  ) : (
                    <ComposedChart data={chartSeries} margin={{ top: 6, right: 8, left: 0, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.12)" />
                      <XAxis
                        dataKey="timestamp"
                        tickFormatter={(val) => formatAnalyticsAxisTick(String(val), timeRange)}
                        tick={{ fontSize: 10, fill: '#94a3b8' }}
                        minTickGap={34}
                        interval="preserveStartEnd"
                        tickLine={false}
                      />
                      <YAxis
                        tick={{ fontSize: 10, fill: '#94a3b8' }}
                        width={52}
                        tickFormatter={(v) => formatLatency(Number(v))}
                        tickLine={false}
                      />
                      <Tooltip
                        content={({ active, payload }) => {
                          if (!active || !payload?.length) return null
                          const point = payload[0].payload as ExplorerChartPoint
                          const timeFmt = formatAnalyticsTooltipTime(point.timestamp)
                          return (
                            <div className="rounded-lg border border-cp-border bg-cp-card px-3 py-2 text-xs shadow-lg">
                              <p className="font-medium text-cp-text">
                                {timeFmt.localLabel} ({localTz})
                              </p>
                              <p className="text-[10px] text-cp-text-secondary">{timeFmt.utcLabel}</p>
                              <div className="mt-1.5 space-y-0.5 font-mono">
                                <p className="text-cp-text">
                                  Requests: {formatNumber(point.requests)}
                                </p>
                                {point.hasObservations ? (
                                  <>
                                    <p className="text-cp-crimson">
                                      P95 Latency: {point.p95LatencyPlot !== null ? formatLatency(point.p95LatencyPlot) : '—'}
                                    </p>
                                    <p className="text-cp-healthy">
                                      P50 Latency: {point.p50LatencyPlot !== null ? formatLatency(point.p50LatencyPlot) : '—'}
                                    </p>
                                  </>
                                ) : (
                                  <p className="text-cp-text-secondary/80 italic">
                                    No latency sampled (0 requests)
                                  </p>
                                )}
                              </div>
                            </div>
                          )
                        }}
                      />
                      <Line
                        type="monotone"
                        dataKey="p95LatencyPlot"
                        name="P95 Latency"
                        stroke="#E63946"
                        strokeWidth={2}
                        dot={{ r: 2.5 }}
                        connectNulls={false}
                        isAnimationActive={false}
                      />
                      <Line
                        type="monotone"
                        dataKey="p50LatencyPlot"
                        name="P50 Latency"
                        stroke="#48C78E"
                        strokeWidth={1.75}
                        dot={{ r: 2 }}
                        connectNulls={false}
                        isAnimationActive={false}
                      />
                    </ComposedChart>
                  )}
                </ResponsiveContainer>
              </div>
            )}
          </div>

          {/* Related Incidents & Anomalies */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="min-w-0 rounded-xl border border-cp-border bg-cp-card p-4">
              <div className="mb-2.5 flex items-center justify-between">
                <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-cp-text">
                  <ShieldAlert className="h-3.5 w-3.5 text-cp-crimson" />
                  Related Incidents
                </h3>
                <span className="font-mono text-xs text-cp-text-secondary">
                  {incidents.length}
                </span>
              </div>
              {loading ? (
                <div className="space-y-2">
                  <Skeleton className="h-12 w-full" />
                  <Skeleton className="h-12 w-full" />
                </div>
              ) : incidents.length === 0 ? (
                <p className="py-4 text-xs text-cp-text-secondary">
                  No incidents matched for this route in scope.
                </p>
              ) : (
                <div className="space-y-2">
                  {incidents.slice(0, 5).map((inc) => (
                    <Link
                      key={inc.id}
                      to={`/incidents/${inc.id}`}
                      onClick={onClose}
                      className="block rounded-lg border border-cp-border bg-cp-secondary p-2.5 transition-colors hover:border-cp-crimson/40 hover:bg-cp-elevated"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <SeverityBadge severity={inc.severity} />
                        <StatusBadge status={inc.status} />
                      </div>
                      <p className="mt-1.5 line-clamp-1 text-xs font-medium text-cp-text">
                        {inc.title}
                      </p>
                      <p className="mt-0.5 text-[11px] text-cp-text-secondary">
                        Last seen {formatRelativeTime(inc.lastOccurred)}
                      </p>
                    </Link>
                  ))}
                </div>
              )}
            </div>

            <div className="min-w-0 rounded-xl border border-cp-border bg-cp-card p-4">
              <div className="mb-2.5 flex items-center justify-between">
                <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-cp-text">
                  <Zap className="h-3.5 w-3.5 text-amber-400" />
                  Related Anomalies
                </h3>
                <span className="font-mono text-xs text-cp-text-secondary">
                  {anomalies.length}
                </span>
              </div>
              {loading ? (
                <div className="space-y-2">
                  <Skeleton className="h-12 w-full" />
                  <Skeleton className="h-12 w-full" />
                </div>
              ) : anomalies.length === 0 ? (
                <p className="py-4 text-xs text-cp-text-secondary">
                  No anomalies recorded for this route in scope.
                </p>
              ) : (
                <div className="space-y-2">
                  {anomalies.slice(0, 5).map((anom) => {
                    const fmt = formatAnomalyMetricDetails(anom)
                    return (
                      <Link
                        key={anom.id}
                        to={`/anomalies/${anom.id}`}
                        onClick={onClose}
                        className="block rounded-lg border border-cp-border bg-cp-secondary p-2.5 transition-colors hover:border-cp-crimson/40 hover:bg-cp-elevated"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <SeverityBadge severity={anom.severity} />
                          <span className="font-mono text-[11px] text-cp-text-secondary">
                            {fmt.metricLabel}
                          </span>
                        </div>
                        <p className="mt-1.5 line-clamp-2 text-xs text-cp-text">
                          {anom.description}
                        </p>
                        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-cp-text-secondary">
                          <span>Baseline: {fmt.baselineText}</span>
                          <span className="font-semibold text-cp-crimson">
                            Observed: {fmt.observedText}
                          </span>
                          <span>Score: {fmt.scoreText}</span>
                        </div>
                        <p
                          className="mt-1 text-[11px] text-cp-text-secondary"
                          title={formatUtcTimestamp(anom.detectedAt)}
                        >
                          Detected {formatRelativeTime(anom.detectedAt)}
                        </p>
                      </Link>
                    )
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Recent Live Request Samples */}
          <div className="rounded-xl border border-cp-border bg-cp-card p-4">
            <div className="mb-2.5 flex items-center justify-between">
              <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-cp-text">
                <Terminal className="h-3.5 w-3.5 text-cp-text-secondary" />
                Recent Telemetry Samples
              </h3>
              <span className="text-[11px] text-cp-text-secondary">
                Latest {recentEvents.length} recorded
              </span>
            </div>
            {loading ? (
              <div className="space-y-2">
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-9 w-full" />
              </div>
            ) : recentEvents.length === 0 ? (
              <p className="py-4 text-xs text-cp-text-secondary">
                No individual request samples returned in the current scope.
              </p>
            ) : (
              <div className="divide-y divide-cp-border rounded-lg border border-cp-border bg-cp-secondary">
                {recentEvents.map((ev) => (
                  <div key={ev.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs sm:flex-nowrap sm:gap-3">
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <span
                        className={cn(
                          'inline-flex shrink-0 rounded border px-1.5 py-0.5 font-mono text-[11px] font-semibold',
                          getStatusCodeBadgeClass(ev.statusCode)
                        )}
                      >
                        {ev.statusCode}
                      </span>
                      <span className="truncate font-mono text-cp-text" title={ev.rawPath || ev.endpoint}>
                        {ev.rawPath || ev.endpoint}
                      </span>
                      {ev.error && (
                        <span className="truncate text-[11px] text-red-400" title={ev.error}>
                          {ev.error}
                        </span>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-3 font-mono text-[11px] text-cp-text-secondary">
                      <span>{formatLatency(ev.responseTime)}</span>
                      <span title={`${formatTimestamp(ev.timestamp)} (${localTz}) · ${formatUtcTimestamp(ev.timestamp)}`}>
                        {formatRelativeTime(ev.timestamp)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Sticky / Fixed Modal Footer */}
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-3 border-t border-cp-border bg-cp-card px-4 py-3.5 sm:px-6">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-cp-border bg-cp-secondary px-4 py-2 text-xs font-medium text-cp-text-secondary transition-colors hover:bg-cp-elevated hover:text-cp-text"
          >
            Close
          </button>
          <Link
            to={`/explorer/${endpoint.id}`}
            onClick={onClose}
            className="inline-flex items-center gap-1.5 rounded-lg bg-cp-crimson px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-cp-crimson/90"
          >
            Open Full Endpoint Page
            <ExternalLink className="h-3.5 w-3.5" />
          </Link>
        </div>
      </div>
    </div>
  )

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(modalContent, document.body)
  }
  return modalContent
}
