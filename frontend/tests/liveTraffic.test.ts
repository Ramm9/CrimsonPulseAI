import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  MAX_BUFFER_SIZE,
  MAX_API_FETCH_LIMIT,
  DEFAULT_FRESHNESS_THRESHOLDS,
  mergeStreamEvents,
  matchesActiveFilters,
  computeBufferKPIs,
  computeIncrementalSinceCreated,
  computeTelemetryFreshnessState,
  formatAvgLatencyDisplay,
  summarizeEventError,
} from '../src/utils/liveTraffic.ts'
import type { TelemetryEvent } from '../src/types/index.ts'

const frontendRoot = path.resolve(import.meta.dirname, '..')
const readFrontend = (relPath: string) => readFileSync(path.join(frontendRoot, relPath), 'utf8')

function makeEvent(overrides: Partial<TelemetryEvent> = {}): TelemetryEvent {
  return {
    id: overrides.id || 'tel_1',
    projectId: 'proj_a61d33356c6e',
    endpoint: '/api/houses/',
    method: 'GET',
    statusCode: 200,
    responseTime: 120,
    timestamp: '2026-11-26T16:40:00.000Z',
    createdAt: '2026-11-26T16:40:01.000Z',
    environment: 'development',
    appVersion: '1.0.0',
    sdkVersion: 'crimsonpulse-python/1.0.0',
    ...overrides,
  }
}

