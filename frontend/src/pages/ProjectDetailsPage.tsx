import { useState, useEffect, useMemo } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import {
  ArrowLeft,
  Globe,
  Layers,
  Activity,
  AlertTriangle,
  Clock,
  Plug,
  Copy,
  Check,
  Trash2,
  Save,
  ShieldCheck,
  Radio,
  Key,
  RefreshCw,
  Lock,
  Filter,
  Loader2,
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
import { projectService } from '@/services/projectService'
import { endpointService } from '@/services/endpointService'
import { incidentService } from '@/services/incidentService'
import { telemetryService, type DashboardSummary } from '@/services/telemetryService'
import type { Project, Endpoint, Incident, MetricWindow, EnvironmentType } from '@/types'
import { HealthBadge } from '@/components/shared/HealthBadge'
import { MethodBadge } from '@/components/shared/MethodBadge'
import { SeverityBadge } from '@/components/shared/SeverityBadge'
import { StatusBadge } from '@/components/shared/StatusBadge'
import { Tabs } from '@/components/shared/Tabs'
import { Modal } from '@/components/shared/Modal'
import { ConfirmDialog } from '@/components/shared/ConfirmDialog'
import { SearchInput } from '@/components/shared/SearchInput'
import { formatNumber, formatLatency, formatPercentage, formatRelativeTime } from '@/utils/helpers'
import { normalizeEndpointHealth } from '@/utils/dashboard'
import {
  computeProjectEndpointStats,
  filterProjectEndpoints,
  formatAnalyticsAxisTick,
  formatAnalyticsTooltipTime,
  isMaskedOrUnrecoverableKey,
  validateProjectSettings,
  type ProjectSettingsErrors,
} from '@/utils/projects'
import { cn } from '@/utils/cn'
import { useAppStore } from '@/store/appStore'

interface ChartMetricPoint extends MetricWindow {
  axisTick: string
}

interface AnalyticsTooltipProps {
  active?: boolean
  payload?: Array<{
    name?: string
    value?: number
    color?: string
    dataKey?: string
    payload?: ChartMetricPoint
  }>
}

function ProjectAnalyticsTooltip({ active, payload }: AnalyticsTooltipProps) {
  if (!active || !payload || payload.length === 0) return null
  const point = payload[0]?.payload
  if (!point) return null
  const formatted = formatAnalyticsTooltipTime(point.timestamp)

  return (
    <div className="rounded-lg border border-cp-border bg-cp-elevated px-3.5 py-2.5 text-xs shadow-xl space-y-1.5">
      <div>
        <div className="font-semibold text-cp-text">{formatted.localLabel}</div>
        <div className="font-mono text-[10px] text-cp-text-secondary">{formatted.utcLabel}</div>
      </div>
      <div className="space-y-1 border-t border-cp-border/60 pt-1.5">
        {payload.map((entry, idx) => {
          const val = typeof entry.value === 'number' ? entry.value : 0
          const isRequests = entry.dataKey === 'requests'
          return (
            <div key={entry.dataKey || idx} className="flex items-center justify-between gap-4">
              <span className="flex items-center gap-1.5 text-cp-text-secondary">
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: entry.color || '#969AA5' }}
                />
                {entry.name || (isRequests ? 'App Requests' : entry.dataKey)}:
              </span>
              <span className="font-mono font-semibold text-cp-text">
                {isRequests ? formatNumber(val) : formatLatency(val)}
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export function ProjectDetailsPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const { addToast, setCurrentProject } = useAppStore()
  const timeRange = useAppStore((s) => s.timeRange)

  const [project, setProject] = useState<Project | null>(null)
  const [summary, setSummary] = useState<DashboardSummary | null>(null)
  const [endpoints, setEndpoints] = useState<Endpoint[]>([])
  const [incidents, setIncidents] = useState<Incident[]>([])
  const [metrics, setMetrics] = useState<MetricWindow[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState('overview')

  // Endpoint Tab Filters
  const [epSearch, setEpSearch] = useState('')
  const [epMethodFilter, setEpMethodFilter] = useState<string>('ALL')
  const [hidePreflight, setHidePreflight] = useState<boolean>(true)

  // Key & SDK States
  const [projectKeys, setProjectKeys] = useState<any[]>([])
  const [rotatingKey, setRotatingKey] = useState(false)
  const [rotateConfirmOpen, setRotateConfirmOpen] = useState(false)
  const [rotatedKeySecret, setRotatedKeySecret] = useState<string | null>(null)
  const [showRotatedSecretModal, setShowRotatedSecretModal] = useState(false)
  const [copiedRotatedKey, setCopiedRotatedKey] = useState(false)
  const [copiedSnippet, setCopiedSnippet] = useState(false)

  // Settings & Delete States
  const [formName, setFormName] = useState('')
  const [formDescription, setFormDescription] = useState('')
  const [formBaseUrl, setFormBaseUrl] = useState('')
  const [formEnv, setFormEnv] = useState<EnvironmentType>('production')
  const [settingsErrors, setSettingsErrors] = useState<ProjectSettingsErrors>({})
  const [settingsSubmitError, setSettingsSubmitError] = useState<string | null>(null)
  const [savingSettings, setSavingSettings] = useState(false)
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false)
  const [deletingProject, setDeletingProject] = useState(false)

  useEffect(() => {
    let active = true
    async function loadData() {
      if (!id) {
        setLoading(false)
        return
      }
      setCurrentProject(id)
      setLoading(true)
      setLoadError(null)
      try {
        const [p, keys, epList, incList, metricData, summaryData] = await Promise.all([
          projectService.getProject(id),
          projectService.getProjectKeys(id),
          endpointService.getEndpoints(id, { timeRange, windowScoped: true, includeZeroEvents: true }),
          incidentService.getIncidents({ projectId: id, timeRange }),
          telemetryService.getTrafficMetrics(timeRange, id),
          telemetryService.getDashboardSummary(id, undefined, timeRange),
        ])
        if (!active) return
        if (p) {
          setProject(p)
          setFormName(p.name)
          setFormDescription(p.description)
          setFormBaseUrl(p.baseUrl)
          setFormEnv(p.environment)
        }
        setSummary(summaryData)
        setProjectKeys(keys || [])
        setEndpoints(epList)
        setIncidents(incList)
        setMetrics(metricData)
      } catch (err: any) {
        if (!active) return
        console.error('Failed to load project details:', err)
        setLoadError(err?.message || 'Failed to load project details.')
      } finally {
        if (active) setLoading(false)
      }
    }
    loadData()
    return () => {
      active = false
    }
  }, [id, timeRange])

  const endpointStats = useMemo(() => computeProjectEndpointStats(endpoints), [endpoints])

  const filteredEndpoints = useMemo(
    () =>
      filterProjectEndpoints(endpoints, {
        methodFilter: epMethodFilter,
        hidePreflight,
        search: epSearch,
      }),
    [endpoints, epMethodFilter, hidePreflight, epSearch],
  )

  const chartMetrics: ChartMetricPoint[] = useMemo(
    () =>
      metrics.map((m) => ({
        ...m,
        axisTick: formatAnalyticsAxisTick(m.timestamp, timeRange),
      })),
    [metrics, timeRange],
  )

  const hasChartTraffic = useMemo(
    () => metrics.some((m) => m.requests > 0),
    [metrics],
  )

  const handleRotateProjectKey = async () => {
    if (!project || rotatingKey) return
    const activeKey = projectKeys.find((k) => k.status === 'active') || projectKeys[0]
    const keyIdToRotate = activeKey ? activeKey.id : null

    if (!keyIdToRotate) {
      addToast({
        id: Math.random().toString(),
        type: 'error',
        title: 'Key Not Found',
        message: 'No project key ID available to rotate. Manage keys via Integrations.',
      })
      return
    }

    try {
      setRotatingKey(true)
      const res = await projectService.rotateProjectKey(project.id, keyIdToRotate)
      setRotatedKeySecret(res.fullKey)
      setCopiedRotatedKey(false)
      setShowRotatedSecretModal(true)
      const [updatedProject, updatedKeys] = await Promise.all([
        projectService.getProject(project.id),
        projectService.getProjectKeys(project.id),
      ])
      if (updatedProject) setProject(updatedProject)
      setProjectKeys(updatedKeys || [])
      addToast({
        id: Math.random().toString(),
        type: 'success',
        title: 'Key Rotated',
        message: 'Previous key revoked and new one-time secret generated.',
      })
    } catch (err: any) {
      addToast({
        id: Math.random().toString(),
        type: 'error',
        title: 'Rotation Failed',
        message: err.message || 'Failed to rotate project key.',
      })
    } finally {
      setRotatingKey(false)
    }
  }

  const handleCloseRotatedModal = () => {
    setShowRotatedSecretModal(false)
    setRotatedKeySecret(null)
    setCopiedRotatedKey(false)
  }

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!project || savingSettings) return

    setSettingsSubmitError(null)
    const validation = validateProjectSettings({
      name: formName,
      baseUrl: formBaseUrl,
      environment: formEnv,
    })
    setSettingsErrors(validation.errors)
    if (!validation.valid) {
      return
    }

    try {
      setSavingSettings(true)
      const updated = await projectService.updateProject(project.id, {
        name: formName.trim(),
        description: formDescription.trim(),
        baseUrl: formBaseUrl.trim(),
        environment: formEnv,
      })
      if (updated) {
        setProject(updated)
        setFormName(updated.name)
        setFormDescription(updated.description)
        setFormBaseUrl(updated.baseUrl)
        setFormEnv(updated.environment)
        const storeProjects = useAppStore.getState().projects
        useAppStore
          .getState()
          .setProjects(storeProjects.map((p) => (p.id === updated.id ? updated : p)))
        addToast({
          id: Math.random().toString(),
          type: 'success',
          title: 'Saved',
          message: 'Project settings updated successfully',
        })
      }
    } catch (err: any) {
      const msg = err?.message || 'Failed to update project settings'
      setSettingsSubmitError(msg)
      addToast({
        id: Math.random().toString(),
        type: 'error',
        title: 'Error',
        message: msg,
      })
    } finally {
      setSavingSettings(false)
    }
  }

  const handleDeleteProject = async () => {
    if (!project || deletingProject) return
    try {
      setDeletingProject(true)
      await projectService.deleteProject(project.id)
      const storeProjects = useAppStore.getState().projects
      useAppStore
        .getState()
        .setProjects(storeProjects.filter((p) => p.id !== project.id))
      addToast({
        id: Math.random().toString(),
        type: 'info',
        title: 'Project deleted',
        message: `${project.name} and all associated telemetry data have been permanently deleted.`,
      })
      setDeleteConfirmOpen(false)
      navigate('/projects')
    } catch (err: any) {
      addToast({
        id: Math.random().toString(),
        type: 'error',
        title: 'Delete Failed',
        message: err?.message || 'Failed to delete project.',
      })
    } finally {
      setDeletingProject(false)
    }
  }

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="h-8 w-48 bg-cp-elevated animate-pulse rounded" />
        <div className="h-32 bg-cp-card animate-pulse rounded-xl" />
        <div className="h-64 bg-cp-card animate-pulse rounded-xl" />
      </div>
    )
  }

  if (!project) {
    return (
      <div className="rounded-xl border border-cp-border bg-cp-card p-12 text-center space-y-3">
        <h2 className="text-xl font-bold text-cp-text">
          {loadError ? 'Unable to Load Project' : 'Project Not Found'}
        </h2>
        <p className="text-sm text-cp-text-secondary">
          {loadError || 'The requested project does not exist or has been removed.'}
        </p>
        <button
          onClick={() => navigate('/projects')}
          className="mt-2 inline-flex items-center gap-2 rounded-lg bg-cp-crimson px-4 py-2 text-sm font-medium text-white"
        >
          <ArrowLeft className="h-4 w-4" /> Back to Projects
        </button>
      </div>
    )
  }

  const tabs = [
    { id: 'overview', label: 'Overview' },
    { id: 'endpoints', label: 'Endpoints', count: endpointStats.appCount },
    { id: 'analytics', label: 'Analytics' },
    { id: 'incidents', label: 'Incidents', count: incidents.length },
    { id: 'integrations', label: 'SDK Integration' },
    { id: 'settings', label: 'Settings' },
  ]

  const activeKeyObj = projectKeys.find((k) => k.status === 'active') || projectKeys[0]
  const maskedDisplayKey = activeKeyObj?.key || project.apiKey
  const keyIsRecoverable = !isMaskedOrUnrecoverableKey(maskedDisplayKey)

  const sdkSnippet = `# settings.py
import os

CRIMSONPULSE_CONFIG = {
    "ENABLED": True,
    # Pass your secret key via environment variable (never hardcode plaintext keys in source)
    "API_KEY": os.environ.get("CRIMSONPULSE_PROJECT_KEY", "YOUR_PROJECT_KEY"),
    "API_URL": os.environ.get("CRIMSONPULSE_API_URL", "http://127.0.0.1:8000/api/v1/ingest/events/"),
    "ENVIRONMENT": os.environ.get("CRIMSONPULSE_ENV", "${project.environment}"),
    "CAPTURE_HEADERS": False,  # Credential redaction active: Auth tokens & cookies never sent
}

# Add CrimsonPulseMiddleware to the top of MIDDLEWARE for high-precision latency
MIDDLEWARE = [
    "crimsonpulse.middleware.CrimsonPulseMiddleware",
    # ... existing middleware
]`

  const methods = ['ALL', 'GET', 'POST', 'PUT', 'DELETE', 'OPTIONS']

  return (
    <div className="space-y-6 pb-12">
      {/* Back button & Header */}
      <div>
        <button
          onClick={() => navigate('/projects')}
          className="mb-3 inline-flex items-center gap-1.5 text-xs text-cp-text-secondary hover:text-cp-text transition-colors"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> Back to Projects
        </button>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex items-center gap-3">
              <h1 className="text-2xl font-bold text-cp-text sm:text-3xl">{project.name}</h1>
              <HealthBadge status={project.health} />
              <span className="rounded-full bg-cp-elevated px-2.5 py-0.5 text-xs font-medium text-cp-text-secondary capitalize">
                {project.environment}
              </span>
            </div>
            <p className="mt-1 text-sm text-cp-text-secondary">{project.description}</p>
          </div>
          <div className="flex items-center gap-2">
            <span className="font-mono text-xs text-cp-text-secondary flex items-center gap-1.5 bg-cp-elevated px-3 py-1.5 rounded-lg border border-cp-border">
              <Globe className="h-3.5 w-3.5 text-cp-text-secondary" />
              {project.baseUrl}
            </span>
          </div>
        </div>
      </div>

      {/* Tabs navigation */}
      <Tabs tabs={tabs} activeTab={activeTab} onChange={setActiveTab} />

      {/* TAB 1: OVERVIEW */}
      {activeTab === 'overview' && (
        <div className="space-y-6">
          {/* Quick Metrics */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div
              className="rounded-xl border border-cp-border bg-cp-card p-5"
              title={`Application requests (excluding CORS OPTIONS preflights) in the ${timeRange.toUpperCase()} window: ${summary?.appRequests ?? summary?.totalRequests ?? 0}. All-time app requests: ${project.appRequests ?? project.totalRequests}.`}
            >
              <div className="flex items-center justify-between text-xs text-cp-text-secondary">
                <span>APP REQUESTS ({timeRange.toUpperCase()})</span>
                <Activity className="h-4 w-4 text-cp-crimson" />
              </div>
              <div className="mt-2 text-2xl font-bold text-cp-text">
                {formatNumber(summary?.appRequests ?? summary?.totalRequests ?? project.appRequests ?? project.totalRequests)}
              </div>
              <div className="mt-1 text-xs text-cp-text-secondary space-y-0.5">
                <div>
                  {summary?.requestsChange !== undefined
                    ? `${summary.requestsChange >= 0 ? '+' : ''}${summary.requestsChange}% vs prior window · excl. OPTIONS`
                    : `${formatNumber(project.appRequests ?? project.totalRequests)} lifetime app reqs`}
                </div>
                <div className="text-[11px] font-mono text-cp-text-secondary/80">
                  {summary?.preflightRequests !== undefined && summary.preflightRequests > 0
                    ? `+${formatNumber(summary.preflightRequests)} OPTIONS in ${timeRange.toUpperCase()} · `
                    : ''}
                  {formatNumber(project.appRequests ?? project.totalRequests)} app all-time
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-cp-border bg-cp-card p-5">
              <div className="flex items-center justify-between text-xs text-cp-text-secondary">
                <span>ERROR RATE ({timeRange.toUpperCase()})</span>
                <AlertTriangle className="h-4 w-4 text-cp-warning" />
              </div>
              <div className="mt-2 text-2xl font-bold text-cp-text">
                {formatPercentage(summary?.errorRate ?? project.errorRate)}
              </div>
              <div
                className={cn(
                  'mt-1 text-xs space-y-0.5',
                  (summary?.errorRate ?? project.errorRate) > 1 ? 'text-cp-warning' : 'text-cp-healthy',
                )}
              >
                <div>
                  {summary?.clientErrorRate !== undefined
                    ? `${summary.clientErrorRate}% 4xx · ${summary.serverErrorRate ?? 0}% 5xx (excl. OPTIONS)`
                    : summary?.errorRateChange !== undefined
                      ? `${summary.errorRateChange >= 0 ? '+' : ''}${summary.errorRateChange}% vs prior window`
                      : 'Measured in selected window'}
                </div>
              </div>
            </div>

            <div
              className="rounded-xl border border-cp-border bg-cp-card p-5"
              title={`Active discovered HTTP method+path endpoints in the ${timeRange.toUpperCase()} window: ${endpointStats.appCount} application + ${endpointStats.preflightCount} OPTIONS = ${endpointStats.totalInWindow}. All-time registered method+path combinations across history: ${project.endpointCount}.`}
            >
              <div className="flex items-center justify-between text-xs text-cp-text-secondary">
                <span>APP ENDPOINTS ({timeRange.toUpperCase()})</span>
                <Layers className="h-4 w-4 text-blue-400" />
              </div>
              <div className="mt-2 text-2xl font-bold text-cp-text">
                {endpointStats.appCount}
              </div>
              <div className="mt-1 text-xs text-cp-text-secondary space-y-0.5">
                <div>
                  {endpointStats.uniqueAppPaths} unique path{endpointStats.uniqueAppPaths === 1 ? '' : 's'} (method + path)
                </div>
                <div className="text-[11px] font-mono text-cp-text-secondary/80">
                  {endpointStats.preflightCount > 0 ? `${endpointStats.preflightCount} OPTIONS · ` : ''}
                  {project.endpointCount} all-time registered
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-cp-border bg-cp-card p-5">
              <div className="flex items-center justify-between text-xs text-cp-text-secondary">
                <span>P95 LATENCY ({timeRange.toUpperCase()})</span>
                <Clock className="h-4 w-4 text-purple-400" />
              </div>
              <div className="mt-2 text-2xl font-bold text-cp-text">
                {summary && summary.totalRequests > 0 ? formatLatency(summary.p95Latency) : '—'}
              </div>
              <div
                className={cn(
                  'mt-1 text-xs',
                  summary && summary.p95Latency > 1000 ? 'text-cp-warning' : 'text-cp-text-secondary',
                )}
              >
                {summary && summary.totalRequests > 0
                  ? summary.p50Latency !== undefined
                    ? `P50: ${formatLatency(summary.p50Latency)} · excl. OPTIONS`
                    : 'Non-OPTIONS tail latency'
                  : 'No app requests in window'}
              </div>
            </div>
          </div>

          {/* Key Endpoints & Recent Activity */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <div className="rounded-xl border border-cp-border bg-cp-card p-5">
              <div className="mb-4 flex items-center justify-between">
                <h3 className="text-base font-semibold text-cp-text">Top Application Endpoints</h3>
                <button
                  onClick={() => setActiveTab('endpoints')}
                  className="text-xs text-cp-crimson hover:underline"
                >
                  View all ({endpointStats.appCount})
                </button>
              </div>
              {endpointStats.appEndpoints.length === 0 ? (
                <div className="py-8 text-center text-sm text-cp-text-secondary">
                  No application endpoints observed in the {timeRange.toUpperCase()} window.
                </div>
              ) : (
                <div className="divide-y divide-cp-border/50">
                  {endpointStats.appEndpoints.slice(0, 5).map((ep) => (
                    <div
                      key={ep.id}
                      onClick={() => navigate(`/api-explorer/${ep.id}`)}
                      className="flex cursor-pointer items-center justify-between gap-2 py-3 hover:bg-cp-elevated/40 px-2 rounded-lg transition-colors"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <MethodBadge method={ep.method} className="shrink-0" />
                        <span className="font-mono text-xs text-cp-text truncate">{ep.path}</span>
                      </div>
                      <div className="flex items-center gap-4 text-xs font-mono shrink-0">
                        <span className="text-cp-text-secondary">{formatNumber(ep.requestCount)} reqs</span>
                        <span className="text-cp-text">{formatLatency(ep.p95Latency)}</span>
                        <HealthBadge status={normalizeEndpointHealth(ep)} />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-cp-border bg-cp-card p-5">
              <div className="mb-4 flex items-center justify-between">
                <h3 className="text-base font-semibold text-cp-text">Recent Project Incidents</h3>
                <button
                  onClick={() => setActiveTab('incidents')}
                  className="text-xs text-cp-crimson hover:underline"
                >
                  View all ({incidents.length})
                </button>
              </div>
              {incidents.length === 0 ? (
                <div className="py-8 text-center text-sm text-cp-text-secondary">
                  No active incidents recorded for this project.
                </div>
              ) : (
                <div className="space-y-3">
                  {incidents.slice(0, 4).map((inc) => (
                    <div
                      key={inc.id}
                      onClick={() => navigate(`/incidents/${inc.id}`)}
                      className="cursor-pointer rounded-lg border border-cp-border/60 bg-cp-secondary/50 p-3 hover:border-cp-crimson/30 transition-colors"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-medium text-cp-text">{inc.title}</span>
                        <SeverityBadge severity={inc.severity} />
                      </div>
                      <div className="mt-2 flex items-center justify-between text-xs text-cp-text-secondary">
                        <span className="font-mono">{inc.endpoint}</span>
                        <span>{formatRelativeTime(inc.lastOccurred)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: ENDPOINTS */}
      {activeTab === 'endpoints' && (
        <div className="rounded-xl border border-cp-border bg-cp-card overflow-hidden">
          <div className="p-4 border-b border-cp-border space-y-3">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h3 className="text-sm font-semibold text-cp-text">
                  Discovered Endpoints — {timeRange.toUpperCase()} ({filteredEndpoints.length} shown)
                </h3>
                <p className="text-xs text-cp-text-secondary">
                  {endpointStats.appCount} application endpoint{endpointStats.appCount === 1 ? '' : 's'} ({formatNumber(endpointStats.appRequestsInWindow)} reqs)
                  {endpointStats.preflightCount > 0 && (
                    <> · {endpointStats.preflightCount} CORS preflight route{endpointStats.preflightCount === 1 ? '' : 's'} ({formatNumber(endpointStats.preflightRequestsInWindow)} OPTIONS reqs)</>
                  )}
                  {' '}· {project.endpointCount} all-time registered
                </p>
              </div>
              <span className="text-xs text-cp-text-secondary">
                Auto-discovered by CrimsonPulse SDK telemetry
              </span>
            </div>

            {/* Method & Preflight Filter Bar */}
            {endpoints.length > 0 && (
              <div className="flex flex-col gap-2.5 pt-1 lg:flex-row lg:items-center lg:justify-between">
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <Filter size={13} className="text-cp-text-secondary mr-1" />
                  {methods.map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => {
                        setEpMethodFilter(m)
                        if (m === 'OPTIONS' && hidePreflight) {
                          setHidePreflight(false)
                        }
                      }}
                      className={cn(
                        'rounded px-2.5 py-1 font-mono text-[11px] transition-colors',
                        epMethodFilter === m
                          ? 'bg-cp-crimson/15 text-cp-crimson font-semibold'
                          : 'text-cp-text-secondary hover:text-cp-text hover:bg-cp-elevated',
                      )}
                    >
                      {m}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <SearchInput
                    value={epSearch}
                    onChange={setEpSearch}
                    placeholder="Filter endpoint path..."
                    className="w-full sm:w-56"
                  />
                  <label className="flex items-center gap-2 cursor-pointer text-xs text-cp-text-secondary hover:text-cp-text">
                    <input
                      type="checkbox"
                      checked={hidePreflight}
                      onChange={(e) => setHidePreflight(e.target.checked)}
                      className="rounded border-cp-border bg-cp-secondary text-cp-crimson focus:ring-0"
                    />
                    <span className="text-[11px] whitespace-nowrap">Hide CORS Preflight (OPTIONS)</span>
                  </label>
                </div>
              </div>
            )}
          </div>

          {endpoints.length === 0 ? (
            <div className="p-10 text-center space-y-4">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-cp-crimson/10 text-cp-crimson">
                <Radio className="h-6 w-6" />
              </div>
              <div className="max-w-md mx-auto">
                <h4 className="text-base font-semibold text-cp-text">Awaiting First Telemetry Ping</h4>
                <p className="mt-1 text-xs text-cp-text-secondary leading-relaxed">
                  No endpoints observed in the {timeRange.toUpperCase()} window. Endpoints are automatically discovered as soon as your service handles requests with the CrimsonPulse Python SDK middleware enabled.
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                <button
                  onClick={() => setActiveTab('integrations')}
                  className="inline-flex items-center gap-2 rounded-lg bg-cp-crimson px-4 py-2 text-xs font-semibold text-white hover:bg-cp-red transition-colors"
                >
                  <Plug className="h-3.5 w-3.5" /> View SDK Setup Guide
                </button>
              </div>
            </div>
          ) : filteredEndpoints.length === 0 ? (
            <div className="p-10 text-center text-xs text-cp-text-secondary space-y-2">
              <p>No endpoints match the active filters.</p>
              {hidePreflight && endpointStats.preflightCount > 0 && (
                <p className="text-[11px]">
                  Note: {endpointStats.preflightCount} CORS OPTIONS preflight route(s) are currently hidden.
                </p>
              )}
              <button
                type="button"
                onClick={() => {
                  setEpSearch('')
                  setEpMethodFilter('ALL')
                  setHidePreflight(false)
                }}
                className="rounded-lg border border-cp-border bg-cp-secondary px-3 py-1.5 text-xs font-medium text-cp-text hover:bg-cp-elevated transition-colors"
              >
                Reset Filters
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-cp-border bg-cp-secondary/70 text-cp-text-secondary uppercase">
                  <tr>
                    <th className="py-3 px-4">Method</th>
                    <th className="py-3 px-4">Endpoint Path</th>
                    <th className="py-3 px-4 text-right">Requests</th>
                    <th className="py-3 px-4 text-right">P95 Latency</th>
                    <th className="py-3 px-4 text-right">Error Rate</th>
                    <th className="py-3 px-4 text-center">Health</th>
                    <th className="py-3 px-4 text-right">Last Activity</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-cp-border/40 font-mono">
                  {filteredEndpoints.map((ep) => {
                    const effectiveHealth = normalizeEndpointHealth(ep)
                    const isPreflight = ep.method === 'OPTIONS'
                    return (
                      <tr
                        key={ep.id}
                        onClick={() => navigate(`/api-explorer/${ep.id}`)}
                        className="cursor-pointer hover:bg-cp-elevated/50 transition-colors"
                      >
                        <td className="py-3 px-4 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <MethodBadge method={ep.method} />
                            {isPreflight && (
                              <span className="rounded border border-cp-border bg-cp-secondary px-1.5 py-0.5 font-sans text-[10px] text-cp-text-secondary">
                                CORS Preflight
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-4 font-semibold text-cp-text">{ep.path}</td>
                        <td className="py-3 px-4 text-right text-cp-text whitespace-nowrap">
                          {formatNumber(ep.requestCount)}
                        </td>
                        <td className="py-3 px-4 text-right text-cp-text whitespace-nowrap">
                          {formatLatency(ep.p95Latency)}
                        </td>
                        <td className="py-3 px-4 text-right text-cp-text whitespace-nowrap">
                          {formatPercentage(ep.errorRate)}
                        </td>
                        <td className="py-3 px-4 text-center whitespace-nowrap" title={ep.healthReason || undefined}>
                          {isPreflight ? (
                            <span className="text-[11px] font-sans text-cp-text-secondary">
                              Preflight (Excluded from App Health)
                            </span>
                          ) : (
                            <HealthBadge status={effectiveHealth} />
                          )}
                        </td>
                        <td className="py-3 px-4 text-right text-cp-text-secondary font-sans text-xs whitespace-nowrap">
                          {ep.lastActivity ? formatRelativeTime(ep.lastActivity) : 'Awaiting events'}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: ANALYTICS */}
      {activeTab === 'analytics' && (
        <div className="space-y-6">
          <div className="rounded-xl border border-cp-border bg-cp-card p-5">
            <div className="mb-4 flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h3 className="text-base font-semibold text-cp-text">
                  Application Request Throughput ({timeRange.toUpperCase()})
                </h3>
                <p className="text-xs text-cp-text-secondary">
                  Non-OPTIONS requests bucketed across local browser timezone
                </p>
              </div>
              {!hasChartTraffic && (
                <span className="text-xs font-mono text-cp-text-secondary">
                  No requests recorded in window
                </span>
              )}
            </div>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartMetrics} margin={{ top: 8, right: 12, left: -8, bottom: 0 }}>
                  <defs>
                    <linearGradient id="projReqGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#969AA5" stopOpacity={0.25} />
                      <stop offset="95%" stopColor="#969AA5" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--cp-border))" vertical={false} />
                  <XAxis
                    dataKey="axisTick"
                    stroke="rgb(var(--cp-text-secondary))"
                    fontSize={11}
                    tickLine={false}
                    interval="preserveStartEnd"
                    minTickGap={28}
                  />
                  <YAxis stroke="rgb(var(--cp-text-secondary))" fontSize={11} tickLine={false} />
                  <Tooltip content={<ProjectAnalyticsTooltip />} />
                  <Area
                    type="monotone"
                    dataKey="requests"
                    name="App Requests"
                    stroke="#969AA5"
                    strokeWidth={2}
                    fillOpacity={1}
                    fill="url(#projReqGrad)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="rounded-xl border border-cp-border bg-cp-card p-5">
            <div className="mb-4">
              <h3 className="text-base font-semibold text-cp-text">
                P95 & P50 Latency ({timeRange.toUpperCase()})
              </h3>
              <p className="text-xs text-cp-text-secondary">
                Application latency percentiles in milliseconds (excluding OPTIONS preflights)
              </p>
            </div>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartMetrics} margin={{ top: 8, right: 12, left: -8, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--cp-border))" vertical={false} />
                  <XAxis
                    dataKey="axisTick"
                    stroke="rgb(var(--cp-text-secondary))"
                    fontSize={11}
                    tickLine={false}
                    interval="preserveStartEnd"
                    minTickGap={28}
                  />
                  <YAxis
                    stroke="rgb(var(--cp-text-secondary))"
                    fontSize={11}
                    tickLine={false}
                    tickFormatter={(v: number) => `${v}ms`}
                  />
                  <Tooltip content={<ProjectAnalyticsTooltip />} />
                  <Line
                    type="monotone"
                    dataKey="p95Latency"
                    stroke="#E63946"
                    strokeWidth={2}
                    dot={false}
                    name="P95 Latency (ms)"
                  />
                  <Line
                    type="monotone"
                    dataKey="p50Latency"
                    stroke="#48C78E"
                    strokeWidth={1.5}
                    dot={false}
                    name="P50 Latency (ms)"
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: INCIDENTS */}
      {activeTab === 'incidents' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-semibold text-cp-text">Project Incidents</h3>
            <span className="text-xs text-cp-text-secondary">
              Showing incidents associated with this project
            </span>
          </div>
          {incidents.length === 0 ? (
            <div className="rounded-xl border border-cp-border bg-cp-card p-12 text-center text-sm text-cp-text-secondary">
              No incidents reported for this project.
            </div>
          ) : (
            <div className="space-y-3">
              {incidents.map((inc) => (
                <div
                  key={inc.id}
                  onClick={() => navigate(`/incidents/${inc.id}`)}
                  className="cursor-pointer rounded-xl border border-cp-border bg-cp-card p-5 hover:border-cp-crimson/30 transition-all hover:bg-cp-elevated/40"
                >
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-center gap-3">
                      <SeverityBadge severity={inc.severity} />
                      <h4 className="text-base font-medium text-cp-text">{inc.title}</h4>
                      <StatusBadge status={inc.status} />
                    </div>
                    <span className="text-xs text-cp-text-secondary">
                      Last occurred {formatRelativeTime(inc.lastOccurred)}
                    </span>
                  </div>
                  <p className="mt-2 text-xs text-cp-text-secondary">{inc.description}</p>
                  <div className="mt-3 flex items-center gap-4 text-xs font-mono text-cp-text-secondary">
                    <span>Endpoint: <strong className="text-cp-text">{inc.endpoint}</strong></span>
                    <span>Occurrences: <strong className="text-cp-text">{inc.occurrenceCount}</strong></span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 5: INTEGRATIONS */}
      {activeTab === 'integrations' && (
        <div className="space-y-6">
          <div className="rounded-xl border border-cp-border bg-cp-card p-5 space-y-4">
            <div>
              <h3 className="text-base font-semibold text-cp-text mb-1 flex items-center gap-2">
                <Key className="h-4 w-4 text-cp-crimson" />
                Project API Key
              </h3>
              <p className="text-xs text-cp-text-secondary">
                Pass your secret key to the CrimsonPulse Python SDK. Keys are stored as irreversible SHA-256 cryptographic hashes — only a masked identifier is shown after initial generation.
              </p>
            </div>

            <div className="flex flex-col sm:flex-row items-start sm:items-center gap-3">
              <div className="flex items-center gap-2 w-full max-w-lg">
                <input
                  type="text"
                  readOnly
                  value={maskedDisplayKey}
                  aria-label="Masked Project API Key identifier"
                  className="w-full rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 font-mono text-xs text-cp-text"
                />
                <span
                  className="inline-flex items-center gap-1 rounded bg-cp-elevated px-2.5 py-1.5 text-[11px] text-cp-text-secondary whitespace-nowrap border border-cp-border"
                  title="Stored securely as SHA-256 hash. Plaintext secret cannot be recovered after initial reveal."
                >
                  <Lock className="h-3 w-3 text-cp-text-secondary" />
                  {keyIsRecoverable ? 'Active' : 'Masked · SHA-256 Hashed'}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setRotateConfirmOpen(true)}
                  disabled={rotatingKey || !activeKeyObj}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-cp-crimson px-3.5 py-2 text-xs font-semibold text-white hover:bg-cp-red transition-colors disabled:opacity-50"
                  title="Revokes the existing key and generates a new one-time secret token"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${rotatingKey ? 'animate-spin' : ''}`} />
                  {rotatingKey ? 'Rotating...' : 'Rotate Key & Reveal Secret'}
                </button>
              </div>
            </div>

            <div className="rounded-lg border border-cp-border/70 bg-cp-secondary/50 p-3 text-[11px] text-cp-text-secondary space-y-1">
              <p>
                Plaintext secrets cannot be recovered or copied from masked records. If you need to copy a secret key, click <strong className="text-cp-text">Rotate Key &amp; Reveal Secret</strong> to revoke the existing token and generate a fresh one-time key.
              </p>
              {activeKeyObj && (
                <p className="font-mono text-[10px]">
                  Active Key: {activeKeyObj.name} ({activeKeyObj.key})
                  {activeKeyObj.lastUsed ? ` · Last used ${formatRelativeTime(activeKeyObj.lastUsed)}` : ' · Not used yet'}
                </p>
              )}
            </div>
          </div>

          <div className="rounded-xl border border-cp-border bg-cp-card p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base font-semibold text-cp-text">Python SDK Configuration</h3>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(sdkSnippet)
                  setCopiedSnippet(true)
                  setTimeout(() => setCopiedSnippet(false), 2000)
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-cp-border bg-cp-secondary px-2.5 py-1.5 text-xs font-medium text-cp-text hover:bg-cp-elevated transition-colors"
              >
                {copiedSnippet ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-cp-healthy" />
                    <span className="text-cp-healthy">Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    <span>Copy Snippet</span>
                  </>
                )}
              </button>
            </div>
            <p className="text-xs text-cp-text-secondary">
              Add this block into your Django <code className="text-cp-crimson">settings.py</code> using an environment variable for the secret key:
            </p>
            <div className="relative rounded-lg border border-cp-border bg-cp-secondary p-4 font-mono text-xs text-cp-text overflow-x-auto">
              <pre>{sdkSnippet}</pre>
            </div>

            {/* Shell export example */}
            <div className="rounded-lg border border-cp-border/70 bg-cp-secondary p-3 font-mono text-xs text-cp-text-secondary flex items-center justify-between gap-2">
              <code className="truncate">export CRIMSONPULSE_PROJECT_KEY="YOUR_PROJECT_KEY"</code>
              <span className="text-[10px] font-sans text-cp-text-secondary shrink-0">Shell / Container Env</span>
            </div>

            {/* Redaction Guarantee Note */}
            <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/5 p-3 text-xs text-cp-text-secondary flex items-start gap-2.5">
              <ShieldCheck className="h-4 w-4 text-cp-healthy shrink-0 mt-0.5" />
              <span>
                <strong className="text-cp-healthy">Security policy:</strong> Never expose authorization tokens, cookies or sensitive credentials. The CrimsonPulse SDK automatically scrubs <code className="font-mono text-cp-text">Authorization</code>, <code className="font-mono text-cp-text">Cookie</code>, and custom secrets before dispatch.
              </span>
            </div>
          </div>
        </div>
      )}

      {/* TAB 6: SETTINGS */}
      {activeTab === 'settings' && (
        <div className="space-y-6">
          <form
            noValidate
            onSubmit={handleSaveSettings}
            className="rounded-xl border border-cp-border bg-cp-card p-5 space-y-4"
          >
            <h3 className="text-base font-semibold text-cp-text">General Settings</h3>

            {settingsSubmitError && (
              <div className="rounded-lg border border-cp-critical/40 bg-cp-critical/10 px-3.5 py-2.5 text-xs text-cp-critical">
                {settingsSubmitError}
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-cp-text-secondary mb-1">
                Project Name
              </label>
              <input
                type="text"
                value={formName}
                onChange={(e) => {
                  setFormName(e.target.value)
                  if (settingsErrors.name) setSettingsErrors((prev) => ({ ...prev, name: undefined }))
                }}
                className={cn(
                  'w-full max-w-md rounded-lg border bg-cp-secondary px-3 py-2 text-sm text-cp-text focus:outline-none',
                  settingsErrors.name
                    ? 'border-cp-critical'
                    : 'border-cp-border focus:border-cp-crimson',
                )}
              />
              {settingsErrors.name && (
                <p className="mt-1 text-xs text-cp-critical">{settingsErrors.name}</p>
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-cp-text-secondary mb-1">
                Description
              </label>
              <textarea
                value={formDescription}
                onChange={(e) => setFormDescription(e.target.value)}
                rows={2}
                className="w-full max-w-md rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-sm text-cp-text focus:outline-none focus:border-cp-crimson"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-cp-text-secondary mb-1">
                Base URL
              </label>
              <input
                type="url"
                value={formBaseUrl}
                onChange={(e) => {
                  setFormBaseUrl(e.target.value)
                  if (settingsErrors.baseUrl) setSettingsErrors((prev) => ({ ...prev, baseUrl: undefined }))
                }}
                placeholder="http://127.0.0.1:8001 or https://api.example.com"
                className={cn(
                  'w-full max-w-md rounded-lg border bg-cp-secondary px-3 py-2 text-sm font-mono text-cp-text focus:outline-none',
                  settingsErrors.baseUrl
                    ? 'border-cp-critical'
                    : 'border-cp-border focus:border-cp-crimson',
                )}
              />
              {settingsErrors.baseUrl ? (
                <p className="mt-1 text-xs text-cp-critical">{settingsErrors.baseUrl}</p>
              ) : (
                <p className="mt-1 text-[11px] text-cp-text-secondary">
                  Must use http:// or https:// without embedded credentials. Production requires HTTPS unless loopback.
                </p>
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-cp-text-secondary mb-1">
                Environment
              </label>
              <select
                value={formEnv}
                onChange={(e) => setFormEnv(e.target.value as EnvironmentType)}
                className="w-full max-w-md rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-sm text-cp-text focus:outline-none focus:border-cp-crimson"
              >
                <option value="production">Production</option>
                <option value="staging">Staging</option>
                <option value="development">Development</option>
              </select>
            </div>

            <div className="pt-2">
              <button
                type="submit"
                disabled={savingSettings}
                className="inline-flex items-center gap-2 rounded-lg bg-cp-crimson px-4 py-2 text-sm font-medium text-white hover:bg-cp-crimson/80 disabled:opacity-50 transition-colors"
              >
                {savingSettings ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" /> Saving...
                  </>
                ) : (
                  <>
                    <Save className="h-4 w-4" /> Save Changes
                  </>
                )}
              </button>
            </div>
          </form>

          {/* Danger Zone */}
          <div className="rounded-xl border border-cp-critical/30 bg-cp-critical/5 p-5 space-y-3">
            <div>
              <h3 className="text-base font-semibold text-cp-critical">Danger Zone</h3>
              <p className="mt-1 text-xs text-cp-text-secondary">
                Deleting <strong className="text-cp-text">{project.name}</strong> is permanent and cannot be undone.
              </p>
            </div>
            <ul className="list-disc pl-5 text-xs text-cp-text-secondary space-y-1">
              <li>Project configuration, slugs, and all active/revoked API keys</li>
              <li>All ingested telemetry events, latency histories, and throughput metrics</li>
              <li>All discovered endpoints, anomaly detections, incident tickets, and AI investigator threads</li>
            </ul>
            <button
              type="button"
              onClick={() => setDeleteConfirmOpen(true)}
              className="mt-2 inline-flex items-center gap-2 rounded-lg bg-cp-critical px-4 py-2 text-sm font-medium text-white hover:bg-cp-critical/80 transition-colors"
            >
              <Trash2 className="h-4 w-4" /> Delete Project
            </button>
          </div>

          <Modal
            open={deleteConfirmOpen}
            onClose={() => {
              if (!deletingProject) setDeleteConfirmOpen(false)
            }}
            title={`Permanently delete ${project.name}?`}
            size="md"
          >
            <div className="space-y-4">
              <div className="flex items-start gap-3 rounded-lg border border-cp-critical/30 bg-cp-critical/10 p-3 text-xs text-cp-text">
                <AlertTriangle className="h-4 w-4 text-cp-critical shrink-0 mt-0.5" />
                <div className="space-y-1.5">
                  <p className="font-semibold text-cp-critical">This action cannot be undone.</p>
                  <p className="text-cp-text-secondary leading-relaxed">
                    Confirming will permanently erase:
                  </p>
                  <ul className="list-disc pl-4 text-cp-text-secondary space-y-0.5">
                    <li>Project settings and API ingestion keys</li>
                    <li>All telemetry events and analytics time series</li>
                    <li>All {project.endpointCount} discovered endpoints and anomaly records</li>
                    <li>All incidents and AI Investigator conversations / knowledge docs</li>
                  </ul>
                </div>
              </div>

              <div className="flex justify-end gap-3 pt-1">
                <button
                  type="button"
                  disabled={deletingProject}
                  onClick={() => setDeleteConfirmOpen(false)}
                  className="rounded-lg border border-cp-border bg-cp-secondary px-4 py-2 text-sm font-medium text-cp-text hover:bg-cp-elevated disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={deletingProject}
                  onClick={handleDeleteProject}
                  className="inline-flex items-center gap-2 rounded-lg bg-cp-critical px-4 py-2 text-sm font-medium text-white hover:bg-red-600 disabled:opacity-50"
                >
                  {deletingProject ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" /> Deleting...
                    </>
                  ) : (
                    <>
                      <Trash2 className="h-4 w-4" /> Permanently Delete Project
                    </>
                  )}
                </button>
              </div>
            </div>
          </Modal>
        </div>
      )}

      {/* Rotate Key Confirmation */}
      <ConfirmDialog
        open={rotateConfirmOpen}
        onClose={() => setRotateConfirmOpen(false)}
        onConfirm={handleRotateProjectKey}
        title="Rotate Project API Key?"
        message="This will immediately revoke the existing active API key and generate a new secret token. Any running SDK services using the old key will stop ingesting until updated."
        confirmText="Rotate Key"
        variant="danger"
      />

      {/* Rotated Key One-Time Reveal Modal */}
      <Modal
        open={showRotatedSecretModal}
        onClose={handleCloseRotatedModal}
        title="New Project API Key Generated"
      >
        <div className="space-y-4">
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs text-amber-300 space-y-1">
            <div className="flex items-center gap-2 font-semibold text-amber-400">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>Save This Secret Now (Displayed Once)</span>
            </div>
            <p className="text-amber-300/80 leading-relaxed">
              CrimsonPulse AI stores only an irreversible SHA-256 hash and will never display this plaintext key again once you close this dialog.
            </p>
          </div>

          <div className="space-y-1">
            <label className="text-[11px] font-medium text-cp-text-secondary">New Secret Key</label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={rotatedKeySecret || ''}
                className="w-full rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 font-mono text-xs text-cp-text select-all"
              />
              <button
                type="button"
                onClick={() => {
                  if (rotatedKeySecret) {
                    navigator.clipboard.writeText(rotatedKeySecret)
                    setCopiedRotatedKey(true)
                    setTimeout(() => setCopiedRotatedKey(false), 2000)
                    addToast({
                      id: Math.random().toString(),
                      type: 'success',
                      title: 'Copied',
                      message: 'New secret key copied to clipboard',
                    })
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-cp-crimson px-3 py-2 text-xs font-semibold text-white hover:bg-cp-red transition-colors shrink-0"
              >
                {copiedRotatedKey ? <Check className="h-4 w-4 text-white" /> : <Copy className="h-4 w-4" />}
                {copiedRotatedKey ? 'Copied' : 'Copy'}
              </button>
            </div>
          </div>

          <div className="flex justify-end pt-2">
            <button
              type="button"
              onClick={handleCloseRotatedModal}
              className="rounded-lg bg-cp-elevated border border-cp-border px-4 py-2 text-xs font-medium text-cp-text hover:bg-cp-border transition-colors"
            >
              Done
            </button>
          </div>
        </div>
      </Modal>
    </div>
  )
}
export default ProjectDetailsPage
