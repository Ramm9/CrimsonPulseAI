import { useState, useEffect, useCallback } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import {
  ArrowLeft,
  User,
  Sparkles,
  GitCommit,
  CheckCircle2,
  MessageSquare,
  Send,
  Activity,
  Cpu,
  Layers,
  ArrowRight,
  RotateCcw,
  ShieldAlert,
} from 'lucide-react'
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
  ResponsiveContainer,
} from 'recharts'
import { incidentService } from '@/services/incidentService'
import type { Incident, IncidentStatus, TeamMember } from '@/types'
import { SeverityBadge } from '@/components/shared/SeverityBadge'
import { StatusBadge } from '@/components/shared/StatusBadge'
import { MethodBadge } from '@/components/shared/MethodBadge'
import { formatRelativeTime, formatTimestamp, formatShortDate } from '@/utils/helpers'
import { useAppStore } from '@/store/appStore'
import {
  canUserMutateIncidents,
  formatAnomalyMetricValue,
  formatDetectorBadgeText,
} from '@/utils/incidents'
import { cn } from '@/utils/cn'

export function IncidentDetailsPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const { addToast } = useAppStore()

  const [incident, setIncident] = useState<Incident | null>(null)
  const [members, setMembers] = useState<TeamMember[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [commentText, setCommentText] = useState('')
  const [mutating, setMutating] = useState(false)

  const currentUserRole = (() => {
    try {
      const stored = localStorage.getItem('cp_user')
      return stored ? JSON.parse(stored)?.role : null
    } catch {
      return null
    }
  })()
  const canMutate = canUserMutateIncidents(currentUserRole)

  const loadData = useCallback(async () => {
    if (!id) {
      setLoading(false)
      return
    }
    setLoading(true)
    setError(null)
    try {
      const [item, memberList] = await Promise.all([
        incidentService.getIncident(id),
        incidentService.getOrganizationMembers(),
      ])
      setIncident(item || null)
      setMembers(memberList)
    } catch (err: any) {
      setError(err?.message || `Failed to load incident ${id}.`)
    } finally {
      setLoading(false)
    }
  }, [id])

  useEffect(() => {
    loadData()
  }, [loadData])

  const handleStatusChange = async (newStatus: IncidentStatus) => {
    if (!incident || !canMutate || mutating) return
    setMutating(true)
    try {
      const updated = await incidentService.updateIncidentStatus(incident.id, newStatus)
      setIncident(updated)
      addToast({
        type: 'success',
        title: newStatus === 'resolved' ? 'Incident Resolved' : 'Status Updated',
        message: `Incident status changed to ${newStatus}.`,
      })
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Status Update Failed',
        message: err?.message || 'Unable to update incident status.',
      })
    } finally {
      setMutating(false)
    }
  }

  const handleAssignChange = async (targetUserId: string) => {
    if (!incident || !canMutate || mutating) return
    setMutating(true)
    try {
      const updated = await incidentService.assignIncident(incident.id, targetUserId || null)
      setIncident(updated)
      addToast({
        type: 'success',
        title: targetUserId ? 'Incident Assigned' : 'Incident Unassigned',
        message: updated.assignee
          ? `Assigned to ${updated.assignee.name}.`
          : 'Cleared incident assignee.',
      })
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Assignment Failed',
        message: err?.message || 'Unable to assign incident.',
      })
    } finally {
      setMutating(false)
    }
  }

  const handleAddComment = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!incident || !canMutate || !commentText.trim() || mutating) return
    setMutating(true)
    try {
      const updated = await incidentService.addComment(incident.id, commentText.trim())
      setIncident(updated)
      setCommentText('')
      addToast({
        type: 'success',
        title: 'Comment Added',
        message: 'Your engineering note was saved to the incident thread.',
      })
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Comment Failed',
        message: err?.message || 'Unable to post comment.',
      })
    } finally {
      setMutating(false)
    }
  }

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="h-6 w-36 bg-cp-elevated animate-pulse rounded" />
        <div className="h-32 bg-cp-card animate-pulse rounded-xl" />
        <div className="h-80 bg-cp-card animate-pulse rounded-xl" />
      </div>
    )
  }

  if (!incident) {
    return (
      <div className="rounded-xl border border-cp-border bg-cp-card p-12 text-center">
        <h2 className="text-xl font-bold text-cp-text">Incident Not Found</h2>
        <p className="mt-2 text-sm text-cp-text-secondary">
          {error || `No incident recorded with ID ${id}.`}
        </p>
        <button
          onClick={() => navigate('/incidents')}
          className="mt-4 inline-flex items-center gap-2 rounded-lg bg-cp-crimson px-4 py-2 text-sm font-medium text-white"
        >
          <ArrowLeft className="h-4 w-4" /> Back to Incidents
        </button>
      </div>
    )
  }

  const relatedAnomalies = incident.relatedAnomalies || []
  const latencyAnomaly = relatedAnomalies.find((a) => a.metric.toLowerCase().includes('latency'))
  const latencySeries = (incident.telemetryEvidence?.latencySeries || []).map((pt) => ({
    time: formatShortDate(pt.timestamp),
    latency: pt.latency,
    statusCode: pt.statusCode,
  }))
  const errorGroups = incident.telemetryEvidence?.errorGroups || []
  const endpointMetrics = incident.telemetryEvidence?.endpointMetrics
  const mlStatus = incident.mlStatus || incident.telemetryEvidence?.mlStatus
  const detectorInfo = formatDetectorBadgeText(
    incident.detectorSource || relatedAnomalies[0]?.detectorSource || relatedAnomalies[0]?.modelVersion,
  )

  return (
    <div className="space-y-6 pb-12">
      {/* Back button & Title Bar */}
      <div>
        <button
          onClick={() => navigate('/incidents')}
          className="mb-3 inline-flex items-center gap-1.5 text-xs text-cp-text-secondary hover:text-cp-text transition-colors"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> Back to Incidents
        </button>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <SeverityBadge severity={incident.severity} />
              <h1 className="text-xl font-bold text-cp-text sm:text-2xl">{incident.title}</h1>
              <StatusBadge status={incident.status} />
            </div>
            <div className="flex flex-wrap items-center gap-2.5 font-mono text-xs text-cp-text-secondary">
              <MethodBadge method={incident.method} />
              <span className="text-cp-text">{incident.endpoint}</span>
              {incident.projectName && (
                <>
                  <span>•</span>
                  <span>{incident.projectName}</span>
                </>
              )}
              {incident.environment && (
                <span className="rounded bg-cp-secondary px-1.5 py-0.5 text-[10px] capitalize border border-cp-border">
                  {incident.environment}
                </span>
              )}
              <span>•</span>
              <span>Detected {formatRelativeTime(incident.firstDetected)}</span>
            </div>
          </div>

          {/* Lifecycle Actions */}
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Update incident status"
              value={incident.status}
              disabled={!canMutate || mutating}
              onChange={(e) => handleStatusChange(e.target.value as IncidentStatus)}
              className="rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-xs font-semibold text-cp-text focus:outline-none focus:border-cp-crimson disabled:opacity-50"
            >
              <option value="open">Status: Open</option>
              <option value="acknowledged">Status: Acknowledged</option>
              <option value="investigating">Status: Investigating</option>
              <option value="resolved">Status: Resolved</option>
            </select>

            {canMutate && incident.status === 'open' && (
              <button
                type="button"
                disabled={mutating}
                onClick={() => handleStatusChange('acknowledged')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-300 hover:bg-amber-500/20 disabled:opacity-50 transition-colors"
              >
                Acknowledge
              </button>
            )}

            {canMutate && incident.status !== 'resolved' ? (
              <button
                type="button"
                disabled={mutating}
                onClick={() => handleStatusChange('resolved')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-cp-healthy px-3.5 py-2 text-xs font-semibold text-black hover:bg-cp-healthy/90 disabled:opacity-50 transition-colors"
              >
                <CheckCircle2 className="h-4 w-4" /> Resolve Incident
              </button>
            ) : canMutate ? (
              <button
                type="button"
                disabled={mutating}
                onClick={() => handleStatusChange('open')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-cp-crimson/40 bg-cp-crimson/10 px-3.5 py-2 text-xs font-semibold text-cp-crimson hover:bg-cp-crimson/20 disabled:opacity-50 transition-colors"
              >
                <RotateCcw className="h-3.5 w-3.5" /> Reopen Incident
              </button>
            ) : null}
          </div>
        </div>

        {!canMutate && (
          <div className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-200 flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>
              Your organization role is <strong>viewer</strong> (read-only). Status changes, assignments, and comments are restricted to developers, admins, and owners.
            </span>
          </div>
        )}
      </div>

      {/* Two-Column Grid */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Left Column (2 cols): Summary, Detector/AI Context, Telemetry Evidence, Errors, Comments */}
        <div className="space-y-6 lg:col-span-2">
          {/* Summary Card */}
          <div className="rounded-xl border border-cp-border bg-cp-card p-5">
            <h3 className="text-sm font-semibold text-cp-text mb-2">Incident Description</h3>
            <p className="text-xs text-cp-text-secondary leading-relaxed">{incident.description}</p>

            <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-4 border-t border-cp-border/50 pt-4 text-xs font-mono">
              <div>
                <span className="text-cp-text-secondary font-sans block">Occurrences</span>
                <span className="text-base font-bold text-cp-text">{incident.occurrenceCount}</span>
              </div>
              <div>
                <span className="text-cp-text-secondary font-sans block">Last Spike</span>
                <span className="text-sm font-bold text-cp-crimson">
                  {formatRelativeTime(incident.lastOccurred)}
                </span>
              </div>
              <div>
                <span className="text-cp-text-secondary font-sans block">Endpoint Error Rate</span>
                <span className="text-base font-bold text-cp-text">
                  {endpointMetrics ? `${endpointMetrics.errorRate}%` : '—'}
                </span>
              </div>
              <div>
                <span className="text-cp-text-secondary font-sans block">Endpoint P95</span>
                <span className="text-base font-bold text-cp-text">
                  {endpointMetrics ? `${endpointMetrics.p95Latency} ms` : '—'}
                </span>
              </div>
            </div>
          </div>

          {/* Detection Source & Correlated Anomalies */}
          <div className="rounded-xl border border-cp-crimson/30 bg-cp-crimson/5 p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-cp-crimson font-semibold text-sm">
                {detectorInfo.isHybrid ? (
                  <Layers className="h-4 w-4" />
                ) : detectorInfo.isML ? (
                  <Sparkles className="h-4 w-4" />
                ) : (
                  <Cpu className="h-4 w-4" />
                )}
                <span>Detection Summary ({detectorInfo.label})</span>
              </div>
              <button
                onClick={() => navigate(`/ai-investigator?incident=${incident.id}`)}
                className="inline-flex items-center gap-1 text-xs text-cp-crimson hover:underline font-medium"
              >
                Open in AI Investigator <ArrowRight className="h-3 w-3" />
              </button>
            </div>

            <p className="text-xs text-cp-text leading-relaxed">
              {incident.aiSummary ||
                `Threshold anomaly recorded on ${incident.method} ${incident.endpoint}.`}
            </p>

            {mlStatus && (
              <div className="text-[11px] font-mono text-cp-text-secondary border-t border-cp-crimson/20 pt-2">
                ML Engine State:{' '}
                <strong className={mlStatus.isActive ? 'text-emerald-400' : 'text-amber-300'}>
                  {mlStatus.isActive
                    ? `ACTIVE (${mlStatus.modelName} ${mlStatus.modelVersion})`
                    : `${mlStatus.status} — rule fallback (${mlStatus.fallbackDetector}) active`}
                </strong>
              </div>
            )}

            {relatedAnomalies.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                {relatedAnomalies.map((anom) => (
                  <div
                    key={anom.id}
                    className="rounded-lg border border-cp-border/70 bg-cp-card/90 p-3 text-xs space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-cp-text">{anom.metric}</span>
                      <span className="font-mono text-[10px] text-cp-text-secondary">
                        {anom.detectorSource || anom.modelVersion}
                      </span>
                    </div>
                    <div className="font-mono text-cp-text-secondary">
                      Observed:{' '}
                      <strong className="text-cp-crimson">
                        {formatAnomalyMetricValue(anom.metric, anom.observedValue)}
                      </strong>{' '}
                      · Baseline:{' '}
                      <strong className="text-cp-text">
                        {formatAnomalyMetricValue(anom.metric, anom.baselineValue)}
                      </strong>
                    </div>
                    <div className="flex items-center justify-between text-[10px] font-mono text-cp-text-secondary">
                      <span>Score: {anom.anomalyScore}</span>
                      <span>{formatRelativeTime(anom.detectedAt)}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Performance Evidence Chart (Real Neon Telemetry) */}
          <div className="rounded-xl border border-cp-border bg-cp-card p-5">
            <h3 className="text-sm font-semibold text-cp-text mb-1 flex items-center gap-2">
              <Activity className="h-4 w-4 text-cp-crimson" />
              Observed Request Latency Evidence
            </h3>
            <p className="text-xs text-cp-text-secondary mb-4">
              {latencySeries.length > 0
                ? `Measured application request latencies (${latencySeries.length} Neon telemetry samples, OPTIONS preflights excluded)`
                : 'No stored application telemetry samples available around this incident window'}
            </p>
            {latencySeries.length > 0 ? (
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={latencySeries}>
                    <defs>
                      <linearGradient id="incSpike" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#E63946" stopOpacity={0.3} />
                        <stop offset="95%" stopColor="#E63946" stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--cp-border))" vertical={false} />
                    <XAxis dataKey="time" stroke="rgb(var(--cp-text-secondary))" fontSize={11} tickLine={false} />
                    <YAxis stroke="rgb(var(--cp-text-secondary))" fontSize={11} tickLine={false} unit="ms" />
                    <Tooltip contentStyle={{ backgroundColor: 'rgb(var(--cp-elevated))', borderColor: 'rgb(var(--cp-border))', color: 'rgb(var(--cp-text))' }} />
                    {latencyAnomaly && (
                      <ReferenceLine
                        y={latencyAnomaly.baselineValue}
                        stroke="#F59E0B"
                        strokeDasharray="4 4"
                        label={{
                          value: `Baseline ${latencyAnomaly.baselineValue}ms`,
                          fill: '#F59E0B',
                          fontSize: 10,
                          position: 'insideTopRight',
                        }}
                      />
                    )}
                    <Area
                      type="monotone"
                      dataKey="latency"
                      stroke="#E63946"
                      strokeWidth={2}
                      fill="url(#incSpike)"
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <div className="rounded-lg border border-cp-border/50 bg-cp-secondary/40 p-6 text-center text-xs text-cp-text-secondary">
                No telemetry points stored in Neon PostgreSQL for this endpoint window.
              </div>
            )}
          </div>

          {/* Real Captured Error Groups */}
          <div className="rounded-xl border border-cp-border bg-cp-card p-5">
            <h3 className="text-sm font-semibold text-cp-text mb-3">Captured Error Groups</h3>
            {errorGroups.length === 0 ? (
              <div className="rounded-lg border border-cp-border/50 bg-cp-secondary/50 p-4 text-xs text-cp-text-secondary">
                Zero HTTP 4xx/5xx error events recorded for{' '}
                <code className="text-cp-text font-mono">
                  {incident.method} {incident.endpoint}
                </code>
                . This incident was triggered purely by latency threshold deviation.
              </div>
            ) : (
              <div className="space-y-2 text-xs font-mono">
                {errorGroups.map((grp, idx) => (
                  <div key={idx} className="rounded-lg border border-cp-border/50 bg-cp-secondary p-3">
                    <div
                      className={cn(
                        'flex items-center justify-between font-semibold',
                        grp.statusCode >= 500 ? 'text-cp-critical' : 'text-cp-warning',
                      )}
                    >
                      <span>
                        HTTP {grp.statusCode}: {grp.errorType}
                      </span>
                      <span>
                        {grp.count} {grp.count === 1 ? 'occurrence' : 'occurrences'}
                      </span>
                    </div>
                    <div className="mt-1 text-cp-text-secondary">{grp.message}</div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Comments Section */}
          <div className="rounded-xl border border-cp-border bg-cp-card p-5 space-y-4">
            <h3 className="text-sm font-semibold text-cp-text flex items-center gap-2">
              <MessageSquare className="h-4 w-4 text-cp-text-secondary" /> Incident Discussion (
              {incident.comments.length})
            </h3>

            {incident.comments.length === 0 ? (
              <p className="text-xs text-cp-text-secondary">
                No engineering notes yet. Add triage findings or mitigation updates below.
              </p>
            ) : (
              <div className="space-y-3">
                {incident.comments.map((comment) => (
                  <div
                    key={comment.id}
                    className="rounded-lg border border-cp-border/50 bg-cp-secondary/60 p-3 text-xs"
                  >
                    <div className="flex items-center justify-between text-cp-text-secondary mb-1">
                      <span className="font-semibold text-cp-text">{comment.userName}</span>
                      <span>{formatRelativeTime(comment.createdAt)}</span>
                    </div>
                    <p className="text-cp-text leading-relaxed">{comment.content}</p>
                  </div>
                ))}
              </div>
            )}

            <form onSubmit={handleAddComment} className="flex gap-2 pt-2">
              <input
                type="text"
                value={commentText}
                disabled={!canMutate || mutating}
                onChange={(e) => setCommentText(e.target.value)}
                placeholder={
                  canMutate
                    ? 'Add an engineering note or mitigation update...'
                    : 'Viewer role cannot add comments'
                }
                className="flex-1 rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-xs text-cp-text focus:outline-none focus:border-cp-crimson disabled:opacity-50"
              />
              <button
                type="submit"
                disabled={!canMutate || !commentText.trim() || mutating}
                className="inline-flex items-center gap-1.5 rounded-lg bg-cp-crimson px-4 py-2 text-xs font-semibold text-white hover:bg-cp-red disabled:opacity-50 transition-colors"
              >
                <Send className="h-3.5 w-3.5" /> Post
              </button>
            </form>
          </div>
        </div>

        {/* Right Column (1 col): Metadata + Assignment, Context, Timeline */}
        <div className="space-y-6">
          {/* Metadata & Assignment Card */}
          <div className="rounded-xl border border-cp-border bg-cp-card p-5 space-y-3 text-xs">
            <h3 className="text-sm font-semibold text-cp-text">Incident Metadata</h3>

            <div className="space-y-1.5 border-b border-cp-border/50 pb-3">
              <label
                htmlFor="incident-assignee-select"
                className="text-cp-text-secondary flex items-center justify-between"
              >
                <span>Assignee:</span>
                <span className="text-cp-text font-medium flex items-center gap-1">
                  <User className="h-3 w-3 text-cp-crimson" />
                  {incident.assignee ? incident.assignee.name : 'Unassigned'}
                </span>
              </label>
              <select
                id="incident-assignee-select"
                aria-label="Assign incident to team member"
                value={incident.assignee?.id || ''}
                disabled={!canMutate || mutating}
                onChange={(e) => handleAssignChange(e.target.value)}
                className="w-full rounded-lg border border-cp-border bg-cp-secondary px-2.5 py-1.5 text-xs text-cp-text focus:outline-none focus:border-cp-crimson disabled:opacity-50"
              >
                <option value="">Unassigned</option>
                {members.map((m) => {
                  const targetId = m.userId || m.id
                  return (
                    <option key={targetId} value={targetId}>
                      {m.name} ({m.role})
                    </option>
                  )
                })}
              </select>
            </div>

            <div className="flex justify-between border-b border-cp-border/50 pb-2">
              <span className="text-cp-text-secondary">First Detected:</span>
              <span className="font-mono text-cp-text">{formatTimestamp(incident.firstDetected)}</span>
            </div>

            <div className="flex justify-between border-b border-cp-border/50 pb-2">
              <span className="text-cp-text-secondary">Last Occurred:</span>
              <span className="font-mono text-cp-text">{formatTimestamp(incident.lastOccurred)}</span>
            </div>

            {incident.resolvedAt && (
              <div className="flex justify-between">
                <span className="text-cp-text-secondary">Resolved At:</span>
                <span className="font-mono text-emerald-400">{formatTimestamp(incident.resolvedAt)}</span>
              </div>
            )}
          </div>

          {/* Deployment / Runtime Telemetry Context Card */}
          {incident.deploymentInfo && (
            <div className="rounded-xl border border-cp-border bg-cp-card p-5 space-y-3 text-xs">
              <h3 className="text-sm font-semibold text-cp-text flex items-center gap-2">
                <GitCommit className="h-4 w-4 text-purple-400" />
                {incident.deploymentInfo.configured ? 'Correlated Deployment' : 'Runtime Context'}
              </h3>

              {incident.deploymentInfo.configured ? (
                <div className="space-y-2 font-mono">
                  <div className="flex justify-between border-b border-cp-border/50 pb-1.5">
                    <span className="text-cp-text-secondary font-sans">Version:</span>
                    <span className="text-cp-text font-bold">{incident.deploymentInfo.version}</span>
                  </div>
                  <div className="flex justify-between border-b border-cp-border/50 pb-1.5">
                    <span className="text-cp-text-secondary font-sans">Commit:</span>
                    <span className="text-purple-400">{incident.deploymentInfo.commitHash}</span>
                  </div>
                  <div className="flex justify-between border-b border-cp-border/50 pb-1.5">
                    <span className="text-cp-text-secondary font-sans">Author:</span>
                    <span className="text-cp-text">{incident.deploymentInfo.deployedBy}</span>
                  </div>
                  <div className="pt-1">
                    <span className="text-cp-text-secondary font-sans block mb-1">Changelog:</span>
                    <span className="text-[11px] text-cp-text-secondary block font-sans">
                      {incident.deploymentInfo.changelog}
                    </span>
                  </div>
                </div>
              ) : (
                <div className="space-y-2 font-mono">
                  <div className="flex justify-between border-b border-cp-border/50 pb-1.5">
                    <span className="text-cp-text-secondary font-sans">App Version (Telemetry):</span>
                    <span className="text-cp-text font-bold">
                      {endpointMetrics?.appVersion || 'Not reported'}
                    </span>
                  </div>
                  <div className="flex justify-between border-b border-cp-border/50 pb-1.5">
                    <span className="text-cp-text-secondary font-sans">Observed Requests:</span>
                    <span className="text-cp-text">{endpointMetrics?.requestCount ?? '—'}</span>
                  </div>
                  <div className="pt-1 text-[11px] font-sans text-cp-text-secondary">
                    No CI/CD deployment webhook metadata connected for this project.
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Incident Activity Timeline */}
          <div className="rounded-xl border border-cp-border bg-cp-card p-5">
            <h3 className="text-sm font-semibold text-cp-text mb-3">Activity Timeline</h3>
            <div className="relative space-y-4 border-l border-cp-border ml-2 pl-4 text-xs">
              {incident.timeline.map((event) => (
                <div key={event.id} className="relative">
                  <div className="absolute -left-[21px] top-1 h-2.5 w-2.5 rounded-full bg-cp-crimson" />
                  <p className="font-medium text-cp-text">{event.description}</p>
                  <span className="text-[10px] text-cp-text-secondary font-mono">
                    {formatRelativeTime(event.timestamp)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
export default IncidentDetailsPage
