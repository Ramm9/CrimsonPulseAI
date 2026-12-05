import type {
  AIHypothesis,
  EvidenceCard,
  Incident,
  RAGIndexedSource,
  RAGSourceRef,
} from '@/types'

export interface CitationBreakdown {
  total: number
  ragChunks: number
  telemetryEvents: number
  anomalies: number
  other: number
}

export interface ParsedCitation {
  key: string
  category: 'backend_code' | 'frontend_client' | 'documentation' | 'incident_note' | 'telemetry' | 'anomaly' | 'reference'
  categoryLabel: string
  label: string
  subtitle: string
  docTypeLabel?: string
  similarityPct?: number
  similarityTier?: 'High match' | 'Moderate match' | 'Contextual'
  isCodeOrDoc: boolean
  chunkId?: string
  documentId?: string
  sourcePath?: string
  symbolName?: string
  anomalyId?: string
  eventId?: string
  timestamp?: string
  origin?: string
  repoName?: string
}

export interface PartitionedSources {
  primaryEndpointFiles: RAGIndexedSource[]
  supportingProjectFiles: RAGIndexedSource[]
}

export interface MetricDiscrepancyReport {
  savedSnapshotP95: number | null
  savedSnapshotAvg: number | null
  savedSnapshotRequests: number | null
  savedSnapshotErrorRate: number | null
  endpointLifetimeP95: number | null
  endpointLifetimeAvg: number | null
  endpointLifetimeRequests: number | null
  liveHypothesisP95: number | null
  liveHypothesisMax: number | null
  anomalyTriggerObserved: number | null
  anomalyTriggerBaseline: number | null
  anomalyDetectedAt: string | null
  hasP95Discrepancy: boolean
  hasAnomalyDifference: boolean
}

export interface ConfirmedFactItem {
  label: string
  value: string
  source: string
}

export interface CodeToken {
  text: string
  className?: string
}

const CODE_KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'def',
  'default', 'delete', 'elif', 'else', 'except', 'export', 'extends', 'finally',
  'for', 'from', 'function', 'if', 'import', 'in', 'interface', 'is', 'lambda',
  'let', 'not', 'or', 'and', 'pass', 'raise', 'return', 'select', 'SELECT',
  'from', 'FROM', 'where', 'WHERE', 'ORDER', 'BY', 'LIMIT', 'INSERT', 'UPDATE',
  'super', 'switch', 'throw', 'try', 'type', 'typeof', 'var', 'while', 'with',
  'yield', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HTTP',
])

const CODE_BOOLEANS = new Set(['true', 'false', 'null', 'undefined', 'True', 'False', 'None', 'self', 'cls'])

/**
 * Tokenizes a single line of code into safe JSX spans without innerHTML.
 */
