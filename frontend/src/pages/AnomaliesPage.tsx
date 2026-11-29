import { useState, useMemo, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { motion, AnimatePresence } from 'framer-motion'
import {
  BrainCircuit,
  AlertTriangle,
  Activity,
  ShieldCheck,
  ShieldOff,
  ChevronLeft,
  ChevronRight,
  Filter,
  Info,
  Sparkles,
  HelpCircle,
  Database,
  RefreshCw,
  Cpu,
  Layers,
  CheckCircle2,
  XCircle,
  MessageSquare,
  ArrowRight,
  X,
  Play,
  RotateCcw,
  ShieldAlert,
  TrendingUp,
} from 'lucide-react'
import { cn } from '@/utils/cn'
import { MethodBadge } from '@/components/shared/MethodBadge'
import { SeverityBadge } from '@/components/shared/SeverityBadge'
import { Modal } from '@/components/shared/Modal'
import { formatRelativeTime, formatShortDate } from '@/utils/helpers'
import { anomalyService, type AnomalyStats, type FeedbackMetrics } from '@/services/anomalyService'
import type { Anomaly, AnomalySeverity, MLDataReadiness, MLModel, MLInferenceRun, MLDriftReport } from '@/types'
import { useAppStore } from '@/store/appStore'

type AnomalyStatus = Anomaly['status']

const severityBorderColors: Record<AnomalySeverity, string> = {
  critical: 'border-l-red-500',
  high: 'border-l-orange-400',
  medium: 'border-l-amber-400',
  low: 'border-l-blue-400',
}

const statusConfig: Record<AnomalyStatus, { label: string; bg: string; text: string }> = {
  active: { label: 'Active', bg: 'bg-red-500/10', text: 'text-red-400' },
  acknowledged: { label: 'Acknowledged', bg: 'bg-amber-500/10', text: 'text-amber-400' },
  resolved: { label: 'Resolved', bg: 'bg-emerald-500/10', text: 'text-emerald-400' },
  false_positive: { label: 'False Positive', bg: 'bg-cp-text-secondary/10', text: 'text-cp-text-secondary' },
}

function DetectorBadge({ detectorSource }: { detectorSource?: string }) {
  if (detectorSource === 'cp-isolation-forest-v1.0' || detectorSource?.includes('IF-')) {
    return (
      <span className="inline-flex items-center gap-1 rounded bg-purple-500/10 px-2 py-0.5 text-[10px] font-mono font-medium text-purple-400 border border-purple-500/20">
        <Sparkles className="h-3 w-3" />
        Isolation Forest
      </span>
    )
  }
  if (detectorSource === 'cp-hybrid-detector-v1.0') {
    return (
      <span className="inline-flex items-center gap-1 rounded bg-cyan-500/10 px-2 py-0.5 text-[10px] font-mono font-medium text-cyan-400 border border-cyan-500/20">
        <Layers className="h-3 w-3" />
        Hybrid Fusion
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-1 rounded bg-blue-500/10 px-2 py-0.5 text-[10px] font-mono font-medium text-blue-400 border border-blue-500/20">
      <Cpu className="h-3 w-3" />
      Rule Engine
    </span>
  )
}

function formatMetricLabel(metric: string): string {
  const m = metric.toLowerCase()
  if (m === 'p95_latency' || m.includes('latency')) return 'P95 Latency'
  if (m === 'error_rate' || m.includes('error')) return 'Error Rate'
  if (m === 'request_volume' || m.includes('volume')) return 'Request Volume'
  return metric.replace(/_/g, ' ')
}

function formatMetricValue(metric: string, value: number): string {
  const m = metric.toLowerCase()
  if (m.includes('latency')) return `${value} ms`
  if (m.includes('error')) return `${value}%`
  if (m.includes('volume') || m.includes('request')) return `${value.toLocaleString()} req/m`
  return String(value)
}

export default function AnomaliesPage() {
  const navigate = useNavigate()
  const currentProject = useAppStore((s) => s.currentProject)
  const currentEnvironment = useAppStore((s) => s.currentEnvironment)
  const timeRange = useAppStore((s) => s.timeRange)
  const addToast = useAppStore((s) => s.addToast)

  const [anomalies, setAnomalies] = useState<Anomaly[]>([])
  const [totalCount, setTotalCount] = useState(0)
  const [page, setPage] = useState(1)
  const [totalPages, setTotalPages] = useState(1)
  const pageSize = 10
  const [statsData, setStatsData] = useState<AnomalyStats | null>(null)
  const [loading, setLoading] = useState(true)

  // Filters
  const [severityFilter, setSeverityFilter] = useState<AnomalySeverity | 'all'>('all')
  const [statusFilter, setStatusFilter] = useState<AnomalyStatus | 'all'>('all')
  const [detectorFilter, setDetectorFilter] = useState<string>('all')
  const [endpointFilter, setEndpointFilter] = useState<string>('all')

  // Management & Review Modals
  const [modelModalOpen, setModelModalOpen] = useState(false)
  const [readinessData, setReadinessData] = useState<MLDataReadiness | null>(null)
  const [readinessLoading, setReadinessLoading] = useState(false)
  const [trainingLoading, setTrainingLoading] = useState(false)
  const [trainingMessage, setTrainingMessage] = useState<string | null>(null)
  const [modelsList, setModelsList] = useState<MLModel[]>([])
  const [inferenceRuns, setInferenceRuns] = useState<MLInferenceRun[]>([])
  const [driftData, setDriftData] = useState<MLDriftReport | null>(null)
  const [inferLoading, setInferLoading] = useState(false)
  const [actionModelId, setActionModelId] = useState<string | null>(null)

  const currentUserRole = useMemo(() => {
    try {
      const raw = localStorage.getItem('cp_user')
      return raw ? (JSON.parse(raw)?.role as string | undefined) || null : null
    } catch {
      return null
    }
  }, [])
  const canMutate = (currentUserRole || '').toLowerCase() !== 'viewer'

  // Feedback review state
  const [reviewTarget, setReviewTarget] = useState<Anomaly | null>(null)
  const [feedbackType, setFeedbackType] = useState<'confirmed_anomaly' | 'false_positive' | 'expected_behavior' | 'needs_investigation'>('confirmed_anomaly')
  const [feedbackReason, setFeedbackReason] = useState('')
  const [feedbackSubmitting, setFeedbackSubmitting] = useState(false)

  const loadData = async (targetPage = page) => {
    setLoading(true)
    try {
      const [paged, stats] = await Promise.all([
        anomalyService.getAnomaliesPaged({
          projectId: currentProject || undefined,
          environment: currentEnvironment,
          timeRange,
          severity: severityFilter,
          status: statusFilter,
          detectorSource: detectorFilter,
          endpointId: endpointFilter,
          page: targetPage,
          pageSize,
        }),
        anomalyService.getAnomalyStats(
          currentProject || undefined,
          currentEnvironment,
          timeRange,
        ),
      ])
      setAnomalies(paged.results)
      setTotalCount(paged.count)
      setPage(paged.page)
      setTotalPages(paged.totalPages)
      setStatsData(stats)
    } catch (err) {
      console.error('Failed to load anomalies:', err)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    setEndpointFilter('all')
  }, [currentProject, currentEnvironment])

  useEffect(() => {
    setPage(1)
    loadData(1)
  }, [currentProject, currentEnvironment, timeRange, severityFilter, statusFilter, detectorFilter, endpointFilter])

  const refreshModalState = async () => {
    const [rData, mList, runs, drift, stats] = await Promise.all([
      anomalyService.getMLDataReadiness(currentProject || undefined, currentEnvironment),
      anomalyService.getMLModels(currentProject || undefined, currentEnvironment),
      anomalyService.getMLInferenceRuns(currentProject || undefined, currentEnvironment, 8),
      anomalyService.getMLDrift(currentProject || undefined, currentEnvironment),
      anomalyService.getAnomalyStats(currentProject || undefined, currentEnvironment, timeRange),
    ])
    setReadinessData(rData)
    setModelsList(mList)
    setInferenceRuns(runs)
    setDriftData(drift)
    setStatsData(stats)
  }

  const openModelManagement = async () => {
    setModelModalOpen(true)
    setReadinessLoading(true)
    setTrainingMessage(null)
    try {
      await refreshModalState()
    } catch (err: any) {
      console.error('Failed to load ML readiness data:', err)
    } finally {
      setReadinessLoading(false)
    }
  }

  const handleTrainModel = async () => {
    if (!canMutate) return
    setTrainingLoading(true)
    setTrainingMessage(null)
    try {
      const res = await anomalyService.trainMLModel({
        projectId: currentProject || undefined,
        environment: currentEnvironment,
      })
      if (res.success) {
        setTrainingMessage(`Training Succeeded! Model ${res.model_version} (${res.schema_version || 'v2.0'}) registered in TRAINED state.`)
        addToast({
          type: 'success',
          title: 'Model Trained',
          message: `Candidate model ${res.model_version} trained and verified.`,
        })
      } else {
        setTrainingMessage(`Training Gate Rejected: ${res.reason || 'Insufficient data'}`)
      }
      await refreshModalState()
    } catch (err: any) {
      setTrainingMessage(`Error: ${err.message}`)
    } finally {
      setTrainingLoading(false)
    }
  }

  const handleEvaluateModel = async (modelId: string) => {
    if (!canMutate) return
    setActionModelId(modelId)
    try {
      const res = await anomalyService.evaluateMLModel(modelId)
      if (res.eligible) {
        addToast({
          type: 'success',
          title: 'Evaluation Passed',
          message: res.reason || 'Model artifact verified and marked READY_FOR_ACTIVATION.',
        })
      } else {
        addToast({
          type: 'error',
          title: 'Evaluation Failed',
          message: res.reason || 'Model failed integrity or stability evaluation.',
        })
      }
      await refreshModalState()
    } catch (err: any) {
      addToast({ type: 'error', title: 'Evaluation Error', message: err.message || 'Evaluation failed.' })
    } finally {
      setActionModelId(null)
    }
  }

  const handleActivateModel = async (modelId: string) => {
    if (!canMutate) return
    setActionModelId(modelId)
    try {
      const res = await anomalyService.activateMLModel(modelId)
      if (res.success) {
        addToast({
          type: 'success',
          title: 'Model Activated',
          message: res.message || 'Model successfully promoted to active inference.',
        })
        await refreshModalState()
      } else {
        addToast({
          type: 'error',
          title: 'Activation Failed',
          message: res.reason || 'Model does not satisfy activation requirements.',
        })
      }
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Error',
        message: err.message || 'Failed to activate model.',
      })
    } finally {
      setActionModelId(null)
    }
  }

  const handleRollbackModel = async (modelId: string) => {
    if (!canMutate) return
    setActionModelId(modelId)
    try {
      const res = await anomalyService.rollbackMLModel(modelId)
      if (res.success) {
        addToast({
          type: 'success',
          title: 'Rollback Completed',
          message: res.message || 'Rolled back active model version.',
        })
        await refreshModalState()
      } else {
        addToast({
          type: 'error',
          title: 'Rollback Rejected',
          message: res.reason || 'Unable to roll back to selected model.',
        })
      }
    } catch (err: any) {
      addToast({ type: 'error', title: 'Rollback Error', message: err.message || 'Rollback failed.' })
    } finally {
      setActionModelId(null)
    }
  }

  const handleRunInference = async () => {
    if (!canMutate) return
    setInferLoading(true)
    try {
      const res = await anomalyService.triggerMLInference({
        projectId: currentProject || undefined,
        environment: currentEnvironment,
        windowMinutes: 5,
        force: true,
      })
      addToast({
        type: res.status === 'invalid_artifact' || res.status === 'inference_failed' ? 'error' : 'info',
        title: `Inference: ${res.status}`,
        message: res.message || `Evaluated ${res.windows_evaluated ?? 0} windows.`,
      })
      await refreshModalState()
      if ((res.anomalies_detected ?? 0) > 0) {
        loadData()
      }
    } catch (err: any) {
      addToast({ type: 'error', title: 'Inference Error', message: err.message || 'Manual inference failed.' })
    } finally {
      setInferLoading(false)
    }
  }

  const handleReviewSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!reviewTarget) return

    setFeedbackSubmitting(true)
    try {
      await anomalyService.submitAnomalyFeedback(reviewTarget.id, {
        feedbackType,
        reason: feedbackReason.trim(),
      })
      addToast({
        type: 'success',
        title: 'Review Recorded',
        message: `Anomaly feedback '${feedbackType.replace('_', ' ')}' saved successfully.`,
      })
      setReviewTarget(null)
      setFeedbackReason('')
      await loadData(page)
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Feedback Error',
        message: err.message || 'Failed to save review feedback.',
      })
    } finally {
      setFeedbackSubmitting(false)
    }
  }

  const uniqueEndpoints = useMemo(
    () =>
      statsData?.availableEndpoints?.length
        ? statsData.availableEndpoints
        : Array.from(new Set(anomalies.map((a) => a.endpoint))),
    [statsData, anomalies]
  )

  const activeModelMeta = statsData?.activeModel
  const fpMetrics = statsData?.feedbackMetrics
  const byDetector = statsData?.byDetector

  // Stats cards values (strictly synchronized with selected timeRange, project, and environment)
  const stats = useMemo(() => {
    const total = statsData?.total ?? totalCount
    const critical = statsData?.bySeverity?.critical ?? anomalies.filter((a) => a.severity === 'critical').length
    const highCount = statsData?.bySeverity?.high ?? anomalies.filter((a) => a.severity === 'high').length
    const medCount = statsData?.bySeverity?.medium ?? anomalies.filter((a) => a.severity === 'medium').length
    const highAndMed = highCount + medCount

    const ruleCount = byDetector?.rule ?? 0
    const mlCount = byDetector?.ml ?? 0
    const hybridCount = byDetector?.hybrid ?? 0

    const fpCount = fpMetrics?.false_positive_count ?? 0
    const confirmedCount = fpMetrics?.confirmed_count ?? 0
    const investigatingCount = fpMetrics?.needs_investigation_count ?? 0
    const unreviewed = fpMetrics?.unreviewed_count ?? Math.max(0, total - (fpMetrics?.reviewed_count ?? 0))

    // Never count unreviewed anomalies as false positives
    const fpValue = fpMetrics?.has_feedback
      ? `${fpMetrics.false_positive_rate}% (${fpCount}/${fpMetrics.reviewed_count})`
      : 'No feedback recorded'

    return [
      {
        label: `Total Detected (${timeRange.toUpperCase()})`,
        value: String(total),
        icon: Activity,
        color: 'text-cp-text',
        subtext: byDetector
          ? `Rule Engine: ${ruleCount} · ML: ${mlCount}${hybridCount > 0 ? ` · Hybrid: ${hybridCount}` : ''}`
          : undefined,
      },
      {
        label: 'Critical Severity',
        value: String(critical),
        icon: AlertTriangle,
        color: 'text-cp-critical',
        subtext: `Last ${timeRange.toUpperCase()} window`,
      },
      {
        label: 'High / Medium Severity',
        value: String(highAndMed),
        icon: ShieldCheck,
        color: 'text-cp-warning',
        subtext: `${highCount} high · ${medCount} medium`,
      },
      {
        label: 'False Positives',
        value: fpValue,
        icon: ShieldOff,
        color: fpMetrics?.has_feedback ? 'text-amber-400' : 'text-cp-text-secondary',
        subtext: `Unreviewed: ${unreviewed} · Confirmed: ${confirmedCount} · FP: ${fpCount} · Investigating: ${investigatingCount}`,
      },
    ]
  }, [statsData, fpMetrics, byDetector, anomalies, totalCount, timeRange])

  return (
    <div className="space-y-6 pb-12">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-cp-crimson/10 text-cp-crimson">
            <BrainCircuit className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-cp-text">AI Anomaly Intelligence</h1>
            <p className="text-sm text-cp-text-secondary">
              Dual-engine observability combining deterministic rule heuristics and unsupervised Isolation Forest ML
            </p>
          </div>
        </div>

        {/* Dynamic Model Status Banner (Indicates model availability, not individual anomaly source) */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={openModelManagement}
            className="group flex items-center gap-2 rounded-lg border border-cp-border bg-cp-card px-3.5 py-2 text-xs text-cp-text hover:bg-cp-elevated transition-colors"
            title="Active ML model availability & lifecycle controls. Each anomaly card shows its actual detector source."
          >
            {activeModelMeta?.isActive ? (
              <>
                <span className="flex h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
                <span className="font-mono font-semibold text-emerald-400">
                  {activeModelMeta.version} [ACTIVE]
                </span>
                <span className="rounded bg-cp-secondary px-1.5 py-0.5 text-[10px] font-mono text-cp-text-secondary">
                  ML Ready
                </span>
              </>
            ) : (
              <>
                <span className="flex h-2 w-2 rounded-full bg-amber-400" />
                <span className="font-semibold text-cp-text-secondary">
                  ML: {activeModelMeta?.status?.replace(/_/g, ' ') || 'COLLECTING DATA'}
                </span>
                <span className="rounded bg-cp-secondary px-1.5 py-0.5 text-[10px] font-mono text-cp-text-secondary">
                  Fallback: cp-rule-detector
                </span>
              </>
            )}
            <Cpu className="h-3.5 w-3.5 text-cp-text-secondary group-hover:text-cp-crimson transition-colors" />
          </button>
        </div>
      </div>

      {/* Honest Model Context Bar when active ML model has zero detections in selected range */}
      {activeModelMeta?.isActive &&
        (byDetector?.ml ?? 0) === 0 &&
        (byDetector?.hybrid ?? 0) === 0 &&
        (statsData?.total ?? 0) > 0 && (
        <div className="flex items-start justify-between gap-3 rounded-lg border border-purple-500/20 bg-purple-500/5 p-3.5 text-xs text-purple-200">
          <div className="flex items-start gap-2.5">
            <Info className="h-4 w-4 shrink-0 mt-0.5 text-purple-400" />
            <div>
              <span className="font-semibold text-cp-text">
                ML Model Available (<code className="font-mono">{activeModelMeta.version}</code>):{' '}
              </span>
              Zero Isolation Forest anomalies were triggered in the last{' '}
              <span className="font-mono font-semibold">{timeRange.toUpperCase()}</span> window.
              The <span className="font-mono font-semibold">{byDetector?.rule ?? statsData?.total}</span> anomaly record(s) below were detected by the deterministic{' '}
              <code className="font-mono text-cp-text bg-cp-card px-1 py-0.5 rounded">cp-rule-detector-v1.0</code>.
            </div>
          </div>
          <button
            onClick={openModelManagement}
            className="shrink-0 font-medium text-purple-300 hover:underline flex items-center gap-1"
          >
            <span>Inspect ML Runs</span>
            <ArrowRight className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Honest Model Notice Bar if untrained */}
      {activeModelMeta && !activeModelMeta.isActive && (
        <div className="flex items-start justify-between gap-3 rounded-lg border border-amber-500/20 bg-amber-500/5 p-3.5 text-xs text-amber-300">
          <div className="flex items-start gap-2.5">
            <Info className="h-4 w-4 shrink-0 mt-0.5 text-amber-400" />
            <div>
              <span className="font-semibold text-cp-text">Machine Learning Baseline Establishing: </span>
              Active primary detector is <code className="font-mono text-cp-text bg-cp-card px-1 py-0.5 rounded">cp-rule-detector-v1.0</code>.
              Isolation Forest requires sufficient non-burst historical observations (min 30 windows) before safe activation to prevent false alarms.
            </div>
          </div>
          <button
            onClick={openModelManagement}
            className="shrink-0 font-medium text-amber-400 hover:underline flex items-center gap-1"
          >
            <span>View Data Readiness</span>
            <ArrowRight className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Stats Row */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {stats.map((stat, i) => (
          <motion.div
            key={stat.label}
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.3, delay: i * 0.05 }}
            className="rounded-xl border border-cp-border bg-cp-card p-4"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs text-cp-text-secondary uppercase">{stat.label}</span>
              <stat.icon className={cn('h-4 w-4', stat.color)} />
            </div>
            <p className={cn('mt-2 text-xl font-bold font-mono', stat.color)}>
              {loading ? '—' : stat.value}
            </p>
            {stat.subtext && (
              <p className="mt-1 text-[11px] text-cp-text-secondary">{stat.subtext}</p>
            )}
          </motion.div>
        ))}
      </div>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-cp-border bg-cp-card p-4">
        <Filter className="h-4 w-4 text-cp-text-secondary" />

        <select
          value={severityFilter}
          onChange={(e) => setSeverityFilter(e.target.value as AnomalySeverity | 'all')}
          className="rounded-lg border border-cp-border bg-cp-secondary px-3 py-1.5 text-xs text-cp-text focus:border-cp-crimson/50 focus:outline-none focus:ring-1 focus:ring-cp-crimson/30"
        >
          <option value="all">All Severities</option>
          <option value="critical">Critical</option>
          <option value="high">High</option>
          <option value="medium">Medium</option>
          <option value="low">Low</option>
        </select>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as AnomalyStatus | 'all')}
          className="rounded-lg border border-cp-border bg-cp-secondary px-3 py-1.5 text-xs text-cp-text focus:border-cp-crimson/50 focus:outline-none focus:ring-1 focus:ring-cp-crimson/30"
        >
          <option value="all">All Statuses</option>
          <option value="active">Active</option>
          <option value="acknowledged">Acknowledged</option>
          <option value="resolved">Resolved</option>
          <option value="false_positive">False Positive</option>
        </select>

        <select
          value={detectorFilter}
          onChange={(e) => setDetectorFilter(e.target.value)}
          className="rounded-lg border border-cp-border bg-cp-secondary px-3 py-1.5 text-xs text-cp-text focus:border-cp-crimson/50 focus:outline-none focus:ring-1 focus:ring-cp-crimson/30"
        >
          <option value="all">All Sources</option>
          <option value="cp-rule-detector-v1.0">Rule Engine</option>
          <option value="cp-isolation-forest-v1.0">Isolation Forest ML</option>
          <option value="cp-hybrid-detector-v1.0">Hybrid Fusion</option>
        </select>

        <select
          value={endpointFilter}
          onChange={(e) => setEndpointFilter(e.target.value)}
          className="rounded-lg border border-cp-border bg-cp-secondary px-3 py-1.5 text-xs text-cp-text focus:border-cp-crimson/50 focus:outline-none focus:ring-1 focus:ring-cp-crimson/30"
        >
          <option value="all">All Endpoints</option>
          {uniqueEndpoints.map((ep) => (
            <option key={ep} value={ep}>
              {ep}
            </option>
          ))}
        </select>

        <div className="ml-auto text-xs text-cp-text-secondary font-mono">
          Showing {anomalies.length} of {totalCount} anomalies ({timeRange.toUpperCase()})
        </div>
      </div>

      {/* Anomaly Cards List */}
      <div className="space-y-3">
        {loading ? (
          Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-32 rounded-xl border border-cp-border bg-cp-card animate-pulse" />
          ))
        ) : anomalies.length === 0 ? (
          <div className="rounded-xl border border-cp-border bg-cp-card p-12 text-center">
            <ShieldCheck className="mx-auto h-10 w-10 text-cp-text-secondary/50" />
            <p className="mt-3 text-sm font-medium text-cp-text">
              {detectorFilter === 'cp-isolation-forest-v1.0'
                ? 'No Isolation Forest ML anomalies detected'
                : detectorFilter === 'cp-hybrid-detector-v1.0'
                  ? 'No combined Hybrid Fusion anomalies detected'
                  : 'No anomalies match the current filters'}
            </p>
            <p className="mt-1 text-xs text-cp-text-secondary">
              {detectorFilter === 'cp-isolation-forest-v1.0'
                ? `No ML-originated anomalies exist for the selected ${timeRange.toUpperCase()} window${activeModelMeta?.isActive ? ` (active model ${activeModelMeta.version} is available for incoming inference)` : ''}.`
                : `No anomalies found in the selected ${timeRange.toUpperCase()} window for ${currentEnvironment}.`}
            </p>
            {(severityFilter !== 'all' || statusFilter !== 'all' || detectorFilter !== 'all' || endpointFilter !== 'all') && (
              <button
                onClick={() => {
                  setSeverityFilter('all')
                  setStatusFilter('all')
                  setDetectorFilter('all')
                  setEndpointFilter('all')
                }}
                className="mt-3 rounded-lg border border-cp-border bg-cp-secondary px-3 py-1.5 text-xs text-cp-text hover:bg-cp-elevated transition-colors"
              >
                Reset Filters
              </button>
            )}
          </div>
        ) : (
          anomalies.map((anomaly, i) => {
            const deviation =
              anomaly.observedValue > 0
                ? Math.min((anomaly.observedValue / (anomaly.baselineValue || 1)) * 100, 100)
                : 0
            const baselinePercent = Math.min(
              (anomaly.baselineValue / (anomaly.observedValue || 1)) * 100,
              100
            )
            const sc = statusConfig[anomaly.status]

            return (
              <motion.div
                key={anomaly.id}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.25, delay: i * 0.04 }}
                className={cn(
                  'group rounded-xl border border-cp-border bg-cp-card p-5 transition-all hover:border-cp-crimson/40 hover:bg-cp-elevated border-l-4',
                  severityBorderColors[anomaly.severity]
                )}
              >
                <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                  {/* Left: Endpoint & Info */}
                  <div className="flex-1 space-y-3 cursor-pointer" onClick={() => navigate(`/anomalies/${anomaly.id}`)}>
                    <div className="flex flex-wrap items-center gap-2">
                      <MethodBadge method={anomaly.method} />
                      <span className="font-mono text-sm font-semibold text-cp-text group-hover:text-cp-crimson transition-colors">
                        {anomaly.endpoint}
                      </span>
                      <SeverityBadge severity={anomaly.severity} />
                      <span
                        className={cn(
                          'inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium',
                          sc.bg,
                          sc.text
                        )}
                      >
                        {sc.label}
                      </span>
                      <DetectorBadge detectorSource={anomaly.detectorSource || anomaly.modelVersion} />
                    </div>

                    <div className="flex flex-wrap items-center gap-4 text-xs text-cp-text-secondary">
                      <span>Detected {formatRelativeTime(anomaly.detectedAt)}</span>
                      <span className="text-cp-border">•</span>
                      <span>Metric: <strong className="text-cp-text">{formatMetricLabel(anomaly.metric)}</strong></span>
                      <span className="text-cp-border">•</span>
                      <span className="font-mono text-cp-text-secondary">
                        Model: {anomaly.modelVersion}
                      </span>
                      <span className="text-cp-border">•</span>
                      <span className="text-[11px] text-cp-text-secondary">
                        Review:{' '}
                        <span className="font-medium text-cp-text capitalize">
                          {anomaly.reviewStatus && anomaly.reviewStatus !== 'unreviewed'
                            ? anomaly.reviewStatus.replace(/_/g, ' ')
                            : 'Unreviewed'}
                        </span>
                      </span>
                    </div>

                    {/* Comparison Bar */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-cp-text-secondary">
                          Baseline:{' '}
                          <span className="font-mono text-cp-text">
                            {formatMetricValue(anomaly.metric, anomaly.baselineValue)}
                          </span>
                        </span>
                        <span className="text-cp-text-secondary">
                          Observed:{' '}
                          <span className="font-mono text-cp-crimson font-bold">
                            {formatMetricValue(anomaly.metric, anomaly.observedValue)}
                          </span>
                        </span>
                      </div>
                      <div className="relative h-2 w-full overflow-hidden rounded-full bg-cp-secondary">
                        <div
                          className="absolute inset-y-0 left-0 rounded-full bg-emerald-500/40"
                          style={{ width: `${baselinePercent}%` }}
                        />
                        <div
                          className="absolute inset-y-0 left-0 rounded-full bg-cp-crimson/70"
                          style={{ width: `${Math.min(deviation, 100)}%` }}
                        />
                      </div>
                    </div>

                    {/* Anomaly Score (Calibrated Statistical Outlier Distance) */}
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="group/tooltip relative flex items-center gap-1.5 text-xs text-cp-text-secondary">
                        <span>Anomaly Score:</span>
                        <span className="font-mono font-bold text-cp-text">
                          {anomaly.anomalyScore.toFixed(2)}
                        </span>
                        <span className="text-[10px] text-cp-text-secondary font-mono">/ 1.00</span>
                        <HelpCircle className="h-3.5 w-3.5 text-cp-text-secondary/70 group-hover/tooltip:text-cp-crimson cursor-help" />

                        <div className="pointer-events-none absolute bottom-full left-0 z-40 mb-2 hidden w-64 rounded-lg border border-cp-border bg-cp-elevated p-2.5 text-xs text-cp-text shadow-xl group-hover/tooltip:block">
                          <p className="font-semibold text-cp-text">Statistical Outlier Metric</p>
                          <p className="mt-1 text-[11px] text-cp-text-secondary leading-snug">
                            Calibrated outlier score (0.00–1.00). Indicates statistical deviation distance from baseline, not failure probability.
                          </p>
                        </div>
                      </div>

                      <div className="h-1.5 w-24 overflow-hidden rounded-full bg-cp-secondary">
                        <div
                          className={cn(
                            'h-full rounded-full transition-all',
                            anomaly.anomalyScore >= 0.8
                              ? 'bg-cp-critical'
                              : anomaly.anomalyScore >= 0.6
                                ? 'bg-cp-warning'
                                : 'bg-blue-400'
                          )}
                          style={{ width: `${anomaly.anomalyScore * 100}%` }}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Right Actions: Review button & Navigate */}
                  <div className="flex items-center gap-2">
                    <button
                      disabled={!canMutate}
                      onClick={(e) => {
                        e.stopPropagation()
                        setReviewTarget(anomaly)
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-cp-border bg-cp-secondary px-3 py-1.5 text-xs font-medium text-cp-text hover:bg-cp-elevated disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                      title={canMutate ? 'Review anomaly and record feedback' : 'Viewer role has read-only access'}
                    >
                      <MessageSquare className="h-3.5 w-3.5 text-cp-text-secondary" />
                      <span>Review</span>
                    </button>
                    <button
                      onClick={() => navigate(`/anomalies/${anomaly.id}`)}
                      className="p-1.5 text-cp-text-secondary hover:text-cp-crimson transition-colors"
                    >
                      <ChevronRight className="h-5 w-5" />
                    </button>
                  </div>
                </div>
              </motion.div>
            )
          })
        )}

        {/* Pagination Controls synchronized with timeRange & filters */}
        {!loading && totalPages > 1 && (
          <div className="flex items-center justify-between rounded-xl border border-cp-border bg-cp-card px-4 py-3 text-xs text-cp-text-secondary">
            <span className="font-mono">
              Page {page} of {totalPages} ({totalCount} total in {timeRange.toUpperCase()})
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => {
                  const prev = Math.max(1, page - 1)
                  setPage(prev)
                  loadData(prev)
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-cp-border bg-cp-secondary px-2.5 py-1 text-xs font-medium text-cp-text hover:bg-cp-elevated disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                Previous
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => {
                  const next = Math.min(totalPages, page + 1)
                  setPage(next)
                  loadData(next)
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-cp-border bg-cp-secondary px-2.5 py-1 text-xs font-medium text-cp-text hover:bg-cp-elevated disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                Next
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Model Management & Data Readiness Modal */}
      <Modal
        open={modelModalOpen}
        onClose={() => setModelModalOpen(false)}
        title="ML Anomaly Engine & Data Readiness Management"
        size="lg"
      >
        <div className="space-y-5">
          {readinessLoading ? (
            <div className="py-8 text-center text-xs text-cp-text-secondary">
              Auditing Neon PostgreSQL telemetry data readiness...
            </div>
          ) : readinessData ? (
            <div className="space-y-4">
              {/* Readiness Banner */}
              <div
                className={cn(
                  'rounded-lg border p-4 text-xs space-y-1',
                  readinessData.ready_for_training
                    ? 'border-emerald-500/20 bg-emerald-500/10 text-emerald-400'
                    : 'border-amber-500/20 bg-amber-500/10 text-amber-300'
                )}
              >
                <div className="flex items-center gap-2 font-semibold text-sm">
                  {readinessData.ready_for_training ? (
                    <CheckCircle2 className="h-4 w-4" />
                  ) : (
                    <AlertTriangle className="h-4 w-4" />
                  )}
                  <span>Status: {readinessData.status}</span>
                </div>
                <p className="text-[11px] leading-relaxed opacity-90">{readinessData.reason}</p>
              </div>

              {/* Data Audit Grid */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 rounded-lg border border-cp-border bg-cp-secondary p-3 text-center text-xs">
                <div>
                  <div className="text-lg font-bold font-mono text-cp-text">{readinessData.total_events}</div>
                  <div className="text-[11px] text-cp-text-secondary">Total Events</div>
                </div>
                <div>
                  <div className="text-lg font-bold font-mono text-emerald-400">{readinessData.app_events}</div>
                  <div className="text-[11px] text-cp-text-secondary">Application Events</div>
                </div>
                <div>
                  <div className="text-lg font-bold font-mono text-amber-400">{readinessData.preflight_events}</div>
                  <div className="text-[11px] text-cp-text-secondary">Preflights Excluded</div>
                </div>
                <div>
                  <div className="text-lg font-bold font-mono text-cp-crimson">
                    {readinessData.usable_windows_count} / {readinessData.required_windows_count}
                  </div>
                  <div className="text-[11px] text-cp-text-secondary">
                    5m Windows (Min {readinessData.required_windows_count} · Rec {readinessData.recommended_windows_count ?? 50})
                  </div>
                </div>
              </div>

              {/* Recommendations */}
              <div className="space-y-1.5 text-xs text-cp-text-secondary">
                <span className="font-semibold text-cp-text">Operational Policy:</span>
                <ul className="list-disc pl-5 space-y-1 text-[11px]">
                  {readinessData.recommendations.map((rec, idx) => (
                    <li key={idx}>{rec}</li>
                  ))}
                </ul>
              </div>

              {/* Action: Trigger Training or Inference */}
              <div className="pt-2 border-t border-cp-border flex flex-wrap items-center justify-between gap-2">
                <div className="max-w-md">
                  {trainingMessage && (
                    <p className="text-xs font-mono text-cp-text">{trainingMessage}</p>
                  )}
                  {!canMutate && (
                    <p className="text-[11px] text-cp-text-secondary">
                      Read-only role (`viewer`): training, inference, and model activation controls are disabled.
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleRunInference}
                    disabled={!canMutate || inferLoading}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-xs font-semibold text-cp-text hover:bg-cp-elevated disabled:opacity-50 transition-colors"
                    title="Execute immediate windowed Isolation Forest evaluation"
                  >
                    <Play className="h-3.5 w-3.5 text-emerald-400" />
                    <span>{inferLoading ? 'Scoring...' : 'Run Window Inference'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleTrainModel}
                    disabled={!canMutate || trainingLoading}
                    className="inline-flex items-center gap-2 rounded-lg bg-cp-crimson px-4 py-2 text-xs font-semibold text-white hover:bg-cp-red disabled:opacity-50 transition-colors"
                  >
                    <RefreshCw className={cn('h-3.5 w-3.5', trainingLoading && 'animate-spin')} />
                    <span>{trainingLoading ? 'Auditing & Training...' : 'Run Training Gate Check'}</span>
                  </button>
                </div>
              </div>

              {/* Telemetry Drift Monitor */}
              {driftData && (
                <div className="rounded-lg border border-cp-border bg-cp-secondary p-3 text-xs space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-cp-text flex items-center gap-1.5">
                      <TrendingUp className="h-3.5 w-3.5 text-cp-crimson" />
                      Distribution Drift Monitor {driftData.model_version ? `(${driftData.model_version})` : ''}
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {driftData.feature_drift_severity && (
                        <span className="rounded bg-cp-card px-1.5 py-0.5 text-[10px] font-mono text-cp-text-secondary border border-cp-border">
                          Feature Max Z={driftData.max_z_score ?? 0} ({driftData.feature_drift_severity})
                        </span>
                      )}
                      <span
                        className={cn(
                          'rounded px-1.5 py-0.5 text-[10px] font-mono uppercase',
                          driftData.drift_severity === 'severe'
                            ? 'bg-red-500/15 text-red-400'
                            : driftData.drift_severity === 'moderate'
                              ? 'bg-amber-500/15 text-amber-400'
                              : 'bg-emerald-500/15 text-emerald-400'
                        )}
                      >
                        {driftData.status === 'evaluated'
                          ? `Drift: ${driftData.drift_severity || 'none'}${driftData.recent_anomaly_rate_pct != null ? ` (${driftData.recent_anomaly_rate_pct}% outlier rate)` : ''}`
                          : driftData.status.replace(/_/g, ' ')}
                      </span>
                    </div>
                  </div>
                  <p className="text-[11px] text-cp-text-secondary">
                    {driftData.recommendation || driftData.reason || driftData.message}
                  </p>
                  {driftData.drift_reasons && driftData.drift_reasons.length > 0 && (
                    <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-cp-text-secondary">
                      {driftData.drift_reasons.map((reasonItem, idx) => (
                        <li key={idx}>{reasonItem}</li>
                      ))}
                    </ul>
                  )}
                  {driftData.small_sample_warning && (
                    <p className="text-[10px] font-mono text-amber-300/90">
                      Note: {driftData.small_sample_warning}
                    </p>
                  )}
                </div>
              )}

              {/* Registered Model Versions Table */}
              <div className="space-y-2 pt-2">
                <h4 className="text-xs font-semibold text-cp-text uppercase tracking-wider">
                  Registered Model Versions in Storage
                </h4>
                {modelsList.length === 0 ? (
                  <p className="text-xs text-cp-text-secondary italic">No candidate models in registry.</p>
                ) : (
                  <div className="overflow-x-auto rounded-lg border border-cp-border">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-cp-secondary text-cp-text-secondary border-b border-cp-border">
                        <tr>
                          <th className="p-2 font-medium">Version</th>
                          <th className="p-2 font-medium">Schema / Features</th>
                          <th className="p-2 font-medium">Status</th>
                          <th className="p-2 font-medium">Windows</th>
                          <th className="p-2 font-medium">Checksum</th>
                          <th className="p-2 font-medium text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-cp-border text-cp-text">
                        {modelsList.map((m) => (
                          <tr key={m.id} className="hover:bg-cp-elevated/50">
                            <td className="p-2 font-mono font-semibold">{m.version}</td>
                            <td className="p-2 font-mono text-[11px] text-cp-text-secondary">
                              {m.featureSchemaVersion || 'v1.0'} ({m.featureCount ?? (m.featureSchemaVersion === 'v2.0' ? 22 : 20)}f)
                            </td>
                            <td className="p-2">
                              <span
                                className={cn(
                                  'inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-mono',
                                  m.isActive
                                    ? 'bg-emerald-500/10 text-emerald-400'
                                    : m.status === 'READY_FOR_ACTIVATION' || m.status === 'TRAINED'
                                      ? 'bg-blue-500/10 text-blue-400'
                                      : m.status === 'EVALUATION_FAILED'
                                        ? 'bg-red-500/10 text-red-400'
                                        : 'bg-amber-500/10 text-amber-400'
                                )}
                              >
                                {m.status} {m.isActive && '• ACTIVE'}
                              </span>
                            </td>
                            <td className="p-2 font-mono">{m.trainingWindowsCount}</td>
                            <td className="p-2 font-mono text-[10px] text-cp-text-secondary">
                              {m.artifactChecksumShort ? `${m.artifactChecksumShort.slice(0, 10)}…` : '—'}
                            </td>
                            <td className="p-2 text-right space-x-1.5 whitespace-nowrap">
                              {['TRAINED', 'EVALUATION_FAILED', 'READY_FOR_ACTIVATION'].includes(m.status) && (
                                <button
                                  type="button"
                                  disabled={!canMutate || actionModelId === m.id}
                                  onClick={() => handleEvaluateModel(m.id)}
                                  className="rounded border border-cp-border bg-cp-secondary px-2 py-1 text-[10px] font-semibold text-cp-text hover:bg-cp-elevated disabled:opacity-40 transition-colors"
                                >
                                  Evaluate
                                </button>
                              )}
                              {['TRAINED', 'READY_FOR_ACTIVATION'].includes(m.status) && !m.isActive && (
                                <button
                                  type="button"
                                  disabled={!canMutate || actionModelId === m.id}
                                  onClick={() => handleActivateModel(m.id)}
                                  className="rounded bg-cp-crimson px-2.5 py-1 text-[10px] font-semibold text-white hover:bg-cp-red disabled:opacity-40 transition-colors"
                                >
                                  Activate
                                </button>
                              )}
                              {m.status === 'RETIRED' && !m.isActive && (
                                <button
                                  type="button"
                                  disabled={!canMutate || actionModelId === m.id}
                                  onClick={() => handleRollbackModel(m.id)}
                                  className="inline-flex items-center gap-1 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[10px] font-semibold text-amber-300 hover:bg-amber-500/20 disabled:opacity-40 transition-colors"
                                >
                                  <RotateCcw className="h-2.5 w-2.5" />
                                  Rollback
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Recent ML Inference Runs Log */}
              <div className="space-y-2 pt-2">
                <h4 className="text-xs font-semibold text-cp-text uppercase tracking-wider">
                  Recent ML Inference Executions ({currentEnvironment})
                </h4>
                {inferenceRuns.length === 0 ? (
                  <p className="text-xs text-cp-text-secondary italic">
                    No ML inference executions logged for this project/environment yet. Run inference via CLI or "Run Window Inference" to log execution history.
                  </p>
                ) : (
                  <div className="overflow-x-auto rounded-lg border border-cp-border">
                    <table className="w-full text-left text-[11px]">
                      <thead className="bg-cp-secondary text-cp-text-secondary border-b border-cp-border">
                        <tr>
                          <th className="p-2 font-medium">Executed</th>
                          <th className="p-2 font-medium">Source</th>
                          <th className="p-2 font-medium">Model</th>
                          <th className="p-2 font-medium">Status</th>
                          <th className="p-2 font-medium">Windows</th>
                          <th className="p-2 font-medium">Score</th>
                          <th className="p-2 font-medium text-right">Detected</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-cp-border text-cp-text font-mono">
                        {inferenceRuns.map((run) => (
                          <tr key={run.id} className="hover:bg-cp-elevated/50" title={run.errorMessage || run.message || ''}>
                            <td className="p-2 font-sans text-cp-text-secondary">{formatShortDate(run.executedAt)}</td>
                            <td className="p-2 text-[10px] text-cp-text-secondary uppercase">{run.executionSource || 'manual'}</td>
                            <td className="p-2">{run.modelVersion || '—'}</td>
                            <td className="p-2">
                              {run.detectionStatus}
                              {run.errorMessage && (
                                <span className="ml-1 text-[10px] text-red-400">({run.errorMessage.slice(0, 32)})</span>
                              )}
                            </td>
                            <td className="p-2">{run.windowsEvaluated}</td>
                            <td className="p-2">{run.anomalyScore != null ? run.anomalyScore.toFixed(2) : '—'}</td>
                            <td className={cn('p-2 text-right font-semibold', run.anomaliesDetected > 0 ? 'text-cp-crimson' : 'text-emerald-400')}>
                              {run.anomaliesDetected}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          ) : null}

          <div className="flex justify-end pt-2">
            <button
              onClick={() => setModelModalOpen(false)}
              className="rounded-lg border border-cp-border bg-cp-secondary px-4 py-2 text-xs font-semibold text-cp-text hover:bg-cp-elevated"
            >
              Close
            </button>
          </div>
        </div>
      </Modal>

      {/* Human Review & False Positive Feedback Modal */}
      {reviewTarget && (
        <Modal
          open={Boolean(reviewTarget)}
          onClose={() => setReviewTarget(null)}
          title={`Review Anomaly: ${reviewTarget.method} ${reviewTarget.endpoint}`}
          size="md"
        >
          <form onSubmit={handleReviewSubmit} className="space-y-4">
            <div className="rounded-lg border border-cp-border bg-cp-secondary p-3 text-xs space-y-1">
              <div className="text-cp-text-secondary">
                Metric: <span className="text-cp-text font-semibold">{reviewTarget.metric}</span>
              </div>
              <div className="text-cp-text-secondary">
                Observed: <span className="font-mono text-cp-crimson">{reviewTarget.observedValue}</span> | Baseline: <span className="font-mono text-cp-text">{reviewTarget.baselineValue}</span>
              </div>
              <div className="text-cp-text-secondary">
                Detector: <span className="font-mono text-cp-text">{reviewTarget.detectorSource || reviewTarget.modelVersion}</span>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-cp-text">Operator Feedback</label>
              <select
                value={feedbackType}
                onChange={(e) => setFeedbackType(e.target.value as any)}
                className="mt-1.5 w-full rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-xs text-cp-text focus:border-cp-crimson/50 focus:outline-none focus:ring-1 focus:ring-cp-crimson/30"
              >
                <option value="confirmed_anomaly">Confirmed Anomaly (Genuine incident/outlier)</option>
                <option value="false_positive">False Positive (Benign traffic, mark benign)</option>
                <option value="expected_behavior">Expected Behavior (Scheduled batch or test load)</option>
                <option value="needs_investigation">Needs Investigation (Escalate)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-cp-text">Operator Notes / Rationale (Optional)</label>
              <textarea
                rows={3}
                value={feedbackReason}
                onChange={(e) => setFeedbackReason(e.target.value)}
                placeholder="Describe why this detection is valid, expected, or a false positive..."
                className="mt-1.5 w-full rounded-lg border border-cp-border bg-cp-secondary p-2.5 text-xs text-cp-text focus:border-cp-crimson/50 focus:outline-none focus:ring-1 focus:ring-cp-crimson/30"
              />
            </div>

            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setReviewTarget(null)}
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
