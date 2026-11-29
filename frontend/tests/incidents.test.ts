import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  filterIncidents,
  computeIncidentSummary,
  isCarriedOverActiveIncident,
  formatAnomalyMetricValue,
  formatDetectorBadgeText,
  canUserMutateIncidents,
} from '../src/utils/incidents.ts'
import type { Incident } from '../src/types/index.ts'

function makeIncident(overrides: Partial<Incident> = {}): Incident {
  return {
    id: overrides.id || 'inc_1',
    projectId: 'proj_a61d33356c6e',
    title: 'Error Rate Surge on POST /api/saved/add/',
    description: 'Observed error rate of 20.0% exceeds baseline of 0.4%.',
    severity: 'critical',
    status: 'open',
    endpoint: '/api/saved/add/',
    method: 'POST',
    occurrenceCount: 2,
    firstDetected: '2026-11-10T05:46:40.000Z',
    lastOccurred: '2026-11-10T05:46:40.000Z',
    relatedAnomalyIds: ['anom_1'],
    comments: [],
    timeline: [],
    ...overrides,
  }
}

describe('Incident Management Utilities', () => {
  it('computes accurate non-double-counted summary metrics excluding resolved critical tickets from active critical count', () => {
    const list = [
      makeIncident({ id: 'inc_1', severity: 'critical', status: 'open' }),
      makeIncident({ id: 'inc_2', severity: 'critical', status: 'investigating' }),
      makeIncident({ id: 'inc_3', severity: 'critical', status: 'resolved' }),
      makeIncident({ id: 'inc_4', severity: 'high', status: 'acknowledged' }),
      makeIncident({ id: 'inc_5', severity: 'high', status: 'open' }),
    ]

    const summary = computeIncidentSummary(list)
    assert.equal(summary.total, 5)
    assert.equal(summary.criticalTotal, 3)
    assert.equal(summary.criticalActive, 2)
    assert.equal(summary.openCount, 2)
    assert.equal(summary.acknowledgedCount, 1)
    assert.equal(summary.investigatingCount, 1)
    assert.equal(summary.resolvedCount, 1)
  })

  it('filters across search text, method, ID, assignee, severity, and status cleanly', () => {
    const list = [
      makeIncident({
        id: 'inc_alpha',
        title: 'Error Rate Surge on POST /api/saved/add/',
        method: 'POST',
        endpoint: '/api/saved/add/',
        severity: 'critical',
        status: 'open',
        assignee: {
          id: 'usr_1',
          name: 'Devana Sriram',
          email: 'nanidevana12@gmail.com',
          role: 'owner',
          createdAt: '2026-11-01T00:00:00Z',
        },
      }),
      makeIncident({
        id: 'inc_beta',
        title: 'Latency Degradation on GET /api/auth/profile/',
        method: 'GET',
        endpoint: '/api/auth/profile/',
        severity: 'high',
        status: 'investigating',
      }),
    ]

    assert.equal(
      filterIncidents(list, { search: 'sriram', severityFilter: 'critical', statusFilter: 'open' }).length,
      1,
    )
    assert.equal(
      filterIncidents(list, { search: '/api/auth/profile', severityFilter: 'high', statusFilter: 'investigating' })[0].id,
      'inc_beta',
    )
    assert.equal(
      filterIncidents(list, { search: 'DELETE', severityFilter: 'all', statusFilter: 'all' }).length,
      0,
    )
  })

  it('identifies active incidents carried over from prior windows (11-18 days old in 24H) while excluding resolved', () => {
    const nowMs = Date.parse('2026-11-27T18:00:00.000Z')
    const elevenDaysOldOpen = makeIncident({
      status: 'open',
      lastOccurred: '2026-11-16T17:05:42.000Z',
    })
    const elevenDaysOldResolved = makeIncident({
      status: 'resolved',
      lastOccurred: '2026-11-16T17:05:42.000Z',
    })

    assert.equal(isCarriedOverActiveIncident(elevenDaysOldOpen, '24h', nowMs), true)
    assert.equal(isCarriedOverActiveIncident(elevenDaysOldOpen, '7d', nowMs), true)
    assert.equal(isCarriedOverActiveIncident(elevenDaysOldOpen, '30d', nowMs), false)
    assert.equal(isCarriedOverActiveIncident(elevenDaysOldResolved, '24h', nowMs), false)
  })

  it('formats detector attribution and role mutation guards accurately', () => {
    assert.deepEqual(formatDetectorBadgeText('cp-rule-detector-v1.0'), {
      label: 'cp-rule-detector-v1.0',
      isML: false,
      isHybrid: false,
    })
    assert.deepEqual(formatDetectorBadgeText('cp-isolation-forest-v1.0'), {
      label: 'Isolation Forest ML',
      isML: true,
      isHybrid: false,
    })
    assert.deepEqual(formatDetectorBadgeText('cp-hybrid-detector-v1.0'), {
      label: 'Hybrid (ML + Rules)',
      isML: true,
      isHybrid: true,
    })

    assert.equal(formatAnomalyMetricValue('Latency (P95)', 627.1), '627.1 ms')
    assert.equal(formatAnomalyMetricValue('Error Rate', 20), '20%')
    assert.equal(canUserMutateIncidents('viewer'), false)
    assert.equal(canUserMutateIncidents('developer'), true)
    assert.equal(canUserMutateIncidents('owner'), true)
  })
})
