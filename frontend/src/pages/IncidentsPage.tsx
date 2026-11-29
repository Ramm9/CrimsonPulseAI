import { useState, useMemo, useEffect, useCallback, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  AlertTriangle,
  Clock,
  CheckCircle2,
  AlertCircle,
  User,
  ChevronRight,
  Cpu,
  Sparkles,
  Layers,
  RefreshCw,
  RotateCcw,
} from 'lucide-react'
import { incidentService } from '@/services/incidentService'
import type { Incident } from '@/types'
import { SeverityBadge } from '@/components/shared/SeverityBadge'
import { StatusBadge } from '@/components/shared/StatusBadge'
import { MethodBadge } from '@/components/shared/MethodBadge'
import { SearchInput } from '@/components/shared/SearchInput'
import { DateRangePicker } from '@/components/shared/DateRangePicker'
import { formatRelativeTime } from '@/utils/helpers'
import { useAppStore } from '@/store/appStore'
import { cn } from '@/utils/cn'
import {
  filterIncidents,
  computeIncidentSummary,
  formatAnomalyMetricValue,
  formatDetectorBadgeText,
  isCarriedOverActiveIncident,
  type IncidentListMeta,
} from '@/utils/incidents'

export function IncidentsPage() {
  const navigate = useNavigate()
  const currentProject = useAppStore((s) => s.currentProject)
  const currentEnvironment = useAppStore((s) => s.currentEnvironment)
  const timeRange = useAppStore((s) => s.timeRange)
  const setTimeRange = useAppStore((s) => s.setTimeRange)
  const projects = useAppStore((s) => s.projects)

  const [incidents, setIncidents] = useState<Incident[]>([])
  const [meta, setMeta] = useState<IncidentListMeta | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Filters
  const [search, setSearch] = useState('')
  const [severityFilter, setSeverityFilter] = useState<string>('all')
  const [statusFilter, setStatusFilter] = useState<string>('all')

  const requestSeqRef = useRef(0)
  const activeProject = projects.find((p) => p.id === currentProject || p.slug === currentProject)

  const loadIncidents = useCallback(
    async (isManualRefresh = false) => {
      const seq = ++requestSeqRef.current
      if (isManualRefresh) setRefreshing(true)
      else setLoading(true)
      setError(null)

      try {
        const res = await incidentService.getIncidentsWithMeta({
          projectId: currentProject || undefined,
          environment: currentEnvironment,
          timeRange,
        })
        if (seq !== requestSeqRef.current) return
        setIncidents(res.incidents)
        setMeta(res.meta)
      } catch (err: any) {
        if (seq !== requestSeqRef.current) return
        setError(
          err?.response?.data?.message ||
            err?.message ||
            'Unable to load incidents from CrimsonPulse backend.',
        )
      } finally {
        if (seq === requestSeqRef.current) {
          setLoading(false)
          setRefreshing(false)
        }
      }
    },
    [currentProject, currentEnvironment, timeRange],
  )

  useEffect(() => {
    loadIncidents(false)
  }, [loadIncidents])

  const filteredIncidents = useMemo(() => {
    return filterIncidents(incidents, {
      search,
      severityFilter,
      statusFilter,
    })
  }, [incidents, search, severityFilter, statusFilter])

  // Summary counts computed accurately over scoped incidents
  const summary = useMemo(() => computeIncidentSummary(incidents), [incidents])
  const hasFiltersActive = Boolean(search || severityFilter !== 'all' || statusFilter !== 'all')
  const mlStatus = meta?.mlStatus

  const resetFilters = () => {
    setSearch('')
    setSeverityFilter('all')
    setStatusFilter('all')
  }

  return (
    <div className="space-y-6 pb-12">
      {/* Header */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-cp-text sm:text-3xl flex items-center gap-2.5">
            <AlertTriangle className="h-7 w-7 text-cp-crimson shrink-0" />
            <span>Incident Management</span>
          </h1>
          <p className="text-sm text-cp-text-secondary mt-0.5">
            {mlStatus?.isActive
              ? `Hybrid ML & rule-correlated incident triage • Active model: ${mlStatus.modelName} (${mlStatus.modelVersion})`
              : `Rule-based incident triage & resolution workflows • Active detector: ${mlStatus?.activeDetector || 'cp-rule-detector-v1.0'} (Isolation Forest ML: ${mlStatus?.status || 'NOT_TRAINED'})`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {activeProject && (
            <span className="rounded-lg border border-cp-border bg-cp-secondary px-2.5 py-1.5 text-xs font-medium text-cp-text">
              Project: <span className="text-cp-crimson font-mono">{activeProject.name}</span>
            </span>
          )}
          <span className="rounded-lg border border-cp-border bg-cp-secondary px-2.5 py-1.5 text-xs font-mono uppercase text-cp-text-secondary">
            Env: <strong className="text-cp-text">{currentEnvironment}</strong>
          </span>
          <span
            className="hidden md:inline-flex items-center gap-1.5 rounded-lg border border-cp-border bg-cp-secondary px-2.5 py-1.5 text-xs font-mono text-cp-text-secondary"
            title="Active unresolved incidents remain pinned across historical time windows"
          >
            <Clock className="h-3.5 w-3.5 text-cp-crimson" />
            Window: <strong className="text-cp-text">{timeRange.toUpperCase()}</strong>
          </span>
          <DateRangePicker className="md:hidden" />
          <button
            type="button"
            onClick={() => loadIncidents(true)}
            disabled={loading || refreshing}
            className="inline-flex items-center gap-1.5 rounded-lg border border-cp-border bg-cp-secondary px-2.5 py-1.5 text-xs text-cp-text-secondary hover:bg-cp-elevated hover:text-cp-text transition-colors disabled:opacity-50"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', refreshing && 'animate-spin')} />
            <span className="hidden sm:inline">Refresh</span>
          </button>
        </div>
      </div>

      {/* Backend Error Banner */}
      {error && (
        <div className="rounded-xl border border-cp-critical/40 bg-cp-critical/10 px-4 py-3 text-xs text-cp-critical flex items-center justify-between gap-2">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => loadIncidents(true)}
            className="underline font-semibold hover:text-white shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {/* Window Policy Context Banner */}
      {!loading && !error && meta && meta.carriedOverActiveCount > 0 && (
        <div className="rounded-xl border border-amber-500/25 bg-amber-500/5 px-4 py-2.5 text-xs text-amber-200/90 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <strong>Active Outage Policy:</strong> Showing{' '}
            <span className="font-mono font-semibold">{meta.inWindowCount}</span> in{' '}
            <span className="font-mono uppercase">{timeRange}</span> and{' '}
            <span className="font-mono font-semibold">{meta.carriedOverActiveCount}</span> unresolved
            incident{meta.carriedOverActiveCount === 1 ? '' : 's'} opened earlier (unresolved incidents remain pinned until resolved; resolved tickets respect the{' '}
            <span className="font-mono uppercase">{timeRange}</span> filter).
          </div>
          {timeRange !== '30d' && (
            <button
              type="button"
              onClick={() => setTimeRange('30d')}
              className="self-start sm:self-auto rounded-md border border-amber-400/30 bg-cp-bg/40 px-2.5 py-1 font-mono text-[11px] hover:bg-amber-500/20 shrink-0"
            >
              View 30D History
            </button>
          )}
        </div>
      )}

      {/* KPI Cards Strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-cp-border bg-cp-card p-4 flex items-center gap-4">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-cp-critical/15 text-cp-critical shrink-0">
            <AlertCircle className="h-5 w-5" />
          </div>
          <div>
            <div className="text-xs text-cp-text-secondary">CRITICAL INCIDENTS</div>
            <div className="text-2xl font-bold font-mono text-cp-critical">{summary.criticalActive}</div>
            <div className="text-[11px] text-cp-text-secondary">
              {summary.criticalTotal > summary.criticalActive
                ? `${summary.criticalActive} active · ${summary.criticalTotal - summary.criticalActive} resolved`
                : 'Unresolved critical severity'}
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-cp-border bg-cp-card p-4 flex items-center gap-4">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-cp-warning/15 text-cp-warning shrink-0">
            <Clock className="h-5 w-5" />
          </div>
          <div>
            <div className="text-xs text-cp-text-secondary">OPEN TICKETS</div>
            <div className="text-2xl font-bold font-mono text-cp-text">{summary.openCount}</div>
            <div className="text-[11px] text-cp-text-secondary">
              {summary.acknowledgedCount > 0
                ? `${summary.acknowledgedCount} acknowledged`
                : 'Awaiting acknowledgement'}
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-cp-border bg-cp-card p-4 flex items-center gap-4">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-blue-500/15 text-blue-400 shrink-0">
            <CheckCircle2 className="h-5 w-5" />
          </div>
          <div>
            <div className="text-xs text-cp-text-secondary">IN INVESTIGATION</div>
            <div className="text-2xl font-bold font-mono text-cp-text">{summary.investigatingCount}</div>
            <div className="text-[11px] text-cp-text-secondary">
              {summary.resolvedCount} resolved in scope
            </div>
          </div>
        </div>
      </div>

      {/* Filter and Control Bar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-1 flex-col sm:flex-row sm:items-center gap-3 flex-wrap">
          <SearchInput
            value={search}
            onChange={setSearch}
            placeholder="Search incident, endpoint, method, assignee..."
            className="w-full sm:w-80"
          />

          <select
            aria-label="Filter by severity"
            value={severityFilter}
            onChange={(e) => setSeverityFilter(e.target.value)}
            className="rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-xs text-cp-text focus:outline-none focus:border-cp-crimson"
          >
            <option value="all">All Severities</option>
            <option value="critical">Critical</option>
            <option value="high">High</option>
            <option value="medium">Medium</option>
            <option value="low">Low</option>
          </select>

          <select
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-xs text-cp-text focus:outline-none focus:border-cp-crimson"
          >
            <option value="all">All Statuses</option>
            <option value="open">Open</option>
            <option value="acknowledged">Acknowledged</option>
            <option value="investigating">Investigating</option>
            <option value="resolved">Resolved</option>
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

        <div className="text-xs text-cp-text-secondary font-mono">
          Showing {filteredIncidents.length} of {incidents.length} incidents
        </div>
      </div>

      {/* Incidents List */}
      <div className="space-y-3">
        {loading ? (
          Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-28 rounded-xl bg-cp-card animate-pulse border border-cp-border" />
          ))
        ) : filteredIncidents.length === 0 ? (
          <div className="rounded-xl border border-cp-border bg-cp-card p-12 text-center text-sm text-cp-text-secondary">
            <p className="font-medium text-cp-text">
              {hasFiltersActive
                ? 'No incidents found matching current filters.'
                : `No incidents recorded for ${activeProject ? activeProject.name : 'selected scope'} in ${currentEnvironment}.`}
            </p>
            {hasFiltersActive && (
              <button
                type="button"
                onClick={resetFilters}
                className="mt-3 rounded-lg border border-cp-border bg-cp-secondary px-3 py-1.5 text-xs text-cp-text hover:bg-cp-elevated transition-colors"
              >
                Reset Incident Filters
              </button>
            )}
          </div>
        ) : (
          filteredIncidents.map((inc) => {
            const leadAnomaly = inc.relatedAnomalies?.[0]
            const detector = formatDetectorBadgeText(
              inc.detectorSource || leadAnomaly?.detectorSource || leadAnomaly?.modelVersion,
            )
            const carriedOver = isCarriedOverActiveIncident(inc, timeRange)

            return (
              <div
                key={inc.id}
                onClick={() => navigate(`/incidents/${inc.id}`)}
                className="group cursor-pointer rounded-xl border border-cp-border bg-cp-card p-5 hover:border-cp-crimson/40 hover:bg-cp-elevated/40 transition-all"
              >
                <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                  <div className="space-y-2 flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <SeverityBadge severity={inc.severity} />
                      <h3 className="text-base font-semibold text-cp-text group-hover:text-cp-crimson transition-colors">
                        {inc.title}
                      </h3>
                      <StatusBadge status={inc.status} />
                      <span
                        className={cn(
                          'inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[10px] font-mono',
                          detector.isHybrid
                            ? 'border-cyan-500/25 bg-cyan-500/10 text-cyan-300'
                            : detector.isML
                              ? 'border-purple-500/25 bg-purple-500/10 text-purple-300'
                              : 'border-blue-500/25 bg-blue-500/10 text-blue-300',
                        )}
                      >
                        {detector.isHybrid ? (
                          <Layers className="h-3 w-3" />
                        ) : detector.isML ? (
                          <Sparkles className="h-3 w-3" />
                        ) : (
                          <Cpu className="h-3 w-3" />
                        )}
                        {detector.label}
                      </span>
                      {inc.environment && (
                        <span className="rounded bg-cp-secondary px-1.5 py-0.5 text-[10px] font-mono capitalize text-cp-text-secondary border border-cp-border">
                          {inc.environment}
                        </span>
                      )}
                      {carriedOver && (
                        <span
                          className="rounded bg-amber-500/10 border border-amber-500/25 px-1.5 py-0.5 text-[10px] font-mono text-amber-300"
                          title={`Opened before the current ${timeRange.toUpperCase()} window and remains pinned while unresolved`}
                        >
                          Pinned Active
                        </span>
                      )}
                    </div>

                    <p className="text-xs text-cp-text-secondary line-clamp-1">{inc.description}</p>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-mono text-cp-text-secondary">
                      <span className="flex items-center gap-1.5 text-cp-text">
                        <MethodBadge method={inc.method} />
                        {inc.endpoint}
                      </span>
                      {leadAnomaly && (
                        <span>
                          {leadAnomaly.metric}:{' '}
                          <strong className="text-cp-crimson">
                            {formatAnomalyMetricValue(leadAnomaly.metric, leadAnomaly.observedValue)}
                          </strong>{' '}
                          <span className="text-cp-text-secondary/80">
                            (baseline {formatAnomalyMetricValue(leadAnomaly.metric, leadAnomaly.baselineValue)})
                          </span>
                        </span>
                      )}
                      <span>
                        Occurrences: <strong className="text-cp-text">{inc.occurrenceCount}</strong>
                      </span>
                      <span>First: {formatRelativeTime(inc.firstDetected)}</span>
                      <span>Last: {formatRelativeTime(inc.lastOccurred)}</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-4 self-end lg:self-center shrink-0">
                    <div className="text-right text-xs">
                      <div className="text-cp-text-secondary">Assignee</div>
                      <div className="text-cp-text font-medium flex items-center gap-1">
                        <User className="h-3 w-3 text-cp-crimson" />
                        {inc.assignee ? inc.assignee.name : 'Unassigned'}
                      </div>
                    </div>
                    <ChevronRight className="h-5 w-5 text-cp-text-secondary group-hover:text-cp-crimson group-hover:translate-x-0.5 transition-all" />
                  </div>
                </div>
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
export default IncidentsPage
