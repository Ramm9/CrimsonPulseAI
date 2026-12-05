import { useState, useEffect, useMemo } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import {
  ArrowLeft,
  ShieldAlert,
} from 'lucide-react'
import {
  AreaChart,
  Area,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts'
import { endpointService } from '@/services/endpointService'
import { anomalyService } from '@/services/anomalyService'
import { telemetryService } from '@/services/telemetryService'
import type { Endpoint, Anomaly, MetricWindow, TelemetryEvent } from '@/types'
import { useAppStore } from '@/store/appStore'
import { MethodBadge } from '@/components/shared/MethodBadge'
import { HealthBadge } from '@/components/shared/HealthBadge'
import { SeverityBadge } from '@/components/shared/SeverityBadge'
import {
  formatAnomalyMetricDetails,
  getLocalTimeZoneLabel,
  prepareExplorerChartSeries,
  type ExplorerChartPoint,
} from '@/utils/apiExplorer'
import { normalizeEndpointHealth } from '@/utils/dashboard'
import {
  formatAnalyticsAxisTick,
  formatAnalyticsTooltipTime,
} from '@/utils/projects'
import {
  formatNumber,
  formatLatency,
  formatPercentage,
  formatRelativeTime,
  formatTimestamp,
  formatUtcTimestamp,
} from '@/utils/helpers'

export function EndpointDetailsPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const currentEnvironment = useAppStore((s) => s.currentEnvironment)
  const timeRange = useAppStore((s) => s.timeRange)

  const [endpoint, setEndpoint] = useState<Endpoint | null>(null)
  const [metrics, setMetrics] = useState<MetricWindow[]>([])
  const [recentRequests, setRecentRequests] = useState<TelemetryEvent[]>([])
  const [anomalies, setAnomalies] = useState<Anomaly[]>([])
  const [loading, setLoading] = useState(true)

  const localTz = useMemo(() => getLocalTimeZoneLabel(), [])

  useEffect(() => {
    const controller = new AbortController()
    let active = true

    async function loadEndpointData() {
      if (!id) {
        setLoading(false)
        return
      }
      setLoading(true)
      try {
        const [ep, metricData, streamData, anomalyList] = await Promise.all([
          endpointService.getEndpoint(id, { environment: currentEnvironment, timeRange }),
          endpointService.getEndpointMetrics(id, timeRange, currentEnvironment),
          telemetryService
            .getLiveTrafficStream({
              endpointId: id,
              environment: currentEnvironment,
              timeRange,
              limit: 25,
            })
            .catch(() => ({ events: [] as TelemetryEvent[] })),
          anomalyService.getAnomalies({
            endpointId: id,
            environment: currentEnvironment,
            timeRange,
            signal: controller.signal,
          }),
        ])
        if (!active || controller.signal.aborted) return
        setEndpoint(ep ?? null)
        setMetrics(Array.isArray(metricData) ? metricData : [])
        setRecentRequests(Array.isArray(streamData?.events) ? streamData.events : [])
        setAnomalies(Array.isArray(anomalyList) ? anomalyList : [])
      } catch (err) {
        if (!controller.signal.aborted) {
          console.error('Failed to load endpoint details:', err)
        }
      } finally {
        if (active && !controller.signal.aborted) setLoading(false)
      }
    }

    void loadEndpointData()
    return () => {
      active = false
      controller.abort()
    }
  }, [id, currentEnvironment, timeRange])

  const chartSeries = useMemo(() => prepareExplorerChartSeries(metrics), [metrics])

  if (loading) {
    return (
      <div className="space-y-6 pb-12">
        <div className="h-6 w-36 bg-cp-elevated animate-pulse rounded" />
        <div className="h-28 bg-cp-card animate-pulse rounded-xl" />
        <div className="h-72 bg-cp-card animate-pulse rounded-xl" />
      </div>
    )
  }

  if (!endpoint) {
    return (
      <div className="rounded-xl border border-cp-border bg-cp-card p-12 text-center">
        <h2 className="text-xl font-bold text-cp-text">Endpoint Not Found</h2>
        <p className="mt-2 text-sm text-cp-text-secondary">
          No telemetry stream discovered for endpoint ID {id}.
        </p>
        <button
          onClick={() => navigate('/explorer')}
          className="mt-4 inline-flex items-center gap-2 rounded-lg bg-cp-crimson px-4 py-2 text-sm font-medium text-white"
        >
          <ArrowLeft className="h-4 w-4" /> Back to API Explorer
        </button>
      </div>
    )
  }

  const totalStatus =
    endpoint.statusDistribution['2xx'] +
      endpoint.statusDistribution['3xx'] +
      endpoint.statusDistribution['4xx'] +
      endpoint.statusDistribution['5xx'] || 1

  const p2xx = Math.round((endpoint.statusDistribution['2xx'] / totalStatus) * 100)
  const p3xx = Math.round((endpoint.statusDistribution['3xx'] / totalStatus) * 100)
  const p4xx = Math.round((endpoint.statusDistribution['4xx'] / totalStatus) * 100)
  const p5xx = Math.round((endpoint.statusDistribution['5xx'] / totalStatus) * 100)
  const effectiveHealth = normalizeEndpointHealth(endpoint)

  return (
    <div className="space-y-6 pb-12 min-w-0 w-full">
      {/* Back button & Title */}
      <div>
        <button
          onClick={() => navigate('/explorer')}
          className="mb-3 inline-flex items-center gap-1.5 text-xs text-cp-text-secondary hover:text-cp-text transition-colors"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> Back to API Explorer
        </button>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            <MethodBadge method={endpoint.method} />
            <h1 className="break-all font-mono text-xl font-bold text-cp-text sm:text-2xl">
              {endpoint.path}
            </h1>
            <HealthBadge status={effectiveHealth} />
          </div>
          <div
            className="shrink-0 text-xs text-cp-text-secondary"
            title={
              endpoint.lastActivity
                ? `${formatTimestamp(endpoint.lastActivity)} (${localTz}) · ${formatUtcTimestamp(endpoint.lastActivity)}`
                : undefined
            }
          >
            Last active:{' '}
            <strong className="text-cp-text">
              {endpoint.lastActivity ? formatRelativeTime(endpoint.lastActivity) : 'Never'}
            </strong>
          </div>
        </div>
      </div>

      {/* KPI Cards Strip */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
        <div className="rounded-xl border border-cp-border bg-cp-card p-4">
          <div className="text-xs text-cp-text-secondary">REQUEST VOLUME</div>
          <div className="mt-2 text-xl font-bold font-mono text-cp-text">
            {formatNumber(endpoint.requestCount)}
          </div>
          <div className="mt-1 text-xs text-cp-healthy">
            {timeRange.toUpperCase()} window ({currentEnvironment})
          </div>
        </div>

        <div className="rounded-xl border border-cp-border bg-cp-card p-4">
          <div className="text-xs text-cp-text-secondary">P50 LATENCY</div>
          <div className="mt-2 text-xl font-bold font-mono text-cp-healthy">
            {endpoint.requestCount > 0 ? formatLatency(endpoint.p50Latency) : '—'}
          </div>
          <div className="mt-1 text-xs text-cp-text-secondary">Median duration</div>
        </div>

        <div className="rounded-xl border border-cp-border bg-cp-card p-4">
          <div className="text-xs text-cp-text-secondary">P95 LATENCY</div>
          <div className="mt-2 text-xl font-bold font-mono text-cp-crimson">
            {endpoint.requestCount > 0 ? formatLatency(endpoint.p95Latency) : '—'}
          </div>
          <div className="mt-1 text-xs text-cp-text-secondary">95th percentile</div>
        </div>

        <div className="rounded-xl border border-cp-border bg-cp-card p-4">
          <div className="text-xs text-cp-text-secondary">P99 LATENCY</div>
          <div className="mt-2 text-xl font-bold font-mono text-purple-400">
            {endpoint.requestCount > 0 ? formatLatency(endpoint.p99Latency) : '—'}
          </div>
          <div className="mt-1 text-xs text-cp-text-secondary">99th percentile</div>
        </div>

        <div className="rounded-xl border border-cp-border bg-cp-card p-4">
          <div className="text-xs text-cp-text-secondary">ERROR RATE</div>
          <div className="mt-2 text-xl font-bold font-mono text-cp-warning">
            {formatPercentage(endpoint.errorRate)}
          </div>
          <div className="mt-1 text-xs text-cp-text-secondary">4xx/5xx responses</div>
        </div>
      </div>

      {/* Status Code Distribution Bar */}
      <div className="rounded-xl border border-cp-border bg-cp-card p-5">
        <h3 className="text-sm font-semibold text-cp-text mb-3">HTTP Status Distribution</h3>
        <div className="flex h-3 w-full overflow-hidden rounded-full bg-cp-secondary">
          <div style={{ width: `${p2xx}%` }} className="bg-cp-healthy" title={`2xx: ${p2xx}%`} />
          <div style={{ width: `${p3xx}%` }} className="bg-blue-400" title={`3xx: ${p3xx}%`} />
          <div style={{ width: `${p4xx}%` }} className="bg-cp-warning" title={`4xx: ${p4xx}%`} />
          <div style={{ width: `${p5xx}%` }} className="bg-cp-critical" title={`5xx: ${p5xx}%`} />
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs font-mono text-cp-text-secondary">
          <div className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-cp-healthy" />
            <span>
              2xx OK: {p2xx}% ({formatNumber(endpoint.statusDistribution['2xx'])})
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-blue-400" />
            <span>
              3xx Redirect: {p3xx}% ({formatNumber(endpoint.statusDistribution['3xx'])})
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-cp-warning" />
            <span>
              4xx Client Err: {p4xx}% ({formatNumber(endpoint.statusDistribution['4xx'])})
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-cp-critical" />
            <span>
              5xx Server Err: {p5xx}% ({formatNumber(endpoint.statusDistribution['5xx'])})
            </span>
          </div>
        </div>
      </div>

      {/* Latency & Throughput Charts */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="min-w-0 rounded-xl border border-cp-border bg-cp-card p-5">
          <div className="mb-4 flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-cp-text">
              Request Throughput ({timeRange.toUpperCase()})
            </h3>
            <span className="text-[11px] text-cp-text-secondary">Local time ({localTz})</span>
          </div>
          <div className="h-64">
            {chartSeries.length === 0 ? (
              <div className="flex h-full items-center justify-center text-xs text-cp-text-secondary">
                No time-series throughput buckets recorded in this window.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartSeries} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="epReqGradient" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#969AA5" stopOpacity={0.25} />
                      <stop offset="95%" stopColor="#969AA5" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--cp-border))" vertical={false} />
                  <XAxis
                    dataKey="timestamp"
                    tickFormatter={(val) => formatAnalyticsAxisTick(String(val), timeRange)}
                    stroke="rgb(var(--cp-text-secondary))"
                    fontSize={11}
                    minTickGap={34}
                    interval="preserveStartEnd"
                    tickLine={false}
                  />
                  <YAxis
                    stroke="rgb(var(--cp-text-secondary))"
                    fontSize={11}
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
                        <div className="rounded-lg border border-cp-border bg-cp-elevated px-3 py-2 text-xs shadow-lg">
                          <p className="font-medium text-cp-text">
                            {timeFmt.localLabel} ({localTz})
                          </p>
                          <p className="text-[10px] text-cp-text-secondary">{timeFmt.utcLabel}</p>
                          <p className="mt-1.5 font-mono text-cp-text">
                            Requests: {formatNumber(point.requests)}
                          </p>
                          {!point.hasObservations && (
                            <p className="mt-0.5 text-[11px] text-cp-text-secondary italic">
                              No observations recorded in bucket
                            </p>
                          )}
                        </div>
                      )
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="requests"
                    stroke="#969AA5"
                    strokeWidth={2}
                    fill="url(#epReqGradient)"
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        <div className="min-w-0 rounded-xl border border-cp-border bg-cp-card p-5">
          <div className="mb-4 flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-cp-text">
              Latency Percentiles (P50, P95)
            </h3>
            <span className="text-[11px] text-cp-text-secondary">
              Empty buckets omitted · Local time ({localTz})
            </span>
          </div>
          <div className="h-64">
            {chartSeries.length === 0 ? (
              <div className="flex h-full items-center justify-center text-xs text-cp-text-secondary">
                No time-series latency buckets recorded in this window.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartSeries} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--cp-border))" vertical={false} />
                  <XAxis
                    dataKey="timestamp"
                    tickFormatter={(val) => formatAnalyticsAxisTick(String(val), timeRange)}
                    stroke="rgb(var(--cp-text-secondary))"
                    fontSize={11}
                    minTickGap={34}
                    interval="preserveStartEnd"
                    tickLine={false}
                  />
                  <YAxis
                    stroke="rgb(var(--cp-text-secondary))"
                    fontSize={11}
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
                        <div className="rounded-lg border border-cp-border bg-cp-elevated px-3 py-2 text-xs shadow-lg">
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
                              <p className="text-cp-text-secondary italic">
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
                    stroke="#E63946"
                    strokeWidth={2}
                    dot={{ r: 2.5 }}
                    connectNulls={false}
                    name="P95 Latency"
                    isAnimationActive={false}
                  />
                  <Line
                    type="monotone"
                    dataKey="p50LatencyPlot"
                    stroke="#48C78E"
                    strokeWidth={1.5}
                    dot={{ r: 2 }}
                    connectNulls={false}
                    name="P50 Latency"
                    isAnimationActive={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>
      </div>

      {/* Recent Requests Stream */}
      <div className="rounded-xl border border-cp-border bg-cp-card overflow-hidden">
        <div className="p-4 border-b border-cp-border flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-cp-text">Recent Telemetry Requests</h3>
          <span className="text-xs text-cp-text-secondary">
            Observed PostgreSQL telemetry events ({currentEnvironment} · {timeRange.toUpperCase()})
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs font-mono">
            <thead className="bg-cp-secondary/80 text-cp-text-secondary uppercase">
              <tr>
                <th className="py-2.5 px-4">Status</th>
                <th className="py-2.5 px-4">Method & Path</th>
                <th className="py-2.5 px-4 text-right">Response Time</th>
                <th className="py-2.5 px-4 text-right">Env / App Version</th>
                <th className="py-2.5 px-4 text-right font-sans">Timestamp</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-cp-border/40">
              {recentRequests.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 px-4 text-center font-sans text-xs text-cp-text-secondary">
                    No TelemetryEvent requests recorded for this endpoint in the {timeRange.toUpperCase()} ({currentEnvironment}) window.
                  </td>
                </tr>
              ) : (
                recentRequests.map((r) => (
                  <tr key={r.id} className="hover:bg-cp-elevated/40">
                    <td className="py-2.5 px-4">
                      <span
                        className={`inline-block px-2 py-0.5 rounded font-bold ${
                          r.statusCode >= 500
                            ? 'bg-cp-critical/10 text-cp-critical'
                            : r.statusCode >= 400
                            ? 'bg-cp-warning/10 text-cp-warning'
                            : 'bg-cp-healthy/10 text-cp-healthy'
                        }`}
                      >
                        {r.statusCode}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-cp-text">
                      <span className="text-cp-crimson font-semibold">{r.method || endpoint.method}</span>{' '}
                      <span className="break-all">{r.rawPath || r.endpoint || endpoint.path}</span>
                    </td>
                    <td className="py-2.5 px-4 text-right text-cp-text">
                      {formatLatency(Math.round(r.responseTime))}
                    </td>
                    <td className="py-2.5 px-4 text-right text-cp-text-secondary">
                      {r.environment || currentEnvironment}
                      {r.appVersion ? ` · v${r.appVersion}` : ''}
                    </td>
                    <td
                      className="py-2.5 px-4 text-right text-cp-text-secondary font-sans whitespace-nowrap"
                      title={`${formatTimestamp(r.timestamp)} (${localTz}) · ${formatUtcTimestamp(r.timestamp)}`}
                    >
                      {formatRelativeTime(r.timestamp)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Full-Width Anomaly History */}
      <div className="w-full rounded-xl border border-cp-border bg-cp-card p-5">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-sm font-semibold text-cp-text flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-cp-crimson" /> Anomaly History
          </h3>
          <span className="text-xs text-cp-text-secondary">{anomalies.length} recorded</span>
        </div>
        {anomalies.length === 0 ? (
          <div className="py-8 text-center text-xs text-cp-text-secondary">
            No anomalies flagged for this endpoint.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {anomalies.map((anom) => {
              const fmt = formatAnomalyMetricDetails(anom)
              return (
                <div
                  key={anom.id}
                  onClick={() => navigate(`/anomalies/${anom.id}`)}
                  className="cursor-pointer rounded-lg border border-cp-border/60 bg-cp-secondary/50 p-4 hover:border-cp-crimson/40 transition-colors"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 mb-1">
                        <span className="rounded border border-cp-border bg-cp-card px-2 py-0.5 font-mono text-[11px] font-medium text-cp-text-secondary">
                          {fmt.metricLabel}
                        </span>
                        <span
                          className="text-[11px] text-cp-text-secondary"
                          title={`${formatTimestamp(anom.detectedAt)} (${localTz}) · ${formatUtcTimestamp(anom.detectedAt)}`}
                        >
                          {formatRelativeTime(anom.detectedAt)}
                        </span>
                      </div>
                      <p className="text-xs font-semibold text-cp-text">{anom.description}</p>
                    </div>
                    <SeverityBadge severity={anom.severity} />
                  </div>
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-cp-border/50 pt-2.5 text-xs text-cp-text-secondary font-mono">
                    <span>Baseline: {fmt.baselineText}</span>
                    <span className="text-cp-crimson font-bold">Observed: {fmt.observedText}</span>
                    <span>Score: {fmt.scoreText}</span>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
export default EndpointDetailsPage
