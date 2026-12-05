import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  normalizeEndpointHealth,
  pickPrimaryAnomaly,
  resolveAISignalPresentation,
  resolveDashboardConnectivity,
} from '../src/utils/dashboard.ts'
import type { Anomaly, Endpoint } from '../src/types/index.ts'
import type { DashboardSummary } from '../src/services/telemetryService.ts'

const frontendRoot = path.resolve(import.meta.dirname, '..')
const readFrontend = (relPath: string) => readFileSync(path.join(frontendRoot, relPath), 'utf8')

function makeSummary(overrides: Partial<DashboardSummary> = {}): DashboardSummary {
  return {
    totalRequests: 0,
    avgLatency: 0,
    p95Latency: 0,
    errorRate: 0,
    totalEndpoints: 0,
    healthyEndpoints: 0,
    lastEventTimestamp: null,
    ...overrides,
  }
}

function makeEndpoint(overrides: Partial<Endpoint> = {}): Endpoint {
  return {
    id: 'ep_1',
    projectId: 'proj_1',
    method: 'GET',
    path: '/api/saved/',
    requestCount: 10,
    avgLatency: 120,
    p50Latency: 100,
    p95Latency: 250,
    errorRate: 0,
    health: 'healthy',
    lastActivity: new Date().toISOString(),
    statusDistribution: { '2xx': 10, '3xx': 0, '4xx': 0, '5xx': 0 },
    ...overrides,
  }
}

function makeAnomaly(overrides: Partial<Anomaly> = {}): Anomaly {
  return {
    id: 'anom_1',
    projectId: 'proj_1',
    endpointId: 'ep_1',
    endpoint: '/api/saved/',
    method: 'GET',
    environment: 'development',
    severity: 'high',
    metric: 'Latency (P95)',
    baselineValue: 300,
    observedValue: 2718.5,
    anomalyScore: 0.89,
    modelVersion: 'cp-rule-detector-v1.0',
    description: 'P95 latency of 2718.5ms is 9.1x above expected baseline of 300ms.',
    detectedAt: new Date().toISOString(),
    status: 'active',
    ...overrides,
  }
}