describe('LiveTraffic Stream Utilities', () => {
  it('merges incoming events without duplicates, sorts newest first, and caps at 100', () => {
    const existing = Array.from({ length: 98 }, (_, i) =>
      makeEvent({
        id: `tel_${i}`,
        timestamp: new Date(Date.parse('2026-11-26T16:00:00.000Z') + i * 1000).toISOString(),
      }),
    )

    const incoming = [
      makeEvent({ id: 'tel_97', timestamp: existing[97].timestamp }),
      makeEvent({ id: 'tel_new_1', timestamp: '2026-11-26T16:30:01.000Z' }),
      makeEvent({ id: 'tel_new_2', timestamp: '2026-11-26T16:30:02.000Z' }),
      makeEvent({ id: 'tel_new_3', timestamp: '2026-11-26T16:30:03.000Z' }),
      makeEvent({ id: 'tel_new_4', timestamp: '2026-11-26T16:30:04.000Z' }),
    ]

    const merged = mergeStreamEvents(incoming, existing, MAX_BUFFER_SIZE)
    assert.equal(merged.length, 100)
    assert.equal(merged[0].id, 'tel_new_4')
    assert.equal(merged[3].id, 'tel_new_1')
    assert.equal(merged.filter((e) => e.id === 'tel_97').length, 1)
  })

  it('excludes OPTIONS preflight requests from application average latency while tracking 4xx/5xx counts', () => {
    const app34_200 = Array.from({ length: 34 }, (_, i) =>
      makeEvent({ id: `app_ok_${i}`, method: 'GET', statusCode: 200, responseTime: 560 }),
    )
    const app3_404 = Array.from({ length: 3 }, (_, i) =>
      makeEvent({ id: `app_4xx_${i}`, method: 'GET', statusCode: 404, responseTime: 137.45 }),
    )
    const opts14 = Array.from({ length: 14 }, (_, i) =>
      makeEvent({ id: `opt_${i}`, method: 'OPTIONS', statusCode: 200, responseTime: 0.2 }),
    )

    const kpis = computeBufferKPIs([...app34_200, ...app3_404, ...opts14])
    assert.equal(kpis.bufferedCount, 51)
    assert.equal(kpis.appCount, 37)
    assert.equal(kpis.optionsCount, 14)
    // Exact average of 37 application requests: (34*560 + 3*137.45)/37 = 525.74 -> 525.7 ms
    assert.equal(kpis.avgLatencyMs, 525.7)
    assert.equal(kpis.serverErrors5xx, 0)
    assert.equal(kpis.clientErrors4xx, 3)
  })

  it('reports 0 avgLatency when buffer contains only OPTIONS preflights', () => {
    const onlyOptions = [
      makeEvent({ id: 'o1', method: 'OPTIONS', statusCode: 200, responseTime: 0.2 }),
    ]
    const kpis = computeBufferKPIs(onlyOptions)
    assert.equal(kpis.bufferedCount, 1)
    assert.equal(kpis.appCount, 0)
    assert.equal(kpis.optionsCount, 1)
    assert.equal(kpis.avgLatencyMs, 0)
  })

  it('applies combined search, method, status, and environment filters accurately', () => {
    const events = [
      makeEvent({
        id: 'a1',
        endpoint: '/api/houses/{id}/',
        rawPath: '/api/houses/42/',
        method: 'GET',
        statusCode: 200,
        environment: 'development',
      }),
      makeEvent({
        id: 'a2',
        endpoint: '/api/houses/{id}/',
        rawPath: '/api/houses/99/',
        method: 'POST',
        statusCode: 502,
        error: 'Bad Gateway',
        environment: 'development',
      }),
      makeEvent({
        id: 'a3',
        endpoint: '/api/houses/{id}/',
        method: 'POST',
        statusCode: 502,
        environment: 'staging',
      }),
      makeEvent({
        id: 'a4',
        endpoint: '/api/saved/',
        method: 'OPTIONS',
        statusCode: 200,
        environment: 'development',
      }),
    ]

    const matched = events.filter((ev) =>
      matchesActiveFilters(ev, {
        search: '99',
        methodFilter: 'POST',
        statusFilter: '5xx',
        environmentFilter: 'development',
      }),
    )
    assert.deepEqual(matched.map((m) => m.id), ['a2'])

    const optionsMatched = events.filter((ev) =>
      matchesActiveFilters(ev, {
        search: '',
        methodFilter: 'OPTIONS',
        statusFilter: '2xx',
        environmentFilter: 'development',
      }),
    )
    assert.deepEqual(optionsMatched.map((m) => m.id), ['a4'])
  })

  it('clamps incremental poll cursor across Clear Buffer and Pause/Resume cycles', () => {
    const clearedAt = '2026-11-26T16:40:00.000Z'
    const highWaterImmediatelyAfterClear = '2026-11-26T16:40:02.000Z'

    const clamped = computeIncrementalSinceCreated(clearedAt, highWaterImmediatelyAfterClear, 5000)
    assert.equal(clamped, clearedAt)

    const highWaterLater = '2026-11-26T16:40:10.000Z'
    const advanced = computeIncrementalSinceCreated(clearedAt, highWaterLater, 5000)
    assert.equal(advanced, '2026-11-26T16:40:05.000Z')

    const resumeCursor = computeIncrementalSinceCreated(null, '2026-11-26T16:45:00.000Z', 5000)
    assert.equal(resumeCursor, '2026-11-26T16:44:55.000Z')
  })

  it('enforces configurable freshness thresholds: Receiving <=30s, Connected/Waiting 31s-900s, Stale >900s, Disconnected', () => {
    const serverTime = '2026-11-26T17:00:00.000Z'
    assert.equal(DEFAULT_FRESHNESS_THRESHOLDS.receivingMaxAgeSeconds, 30)
    assert.equal(DEFAULT_FRESHNESS_THRESHOLDS.connectedMaxAgeSeconds, 900)

    // 1. Receiving (<= 30s)
    const receiving = computeTelemetryFreshnessState({
      demoMode: false,
      isLive: true,
      loading: false,
      eventCount: 51,
      backendError: null,
      overallLastSeen: '2026-11-26T16:59:45.000Z', // 15s ago
      serverTime,
    })
    assert.equal(receiving.kind, 'receiving')
    assert.equal(receiving.activityText, 'Receiving Telemetry')
    assert.equal(receiving.sdkBadgeText, 'SDK Connected')
    assert.equal(receiving.isActivelyStreaming, true)

    // 2. Connected / Waiting at 15 minutes (900s) -> NEVER green Receiving Telemetry!
    const waitingAt15m = computeTelemetryFreshnessState({
      demoMode: false,
      isLive: true,
      loading: false,
      eventCount: 51,
      backendError: null,
      overallLastSeen: '2026-11-26T16:45:00.000Z', // 900s = 15m ago
      serverTime,
    })
    assert.equal(waitingAt15m.kind, 'connected_waiting')
    assert.equal(waitingAt15m.badgeText, 'Connected / Waiting')
    assert.equal(waitingAt15m.activityText, 'Connected / Waiting for Telemetry')
    assert.equal(waitingAt15m.sdkBadgeText, 'SDK Connected')
    assert.equal(waitingAt15m.isActivelyStreaming, false)

    // 3. Stale (> 900s, e.g., 15m 01s or 21m ago)
    const stale = computeTelemetryFreshnessState({
      demoMode: false,
      isLive: true,
      loading: false,
      eventCount: 51,
      backendError: null,
      overallLastSeen: '2026-11-26T16:44:00.000Z', // 960s = 16m ago
      serverTime,
    })
    assert.equal(stale.kind, 'stale')
    assert.equal(stale.badgeText, 'Stale')
    assert.equal(stale.activityText, 'Telemetry Stale (Waiting)')
    assert.equal(stale.sdkBadgeText, 'SDK Stale')
    assert.equal(stale.isStale, true)
    assert.equal(stale.isActivelyStreaming, false)

    // 4. Disconnected (no events recorded)
    const sdkDisconnected = computeTelemetryFreshnessState({
      demoMode: false,
      isLive: true,
      loading: false,
      eventCount: 0,
      backendError: null,
      overallLastSeen: null,
      serverTime,
    })
    assert.equal(sdkDisconnected.kind, 'disconnected')
    assert.equal(sdkDisconnected.sdkBadgeText, 'SDK Disconnected')
    assert.equal(sdkDisconnected.isActivelyStreaming, false)

    // 5. Disconnected (backend error)
    const backendDisconnected = computeTelemetryFreshnessState({
      demoMode: false,
      isLive: true,
      loading: false,
      eventCount: 51,
      backendError: 'ECONNREFUSED',
      overallLastSeen: '2026-11-26T16:59:55.000Z',
      serverTime,
    })
    assert.equal(backendDisconnected.kind, 'disconnected')
    assert.equal(backendDisconnected.activityText, 'Backend Unavailable')
    assert.equal(backendDisconnected.isActivelyStreaming, false)

    // 6. Paused
    const paused = computeTelemetryFreshnessState({
      demoMode: false,
      isLive: false,
      loading: false,
      eventCount: 51,
      backendError: null,
      overallLastSeen: '2026-11-26T16:59:55.000Z',
      serverTime,
    })
    assert.equal(paused.kind, 'paused')
    assert.equal(paused.badgeText, 'Paused')
    assert.equal(paused.isActivelyStreaming, false)

    // 7. Custom configurable threshold override (e.g., 120s receiving threshold)
    const customReceiving = computeTelemetryFreshnessState({
      demoMode: false,
      isLive: true,
      loading: false,
      eventCount: 51,
      backendError: null,
      overallLastSeen: '2026-11-26T16:58:30.000Z', // 90s ago
      serverTime,
      thresholds: { receivingMaxAgeSeconds: 120, connectedMaxAgeSeconds: 600 },
    })
    assert.equal(customReceiving.kind, 'receiving')
  })

  it('never displays 0 ms latency when no application requests exist and summarizes errors concisely', () => {
    assert.equal(formatAvgLatencyDisplay(0, 0), '—')
    assert.equal(formatAvgLatencyDisplay(150, 0), '—')
    assert.equal(formatAvgLatencyDisplay(1625.4, 100), '1625.4 ms')
    assert.equal(MAX_API_FETCH_LIMIT, 200)

    const shortErr = summarizeEventError('Bad Gateway\n  upstream timeout', 80)
    assert.equal(shortErr.summary, 'Bad Gateway upstream timeout')
    assert.equal(shortErr.isTruncated, false)

    const longErr = summarizeEventError('A'.repeat(140), 50)
    assert.equal(longErr.isTruncated, true)
    assert.equal(longErr.summary.length <= 50, true)
    assert.equal(longErr.summary.endsWith('...'), true)
  })

  it('verifies LiveTrafficPage buffer/DB separation, ConfirmDialog clear flow, pagination, and AbortController guards', () => {
    const pageSrc = readFrontend('src/pages/LiveTrafficPage.tsx')
    const svcSrc = readFrontend('src/services/telemetryService.ts')

    assert.equal(pageSrc.includes('formatAvgLatencyDisplay(avgResponse, appCount)'), true)
    assert.equal(pageSrc.includes("filteredEvents.length > 0 ? '—' : '0 ms'"), false)
    assert.equal(pageSrc.includes('LIVE BUFFER (MAX 100)'), true)
    assert.equal(pageSrc.includes('BUFFER AVG LATENCY (≤100)'), true)
    assert.equal(pageSrc.includes('ConfirmDialog'), true)
    assert.equal(pageSrc.includes('Clear In-Memory Live Buffer?'), true)
    assert.equal(pageSrc.includes('fullAbortRef'), true)
    assert.equal(pageSrc.includes('pollAbortRef'), true)
    assert.equal(pageSrc.includes('isLiveRef'), true)
    assert.equal(pageSrc.includes('pageSize'), true)
    assert.equal(pageSrc.includes('MAX_API_FETCH_LIMIT'), true)
    assert.equal(pageSrc.includes('see full error below'), true)
    assert.equal(pageSrc.includes('Show full error'), true)
    assert.equal(svcSrc.includes('signal: filters.signal'), true)
  })
})
