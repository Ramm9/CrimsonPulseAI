import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  classifySourceRole,
  countEvidenceBreakdown,
  detectLatencyComparison,
  extractConfirmedFacts,
  getSimilarityTier,
  getSuggestedActionReason,
  parseCitationDetails,
  partitionIndexedSources,
  tokenizeCodeLine,
} from '../src/utils/investigator.ts'
import type {
  AIHypothesis,
  EvidenceCard,
  Incident,
  RAGIndexedSource,
  RAGSourceRef,
} from '../src/types/index.ts'

const frontendRoot = path.resolve(import.meta.dirname, '..')

function readSrc(relPath: string): string {
  return readFileSync(path.join(frontendRoot, 'src', relPath), 'utf8')
}

describe('AI Investigator RAG Frontend Integration', () => {
  it('defines RAG types on AIMessage and AIInvestigation', () => {
    const typesSrc = readSrc('types/index.ts')
    assert.equal(typesSrc.includes('export interface RAGSourceRef'), true)
    assert.equal(typesSrc.includes('export interface RAGIndexedSource'), true)
    assert.equal(typesSrc.includes('export interface RAGStatusSummary'), true)
    assert.equal(typesSrc.includes('indexedSources?: RAGIndexedSource[]'), true)
    assert.equal(typesSrc.includes('ragStatus?: RAGStatusSummary'), true)
    assert.equal(typesSrc.includes('modelUsed?: string'), true)
    assert.equal(typesSrc.includes('tokenUsage?:'), true)
  })

  it('surfaces backend Gemini errors explicitly in aiService without silent live fallback', () => {
    const aiServiceSrc = readSrc('services/aiService.ts')
    assert.equal(aiServiceSrc.includes('export class AIServiceError'), true)
    assert.equal(aiServiceSrc.includes('getRagStatus('), true)
    assert.equal(aiServiceSrc.includes('/ai/rag/status/'), true)
    // Live mode errors must rethrow AIServiceError rather than returning fake assistant text
    assert.equal(aiServiceSrc.includes('throw new AIServiceError('), true)
  })

  it('isolates incident switching, rolls back failed sends, and preserves responsive 2-panel workspace with overlay drawer', () => {
    const pageSrc = readSrc('pages/AIInvestigatorPage.tsx')
    const sidebarSrc = readSrc('components/investigator/IncidentHistorySidebar.tsx')
    const bubbleSrc = readSrc('components/investigator/ChatMessageBubble.tsx')
    const drawerSrc = readSrc('components/investigator/InvestigationContextDrawer.tsx')

    // Isolation, state cleanup, fetch sequence guard & error rollback
    assert.equal(pageSrc.includes('activeIncidentRef'), true)
    assert.equal(pageSrc.includes('fetchSequenceRef'), true)
    assert.equal(pageSrc.includes('activeIncidentRef.current !== targetIncidentId'), true)
    assert.equal(pageSrc.includes('setIncidentDetail(null)'), true)
    assert.equal(pageSrc.includes('setIndexedSources([])'), true)
    assert.equal(pageSrc.includes('setChatError(null)'), true)
    assert.equal(pageSrc.includes('m.id !== tempMsgId'), true)
    assert.equal(pageSrc.includes('Gemini RAG'), true)
    assert.equal(pageSrc.includes('Telemetry Reasoning Engine v4.2'), false)

    // Smart auto-scroll + composer behavior + unambiguous header context button
    assert.equal(pageSrc.includes('isNearBottomRef'), true)
    assert.equal(pageSrc.includes('Jump to latest'), true)
    assert.equal(pageSrc.includes('Ask anything about this incident...'), true)
    assert.equal(pageSrc.includes("e.key === 'Enter' && !e.shiftKey"), true)
    assert.equal(pageSrc.includes('records'), true)

    // Sidebar scrolling, retry & search clear
    assert.equal(sidebarSrc.includes('lg:w-[280px]'), true)
    assert.equal(sidebarSrc.includes('New Investigation'), true)
    assert.equal(sidebarSrc.includes('Incident History Drawer'), true)
    assert.equal(sidebarSrc.includes('Clear search'), true)
    assert.equal(sidebarSrc.includes('Failed to load incidents'), true)

    // Message citations, copy button, overlay Context Drawer separation
    assert.equal(bubbleSrc.includes('Copy AI response'), true)
    assert.equal(bubbleSrc.includes('Source References ('), true)
    assert.equal(drawerSrc.includes('Retrieved Code & Knowledge'), true)
    assert.equal(drawerSrc.includes('Primary Endpoint Backend Files'), true)
    assert.equal(drawerSrc.includes('Confirmed Observed Facts'), true)
    assert.equal(drawerSrc.includes('Correlation does not automatically prove causation'), true)
    assert.equal(drawerSrc.includes('advisory only'), true)
    assert.equal(drawerSrc.includes('max-w-[460px]'), true)
    assert.equal(drawerSrc.includes('bg-cp-card'), true)
  })

  it('reconciles evidence reference breakdown counts transparently (chunks + telemetry + anomalies)', () => {
    const refs: RAGSourceRef[] = [
      { type: 'rag_chunk', chunkId: 'c1', docType: 'source_view', sourcePath: 'Backend/accounts/views.py', similarity: 0.78 },
      { type: 'rag_chunk', chunkId: 'c2', docType: 'source_url', sourcePath: 'Backend/accounts/urls.py', similarity: 0.74 },
      { type: 'rag_chunk', chunkId: 'c3', docType: 'source_serializer', sourcePath: 'Backend/accounts/serializers.py', similarity: 0.68 },
      { type: 'rag_chunk', chunkId: 'c4', docType: 'source_model', sourcePath: 'Backend/accounts/models.py', similarity: 0.55 },
      { type: 'rag_chunk', chunkId: 'c5', docType: 'architecture_doc', sourcePath: 'docs/architecture.md', similarity: 0.42 },
      { type: 'rag_chunk', chunkId: 'c6', docType: 'api_client', sourcePath: 'frontend/src/Settings.tsx', similarity: 0.39 },
      { type: 'anomaly', anomalyId: 'anom_1', detectorSource: 'cp-rule-detector-v1.0' },
    ]
    const breakdown = countEvidenceBreakdown(refs)
    assert.equal(breakdown.total, 7)
    assert.equal(breakdown.ragChunks, 6)
    assert.equal(breakdown.anomalies, 1)
    assert.equal(breakdown.telemetryEvents, 0)

    const parsed = refs.map((r, i) => parseCitationDetails(r, i))
    assert.equal(parsed[0].similarityPct, 78)
    assert.equal(parsed[0].similarityTier, 'High match')
    assert.equal(parsed[4].category, 'documentation')
    assert.equal(parsed[5].category, 'frontend_client')
    assert.equal(parsed[6].category, 'anomaly')
  })

  it('detects metric & window discrepancies honestly without overwriting saved or live values', () => {
    const cards: EvidenceCard[] = [
      {
        id: 'ev_1',
        title: 'Endpoint Telemetry (POST /api/preferences/)',
        type: 'metric',
        content: 'Observed P95 latency of 627.1ms across 60 requests.',
        source: 'Telemetry Pipeline',
        verified: true,
        data: { p95Latency: 627.1, avgLatency: 410.0, requestCount: 60, errorRate: 0 },
      },
      {
        id: 'ev_2',
        title: 'Anomaly & Blast Radius Correlation',
        type: 'correlation',
        content: 'Linked cp-rule-detector-v1.0: baseline 235.5 -> observed 720.69.',
        source: 'CrimsonPulse Correlation Engine',
        verified: true,
        data: { anomalyId: 'anom_pref', baselineValue: 235.5, observedValue: 720.69, anomalyScore: 0.91 },
      },
    ]
    const hyps: AIHypothesis[] = [
      {
        id: 'hyp_lat',
        title: 'Latency Degradation on POST /api/preferences/',
        confidence: 81,
        description: 'Observed P95 latency exceeded baseline.',
        evidence: ['Observed P95 latency: 743.76ms in production', 'Peak recorded latency: 873.79ms'],
        status: 'investigating',
      },
    ]
    const incDetail: Incident = {
      id: 'inc_pref',
      projectId: 'proj_1',
      environment: 'production',
      title: 'High latency on POST /api/preferences/',
      description: 'Latency spike',
      severity: 'high',
      status: 'open',
      endpoint: '/api/preferences/',
      method: 'POST',
      occurrenceCount: 60,
      firstDetected: '2026-12-02T10:00:00Z',
      lastOccurred: '2026-12-02T11:00:00Z',
      relatedAnomalyIds: ['anom_pref'],
      relatedAnomalies: [
        {
          id: 'anom_pref',
          metric: 'p95_latency',
          severity: 'high',
          status: 'active',
          baselineValue: 235.5,
          observedValue: 720.69,
          anomalyScore: 0.91,
          detectorSource: 'cp-rule-detector-v1.0',
          modelVersion: 'v1.0',
          detectedAt: '2026-12-02T10:45:00Z',
          description: 'Latency anomaly',
        },
      ],
      comments: [],
      timeline: [],
      telemetryEvidence: {
        latencySeries: [],
        errorGroups: [],
        endpointMetrics: {
          requestCount: 60,
          avgLatency: 452.1,
          p95Latency: 743.76,
          errorRate: 0,
          status4xx: 0,
          status5xx: 0,
        },
      },
    }

    const report = detectLatencyComparison(cards, hyps, incDetail)
    assert.equal(report.savedSnapshotP95, 627.1)
    assert.equal(report.liveHypothesisP95, 743.76)
    assert.equal(report.liveHypothesisMax, 873.79)
    assert.equal(report.endpointLifetimeP95, 743.76)
    assert.equal(report.anomalyTriggerObserved, 720.69)
    assert.equal(report.anomalyTriggerBaseline, 235.5)
    assert.equal(report.hasP95Discrepancy, true)
    assert.equal(report.hasAnomalyDifference, true)

    const facts = extractConfirmedFacts(incDetail, cards, incDetail)
    assert.equal(facts.some((f) => f.label === 'Endpoint Lifetime Telemetry' && f.value.includes('743.76ms')), true)
    assert.equal(facts.some((f) => f.value.includes('720.69')), true)

    const reason = getSuggestedActionReason(
      'Compare observed p95_latency (720.69) against baseline (235.5)',
      incDetail,
      cards,
      hyps,
    )
    assert.equal(reason.length > 10, true)
  })

  it('prioritizes endpoint-relevant backend source files separately from supporting files', () => {
    const sources: RAGIndexedSource[] = [
      {
        documentId: 'd1',
        title: 'preferences views',
        repoName: 'HomeSyncAI',
        sourcePath: 'Backend/accounts/views.py',
        docType: 'source_view',
        docVersion: 1,
        chunkCount: 3,
      },
      {
        documentId: 'd2',
        title: 'preferences urls',
        repoName: 'HomeSyncAI',
        sourcePath: 'Backend/accounts/urls.py',
        docType: 'source_url',
        docVersion: 1,
        chunkCount: 1,
      },
      {
        documentId: 'd3',
        title: 'unrelated listing jsx',
        repoName: 'HomeSyncAI',
        sourcePath: 'frontend/src/Listings.tsx',
        docType: 'api_client',
        docVersion: 1,
        chunkCount: 2,
      },
      {
        documentId: 'd4',
        title: 'incident note',
        repoName: 'HomeSyncAI',
        sourcePath: 'incident:inc_other',
        docType: 'incident_note',
        docVersion: 1,
        chunkCount: 1,
      },
    ]

    const { primaryEndpointFiles, supportingProjectFiles } = partitionIndexedSources(sources, '/api/preferences/')
    assert.equal(primaryEndpointFiles.length, 2)
    assert.equal(supportingProjectFiles.length, 2)
    assert.equal(classifySourceRole('source_view'), 'Backend View')
    assert.equal(getSimilarityTier(0.48)?.tier, 'Moderate match')
  })

  it('tokenizes code blocks safely into keyword, string, comment, and bool tokens', () => {
    const pyTokens = tokenizeCodeLine('def get_prefs(user="admin"): # check auth')
    assert.equal(pyTokens.some((t) => t.text === 'def' && t.className?.includes('cp-code-keyword')), true)
    assert.equal(pyTokens.some((t) => t.text === '"admin"' && t.className?.includes('cp-code-string')), true)
    assert.equal(pyTokens.some((t) => t.text === '# check auth' && t.className?.includes('italic')), true)
  })
})