describe('System Overview Empty, Loading, Signal, Filter, and Connectivity States', () => {
  it('never displays All Baselines Healthy during loading or backend error', () => {
    const loadingSig = resolveAISignalPresentation({
      loading: true,
      hasLoaded: false,
      error: null,
      summary: null,
      anomalies: [],
      endpoints: [],
      openIncidentsCount: 0,
      timeRange: '24h',
      projectName: 'HomeSyncAI',
      environment: 'development',
    })
    assert.equal(loadingSig.mode, 'loading')
    assert.notEqual(loadingSig.headline, 'All Baselines Healthy')

    const errorSig = resolveAISignalPresentation({
      loading: false,
      hasLoaded: false,
      error: 'Unable to load telemetry metrics.',
      summary: null,
      anomalies: [],
      endpoints: [],
      openIncidentsCount: 0,
      timeRange: '24h',
      projectName: 'HomeSyncAI',
      environment: 'development',
    })
    assert.equal(errorSig.mode, 'error')
    assert.notEqual(errorSig.headline, 'All Baselines Healthy')
  })

  it('shows No Telemetry Available when staging/production/window has zero requests', () => {
    const emptySig = resolveAISignalPresentation({
      loading: false,
      hasLoaded: true,
      error: null,
      summary: makeSummary({ totalRequests: 0 }),
      anomalies: [],
      endpoints: [],
      openIncidentsCount: 0,
      timeRange: '24h',
      projectName: 'HomeSyncAI',
      environment: 'staging',
    })
    assert.equal(emptySig.mode, 'no_telemetry')
    assert.equal(emptySig.headline, 'No Telemetry Available')
    assert.equal(emptySig.badgeText, 'No Data')
  })

  it('never classifies endpoints or baselines as Healthy below 5 observations', () => {
    const lowReqHealthyDefault = makeEndpoint({ requestCount: 2, health: 'healthy' })
    assert.equal(normalizeEndpointHealth(lowReqHealthyDefault), 'unknown')

    const lowReqRepeated5xx = makeEndpoint({
      requestCount: 4,
      health: 'critical',
      statusDistribution: { '2xx': 2, '3xx': 0, '4xx': 0, '5xx': 2 },
    })
    assert.equal(normalizeEndpointHealth(lowReqRepeated5xx), 'critical')

    const sig = resolveAISignalPresentation({
      loading: false,
      hasLoaded: true,
      error: null,
      summary: makeSummary({ totalRequests: 3, p95Latency: 85 }),
      anomalies: [],
      endpoints: [makeEndpoint({ requestCount: 3, health: 'healthy' })],
      openIncidentsCount: 0,
      timeRange: '24h',
      projectName: 'HomeSyncAI',
      environment: 'development',
    })
    assert.equal(sig.mode, 'insufficient_data')
    assert.notEqual(sig.headline, 'All Baselines Healthy')
  })

  it('prevents All Baselines Healthy when P95 hits 2718.5ms even without an in-window anomaly', () => {
    const sigFallback = resolveAISignalPresentation({
      loading: false,
      hasLoaded: true,
      error: null,
      summary: makeSummary({ totalRequests: 14, p95Latency: 2718.5, errorRate: 0 }),
      anomalies: [],
      endpoints: [makeEndpoint({ requestCount: 4, p95Latency: 2718.5, health: 'unknown' })],
      openIncidentsCount: 0,
      timeRange: '6h',
      projectName: 'HomeSyncAI',
      environment: 'development',
    })
    assert.equal(sigFallback.mode, 'critical')
    assert.notEqual(sigFallback.headline, 'All Baselines Healthy')
    assert.match(sigFallback.explanation, /2718\.5 ms/)

    const active = pickPrimaryAnomaly([
      makeAnomaly({ id: 'a_med', severity: 'medium', detectedAt: '2026-12-01T06:00:00Z' }),
      makeAnomaly({ id: 'a_crit', severity: 'critical', detectedAt: '2026-12-01T05:00:00Z' }),
    ])
    assert.equal(active?.id, 'a_crit')
  })

  it('displays All Baselines Healthy only when telemetry is sufficient and genuinely healthy', () => {
    const nominal = resolveAISignalPresentation({
      loading: false,
      hasLoaded: true,
      error: null,
      summary: makeSummary({ totalRequests: 25, p95Latency: 185, errorRate: 0.5 }),
      anomalies: [],
      endpoints: [makeEndpoint({ requestCount: 25, p95Latency: 185, health: 'healthy' })],
      openIncidentsCount: 0,
      timeRange: '24h',
      projectName: 'HomeSyncAI',
      environment: 'development',
    })
    assert.equal(nominal.mode, 'nominal')
    assert.equal(nominal.headline, 'All Baselines Healthy')
  })

  it('strictly separates Backend Connected, SDK Connected, Receiving, Connected/Waiting, Stale, and Disconnected', () => {
    const now = new Date('2026-12-01T06:40:00.000Z').getTime()

    // 1. Backend connected, zero telemetry -> SDK Disconnected, Waiting (never Streaming)
    const noEvents = resolveDashboardConnectivity({
      demoMode: false,
      loading: false,
      backendConnected: true,
      error: null,
      summary: makeSummary({ lastEventTimestamp: null }),
      nowMs: now,
    })
    assert.equal(noEvents.backendBadgeText, 'Backend Connected')
    assert.equal(noEvents.sdkConnected, false)
    assert.equal(noEvents.sdkBadgeText, 'SDK Disconnected')
    assert.equal(noEvents.freshness.kind, 'disconnected')

    // 2. Receiving <= 30s
    const receiving = resolveDashboardConnectivity({
      demoMode: false,
      loading: false,
      backendConnected: true,
      error: null,
      summary: makeSummary({
        lastEventTimestamp: '2026-12-01T06:39:45.000Z',
        serverTime: '2026-12-01T06:40:00.000Z',
        sdkStatus: {
          status: 'connected',
          connected: true,
          stale: false,
          receiving: true,
          lastSeen: '2026-12-01T06:39:45.000Z',
          ageSeconds: 15,
          message: 'Receiving Telemetry',
        },
      }),
      nowMs: now,
    })
    assert.equal(receiving.backendBadgeText, 'Backend Connected')
    assert.equal(receiving.sdkBadgeText, 'SDK Connected')
    assert.equal(receiving.freshnessBadgeText, 'Receiving Telemetry')

    // 3. Connected / Waiting (2 minutes ago -> SDK Connected, NOT Receiving!)
    const waiting = resolveDashboardConnectivity({
      demoMode: false,
      loading: false,
      backendConnected: true,
      error: null,
      summary: makeSummary({
        lastEventTimestamp: '2026-12-01T06:38:00.000Z',
        serverTime: '2026-12-01T06:40:00.000Z',
      }),
      nowMs: now,
    })
    assert.equal(waiting.backendBadgeText, 'Backend Connected')
    assert.equal(waiting.sdkBadgeText, 'SDK Connected')
    assert.equal(waiting.freshness.kind, 'connected_waiting')
    assert.equal(waiting.freshnessBadgeText, 'Connected / Waiting for Telemetry')

    // 4. Stale (> 15 minutes ago)
    const stale = resolveDashboardConnectivity({
      demoMode: false,
      loading: false,
      backendConnected: true,
      error: null,
      summary: makeSummary({
        lastEventTimestamp: '2026-11-30T18:27:22.000Z',
        serverTime: '2026-12-01T06:40:00.000Z',
      }),
      nowMs: now,
    })
    assert.equal(stale.backendBadgeText, 'Backend Connected')
    assert.equal(stale.sdkBadgeText, 'SDK Stale')
    assert.equal(stale.freshness.kind, 'stale')

    // 5. Backend disconnected overrides fresh cache
    const disconnected = resolveDashboardConnectivity({
      demoMode: false,
      loading: false,
      backendConnected: false,
      error: 'Network error',
      summary: makeSummary({
        lastEventTimestamp: '2026-12-01T06:39:55.000Z',
        serverTime: '2026-12-01T06:40:00.000Z',
      }),
      nowMs: now,
    })
    assert.equal(disconnected.backendBadgeText, 'Backend Disconnected')
    assert.equal(disconnected.freshness.kind, 'disconnected')
  })

  it('synchronizes Topbar & DashboardPage filters, eliminates duplicate desktop DateRangePicker, and guards stale responses', () => {
    const topbar = readFrontend('src/components/layout/Topbar.tsx')
    assert.equal(topbar.includes('Live API Connected'), false)
    assert.equal(topbar.includes('Backend Connected'), true)
    assert.equal(topbar.includes('streaming records'), false)
    assert.equal(topbar.includes('projectScopeInitialized'), true)

    const dash = readFrontend('src/pages/DashboardPage.tsx')
    assert.equal(dash.includes('AbortController'), true)
    assert.equal(dash.includes('requestSeqRef'), true)
    assert.equal(dash.includes('windowScoped: true'), true)
    assert.equal(dash.includes('throwOnError: true'), true)
    assert.equal(dash.includes('Live Telemetry Streaming'), false)
    assert.equal(dash.includes('<DateRangePicker className="md:hidden" />'), true)
  })

  it('uses full-width TrafficChart and EndpointHealthTable layout without AISignalCard or IncidentSummaryCard sidebars', () => {
    const dash = readFrontend('src/pages/DashboardPage.tsx')
    assert.equal(dash.includes('AISignalCard'), false)
    assert.equal(dash.includes('IncidentSummaryCard'), false)
    assert.equal(dash.includes('xl:grid-cols-3'), false)
    assert.equal(dash.includes('Total Requests'), true)
    assert.equal(dash.includes('Error Rate'), true)
    assert.equal(dash.includes('P95 Latency'), true)
    assert.equal(dash.includes('Open Incidents'), true)
    assert.equal(dash.includes('<TrafficChart'), true)
    assert.equal(dash.includes('anomalies={anomalies}'), true)
    assert.equal(dash.includes('<EndpointHealthTable'), true)

    const epTable = readFrontend('src/components/dashboard/EndpointHealthTable.tsx')
    assert.equal(epTable.includes('Hide CORS Preflight (OPTIONS)'), true)
    assert.equal(epTable.includes("'ALL', 'GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'"), true)
    assert.equal(epTable.includes('lg:overflow-x-visible'), true)

    // Dedicated Anomalies and Incidents pages remain intact
    const anomaliesPage = readFrontend('src/pages/AnomaliesPage.tsx')
    const incidentsPage = readFrontend('src/pages/IncidentsPage.tsx')
    assert.equal(anomaliesPage.includes('anomalyService.getAnomalies'), true)
    assert.equal(incidentsPage.includes('incidentService.getIncidentsWithMeta'), true)
  })
})
