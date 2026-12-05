import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  X,
  Activity,
  Terminal,
  GitCommit,
  Layers,
  FileText,
  CheckCircle2,
  AlertTriangle,
  Code2,
  ArrowRight,
  CheckSquare,
  Square,
  Loader2,
  Cpu,
  BookOpen,
  Info,
  Clock,
  ShieldCheck,
  ExternalLink,
  ChevronDown,
  ChevronUp,
} from 'lucide-react'
import type {
  EvidenceCard,
  DebugChecklistItem,
  AIHypothesis,
  Incident,
  RAGSourceRef,
  RAGIndexedSource,
  RAGStatusSummary,
} from '@/types'
import {
  classifySourceRole,
  detectLatencyComparison,
  extractConfirmedFacts,
  formatTimestampCompact,
  getSuggestedActionReason,
  parseCitationDetails,
  partitionIndexedSources,
  type ParsedCitation,
} from '@/utils/investigator'
import { cn } from '@/utils/cn'

export type EvidenceFilterType = 'all' | 'metric' | 'log' | 'trace' | 'deployment'
export type ContextDrawerTab = 'evidence' | 'hypotheses' | 'actions'

interface InvestigationContextDrawerProps {
  open: boolean
  onClose: () => void
  activeTab: ContextDrawerTab
  onTabChange: (tab: ContextDrawerTab) => void
  incident: Incident
  incidentDetail: Incident | null
  isLoading: boolean
  isDemo: boolean
  evidenceCards: EvidenceCard[]
  evidenceFilter: EvidenceFilterType
  onEvidenceFilterChange: (filter: EvidenceFilterType) => void
  latestRagRefs: RAGSourceRef[]
  indexedSources: RAGIndexedSource[]
  ragStatus: RAGStatusSummary | null
  hypotheses: AIHypothesis[]
  suggestedActions: string[]
  checklist: DebugChecklistItem[]
  onToggleChecklist: (id: string) => void
  selectedCitation: ParsedCitation | null
  onSelectCitation: (citation: ParsedCitation | null) => void
}

function formatEvidenceScopeLabel(evType: EvidenceCard['type'], isDemo: boolean): string {
  if (isDemo) return `[Demo ${evType}]`
  switch (evType) {
    case 'metric':
      return 'Saved Investigation Metric Snapshot'
    case 'log':
      return 'SDK Error Telemetry Sample'
    case 'correlation':
      return 'Point-in-Time Anomaly & Blast Radius'
    case 'deployment':
      return 'Release / SDK Build Context'
    case 'pattern':
      return 'Telemetry Pattern Audit'
    default:
      return evType
  }
}

