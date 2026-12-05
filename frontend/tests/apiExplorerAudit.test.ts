import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  computeApiExplorerKPIs,
  explainEndpointHealth,
  filterAndSortExplorerEndpoints,
  formatAnomalyMetricDetails,
  prepareExplorerChartSeries,
} from '../src/utils/apiExplorer.ts'
import type { Endpoint } from '../src/types/index.ts'

const frontendRoot = path.resolve(import.meta.dirname, '..')
const readFrontend = (relPath: string) => readFileSync(path.join(frontendRoot, relPath), 'utf8')

function makeEp(overrides: Partial<Endpoint> = {}): Endpoint {
  return {
    id: 'ep_1',
    projectId: 'proj_1',
    method: 'GET',
    path: '/api/saved/',
    requestCount: 50,
    avgLatency: 120,
    p50Latency: 95,
    p95Latency: 250,
    p99Latency: 340,
    errorRate: 0,
    health: 'healthy',
    lastActivity: '2026-12-03T10:00:00Z',
    statusDistribution: { '2xx': 50, '3xx': 0, '4xx': 0, '5xx': 0 },
    ...overrides,
  }
}

describe('API Explorer Functional Audit & Safeguards', () => {
  it('removes obsolete contract references across APIExplorerPage, EndpointDetailModal, and EndpointDetailsPage', () => {
    const explorerSrc = readFrontend('src/pages/APIExplorerPage.tsx')
    const modalSrc = readFrontend('src/components/explorer/EndpointDetailModal.tsx')
    const detailsSrc = readFrontend('src/pages/EndpointDetailsPage.tsx')

    assert.equal(
      explorerSrc.includes('Automatic endpoint discovery, service telemetry, and contract performance tracking'),
      false
    )
    assert.equal(
      explorerSrc.includes('Automatic endpoint discovery, request telemetry, and endpoint health analytics.'),
      true
    )
    for (const src of [explorerSrc, modalSrc, detailsSrc]) {
      assert.equal(src.toLowerCase().includes('contract'), false)
      assert.equal(src.toLowerCase().includes('openapi'), false)
    }

    assert.equal(detailsSrc.includes('Max percentile'), false)
    assert.equal(detailsSrc.includes('99th percentile'), true)
    assert.equal(detailsSrc.includes('Anomaly History'), true)
    assert.equal(detailsSrc.includes('formatAnomalyMetricDetails'), true)
    assert.equal(detailsSrc.includes('prepareExplorerChartSeries'), true)
    assert.equal(detailsSrc.includes('connectNulls={false}'), true)
  })

  it('includes shell scroll isolation, centered inspect modal with scroll lock, AbortController, Retry UI, sort arrows, and pagination', () => {
    const explorerSrc = readFrontend('src/pages/APIExplorerPage.tsx')
    const modalSrc = readFrontend('src/components/explorer/EndpointDetailModal.tsx')
    const layoutSrc = readFrontend('src/components/layout/AppLayout.tsx')
    const sidebarSrc = readFrontend('src/components/layout/Sidebar.tsx')
    const topbarSrc = readFrontend('src/components/layout/Topbar.tsx')
    const scrollLockSrc = readFrontend('src/hooks/useScrollLock.ts')
    const storeSrc = readFrontend('src/store/appStore.ts')

    assert.equal(explorerSrc.includes('EndpointDetailModal'), true)
    assert.equal(explorerSrc.includes('EndpointDetailDrawer'), false)
    assert.equal(explorerSrc.includes('useSearchParams'), true)
    assert.equal(explorerSrc.includes('AbortController'), true)
    assert.equal(explorerSrc.includes('requestSeqRef'), true)
    assert.equal(explorerSrc.includes('throwOnError: true'), true)
    assert.equal(explorerSrc.includes('Retry'), true)
    assert.equal(explorerSrc.includes('Refresh'), true)
    assert.equal(explorerSrc.includes('Mean Endpoint P95 Latency'), true)
    assert.equal(explorerSrc.includes('Application Traffic'), true)
    assert.equal(explorerSrc.includes('ChevronUp'), true)
    assert.equal(explorerSrc.includes('ChevronDown'), true)
    assert.equal(explorerSrc.includes('pageSize'), true)
    assert.equal(explorerSrc.includes('export default APIExplorerPage'), true)

    // Centered modal & scroll lock
    assert.equal(modalSrc.includes('items-center justify-center'), true)
    assert.equal(modalSrc.includes('createPortal'), true)
    assert.equal(modalSrc.includes('fixed inset-0 z-[100] m-0'), true)
    assert.equal(modalSrc.includes('max-w-[1160px]'), true)
    assert.equal(modalSrc.includes('sm:max-h-[90vh]'), true)
    assert.equal(modalSrc.includes('useScrollLock'), true)
    assert.equal(modalSrc.includes('99th percentile'), true)
    assert.equal(modalSrc.includes('connectNulls={false}'), true)

    // Shell scroll isolation
    assert.equal(layoutSrc.includes('cp-shell-root'), true)
    assert.equal(layoutSrc.includes('data-scroll-container="main"'), true)
    assert.equal(layoutSrc.includes('cp-main-scroll'), true)
    assert.equal(sidebarSrc.includes('h-full shrink-0'), true)
    assert.equal(topbarSrc.includes('shrink-0'), true)
    assert.equal(scrollLockSrc.includes('[data-scroll-container="main"]'), true)

    // Preserved invariants checked by existing tests
    assert.equal(explorerSrc.includes('currentEnvironment'), true)
    assert.equal(explorerSrc.includes('windowScoped: true'), true)
    assert.equal(explorerSrc.includes("ep.method !== 'OPTIONS'"), true)

    // Global scope persistence
    assert.equal(storeSrc.includes('cp_selected_project'), true)
    assert.equal(storeSrc.includes('cp_selected_environment'), true)
    assert.equal(storeSrc.includes('cp_time_range'), true)
  })

  it('computes accurate application traffic, unweighted mean endpoint P95, unique paths, and normalized health KPIs', () => {
    const sample: Endpoint[] = [
      makeEp({
        id: '1',
        method: 'GET',
        path: '/api/saved/',
        requestCount: 100,
        p95Latency: 400,
        health: 'healthy',
      }),
      makeEp({
        id: '2',
        method: 'POST',
        path: '/api/saved/',
        requestCount: 20,
        p95Latency: 1000,
        health: 'degraded',
      }),
      makeEp({
        id: '3',
        method: 'POST',
        path: '/api/auth/login/',
        requestCount: 50,
        p95Latency: 1790,
        errorRate: 56,
        health: 'degraded',
        statusDistribution: { '2xx': 22, '3xx': 0, '4xx': 28, '5xx': 0 },
      }),
      makeEp({
        id: '4',
        method: 'GET',
        path: '/api/low-sample/',
        requestCount: 2,
        p95Latency: 50,
        health: 'healthy', // Should normalize to unknown (Insufficient Data)
        statusDistribution: { '2xx': 2, '3xx': 0, '4xx': 0, '5xx': 0 },
      }),
      makeEp({
        id: '5',
        method: 'GET',
        path: '/api/idle/',
        requestCount: 0,
        p95Latency: 0,
        health: 'unknown',
        statusDistribution: { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 },
      }),
      makeEp({
        id: '6',
        method: 'OPTIONS',
        path: '/api/saved/',
        requestCount: 300,
        p95Latency: 5000,
        health: 'healthy',
      }),
    ]

    const kpis = computeApiExplorerKPIs(sample)

    assert.equal(kpis.totalEndpointsAllMethods, 6)
    assert.equal(kpis.appEndpointCount, 5)
    assert.equal(kpis.preflightEndpointCount, 1)
    assert.equal(kpis.uniqueAppPaths, 4)
    assert.equal(kpis.appRequests, 172)
    assert.equal(kpis.preflightRequests, 300)

    // Unweighted mean over active non-OPTIONS routes with requestCount > 0 (ids 1, 2, 3, 4):
    // (400 + 1000 + 1790 + 50) / 4 = 810
    assert.equal(kpis.latencySampledCount, 4)
    assert.equal(kpis.meanEndpointP95Ms, 810)

    assert.equal(kpis.needsAttentionCount, 2)
    assert.equal(kpis.degradedCount, 2)
    assert.equal(kpis.criticalCount, 0)
    assert.equal(kpis.healthyCount, 1)
    // Both /api/low-sample/ (2 reqs, normalized) and /api/idle/ (0 reqs) are unknown
    assert.equal(kpis.insufficientDataCount, 2)
  })

  it('filters and sorts endpoints accurately across combined controls including normalized health and lastActivity', () => {
    const sample: Endpoint[] = [
      makeEp({
        id: 'ep_get_a',
        method: 'GET',
        path: '/api/alpha/',
        requestCount: 2, // normalized -> unknown even if raw health is healthy
        avgLatency: 100,
        p95Latency: 150,
        errorRate: 0,
        health: 'healthy',
        lastActivity: '2026-12-03T08:00:00Z',
        statusDistribution: { '2xx': 2, '3xx': 0, '4xx': 0, '5xx': 0 },
      }),
      makeEp({
        id: 'ep_post_b',
        method: 'POST',
        path: '/api/beta/',
        requestCount: 60,
        avgLatency: 850,
        p95Latency: 1790,
        errorRate: 56,
        health: 'degraded',
        lastActivity: '2026-12-03T10:00:00Z',
        statusDistribution: { '2xx': 26, '3xx': 0, '4xx': 34, '5xx': 0 },
      }),
      makeEp({
        id: 'ep_opt',
        method: 'OPTIONS',
        path: '/api/beta/',
        requestCount: 200,
        avgLatency: 10,
        p95Latency: 20,
        errorRate: 0,
        health: 'healthy',
        lastActivity: '2026-12-03T11:00:00Z',
      }),
    ]

    const allWithOptions = filterAndSortExplorerEndpoints(sample, {
      search: '',
      methodFilter: 'ALL',
      healthFilter: 'ALL',
      excludeOptions: false,
      sortField: 'requestCount',
      sortOrder: 'desc',
    })
    assert.deepEqual(
      allWithOptions.filtered.map((e) => e.id),
      ['ep_opt', 'ep_post_b', 'ep_get_a']
    )

    const unknownFiltered = filterAndSortExplorerEndpoints(sample, {
      search: '',
      methodFilter: 'ALL',
      healthFilter: 'unknown',
      excludeOptions: true,
      sortField: 'requestCount',
      sortOrder: 'desc',
    })
    assert.equal(unknownFiltered.visibleBase.length, 2)
    assert.deepEqual(
      unknownFiltered.filtered.map((e) => e.id),
      ['ep_get_a']
    )

    const withOptionsByActivity = filterAndSortExplorerEndpoints(sample, {
      search: 'beta',
      methodFilter: 'ALL',
      healthFilter: 'ALL',
      excludeOptions: false,
      sortField: 'lastActivity',
      sortOrder: 'desc',
    })
    assert.deepEqual(
      withOptionsByActivity.filtered.map((e) => e.id),
      ['ep_opt', 'ep_post_b']
    )
  })

  it('explains why high-4xx endpoints classify as Degraded vs Critical 5xx, latency thresholds, and < 5 sample minimum', () => {
    const loginHigh4xx = explainEndpointHealth(
      makeEp({
        method: 'POST',
        path: '/api/auth/login/',
        requestCount: 50,
        avgLatency: 450,
        p95Latency: 1790,
        errorRate: 56,
        health: 'degraded',
        statusDistribution: { '2xx': 22, '3xx': 0, '4xx': 28, '5xx': 0 },
      })
    )
    assert.equal(loginHigh4xx.effectiveHealth, 'degraded')
    assert.equal(loginHigh4xx.rate4xxPct, 56)
    assert.equal(loginHigh4xx.rate5xxPct, 0)
    assert.equal(loginHigh4xx.count4xx, 28)
    assert.equal(loginHigh4xx.count5xx, 0)
    assert.equal(loginHigh4xx.summary.toLowerCase().includes('4xx'), true)

    const serverFaultCritical = explainEndpointHealth(
      makeEp({
        requestCount: 50,
        avgLatency: 200,
        errorRate: 6,
        health: 'critical',
        statusDistribution: { '2xx': 47, '3xx': 0, '4xx': 0, '5xx': 3 },
      })
    )
    assert.equal(serverFaultCritical.effectiveHealth, 'critical')
    assert.equal(serverFaultCritical.rate5xxPct, 6)
    assert.equal(serverFaultCritical.summary.toLowerCase().includes('5xx'), true)

    const insufficient = explainEndpointHealth(
      makeEp({
        requestCount: 3,
        health: 'healthy',
        statusDistribution: { '2xx': 3, '3xx': 0, '4xx': 0, '5xx': 0 },
      })
    )
    assert.equal(insufficient.effectiveHealth, 'unknown')
    assert.equal(insufficient.summary.toLowerCase().includes('insufficient data'), true)
    assert.equal(insufficient.ruleNote.includes('5 requests'), true)
  })

  it('formats anomaly baseline and observed values using matching metric units without mislabeling error rates as ms', () => {
    const errRateFmt = formatAnomalyMetricDetails({
      metric: 'Error Rate',
      detectorSource: 'cp-rule-detector-v1.0',
      baselineValue: 0.4,
      observedValue: 66.67,
      anomalyScore: 0.98,
    })
    assert.equal(errRateFmt.unitType, 'percentage')
    assert.equal(errRateFmt.baselineText, '0.4%')
    assert.equal(errRateFmt.observedText, '66.67%')
    assert.equal(errRateFmt.scoreText, '0.98')

    const latMsFmt = formatAnomalyMetricDetails({
      metric: 'Latency (P95)',
      detectorSource: 'cp-rule-detector-v1.0',
      baselineValue: 180,
      observedValue: 680,
      anomalyScore: 0.85,
    })
    assert.equal(latMsFmt.unitType, 'latency')
    assert.equal(latMsFmt.baselineText, '180ms')
    assert.equal(latMsFmt.observedText, '680ms')

    const latSecFmt = formatAnomalyMetricDetails({
      metric: 'Latency (P95)',
      detectorSource: 'cp-hybrid-detector-v1.0',
      baselineValue: 800,
      observedValue: 2400,
      anomalyScore: 0.92,
    })
    assert.equal(latSecFmt.unitType, 'latency')
    assert.equal(latSecFmt.baselineText, '0.80s')
    assert.equal(latSecFmt.observedText, '2.40s')

    const reqCountFmt = formatAnomalyMetricDetails({
      metric: 'Request Volume',
      detectorSource: 'cp-rule-detector-v1.0',
      baselineValue: 120.4,
      observedValue: 940.8,
      anomalyScore: 0.77,
    })
    assert.equal(reqCountFmt.unitType, 'count')
    assert.equal(reqCountFmt.baselineText, '120 reqs')
    assert.equal(reqCountFmt.observedText, '941 reqs')

    const mlScoreFmt = formatAnomalyMetricDetails({
      metric: 'Latency Degradation (ML Outlier)',
      detectorSource: 'cp-isolation-forest-v1.0',
      baselineValue: 0.5,
      observedValue: 0.84,
      anomalyScore: 0.84,
      normalizedScore: 0.84,
    })
    assert.equal(mlScoreFmt.unitType, 'score')
    assert.equal(mlScoreFmt.baselineText, '0.50')
    assert.equal(mlScoreFmt.observedText, '0.84')
  })

  it('preserves chart timestamps while omitting missing-observation zero latencies', () => {
    const series = prepareExplorerChartSeries([
      {
        timestamp: '2026-12-03T05:00:00Z',
        requests: 0,
        p95Latency: 0,
        p50Latency: 0,
        avgLatency: 0,
        errorRate: 0,
      },
      {
        timestamp: '2026-12-03T06:00:00Z',
        requests: 15,
        p95Latency: 450,
        p50Latency: 120,
        avgLatency: 190,
        errorRate: 6.67,
      },
    ])

    assert.equal(series.length, 2)
    assert.equal(series[0].timestamp, '2026-12-03T05:00:00Z')
    assert.equal(series[0].requests, 0)
    assert.equal(series[0].hasObservations, false)
    assert.equal(series[0].p95LatencyPlot, null)
    assert.equal(series[0].p50LatencyPlot, null)

    assert.equal(series[1].timestamp, '2026-12-03T06:00:00Z')
    assert.equal(series[1].requests, 15)
    assert.equal(series[1].hasObservations, true)
    assert.equal(series[1].p95LatencyPlot, 450)
    assert.equal(series[1].p50LatencyPlot, 120)
  })
})
