import { useState, useEffect } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import {
  ArrowLeft,
  BrainCircuit,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Clock,
  Sparkles,
  ExternalLink,
  ShieldAlert,
  Server,
  HelpCircle,
  Cpu,
  Layers,
  MessageSquare,
} from 'lucide-react'
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ReferenceLine,
} from 'recharts'
import { anomalyService } from '@/services/anomalyService'
import type { Anomaly } from '@/types'
import { MethodBadge } from '@/components/shared/MethodBadge'
import { SeverityBadge } from '@/components/shared/SeverityBadge'
import { Modal } from '@/components/shared/Modal'
import { formatRelativeTime, formatTimestamp, formatShortDate, formatUtcTimestamp } from '@/utils/helpers'
import { useAppStore } from '@/store/appStore'

export function AnomalyDetailsPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const { addToast } = useAppStore()

  const currentUserRole = (() => {
    try {
      const raw = localStorage.getItem('cp_user')
      return raw ? (JSON.parse(raw)?.role as string | undefined) || null : null
    } catch {
      return null
    }
  })()
  const canMutate = (currentUserRole || '').toLowerCase() !== 'viewer'

  const [anomaly, setAnomaly] = useState<Anomaly | null>(null)
  const [loading, setLoading] = useState(true)

  // Review Feedback modal state
  const [reviewModalOpen, setReviewModalOpen] = useState(false)
  const [feedbackType, setFeedbackType] = useState<'confirmed_anomaly' | 'false_positive' | 'expected_behavior' | 'needs_investigation'>('confirmed_anomaly')
  const [feedbackReason, setFeedbackReason] = useState('')
  const [feedbackSubmitting, setFeedbackSubmitting] = useState(false)

  const loadData = async () => {
    if (!id) {
      setLoading(false)
      return
    }
    setLoading(true)
    try {
      const item = await anomalyService.getAnomaly(id)
      setAnomaly(item || null)
    } catch (err) {
      console.error('Failed to load anomaly details:', err)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadData()
  }, [id])

  const handleReviewSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!anomaly) return

    setFeedbackSubmitting(true)
    try {
      await anomalyService.submitAnomalyFeedback(anomaly.id, {
        feedbackType,
        reason: feedbackReason.trim(),
      })
      addToast({
        type: 'success',
        title: 'Review Recorded',
        message: `Feedback recorded: ${feedbackType.replace('_', ' ')}`,
      })
      setReviewModalOpen(false)
      loadData()
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Error',
        message: err.message || 'Failed to submit feedback.',
      })
    } finally {
      setFeedbackSubmitting(false)
    }
  }

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="h-6 w-36 bg-cp-elevated animate-pulse rounded" />
        <div className="h-28 bg-cp-card animate-pulse rounded-xl" />
        <div className="h-80 bg-cp-card animate-pulse rounded-xl" />
      </div>
    )
  }

  if (!anomaly) {
    return (
      <div className="rounded-xl border border-cp-border bg-cp-card p-12 text-center">
        <h2 className="text-xl font-bold text-cp-text">Anomaly Record Not Found</h2>
        <p className="mt-2 text-sm text-cp-text-secondary">
          No anomaly found with ID {id}.
        </p>
        <button
          onClick={() => navigate('/anomalies')}
          className="mt-4 inline-flex items-center gap-2 rounded-lg bg-cp-crimson px-4 py-2 text-sm font-medium text-white"
        >
          <ArrowLeft className="h-4 w-4" /> Back to Anomalies
        </button>
      </div>
    )
  }

  // Genuine recorded telemetry latency series around anomaly detection window (OPTIONS excluded by backend)
  const timelineData = (anomaly.telemetrySeries || []).map((point) => ({
    time: formatShortDate(point.timestamp),
    actual: Math.round(point.latency * 100) / 100,
    baseline: anomaly.baselineValue,
    statusCode: point.statusCode,
  }))

  const feedbackHistory = anomaly.feedbackHistory || []
  const contributingFeatures = anomaly.evidence?.top_contributing_features || []
  const ruleEvidence = anomaly.evidence?.rule_evidence || anomaly.evidence

  return (
    <div className="space-y-6 pb-12">
      {/* Top back button */}
      <div>
        <button
          onClick={() => navigate('/anomalies')}
          className="mb-3 inline-flex items-center gap-1.5 text-xs text-cp-text-secondary hover:text-cp-text transition-colors"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> Back to Anomalies
        </button>

        {/* Title Bar */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-3">
            <MethodBadge method={anomaly.method} />
            <h1 className="font-mono text-xl font-bold text-cp-text sm:text-2xl">{anomaly.endpoint}</h1>
            <SeverityBadge severity={anomaly.severity} />
            <span className="rounded-full bg-cp-elevated px-2.5 py-0.5 text-xs font-mono capitalize text-cp-text-secondary">
              {anomaly.status.replace('_', ' ')}
            </span>
          </div>

          {/* Quick Actions */}
          <div className="flex items-center gap-2">
            <button
              disabled={!canMutate}
              onClick={() => setReviewModalOpen(true)}
              title={canMutate ? 'Record human review feedback' : 'Viewer role has read-only access'}
              className="inline-flex items-center gap-1.5 rounded-lg border border-cp-border bg-cp-elevated px-3 py-1.5 text-xs font-medium text-cp-text hover:bg-cp-border disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              <MessageSquare className="h-3.5 w-3.5 text-cp-text-secondary" /> Record Review
            </button>

            {anomaly.relatedIncidentId ? (
              <button
                onClick={() => navigate(`/incidents/${anomaly.relatedIncidentId}`)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-cp-crimson px-3 py-1.5 text-xs font-medium text-white hover:bg-cp-red transition-colors"
              >
                <AlertTriangle className="h-3.5 w-3.5" /> View Incident
              </button>
            ) : (
              <button
                onClick={() => navigate('/incidents')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-cp-crimson px-3 py-1.5 text-xs font-medium text-white hover:bg-cp-red transition-colors"
              >
                <AlertTriangle className="h-3.5 w-3.5" /> Escalate to Incident
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Model Anomaly Score Notice Banner */}
      <div className="flex items-center gap-2.5 rounded-lg border border-blue-500/20 bg-blue-500/5 px-4 py-3 text-xs text-blue-300">
        <Sparkles className="h-4 w-4 shrink-0 text-blue-400" />
        <span>
          Detector Source: <strong className="text-blue-200 font-mono">{anomaly.detectorSource || anomaly.modelVersion}</strong>.
          Anomaly score ({anomaly.anomalyScore.toFixed(2)} / 1.00) indicates calibrated statistical outlier distance, not probability of failure.
        </span>
      </div>

      {/* Two-Column Layout */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Left Column (2 cols): Historical Chart & Behavioral Analysis */}
        <div className="space-y-6 lg:col-span-2">
          {/* Main Chart */}
          <div className="rounded-xl border border-cp-border bg-cp-card p-5">
            <div className="mb-4 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-cp-text">
                  Recorded Telemetry Latency vs Baseline ({anomaly.metric})
                </h3>
                <p className="text-xs text-cp-text-secondary">
                  {anomaly.metricConsistency?.scopeNote
                    ? anomaly.metricConsistency.scopeNote
                    : timelineData.length > 0
                      ? `Genuine telemetry events recorded around detection window (${timelineData.length} non-OPTIONS samples)`
                      : 'Telemetry time-series samples from Neon PostgreSQL'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-4 text-xs font-mono">
                <span className="flex items-center gap-1.5 text-cp-text-secondary">
                  <span className="h-2 w-2 rounded-full border border-dashed border-cp-text-secondary" />
                  Baseline ({anomaly.baselineValue})
                </span>
                <span className="flex items-center gap-1.5 text-cp-crimson">
                  <span className="h-2 w-2 rounded-full bg-cp-crimson" />
                  Observed ({anomaly.observedValue})
                </span>
                {anomaly.metricConsistency?.windowP95LatencyMs != null && (
                  <span className="text-cp-text-secondary">
                    Window P95: {anomaly.metricConsistency.windowP95LatencyMs} ms
                  </span>
                )}
              </div>
            </div>

            {timelineData.length > 0 ? (
              <div className="h-72">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={timelineData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--cp-border))" vertical={false} />
                    <XAxis dataKey="time" stroke="rgb(var(--cp-text-secondary))" fontSize={11} tickLine={false} />
                    <YAxis stroke="rgb(var(--cp-text-secondary))" fontSize={11} tickLine={false} />
                    <Tooltip contentStyle={{ backgroundColor: 'rgb(var(--cp-elevated))', borderColor: 'rgb(var(--cp-border))', color: 'rgb(var(--cp-text))' }} />
                    <Line
                      type="monotone"
                      dataKey="baseline"
                      stroke="#969AA5"
                      strokeDasharray="4 4"
                      strokeWidth={1.5}
                      dot={false}
                      name="Baseline Value"
                    />
                    <Line
                      type="monotone"
                      dataKey="actual"
                      stroke="#E63946"
                      strokeWidth={2}
                      dot={{ r: 2, fill: '#E63946' }}
                      name="Recorded Latency (ms)"
                    />
                    <ReferenceLine
                      y={anomaly.baselineValue}
                      stroke="#969AA5"
                      strokeDasharray="3 3"
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <div className="flex h-48 flex-col items-center justify-center rounded-lg border border-dashed border-cp-border bg-cp-secondary/50 text-center px-4">
                <Clock className="h-5 w-5 text-cp-text-secondary mb-2" />
                <p className="text-xs font-medium text-cp-text">No Stored Telemetry Samples Around Window</p>
                <p className="mt-1 text-[11px] text-cp-text-secondary">
                  Observed peak {anomaly.observedValue} vs baseline {anomaly.baselineValue} was derived from persisted window aggregates.
                </p>
              </div>
            )}
          </div>

          {/* Genuine Statistical Evidence & Contributing Dimensions */}
          <div className="rounded-xl border border-cp-border bg-cp-card p-5 space-y-4">
            <h3 className="text-sm font-semibold text-cp-text flex items-center gap-2">
              <BrainCircuit className="h-4 w-4 text-cp-crimson" />
              Statistical Evidence & Contributing Features
            </h3>
            <p className="text-xs text-cp-text leading-relaxed">
              {anomaly.description}
            </p>

            {contributingFeatures.length > 0 ? (
              <div className="space-y-2">
                <h4 className="text-[11px] font-semibold text-cp-text-secondary uppercase">
                  Top Contributing Behavioral Features
                </h4>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {contributingFeatures.map((feat: any, idx: number) => (
                    <div key={idx} className="rounded-lg border border-cp-border/60 bg-cp-secondary p-3 text-xs space-y-1">
                      <div className="font-mono font-semibold text-cp-text">{feat.feature}</div>
                      <div className="text-cp-text-secondary text-[11px]">
                        Observed: <strong className="text-cp-crimson">{feat.observed}</strong> vs Baseline:{' '}
                        <strong className="text-cp-text">{feat.baseline}</strong> ({feat.pct_change > 0 ? `+${feat.pct_change}%` : `${feat.pct_change}%`})
                      </div>
                      <div className="text-[10px] text-cp-text-secondary font-mono">
                        Deviation: z = {feat.z_score} ({feat.direction})
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : ruleEvidence && typeof ruleEvidence === 'object' && Object.keys(ruleEvidence).length > 0 ? (
              <div className="rounded-lg border border-cp-border/60 bg-cp-secondary p-3 text-xs space-y-1.5">
                <div className="font-semibold text-cp-text">Rule Deterministic Evidence</div>
                <pre className="font-mono text-[11px] text-cp-text-secondary overflow-x-auto">
                  {JSON.stringify(ruleEvidence, null, 2)}
                </pre>
              </div>
            ) : (
              <p className="text-xs text-cp-text-secondary italic">
                Rule-based threshold triggered: baseline {anomaly.baselineValue} exceeded by observed {anomaly.observedValue}.
              </p>
            )}
          </div>
        </div>

        {/* Right Column (1 col): Key Anomaly Attributes & Related Links */}
        <div className="space-y-6">
          {/* Observation Details Card */}
          <div className="rounded-xl border border-cp-border bg-cp-card p-5 space-y-4">
            <h3 className="text-sm font-semibold text-cp-text">Anomaly Metadata</h3>

            <div className="space-y-3 text-xs font-mono">
              <div className="flex justify-between border-b border-cp-border/50 pb-2">
                <span className="text-cp-text-secondary font-sans">Detection Time:</span>
                <span className="text-cp-text font-sans text-right" title={formatUtcTimestamp(anomaly.detectedAt)}>
                  {formatTimestamp(anomaly.detectedAt)}
                  <span className="block text-[10px] font-mono text-cp-text-secondary">
                    {formatUtcTimestamp(anomaly.detectedAt)}
                  </span>
                </span>
              </div>
              <div className="flex justify-between border-b border-cp-border/50 pb-2">
                <span className="text-cp-text-secondary font-sans">Environment:</span>
                <span className="text-cp-text capitalize">{anomaly.environment || 'development'}</span>
              </div>
              <div className="flex justify-between border-b border-cp-border/50 pb-2">
                <span className="text-cp-text-secondary font-sans">Detector Source:</span>
                <span className="text-cp-text">{anomaly.detectorSource || 'cp-rule-detector-v1.0'}</span>
              </div>
              <div className="flex justify-between border-b border-cp-border/50 pb-2">
                <span className="text-cp-text-secondary font-sans">Model Version:</span>
                <span className="text-cp-text">{anomaly.modelVersion}</span>
              </div>
              <div className="flex justify-between border-b border-cp-border/50 pb-2">
                <span className="text-cp-text-secondary font-sans">Anomaly Score:</span>
                <span className="text-cp-crimson font-bold">
                  {anomaly.anomalyScore.toFixed(2)} <span className="text-[11px] font-normal text-cp-text-secondary">/ 1.00</span>
                </span>
              </div>
              {anomaly.rawScore !== undefined && anomaly.rawScore !== null && (
                <div className="flex justify-between border-b border-cp-border/50 pb-2">
                  <span className="text-cp-text-secondary font-sans">Raw Decision Score:</span>
                  <span className="text-cp-text">{anomaly.rawScore.toFixed(4)}</span>
                </div>
              )}
              <div className="flex justify-between border-b border-cp-border/50 pb-2">
                <span className="text-cp-text-secondary font-sans">Metric Tracked:</span>
                <span className="text-cp-text">{anomaly.metric}</span>
              </div>
              <div className="flex justify-between pb-1">
                <span className="text-cp-text-secondary font-sans">Baseline Value:</span>
                <span className="text-cp-healthy">{anomaly.baselineValue}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-cp-text-secondary font-sans">Observed Peak:</span>
                <span className="text-cp-critical font-bold">{anomaly.observedValue}</span>
              </div>
            </div>
          </div>

          {/* Related Incident link */}
          <div className="rounded-xl border border-cp-border bg-cp-card p-5">
            <h3 className="text-sm font-semibold text-cp-text mb-3">Correlated Incident</h3>
            {anomaly.relatedIncidentId ? (
              <div
                onClick={() => navigate(`/incidents/${anomaly.relatedIncidentId}`)}
                className="cursor-pointer rounded-lg border border-cp-border bg-cp-secondary p-3 hover:border-cp-crimson transition-colors"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-cp-text">Correlated Incident Ticket</span>
                  <ExternalLink className="h-3.5 w-3.5 text-cp-crimson" />
                </div>
                <div className="mt-1 text-[11px] text-cp-text-secondary font-mono">
                  #{anomaly.relatedIncidentId} • Click to open investigation
                </div>
              </div>
            ) : (
              <div className="text-xs text-cp-text-secondary">
                No active incident associated with this anomaly.
              </div>
            )}
          </div>

          {/* Operator Feedback History */}
          <div className="rounded-xl border border-cp-border bg-cp-card p-5 space-y-3">
            <h3 className="text-sm font-semibold text-cp-text flex items-center gap-2">
              <MessageSquare className="h-4 w-4 text-cp-crimson" />
              Operator Review Audit Trail ({feedbackHistory.length})
            </h3>
            {feedbackHistory.length === 0 ? (
              <p className="text-xs text-cp-text-secondary">
                No human review feedback has been recorded for this anomaly yet.
              </p>
            ) : (
              <div className="space-y-2">
                {feedbackHistory.map((entry) => (
                  <div
                    key={entry.id}
                    className="rounded-lg border border-cp-border/70 bg-cp-secondary p-3 text-xs space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-cp-text">{entry.userName || 'Operator'}</span>
                      <span className="rounded bg-cp-elevated px-1.5 py-0.5 text-[10px] font-mono text-amber-300">
                        {entry.feedbackType.replace(/_/g, ' ')}
                      </span>
                    </div>
                    {entry.reason && (
                      <p className="text-[11px] text-cp-text-secondary leading-relaxed">{entry.reason}</p>
                    )}
                    <div className="text-[10px] text-cp-text-secondary font-mono">
                      {formatRelativeTime(entry.createdAt)} · {formatTimestamp(entry.createdAt)}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Operator Review Modal */}
      {reviewModalOpen && (
        <Modal
          open={reviewModalOpen}
          onClose={() => setReviewModalOpen(false)}
          title={`Review Anomaly: ${anomaly.method} ${anomaly.endpoint}`}
          size="md"
        >
          <form onSubmit={handleReviewSubmit} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-cp-text">Feedback Category</label>
              <select
                value={feedbackType}
                onChange={(e) => setFeedbackType(e.target.value as any)}
                className="mt-1.5 w-full rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-xs text-cp-text focus:border-cp-crimson/50 focus:outline-none focus:ring-1 focus:ring-cp-crimson/30"
              >
                <option value="confirmed_anomaly">Confirmed Anomaly (Genuine incident/outlier)</option>
                <option value="false_positive">False Positive (Benign traffic, mark benign)</option>
                <option value="expected_behavior">Expected Behavior (Scheduled test/batch)</option>
                <option value="needs_investigation">Needs Investigation (Escalate)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-cp-text">Operator Notes (Optional)</label>
              <textarea
                rows={3}
                value={feedbackReason}
                onChange={(e) => setFeedbackReason(e.target.value)}
                placeholder="Rationale for this label..."
                className="mt-1.5 w-full rounded-lg border border-cp-border bg-cp-secondary p-2.5 text-xs text-cp-text focus:border-cp-crimson/50 focus:outline-none focus:ring-1 focus:ring-cp-crimson/30"
              />
            </div>

            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setReviewModalOpen(false)}
                className="rounded-lg border border-cp-border bg-cp-secondary px-4 py-2 text-xs font-medium text-cp-text hover:bg-cp-elevated"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={feedbackSubmitting}
                className="rounded-lg bg-cp-crimson px-4 py-2 text-xs font-medium text-white hover:bg-cp-red disabled:opacity-50"
              >
                {feedbackSubmitting ? 'Saving...' : 'Submit Review'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  )
}

export default AnomalyDetailsPage