export function InvestigationContextDrawer({
  open,
  onClose,
  activeTab,
  onTabChange,
  incident,
  incidentDetail,
  isLoading,
  isDemo,
  evidenceCards,
  evidenceFilter,
  onEvidenceFilterChange,
  latestRagRefs,
  indexedSources,
  ragStatus,
  hypotheses,
  suggestedActions,
  checklist,
  onToggleChecklist,
  selectedCitation,
  onSelectCitation,
}: InvestigationContextDrawerProps) {
  const [showOtherProjectFiles, setShowOtherProjectFiles] = useState(false)

  const filteredEvidence = useMemo(() => {
    if (evidenceFilter === 'all') return evidenceCards
    return evidenceCards.filter((e) => {
      if (evidenceFilter === 'trace') return e.type === 'log' || e.type === 'correlation'
      return e.type === evidenceFilter
    })
  }, [evidenceCards, evidenceFilter])

  const parsedRagRefs = useMemo(
    () => latestRagRefs.map((ref, idx) => parseCitationDetails(ref, idx)),
    [latestRagRefs],
  )
  const ragChunkRefs = useMemo(
    () => parsedRagRefs.filter((r) => r.isCodeOrDoc),
    [parsedRagRefs],
  )
  const telemetryAndAnomalyRefs = useMemo(
    () => parsedRagRefs.filter((r) => !r.isCodeOrDoc),
    [parsedRagRefs],
  )

  const partitionedSources = useMemo(
    () => partitionIndexedSources(indexedSources, incident.endpoint),
    [indexedSources, incident.endpoint],
  )

  const discrepancy = useMemo(
    () => detectLatencyComparison(evidenceCards, hypotheses, incidentDetail),
    [evidenceCards, hypotheses, incidentDetail],
  )

  const confirmedFacts = useMemo(
    () => extractConfirmedFacts(incident, evidenceCards, incidentDetail),
    [incident, evidenceCards, incidentDetail],
  )

  const completedChecklistCount = useMemo(
    () => checklist.filter((item) => item.completed).length,
    [checklist],
  )

  if (!open) return null

  const activeEnv = incident.environment || incidentDetail?.environment || 'unspecified'
  const primaryAnomaly = incidentDetail?.relatedAnomalies?.[0]

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label="Investigation Context Panel"
    >
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/55 backdrop-blur-[1px]"
        onClick={onClose}
      />

      {/* Slide-over Panel (never squeezes center chat column) */}
      <aside className="relative z-10 flex h-full w-full max-w-[460px] flex-col border-l border-cp-border bg-cp-sidebar text-cp-text shadow-2xl">
        {/* Drawer Header */}
        <div className="flex items-start justify-between gap-3 border-b border-cp-border px-4 py-3.5 shrink-0">
          <div className="min-w-0 space-y-1">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-cp-text">
              Investigation Context
            </h3>
            <p className="text-[11px] font-mono text-cp-text-secondary truncate">
              {evidenceCards.length} evidence record{evidenceCards.length === 1 ? '' : 's'} ·{' '}
              {hypotheses.length} hypothes{hypotheses.length === 1 ? 'is' : 'es'} ·{' '}
              {ragChunkRefs.length} retrieved chunk{ragChunkRefs.length === 1 ? '' : 's'}
            </p>
            {ragStatus && !isDemo && (
              <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono text-cp-text-secondary">
                <span className="inline-flex items-center gap-1">
                  <Cpu className={cn('h-3 w-3', ragStatus.geminiConfigured ? 'text-cp-healthy' : 'text-cp-crimson')} />
                  {ragStatus.geminiEnabled && ragStatus.geminiConfigured
                    ? ragStatus.generationModel
                    : 'Gemini unconfigured'}
                </span>
                <span>·</span>
                <span className="inline-flex items-center gap-1">
                  <BookOpen className="h-3 w-3 text-purple-400" />
                  {ragStatus.documentsCount} docs ({ragStatus.embeddedCompatibleChunks}/{ragStatus.chunksCount} embedded)
                </span>
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close context panel"
            className="rounded-md p-1.5 text-cp-text-secondary hover:bg-cp-elevated hover:text-cp-text transition-colors shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="flex border-b border-cp-border bg-cp-secondary/50 text-xs shrink-0">
          <button
            type="button"
            onClick={() => onTabChange('evidence')}
            className={cn(
              'flex-1 py-2.5 px-2 text-center font-medium transition-colors border-b-2',
              activeTab === 'evidence'
                ? 'border-purple-500 text-purple-400 bg-cp-sidebar'
                : 'border-transparent text-cp-text-secondary hover:text-cp-text',
            )}
          >
            Evidence ({evidenceCards.length})
          </button>
          <button
            type="button"
            onClick={() => onTabChange('hypotheses')}
            className={cn(
              'flex-1 py-2.5 px-2 text-center font-medium transition-colors border-b-2',
              activeTab === 'hypotheses'
                ? 'border-purple-500 text-purple-400 bg-cp-sidebar'
                : 'border-transparent text-cp-text-secondary hover:text-cp-text',
            )}
          >
            Causes ({hypotheses.length})
          </button>
          <button
            type="button"
            onClick={() => onTabChange('actions')}
            className={cn(
              'flex-1 py-2.5 px-2 text-center font-medium transition-colors border-b-2',
              activeTab === 'actions'
                ? 'border-purple-500 text-purple-400 bg-cp-sidebar'
                : 'border-transparent text-cp-text-secondary hover:text-cp-text',
            )}
          >
            Actions ({suggestedActions.length + checklist.length})
          </button>
        </div>

        {/* Drawer Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
          {isLoading ? (
            <div className="flex h-full items-center justify-center py-16 text-cp-text-secondary">
              <Loader2 className="h-5 w-5 animate-spin text-purple-400" />
            </div>
          ) : (
            <>
              {/* TAB 1: EVIDENCE & RETRIEVED SOURCES */}
              {activeTab === 'evidence' && (
                <div className="space-y-4">
                  {/* Window & Environment Attribution Banner */}
                  <div className="rounded-lg border border-cp-border bg-cp-secondary/60 p-3 text-[11px] space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="font-semibold text-cp-text flex items-center gap-1.5">
                        <Clock className="h-3.5 w-3.5 text-purple-400" />
                        Telemetry Scope & Episode Window
                      </span>
                      <span className="rounded border border-cp-border bg-cp-card px-1.5 py-0.5 font-mono text-[10px] uppercase text-cp-text">
                        {activeEnv}
                      </span>
                    </div>
                    <p className="font-mono text-[10px] text-cp-text-secondary">
                      Episode: {formatTimestampCompact(incident.firstDetected)} → {formatTimestampCompact(incident.lastOccurred)} · {incident.occurrenceCount} incident occurrence{incident.occurrenceCount === 1 ? '' : 's'}
                    </p>
                    <p className="text-[11px] text-cp-text-secondary leading-snug">
                      {isDemo
                        ? 'Demo telemetry dataset active.'
                        : 'Verified telemetry/anomalies from PostgreSQL are shown separately from retrieved RAG code chunks.'}
                    </p>
                  </div>

                  {/* Selected Citation Detail Inspector */}
                  {selectedCitation && (
                    <div className="rounded-lg border border-purple-500/50 bg-purple-500/10 p-3 text-xs space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <span className="text-[10px] font-mono uppercase tracking-wider text-purple-300">
                            Inspecting {selectedCitation.categoryLabel}
                          </span>
                          <p className="font-mono font-semibold text-cp-text break-all mt-0.5">
                            {selectedCitation.label}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => onSelectCitation(null)}
                          aria-label="Clear citation inspection"
                          className="rounded p-1 text-cp-text-secondary hover:bg-cp-elevated hover:text-cp-text shrink-0"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[10px] font-mono text-cp-text-secondary">
                        <div>Type: <span className="text-cp-text">{selectedCitation.subtitle}</span></div>
                        {selectedCitation.repoName && (
                          <div>Repo: <span className="text-cp-text">{selectedCitation.repoName}</span></div>
                        )}
                        {typeof selectedCitation.similarityPct === 'number' && (
                          <div>
                            Vector Match:{' '}
                            <span className="text-purple-300">
                              {selectedCitation.similarityPct}% ({selectedCitation.similarityTier})
                            </span>
                          </div>
                        )}
                        {selectedCitation.chunkId && (
                          <div className="truncate" title={selectedCitation.chunkId}>
                            Chunk: <span className="text-cp-text">{selectedCitation.chunkId}</span>
                          </div>
                        )}
                        {selectedCitation.eventId && (
                          <div className="truncate">
                            Event: <span className="text-cp-text">{selectedCitation.eventId}</span>
                          </div>
                        )}
                        {selectedCitation.anomalyId && (
                          <div className="truncate">
                            Anomaly: <span className="text-cp-text">{selectedCitation.anomalyId}</span>
                          </div>
                        )}
                        {selectedCitation.origin && (
                          <div className="truncate">
                            Origin: <span className="text-cp-text">{selectedCitation.origin}</span>
                          </div>
                        )}
                        {selectedCitation.timestamp && (
                          <div className="col-span-2">
                            Indexed / Recorded: <span className="text-cp-text">{formatTimestampCompact(selectedCitation.timestamp)}</span>
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-purple-500/20 text-[10px] text-cp-text-secondary">
                        <span>
                          {selectedCitation.isCodeOrDoc
                            ? 'Source metadata verified from indexed repository chunk (full snippet text is passed to Gemini during RAG generation).'
                            : 'Verified PostgreSQL telemetry/anomaly reference attached to message.'}
                        </span>
                        {selectedCitation.anomalyId && (
                          <Link
                            to={`/anomalies/${selectedCitation.anomalyId}`}
                            className="inline-flex items-center gap-1 font-mono text-purple-300 hover:underline shrink-0"
                          >
                            Open Anomaly
                            <ExternalLink className="h-3 w-3" />
                          </Link>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Honest Window & Metric Attribution Notice if Saved Snapshot != Live Episode/Anomaly */}
                  {(discrepancy.hasP95Discrepancy || discrepancy.hasAnomalyDifference) && (
                    <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 p-3 text-[11px] space-y-2">
                      <div className="flex items-start gap-2 font-semibold text-amber-300">
                        <Info className="h-4 w-4 shrink-0 mt-0.5 text-amber-400" />
                        <span>Different Windows & Sources Observed</span>
                      </div>
                      <div className="grid grid-cols-1 gap-1 font-mono text-[10px] text-cp-text">
                        {discrepancy.savedSnapshotP95 !== null && (
                          <div className="flex justify-between gap-2">
                            <span className="text-cp-text-secondary">Saved Card Snapshot P95:</span>
                            <span>{discrepancy.savedSnapshotP95} ms ({discrepancy.savedSnapshotRequests ?? '—'} reqs)</span>
                          </div>
                        )}
                        {discrepancy.liveHypothesisP95 !== null && (
                          <div className="flex justify-between gap-2">
                            <span className="text-cp-text-secondary">Live Incident Window (±1h) P95:</span>
                            <span className="text-cp-healthy">{discrepancy.liveHypothesisP95} ms</span>
                          </div>
                        )}
                        {discrepancy.endpointLifetimeP95 !== null && (
                          <div className="flex justify-between gap-2">
                            <span className="text-cp-text-secondary">Endpoint Lifetime Aggregate P95:</span>
                            <span>{discrepancy.endpointLifetimeP95} ms ({discrepancy.endpointLifetimeRequests ?? '—'} reqs)</span>
                          </div>
                        )}
                        {discrepancy.anomalyTriggerObserved !== null && (
                          <div className="flex justify-between gap-2">
                            <span className="text-cp-text-secondary">
                              Anomaly Reading ({formatTimestampCompact(discrepancy.anomalyDetectedAt)}):
                            </span>
                            <span>
                              {discrepancy.anomalyTriggerObserved} ms
                              {discrepancy.anomalyTriggerBaseline !== null
                                ? ` (base ${discrepancy.anomalyTriggerBaseline} ms)`
                                : ''}
                            </span>
                          </div>
                        )}
                      </div>
                      <p className="text-[10px] text-cp-text-secondary leading-snug">
                        Saved Evidence cards keep the snapshot stored when the investigation first initialized, whereas live chat RAG queries and endpoint rollups reflect current telemetry and episode windows.
                      </p>
                    </div>
                  )}

                  {/* Evidence Cards Filter */}
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-cp-text-secondary">
                      Evidence Records ({filteredEvidence.length})
                    </span>
                    <div className="flex flex-wrap gap-1">
                      {(['all', 'metric', 'log', 'trace', 'deployment'] as EvidenceFilterType[]).map((f) => (
                        <button
                          key={f}
                          type="button"
                          onClick={() => onEvidenceFilterChange(f)}
                          className={cn(
                            'rounded px-2 py-0.5 text-[10px] font-mono capitalize transition-colors',
                            evidenceFilter === f
                              ? 'bg-purple-600 text-white font-semibold'
                              : 'bg-cp-secondary text-cp-text-secondary hover:text-cp-text border border-cp-border/60',
                          )}
                        >
                          {f}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Structured Evidence Cards */}
                  <div className="space-y-2.5">
                    {filteredEvidence.map((ev) => {
                      const d = ev.data || {}
                      return (
                        <div
                          key={ev.id}
                          className="rounded-lg border border-cp-border bg-cp-card p-3 text-xs space-y-2"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <span className="font-semibold text-cp-text flex items-center gap-1.5 min-w-0">
                              {ev.type === 'metric' && <Activity className="h-3.5 w-3.5 text-purple-400 shrink-0" />}
                              {ev.type === 'log' && <Terminal className="h-3.5 w-3.5 text-amber-400 shrink-0" />}
                              {ev.type === 'deployment' && <GitCommit className="h-3.5 w-3.5 text-blue-400 shrink-0" />}
                              {ev.type === 'correlation' && <Layers className="h-3.5 w-3.5 text-emerald-400 shrink-0" />}
                              {ev.type === 'pattern' && <FileText className="h-3.5 w-3.5 text-cyan-400 shrink-0" />}
                              <span className="truncate">{ev.title}</span>
                            </span>
                            <span className="rounded border border-cp-border bg-cp-secondary px-1.5 py-0.5 text-[9px] font-mono uppercase text-cp-text-secondary shrink-0">
                              {ev.type}
                            </span>
                          </div>

                          <p className="text-[11px] text-cp-text-secondary leading-relaxed">{ev.content}</p>

                          {/* Explicit Numeric / Window Readouts */}
                          {ev.type === 'metric' && (typeof d.p95Latency === 'number' || typeof d.requestCount === 'number') && (
                            <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 rounded-md border border-cp-border/60 bg-cp-secondary/60 p-2 font-mono text-[10px]">
                              {typeof d.p95Latency === 'number' && (
                                <div>
                                  <span className="text-cp-text-secondary block">Snapshot P95</span>
                                  <span className="text-cp-text font-semibold">{d.p95Latency} ms</span>
                                </div>
                              )}
                              {typeof d.avgLatency === 'number' && (
                                <div>
                                  <span className="text-cp-text-secondary block">Snapshot Avg</span>
                                  <span className="text-cp-text font-semibold">{d.avgLatency} ms</span>
                                </div>
                              )}
                              {typeof d.errorRate === 'number' && (
                                <div>
                                  <span className="text-cp-text-secondary block">Error Rate</span>
                                  <span className="text-cp-text font-semibold">{d.errorRate}%</span>
                                </div>
                              )}
                              {typeof d.requestCount === 'number' && (
                                <div>
                                  <span className="text-cp-text-secondary block">Endpoint Events</span>
                                  <span className="text-cp-text font-semibold">{d.requestCount}</span>
                                </div>
                              )}
                              {typeof d.environment === 'string' && (
                                <div>
                                  <span className="text-cp-text-secondary block">Environment</span>
                                  <span className="text-cp-text font-semibold">{d.environment}</span>
                                </div>
                              )}
                              {typeof d.occurrences === 'number' && (
                                <div>
                                  <span className="text-cp-text-secondary block">Occurrences</span>
                                  <span className="text-cp-text font-semibold">{d.occurrences}</span>
                                </div>
                              )}
                            </div>
                          )}

                          {ev.type === 'correlation' && typeof d.observedValue === 'number' && (
                            <div className="grid grid-cols-2 gap-1.5 rounded-md border border-cp-border/60 bg-cp-secondary/60 p-2 font-mono text-[10px]">
                              <div>
                                <span className="text-cp-text-secondary block">Trigger Baseline</span>
                                <span className="text-cp-text font-semibold">{Number(d.baselineValue).toFixed(2)} ms</span>
                              </div>
                              <div>
                                <span className="text-cp-text-secondary block">Trigger Observed</span>
                                <span className="text-amber-300 font-semibold">{Number(d.observedValue).toFixed(2)} ms</span>
                              </div>
                              {typeof d.anomalyScore === 'number' && (
                                <div>
                                  <span className="text-cp-text-secondary block">Detector Score</span>
                                  <span className="text-cp-text font-semibold">{Number(d.anomalyScore).toFixed(2)}</span>
                                </div>
                              )}
                              {primaryAnomaly?.detectedAt && (
                                <div>
                                  <span className="text-cp-text-secondary block">Detected At</span>
                                  <span className="text-cp-text font-semibold">{formatTimestampCompact(primaryAnomaly.detectedAt)}</span>
                                </div>
                              )}
                            </div>
                          )}

                          {ev.type === 'log' && typeof d.responseTimeMs === 'number' && (
                            <div className="flex flex-wrap items-center gap-3 rounded-md border border-cp-border/60 bg-cp-secondary/60 px-2 py-1.5 font-mono text-[10px]">
                              <span>Sample Status: <strong>{String(d.statusCode ?? '—')}</strong></span>
                              <span>Single Event Latency: <strong>{d.responseTimeMs} ms</strong></span>
                            </div>
                          )}

                          <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1.5 text-[10px] border-t border-cp-border/50">
                            <span className="font-mono text-purple-400 font-medium">
                              {formatEvidenceScopeLabel(ev.type, isDemo)}
                            </span>
                            <div className="flex items-center gap-2">
                              {typeof d.anomalyId === 'string' && d.anomalyId && (
                                <Link
                                  to={`/anomalies/${d.anomalyId}`}
                                  className="inline-flex items-center gap-0.5 font-mono text-purple-300 hover:underline"
                                >
                                  Anomaly
                                  <ExternalLink className="h-2.5 w-2.5" />
                                </Link>
                              )}
                              {ev.verified ? (
                                <span className="text-cp-healthy flex items-center gap-1">
                                  <CheckCircle2 className="h-3 w-3 shrink-0" />
                                  <span>Verified DB Source</span>
                                </span>
                              ) : (
                                <span className="text-amber-400 flex items-center gap-1">
                                  <AlertTriangle className="h-3 w-3 shrink-0" />
                                  <span>Unconfigured / Partial</span>
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      )
                    })}

                    {filteredEvidence.length === 0 && (
                      <p className="text-xs text-cp-text-secondary text-center py-4">
                        No evidence records match the selected filter.
                      </p>
                    )}
                  </div>

                  {/* Retrieved RAG Sources & Telemetry Citations */}
                  {!isDemo && (
                    <div className="pt-3 border-t border-cp-border space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h4 className="text-[11px] font-semibold uppercase tracking-wider text-cp-text-secondary flex items-center gap-1.5">
                          <Code2 className="h-3.5 w-3.5 text-purple-400" />
                          Retrieved Code & Knowledge ({ragChunkRefs.length} chunks)
                        </h4>
                        {telemetryAndAnomalyRefs.length > 0 && (
                          <span className="text-[10px] font-mono text-cp-text-secondary">
                            + {telemetryAndAnomalyRefs.length} telemetry/anomaly ref{telemetryAndAnomalyRefs.length === 1 ? '' : 's'}
                          </span>
                        )}
                      </div>

                      {ragChunkRefs.length > 0 ? (
                        <div className="space-y-2">
                          {ragChunkRefs.map((citation) => (
                            <button
                              key={citation.key}
                              type="button"
                              onClick={() => onSelectCitation(citation)}
                              className={cn(
                                'w-full rounded-lg border p-2.5 text-left text-[11px] transition-colors',
                                selectedCitation?.key === citation.key
                                  ? 'border-purple-500 bg-purple-500/10'
                                  : 'border-cp-border bg-cp-card hover:bg-cp-elevated',
                              )}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-mono font-semibold text-cp-text truncate">
                                  {citation.label}
                                </span>
                                {typeof citation.similarityPct === 'number' && (
                                  <span className="rounded bg-purple-500/15 px-1.5 py-0.5 text-[10px] font-mono text-purple-300 shrink-0">
                                    {citation.similarityPct}% · {citation.similarityTier}
                                  </span>
                                )}
                              </div>
                              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] font-mono text-cp-text-secondary">
                                <span>{citation.subtitle}</span>
                                {citation.repoName && <span>· {citation.repoName}</span>}
                                {citation.origin && <span>· {citation.origin}</span>}
                              </div>
                            </button>
                          ))}
                        </div>
                      ) : (
                        <p className="text-[11px] text-cp-text-secondary rounded-lg border border-dashed border-cp-border p-2.5">
                          Ask a question in chat to see the specific code chunks retrieved by hybrid pgvector + keyword search.
                        </p>
                      )}

                      {/* Partitioned Matched Repository Files */}
                      {partitionedSources.primaryEndpointFiles.length > 0 && (
                        <div className="space-y-1.5 pt-1">
                          <p className="text-[10px] font-semibold uppercase tracking-wider text-cp-text-secondary">
                            Primary Endpoint Backend Files ({partitionedSources.primaryEndpointFiles.length})
                          </p>
                          {partitionedSources.primaryEndpointFiles.map((src) => (
                            <div
                              key={src.documentId}
                              className="flex items-center justify-between gap-2 rounded border border-cp-border bg-cp-card px-2.5 py-1.5 text-[11px]"
                            >
                              <span className="font-mono text-cp-text truncate" title={src.sourcePath}>
                                {src.sourcePath}
                              </span>
                              <span className="rounded bg-purple-500/10 px-1.5 py-0.5 text-[10px] font-mono text-purple-300 shrink-0">
                                {classifySourceRole(src.docType)} · {src.chunkCount}c
                              </span>
                            </div>
                          ))}
                        </div>
                      )}

                      {partitionedSources.supportingProjectFiles.length > 0 && (
                        <div className="space-y-1.5 pt-1">
                          <button
                            type="button"
                            onClick={() => setShowOtherProjectFiles((prev) => !prev)}
                            className="flex w-full items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-cp-text-secondary hover:text-cp-text transition-colors"
                          >
                            <span>
                              Other Indexed Project Files & Notes ({partitionedSources.supportingProjectFiles.length})
                            </span>
                            {showOtherProjectFiles ? (
                              <ChevronUp className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5" />
                            )}
                          </button>

                          {showOtherProjectFiles && (
                            <div className="space-y-1.5">
                              {partitionedSources.supportingProjectFiles.map((src) => (
                                <div
                                  key={src.documentId}
                                  className="flex items-center justify-between gap-2 rounded border border-cp-border/70 bg-cp-secondary/50 px-2.5 py-1.5 text-[11px]"
                                >
                                  <span className="font-mono text-cp-text-secondary truncate" title={src.sourcePath}>
                                    {src.sourcePath}
                                  </span>
                                  <span className="text-[10px] font-mono text-cp-text-secondary shrink-0">
                                    {classifySourceRole(src.docType)} · {src.chunkCount}c
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                      {indexedSources.length === 0 && ragStatus && ragStatus.documentsCount === 0 && (
                        <p className="text-[11px] text-amber-400/90 rounded-lg border border-amber-500/30 bg-amber-500/5 p-2.5">
                          No RAG knowledge documents are indexed yet. Run <span className="font-mono">python manage.py rag_ingest</span> to index source code and docs.
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* TAB 2: CONFIRMED FACTS vs WORKING HYPOTHESES */}
              {activeTab === 'hypotheses' && (
                <div className="space-y-4">
                  {/* Section A: Confirmed Observed Facts */}
                  <div className="space-y-2">
                    <h4 className="text-[11px] font-semibold uppercase tracking-wider text-cp-healthy flex items-center gap-1.5">
                      <ShieldCheck className="h-3.5 w-3.5" />
                      Confirmed Observed Facts ({confirmedFacts.length})
                    </h4>
                    <div className="space-y-1.5">
                      {confirmedFacts.map((fact, idx) => (
                        <div
                          key={idx}
                          className="rounded-lg border border-cp-border bg-cp-card p-2.5 text-xs space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-cp-text text-[11px]">{fact.label}</span>
                            <span className="font-mono text-[10px] text-cp-healthy shrink-0">{fact.source}</span>
                          </div>
                          <p className="text-[11px] text-cp-text-secondary font-mono break-words">{fact.value}</p>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Section B: Working Hypotheses */}
                  <div className="space-y-3 pt-2 border-t border-cp-border">
                    <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-300 space-y-1">
                      <p className="font-semibold flex items-center gap-1.5">
                        <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
                        Working Hypotheses ({hypotheses.length})
                      </p>
                      <p className="text-[11px] text-amber-300/85 leading-snug">
                        Correlation does not automatically prove causation. Verify each hypothesis against handler source code and raw telemetry before applying fixes.
                      </p>
                    </div>

                    {hypotheses.length === 0 ? (
                      <p className="text-xs text-cp-text-secondary text-center py-6">
                        No hypotheses synthesized for this incident yet.
                      </p>
                    ) : (
                      <div className="space-y-3">
                        {hypotheses.map((hyp, i) => (
                          <div
                            key={hyp.id}
                            className="rounded-lg border border-cp-border bg-cp-card p-3.5 text-xs space-y-2"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <span className="font-semibold text-cp-text">
                                Hypothesis {i + 1}: {hyp.title}
                              </span>
                              {typeof hyp.confidence === 'number' && (
                                <span
                                  title="Backend heuristic confidence based on telemetry and anomaly alignment"
                                  className="shrink-0 rounded bg-purple-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-purple-300"
                                >
                                  {hyp.confidence}% Confidence
                                </span>
                              )}
                            </div>

                            <p className="text-[11px] text-cp-text-secondary leading-relaxed">{hyp.description}</p>

                            {hyp.evidence?.length > 0 && (
                              <div className="rounded border border-cp-border/60 bg-cp-secondary p-2 text-[10px] font-mono text-cp-text-secondary space-y-1">
                                <span className="text-cp-text font-semibold block">Supporting Evidence:</span>
                                {hyp.evidence.map((evText, idx) => (
                                  <div key={idx} className="break-words">• {evText}</div>
                                ))}
                              </div>
                            )}

                            <div className="flex items-center justify-between pt-1 text-[10px] text-cp-text-secondary">
                              <span className="font-mono uppercase">Status: {hyp.status}</span>
                              <button
                                type="button"
                                onClick={() => onTabChange('evidence')}
                                className="text-purple-400 hover:underline font-medium"
                              >
                                Inspect supporting evidence →
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* TAB 3: RECOMMENDED ACTIONS vs CHECKLIST TRACKING */}
              {activeTab === 'actions' && (
                <div className="space-y-4">
                  {/* Honest Automated Execution Notice */}
                  <div className="rounded-lg border border-cp-border bg-cp-secondary/70 p-2.5 text-[11px] text-cp-text-secondary flex items-start gap-2">
                    <Info className="h-4 w-4 text-purple-400 shrink-0 mt-0.5" />
                    <span>
                      Recommendations below are <strong>advisory only</strong>. No code edits, service restarts, or configuration changes are executed automatically.
                    </span>
                  </div>

                  {/* Section 1: Suggested Actions (Not Applied) */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <h4 className="text-[11px] font-semibold uppercase tracking-wider text-cp-text-secondary">
                        Recommended Next Steps ({suggestedActions.length})
                      </h4>
                      <span className="rounded border border-cp-border bg-cp-secondary px-1.5 py-0.5 text-[9px] font-mono text-cp-text-secondary">
                        Not Executed
                      </span>
                    </div>

                    {suggestedActions.length === 0 ? (
                      <p className="text-xs text-cp-text-secondary py-3">
                        No automated next steps generated for this incident.
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {suggestedActions.map((act, idx) => {
                          const reason = getSuggestedActionReason(act, incident, evidenceCards, hypotheses)
                          return (
                            <div
                              key={idx}
                              className="rounded-lg border border-cp-border bg-cp-card p-3 text-xs space-y-1.5"
                            >
                              <div className="flex items-start gap-2">
                                <ArrowRight className="h-3.5 w-3.5 shrink-0 text-purple-400 mt-0.5" />
                                <span className="font-medium text-cp-text leading-snug">{act}</span>
                              </div>
                              <p className="pl-5 text-[11px] text-cp-text-secondary leading-snug">
                                <span className="font-medium text-cp-text/80">Reason: </span>
                                {reason}
                              </p>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>

                  {/* Section 2: Manual Verification Checklist */}
                  <div className="space-y-2 pt-3 border-t border-cp-border">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="text-[11px] font-semibold uppercase tracking-wider text-cp-text-secondary">
                        Verification Checklist ({completedChecklistCount}/{checklist.length} checked)
                      </h4>
                      <span className="text-[10px] font-mono text-cp-text-secondary">
                        Engineer Sign-Off
                      </span>
                    </div>

                    {checklist.length === 0 ? (
                      <p className="text-xs text-cp-text-secondary text-center py-6">
                        No verification checklist items generated yet.
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {checklist.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => onToggleChecklist(item.id)}
                            className="flex w-full items-start gap-2.5 rounded-lg border border-cp-border bg-cp-card p-2.5 hover:bg-cp-elevated transition-colors text-xs text-left"
                          >
                            {item.completed ? (
                              <CheckSquare className="h-4 w-4 text-cp-healthy shrink-0 mt-0.5" />
                            ) : (
                              <Square className="h-4 w-4 text-cp-text-secondary shrink-0 mt-0.5" />
                            )}
                            <div className="flex-1 space-y-1 min-w-0">
                              <div className="flex items-start justify-between gap-2">
                                <span
                                  className={cn(
                                    'leading-snug',
                                    item.completed ? 'line-through text-cp-text-secondary' : 'text-cp-text font-medium',
                                  )}
                                >
                                  {item.label}
                                </span>
                                <span
                                  className={cn(
                                    'text-[9px] font-mono uppercase px-1.5 py-0.5 rounded font-semibold shrink-0',
                                    item.priority === 'high'
                                      ? 'bg-cp-critical/15 text-cp-critical'
                                      : item.priority === 'medium'
                                        ? 'bg-cp-warning/15 text-cp-warning'
                                        : 'bg-blue-400/15 text-blue-400',
                                  )}
                                >
                                  {item.priority}
                                </span>
                              </div>
                              <div className="text-[10px] font-mono text-cp-text-secondary">
                                {item.completed ? 'Marked verified by user' : 'Pending verification'}
                              </div>
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </aside>
    </div>
  )
}
export default InvestigationContextDrawer
