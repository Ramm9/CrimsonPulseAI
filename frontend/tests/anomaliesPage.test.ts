import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { filterAnomaliesLocal, summarizeAnomalyReviewState } from '../src/utils/anomalies.ts'
import type { Anomaly } from '../src/types/index.ts'

function makeAnomaly(overrides: Partial<Anomaly> = {}): Anomaly {
  return {
    id: overrides.id || 'anom_1',
    projectId: 'proj_1',
    endpointId: 'ep_1',
    endpoint: '/api/houses/',
    method: 'GET',
    environment: 'development',
    severity: 'high',
    metric: 'Latency (P95)',
    baselineValue: 120,
    observedValue: 640,
    anomalyScore: 0.82,
    modelVersion: 'cp-rule-detector-v1.0',
    detectorSource: 'cp-rule-detector-v1.0',
    description: 'Spike in P95 latency',
    detectedAt: '2026-11-28T10:00:00.000Z',
    status: 'active',
    ...overrides,
  }
}

describe('Anomalies Page Client Filtering & Review Summary', () => {
  const nowMs = new Date('2026-11-28T12:00:00.000Z').getTime()

  it('excludes 12-day-old records under 24H and enforces all time presets accurately', () => {
    const records = [
      makeAnomaly({ id: 'a_30m', detectedAt: new Date(nowMs - 30 * 60_000).toISOString() }),
      makeAnomaly({ id: 'a_4h', detectedAt: new Date(nowMs - 4 * 3600_000).toISOString() }),
      makeAnomaly({ id: 'a_18h', detectedAt: new Date(nowMs - 18 * 3600_000).toISOString() }),
      makeAnomaly({ id: 'a_3d', detectedAt: new Date(nowMs - 3 * 24 * 3600_000).toISOString() }),
      makeAnomaly({ id: 'a_12d', detectedAt: new Date(nowMs - 12 * 24 * 3600_000).toISOString() }),
    ]

    assert.deepEqual(filterAnomaliesLocal(records, { timeRange: '1h' }, nowMs).map((a) => a.id), ['a_30m'])
    assert.deepEqual(filterAnomaliesLocal(records, { timeRange: '6h' }, nowMs).map((a) => a.id), ['a_30m', 'a_4h'])
    assert.deepEqual(filterAnomaliesLocal(records, { timeRange: '24h' }, nowMs).map((a) => a.id), ['a_30m', 'a_4h', 'a_18h'])
    assert.deepEqual(filterAnomaliesLocal(records, { timeRange: '7d' }, nowMs).map((a) => a.id), ['a_30m', 'a_4h', 'a_18h', 'a_3d'])
    assert.deepEqual(filterAnomaliesLocal(records, { timeRange: '30d' }, nowMs).map((a) => a.id), ['a_30m', 'a_4h', 'a_18h', 'a_3d', 'a_12d'])
  })

  it('combines detector source, severity, status, environment, and endpoint filters cleanly', () => {
    const target = makeAnomaly({
      id: 'a_ml',
      severity: 'critical',
      status: 'active',
      detectorSource: 'cp-isolation-forest-v1.0',
      modelVersion: 'cp-isoforest-v1.0',
      endpoint: '/api/login/',
      detectedAt: new Date(nowMs - 3600_000).toISOString(),
    })
    const rule = makeAnomaly({
      id: 'a_rule',
      severity: 'critical',
      status: 'active',
      detectorSource: 'cp-rule-detector-v1.0',
      endpoint: '/api/login/',
      detectedAt: new Date(nowMs - 3600_000).toISOString(),
    })
    const stg = makeAnomaly({
      id: 'a_stg',
      severity: 'critical',
      status: 'active',
      environment: 'staging',
      detectorSource: 'cp-isolation-forest-v1.0',
      endpoint: '/api/login/',
      detectedAt: new Date(nowMs - 3600_000).toISOString(),
    })

    const filtered = filterAnomaliesLocal(
      [target, rule, stg],
      {
        timeRange: '24h',
        severity: 'critical',
        status: 'active',
        environment: 'development',
        detectorSource: 'cp-isolation-forest-v1.0',
        endpointId: '/api/login/',
      },
      nowMs
    )
    assert.deepEqual(filtered.map((a) => a.id), ['a_ml'])
  })

  it('never counts unreviewed anomalies as false positives', () => {
    const records = [
      makeAnomaly({ id: '1', reviewStatus: 'unreviewed' }),
      makeAnomaly({ id: '2', reviewStatus: 'unreviewed' }),
    ]
    const s0 = summarizeAnomalyReviewState(records)
    assert.equal(s0.total, 2)
    assert.equal(s0.unreviewed, 2)
    assert.equal(s0.falsePositive, 0)
    assert.equal(s0.falsePositiveRate, null)

    const s1 = summarizeAnomalyReviewState([
      makeAnomaly({ id: '1', reviewStatus: 'confirmed_anomaly' }),
      makeAnomaly({ id: '2', reviewStatus: 'false_positive', status: 'false_positive' }),
      makeAnomaly({ id: '3', reviewStatus: 'needs_investigation' }),
      makeAnomaly({ id: '4', reviewStatus: 'unreviewed' }),
    ])
    assert.equal(s1.total, 4)
    assert.equal(s1.unreviewed, 1)
    assert.equal(s1.confirmed, 1)
    assert.equal(s1.falsePositive, 1)
    assert.equal(s1.investigating, 1)
    assert.equal(s1.falsePositiveRate, 33.33)
  })

  it('parses UTC ISO timestamps consistently with Asia/Kolkata (+05:30) display', () => {
    const utcIso = '2026-11-28T13:29:45.361211+00:00'
    const istIso = '2026-11-28T18:59:45.361211+05:30'
    assert.equal(new Date(utcIso).getTime(), new Date(istIso).getTime())
  })
})
