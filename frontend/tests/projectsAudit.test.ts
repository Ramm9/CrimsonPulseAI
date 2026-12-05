import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  computeProjectEndpointStats,
  filterProjectEndpoints,
  formatAnalyticsAxisTick,
  formatAnalyticsTooltipTime,
  isMaskedOrUnrecoverableKey,
  validateProjectSettings,
} from '../src/utils/projects.ts'
import type { Endpoint } from '../src/types/index.ts'

const frontendRoot = path.resolve(import.meta.dirname, '..')
const readFrontend = (relPath: string) => readFileSync(path.join(frontendRoot, relPath), 'utf8')

function makeEp(overrides: Partial<Endpoint> = {}): Endpoint {
  return {
    id: 'ep_1',
    projectId: 'proj_1',
    method: 'GET',
    path: '/api/saved/',
    requestCount: 25,
    avgLatency: 120,
    p50Latency: 95,
    p95Latency: 210,
    p99Latency: 280,
    errorRate: 0,
    health: 'healthy',
    lastActivity: '2026-12-02T10:00:00Z',
    statusDistribution: { '2xx': 25, '3xx': 0, '4xx': 0, '5xx': 0 },
    ...overrides,
  }
}

describe('Projects & Project Details Audit Improvements', () => {
  it('removes OpenAPI upload controls from ProjectsPage and ProjectDetailsPage and updates Quickstart step 3 to SDK auto-discovery', () => {
    const projectsSrc = readFrontend('src/pages/ProjectsPage.tsx')
    const detailsSrc = readFrontend('src/pages/ProjectDetailsPage.tsx')

    assert.equal(projectsSrc.includes('ImportOpenApiModal'), false)
    assert.equal(projectsSrc.includes('Import OpenAPI Spec'), false)
    assert.equal(projectsSrc.includes('Upload OpenAPI 3.0 / 3.1 Spec'), false)
    assert.equal(projectsSrc.includes('contractService'), false)
    assert.equal(projectsSrc.includes('Discover Endpoints Automatically'), true)
    assert.equal(projectsSrc.includes('Install Python SDK'), true)
    assert.equal(projectsSrc.includes('Configure Middleware'), true)
    assert.equal(projectsSrc.includes("navigate('/integrations')"), true)

    assert.equal(detailsSrc.includes('Import OpenAPI Spec'), false)
    assert.equal(detailsSrc.includes('contractService'), false)
  })

  it('computes consistent endpoint counts distinguishing method+path routes, unique paths, and CORS OPTIONS preflights', () => {
    const sampleEndpoints: Endpoint[] = [
      makeEp({ id: '1', method: 'GET', path: '/api/saved/', requestCount: 300 }),
      makeEp({ id: '2', method: 'POST', path: '/api/saved/', requestCount: 150 }),
      makeEp({ id: '3', method: 'OPTIONS', path: '/api/saved/', requestCount: 220 }),
      makeEp({ id: '4', method: 'POST', path: '/api/preferences/', requestCount: 60 }),
      makeEp({ id: '5', method: 'OPTIONS', path: '/api/preferences/', requestCount: 95 }),
    ]

    const stats = computeProjectEndpointStats(sampleEndpoints)
    assert.equal(stats.totalInWindow, 5)
    assert.equal(stats.appCount, 3)
    assert.equal(stats.preflightCount, 2)
    assert.equal(stats.uniqueAppPaths, 2)
    assert.equal(stats.appRequestsInWindow, 510)
    assert.equal(stats.preflightRequestsInWindow, 315)

    const appOnly = filterProjectEndpoints(sampleEndpoints, {
      methodFilter: 'ALL',
      hidePreflight: true,
      search: '',
    })
    assert.equal(appOnly.length, 3)
    assert.equal(appOnly.every((e) => e.method !== 'OPTIONS'), true)

    const withPreflight = filterProjectEndpoints(sampleEndpoints, {
      methodFilter: 'OPTIONS',
      hidePreflight: false,
      search: 'preferences',
    })
    assert.equal(withPreflight.length, 1)
    assert.equal(withPreflight[0].id, '5')
  })

  it('formats analytics chart timestamps cleanly without raw ISO axis strings while retaining full tooltip timestamps', () => {
    const rawIso = '2026-11-27T16:45:45.578630+00:00'

    const tick24h = formatAnalyticsAxisTick(rawIso, '24h')
    const tick7d = formatAnalyticsAxisTick(rawIso, '7d')
    const tick30d = formatAnalyticsAxisTick(rawIso, '30d')

    assert.equal(tick24h.includes('T16:'), false)
    assert.equal(tick24h.includes('+00:00'), false)
    assert.match(tick24h, /^\d{2}:\d{2}$/)
    assert.match(tick7d, /^[A-Z][a-z]{2} \d{1,2} \d{2}:\d{2}$/)
    assert.match(tick30d, /^[A-Z][a-z]{2} \d{1,2}$/)

    const tip = formatAnalyticsTooltipTime(rawIso)
    assert.equal(tip.utcLabel, '2026-11-27 16:45:45 UTC')
    assert.equal(tip.localLabel.length > 10, true)

    const detailsSrc = readFrontend('src/pages/ProjectDetailsPage.tsx')
    assert.equal(detailsSrc.includes('dataKey="axisTick"'), true)
    assert.equal(detailsSrc.includes('minTickGap={28}'), true)
  })

  it('prevents copying masked/hashed keys and clears rotated one-time secrets on modal close', () => {
    assert.equal(isMaskedOrUnrecoverableKey('cpk_live_****abcd'), true)
    assert.equal(isMaskedOrUnrecoverableKey('cpk_none'), true)
    assert.equal(isMaskedOrUnrecoverableKey(''), true)
    assert.equal(isMaskedOrUnrecoverableKey('cpk_live_9876543210abcdef9876543210abcdef'), false)

    const detailsSrc = readFrontend('src/pages/ProjectDetailsPage.tsx')
    assert.equal(detailsSrc.includes('navigator.clipboard.writeText(project.apiKey)'), false)
    assert.equal(detailsSrc.includes('Rotate Key & Reveal Secret'), true)
    assert.equal(detailsSrc.includes('setRotatedKeySecret(null)'), true)
    assert.equal(detailsSrc.includes('normalizeEndpointHealth(ep)'), true)
  })

  it('validates project settings safely and requires destructive confirmation before deleting a project', () => {
    const emptyName = validateProjectSettings({ name: 'A', baseUrl: 'https://api.example.com', environment: 'production' })
    assert.equal(emptyName.valid, false)
    assert.ok(emptyName.errors.name)

    const badProdHttp = validateProjectSettings({ name: 'Prod Service', baseUrl: 'http://api.example.com', environment: 'production' })
    assert.equal(badProdHttp.valid, false)
    assert.match(badProdHttp.errors.baseUrl || '', /HTTPS/i)

    const prodLocalhost = validateProjectSettings({ name: 'Prod Local Test', baseUrl: 'http://127.0.0.1:8001', environment: 'production' })
    assert.equal(prodLocalhost.valid, true)

    const credsUrl = validateProjectSettings({ name: 'Bad URL', baseUrl: 'https://user:pass@api.example.com', environment: 'staging' })
    assert.equal(credsUrl.valid, false)

    const detailsSrc = readFrontend('src/pages/ProjectDetailsPage.tsx')
    assert.equal(detailsSrc.includes('savingSettings'), true)
    assert.equal(detailsSrc.includes('deletingProject'), true)
    assert.equal(detailsSrc.includes('Permanently Delete Project'), true)
  })
})