export function tokenizeCodeLine(line: string): CodeToken[] {
  if (!line) return [{ text: '' }]
  const trimmed = line.trimStart()
  if (trimmed.startsWith('#') || trimmed.startsWith('//')) {
    return [{ text: line, className: 'text-cp-text-secondary italic' }]
  }

  const tokens: CodeToken[] = []
  const pattern = /("[^"\\]*(?:\\.[^"\\]*)*"|'[^'\\]*(?:\\.[^'\\]*)*'|`[^`\\]*(?:\\.[^`\\]*)*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b|#.*$|\/\/.*$)/g
  let lastIdx = 0
  let match: RegExpExecArray | null

  while ((match = pattern.exec(line)) !== null) {
    if (match.index > lastIdx) {
      tokens.push({ text: line.slice(lastIdx, match.index) })
    }
    const part = match[0]
    if (part.startsWith('#') || part.startsWith('//')) {
      tokens.push({ text: part, className: 'text-cp-text-secondary italic' })
    } else if (part.startsWith('"') || part.startsWith("'") || part.startsWith('`')) {
      tokens.push({ text: part, className: 'cp-code-string' })
    } else if (/^\d/.test(part)) {
      tokens.push({ text: part, className: 'cp-code-bool' })
    } else if (CODE_BOOLEANS.has(part)) {
      tokens.push({ text: part, className: 'cp-code-bool font-medium' })
    } else if (CODE_KEYWORDS.has(part)) {
      tokens.push({ text: part, className: 'cp-code-keyword font-medium' })
    } else {
      tokens.push({ text: part })
    }
    lastIdx = match.index + part.length
  }

  if (lastIdx < line.length) {
    tokens.push({ text: line.slice(lastIdx) })
  }
  return tokens
}

export function countEvidenceBreakdown(refs: Array<string | RAGSourceRef> | undefined): CitationBreakdown {
  const list = Array.isArray(refs) ? refs : []
  let ragChunks = 0
  let telemetryEvents = 0
  let anomalies = 0
  let other = 0

  for (const ref of list) {
    if (typeof ref === 'string') {
      other += 1
    } else if (ref && typeof ref === 'object') {
      if (ref.type === 'rag_chunk') ragChunks += 1
      else if (ref.type === 'telemetry_event') telemetryEvents += 1
      else if (ref.type === 'anomaly') anomalies += 1
      else other += 1
    }
  }

  return {
    total: list.length,
    ragChunks,
    telemetryEvents,
    anomalies,
    other,
  }
}

export function classifySourceRole(docType?: string): string {
  switch (docType) {
    case 'source_view':
      return 'Backend View'
    case 'source_url':
      return 'URL Routing'
    case 'source_serializer':
      return 'Serializer'
    case 'source_model':
      return 'Data Model'
    case 'source_service':
      return 'Service Logic'
    case 'source_code':
      return 'Backend Module'
    case 'api_client':
      return 'Frontend Caller'
    case 'architecture_doc':
      return 'Architecture Doc'
    case 'troubleshooting_doc':
      return 'Troubleshooting Doc'
    case 'runbook':
      return 'Runbook'
    case 'incident_note':
      return 'Incident Note'
    default:
      return docType || 'Source Record'
  }
}

export function getSimilarityTier(similarity?: number): {
  pct: number
  tier: 'High match' | 'Moderate match' | 'Contextual'
} | null {
  if (typeof similarity !== 'number' || Number.isNaN(similarity)) return null
  const clamped = Math.max(0, Math.min(1, similarity))
  const pct = Math.round(clamped * 100)
  const tier = clamped >= 0.7 ? 'High match' : clamped >= 0.45 ? 'Moderate match' : 'Contextual'
  return { pct, tier }
}

export function getCitationKey(ref: string | RAGSourceRef, index: number): string {
  if (typeof ref === 'string') return `str_${index}_${ref}`
  return (
    ref.chunkId ||
    ref.eventId ||
    ref.anomalyId ||
    `${ref.type || 'ref'}_${ref.sourcePath || ref.location || index}`
  )
}

export function parseCitationDetails(ref: string | RAGSourceRef, index: number): ParsedCitation {
  const key = getCitationKey(ref, index)
  if (typeof ref === 'string') {
    return {
      key,
      category: 'reference',
      categoryLabel: 'Text Reference',
      label: ref,
      subtitle: 'Legacy reference string',
      isCodeOrDoc: false,
    }
  }

  if (ref.type === 'rag_chunk') {
    const docType = ref.docType || ''
    const docTypeLabel = classifySourceRole(docType)
    const tierInfo = getSimilarityTier(ref.similarity)
    const isFrontend = docType === 'api_client'
    const isDoc = docType === 'architecture_doc' || docType === 'troubleshooting_doc' || docType === 'runbook'
    const isNote = docType === 'incident_note'
    const category: ParsedCitation['category'] = isFrontend
      ? 'frontend_client'
      : isDoc
        ? 'documentation'
        : isNote
          ? 'incident_note'
          : 'backend_code'
    const label = ref.location || ref.sourcePath || ref.chunkId || 'Retrieved chunk'
    const subParts = [docTypeLabel]
    if (ref.symbolName && ref.symbolName !== 'module_preamble') subParts.push(ref.symbolName)
    return {
      key,
      category,
      categoryLabel: isDoc ? 'Documentation' : isNote ? 'Incident Note' : isFrontend ? 'Frontend Reference' : 'Retrieved Code',
      label,
      subtitle: subParts.join(' · '),
      docTypeLabel,
      similarityPct: tierInfo?.pct,
      similarityTier: tierInfo?.tier,
      isCodeOrDoc: true,
      chunkId: ref.chunkId,
      documentId: ref.documentId,
      sourcePath: ref.sourcePath,
      symbolName: ref.symbolName,
      timestamp: ref.timestamp,
      origin: ref.origin,
      repoName: ref.repoName,
    }
  }

  if (ref.type === 'anomaly') {
    return {
      key,
      category: 'anomaly',
      categoryLabel: 'Anomaly Record',
      label: `${ref.detectorSource || 'detector'} (${ref.anomalyId || 'anomaly'})`,
      subtitle: 'Verified PostgreSQL Anomaly',
      isCodeOrDoc: false,
      anomalyId: ref.anomalyId,
      timestamp: ref.timestamp,
      origin: ref.origin || 'cp_anomalies',
    }
  }

  if (ref.type === 'telemetry_event') {
    return {
      key,
      category: 'telemetry',
      categoryLabel: 'Telemetry Event',
      label: `HTTP ${ref.statusCode ?? '—'} (${ref.eventId || 'event'})`,
      subtitle: 'Verified PostgreSQL TelemetryEvent',
      isCodeOrDoc: false,
      eventId: ref.eventId,
      timestamp: ref.timestamp,
      origin: ref.origin || 'cp_telemetry_events',
    }
  }

  return {
    key,
    category: 'reference',
    categoryLabel: ref.type || 'Reference',
    label: ref.location || ref.sourcePath || ref.origin || 'Evidence Reference',
    subtitle: ref.origin || ref.docType || 'Investigation record',
    isCodeOrDoc: false,
    timestamp: ref.timestamp,
    origin: ref.origin,
  }
}

/**
 * Separates backend endpoint handler files matching the current route/backend roles
 * from broader project files, frontend callers, docs, or historical incident notes.
 */
export function partitionIndexedSources(
  sources: RAGIndexedSource[],
  endpointPath: string,
): PartitionedSources {
  const normEp = (endpointPath || '').toLowerCase()
  const routeTokens = normEp
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s.length >= 2 && !['api', 'v1', 'v2', '{id}', '$'].includes(s) && !s.startsWith('<'))

  const primaryRoles = new Set([
    'source_view',
    'source_url',
    'source_serializer',
    'source_model',
    'source_service',
  ])

  const primaryEndpointFiles: RAGIndexedSource[] = []
  const supportingProjectFiles: RAGIndexedSource[] = []

  for (const src of sources) {
    const pathLow = (src.sourcePath || '').toLowerCase()
    const titleLow = (src.title || '').toLowerCase()
    const matchesRoute =
      routeTokens.length > 0 &&
      routeTokens.some((tok) => pathLow.includes(tok) || titleLow.includes(tok))
    const isCoreBackendFile =
      (primaryRoles.has(src.docType) || (src.docType === 'source_code' && matchesRoute)) &&
      !pathLow.includes('/migrations/') &&
      !pathLow.endsWith('/tests.py')

    if (isCoreBackendFile && (matchesRoute || ['source_view', 'source_url', 'source_serializer'].includes(src.docType))) {
      primaryEndpointFiles.push(src)
    } else {
      supportingProjectFiles.push(src)
    }
  }

  return { primaryEndpointFiles, supportingProjectFiles }
}

function extractFirstNumber(text: string, regex: RegExp): number | null {
  const m = text.match(regex)
  if (!m || !m[1]) return null
  const num = Number(m[1])
  return Number.isFinite(num) ? num : null
}

/**
 * Compares persisted EvidenceCard snapshot values against fresh backend hypotheses
 * and Endpoint detail telemetry so window differences are surfaced honestly.
 */
export function detectLatencyComparison(
  evidenceCards: EvidenceCard[],
  hypotheses: AIHypothesis[],
  incidentDetail: Incident | null,
): MetricDiscrepancyReport {
  const metricCard = evidenceCards.find((c) => c.type === 'metric')
  const corrCard = evidenceCards.find((c) => c.type === 'correlation')

  const savedSnapshotP95 =
    typeof metricCard?.data?.p95Latency === 'number' ? metricCard.data.p95Latency : null
  const savedSnapshotAvg =
    typeof metricCard?.data?.avgLatency === 'number' ? metricCard.data.avgLatency : null
  const savedSnapshotRequests =
    typeof metricCard?.data?.requestCount === 'number' ? metricCard.data.requestCount : null
  const savedSnapshotErrorRate =
    typeof metricCard?.data?.errorRate === 'number' ? metricCard.data.errorRate : null

  const epMetrics = incidentDetail?.telemetryEvidence?.endpointMetrics
  const endpointLifetimeP95 =
    typeof epMetrics?.p95Latency === 'number' ? epMetrics.p95Latency : null
  const endpointLifetimeAvg =
    typeof epMetrics?.avgLatency === 'number' ? epMetrics.avgLatency : null
  const endpointLifetimeRequests =
    typeof epMetrics?.requestCount === 'number' ? epMetrics.requestCount : null

  let liveHypothesisP95: number | null = null
  let liveHypothesisMax: number | null = null
  for (const h of hypotheses) {
    for (const evText of h.evidence || []) {
      const p95Match = extractFirstNumber(evText, /Observed P95 latency:\s*([0-9]+(?:\.[0-9]+)?)\s*ms/i)
      if (p95Match !== null) liveHypothesisP95 = p95Match
      const maxMatch = extractFirstNumber(evText, /Peak recorded latency:\s*([0-9]+(?:\.[0-9]+)?)\s*ms/i)
      if (maxMatch !== null) liveHypothesisMax = maxMatch
    }
    if (liveHypothesisP95 === null) {
      const descMatch = extractFirstNumber(h.description || '', /P95\s+([0-9]+(?:\.[0-9]+)?)\s*ms/i)
      if (descMatch !== null) liveHypothesisP95 = descMatch
    }
  }

  const primaryAnomaly = incidentDetail?.relatedAnomalies?.[0]
  const anomalyTriggerObserved =
    typeof primaryAnomaly?.observedValue === 'number'
      ? Number(primaryAnomaly.observedValue.toFixed(2))
      : typeof corrCard?.data?.observedValue === 'number'
        ? Number((corrCard.data.observedValue as number).toFixed(2))
        : null
  const anomalyTriggerBaseline =
    typeof primaryAnomaly?.baselineValue === 'number'
      ? Number(primaryAnomaly.baselineValue.toFixed(2))
      : typeof corrCard?.data?.baselineValue === 'number'
        ? Number((corrCard.data.baselineValue as number).toFixed(2))
        : null

  const hasP95Discrepancy =
    savedSnapshotP95 !== null &&
    ((liveHypothesisP95 !== null && Math.abs(savedSnapshotP95 - liveHypothesisP95) >= 0.05) ||
      (endpointLifetimeP95 !== null && Math.abs(savedSnapshotP95 - endpointLifetimeP95) >= 0.05))

  const hasAnomalyDifference =
    anomalyTriggerObserved !== null &&
    ((savedSnapshotP95 !== null && Math.abs(anomalyTriggerObserved - savedSnapshotP95) >= 0.05) ||
      (liveHypothesisP95 !== null && Math.abs(anomalyTriggerObserved - liveHypothesisP95) >= 0.05))

  return {
    savedSnapshotP95,
    savedSnapshotAvg,
    savedSnapshotRequests,
    savedSnapshotErrorRate,
    endpointLifetimeP95,
    endpointLifetimeAvg,
    endpointLifetimeRequests,
    liveHypothesisP95,
    liveHypothesisMax,
    anomalyTriggerObserved,
    anomalyTriggerBaseline,
    anomalyDetectedAt: primaryAnomaly?.detectedAt || null,
    hasP95Discrepancy,
    hasAnomalyDifference,
  }
}

export function extractConfirmedFacts(
  incident: Incident,
  evidenceCards: EvidenceCard[],
  incidentDetail: Incident | null,
): ConfirmedFactItem[] {
  const facts: ConfirmedFactItem[] = [
    {
      label: 'Affected Endpoint & Environment',
      value: `${incident.method} ${incident.endpoint} (${incident.environment || 'unspecified'})`,
      source: `Incident ${incident.id}`,
    },
    {
      label: 'Incident Episode Window',
      value: `${formatTimestampCompact(incident.firstDetected)} -> ${formatTimestampCompact(incident.lastOccurred)} (${incident.occurrenceCount} recorded occurrence${incident.occurrenceCount === 1 ? '' : 's'})`,
      source: 'PostgreSQL Incident Record',
    },
  ]

  const epMetrics = incidentDetail?.telemetryEvidence?.endpointMetrics
  if (epMetrics && epMetrics.requestCount > 0) {
    facts.push({
      label: 'Endpoint Lifetime Telemetry',
      value: `P95 ${epMetrics.p95Latency}ms · Avg ${epMetrics.avgLatency}ms · ${epMetrics.errorRate}% err (${epMetrics.requestCount} requests, 4xx=${epMetrics.status4xx}, 5xx=${epMetrics.status5xx})`,
      source: 'Live Endpoint Telemetry Aggregate',
    })
  } else {
    const metricCard = evidenceCards.find((c) => c.type === 'metric' && c.verified)
    if (metricCard) {
      facts.push({
        label: metricCard.title,
        value: metricCard.content,
        source: metricCard.source || 'Investigation Telemetry Card',
      })
    }
  }

  const logCard = evidenceCards.find((c) => c.type === 'log' && c.verified)
  if (logCard) {
    facts.push({
      label: logCard.title,
      value: logCard.content,
      source: logCard.source || 'SDK Telemetry Collector',
    })
  }

  const anom = incidentDetail?.relatedAnomalies?.[0]
  if (anom) {
    facts.push({
      label: `Linked Anomaly (${anom.detectorSource})`,
      value: `${anom.metric}: baseline ${anom.baselineValue} -> observed ${anom.observedValue} (score ${anom.anomalyScore}) at ${formatTimestampCompact(anom.detectedAt)}`,
      source: `Anomaly ${anom.id}`,
    })
  }

  return facts
}

export function getSuggestedActionReason(
  action: string,
  incident: Incident,
  evidenceCards: EvidenceCard[],
  hypotheses: AIHypothesis[],
): string {
  const lower = action.toLowerCase()
  const metricCard = evidenceCards.find((c) => c.type === 'metric')
  const logCard = evidenceCards.find((c) => c.type === 'log')

  if (lower.includes('stack trace') || lower.includes('http ')) {
    return logCard?.content || `Error telemetry observed on ${incident.method} ${incident.endpoint}.`
  }
  if (lower.includes('baseline') || lower.includes('compare observed')) {
    return hypotheses[0]?.description || 'Anomaly detector recorded metric deviation above baseline.'
  }
  if (lower.includes('latency') || lower.includes('profile') || lower.includes('query plans')) {
    const p95 = metricCard?.data?.p95Latency
    return typeof p95 === 'number'
      ? `Observed latency degradation (investigation P95 ${p95}ms) on ${incident.method} ${incident.endpoint}.`
      : `Investigate request handler timing on ${incident.method} ${incident.endpoint}.`
  }
  if (lower.includes('release') || lower.includes('deployment') || lower.includes('code changes') || lower.includes('app v')) {
    const depCard = evidenceCards.find((c) => c.type === 'deployment')
    return depCard?.content || 'Verify recent code changes near incident onset.'
  }
  if (lower.includes('degraded endpoints') || lower.includes('blast radius')) {
    return 'Check whether other endpoints share the same database or upstream bottleneck.'
  }
  return `Recommended verification step for ${incident.method} ${incident.endpoint}.`
}

export function formatTimestampCompact(iso?: string | null): string {
  if (!iso) return 'Unknown'
  const dt = new Date(iso)
  if (Number.isNaN(dt.getTime())) return iso
  return dt.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}
