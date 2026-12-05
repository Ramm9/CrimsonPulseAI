import { apiClient, isDemoModeActive, simulateDelay, simulateMutationDelay } from '@/services/api'
import { incidents, teamMembers } from '@/mock/data'
import type { Incident, IncidentSeverity, IncidentStatus, TeamMember } from '@/types'
import type { IncidentListMeta } from '@/utils/incidents'
import { computeIncidentSummary } from '@/utils/incidents'
import { generateId } from '@/utils/helpers'

export interface IncidentFilters {
  severity?: IncidentSeverity
  status?: IncidentStatus
  projectId?: string
  environment?: string
  timeRange?: string
  search?: string
  signal?: AbortSignal
  throwOnError?: boolean
}

export interface IncidentListResponse {
  incidents: Incident[]
  meta: IncidentListMeta
}

function buildQueryParams(filters?: IncidentFilters, includeMeta = false): Record<string, string> {
  const params: Record<string, string> = {}
  if (filters?.projectId && filters.projectId !== 'all') params.projectId = filters.projectId
  if (filters?.environment && filters.environment !== 'all') params.environment = filters.environment
  if (filters?.timeRange && filters.timeRange !== 'all') params.timeRange = filters.timeRange
  if (filters?.severity) params.severity = filters.severity
  if (filters?.status) params.status = filters.status
  if (filters?.search && filters.search.trim()) params.search = filters.search.trim()
  if (includeMeta) params.includeMeta = 'true'
  return params
}

/**
 * Get incidents with full backend metadata (counts, window policy, real ML detector state).
 * Propagates errors in live mode so the UI reports backend outages honestly.
 */
export async function getIncidentsWithMeta(filters?: IncidentFilters): Promise<IncidentListResponse> {
  if (isDemoModeActive()) {
    await simulateDelay()
    let result = [...incidents]
    if (filters?.severity) result = result.filter((i) => i.severity === filters.severity)
    if (filters?.status) result = result.filter((i) => i.status === filters.status)
    if (filters?.projectId) result = result.filter((i) => i.projectId === filters.projectId)
    if (filters?.search) {
      const q = filters.search.toLowerCase()
      result = result.filter(
        (i) =>
          i.title.toLowerCase().includes(q) ||
          i.description.toLowerCase().includes(q) ||
          i.endpoint.toLowerCase().includes(q),
      )
    }
    result.sort((a, b) => new Date(b.lastOccurred).getTime() - new Date(a.lastOccurred).getTime())
    const summary = computeIncidentSummary(result)
    return {
      incidents: result,
      meta: {
        ...summary,
        inWindowCount: result.length,
        carriedOverActiveCount: 0,
        timeRange: filters?.timeRange || '24h',
        environment: filters?.environment || 'all',
        policy: 'demo_mode',
        mlStatus: {
          isActive: false,
          status: 'DEMO',
          modelName: 'cp-isolation-forest',
          modelVersion: 'demo',
          activeDetector: 'cp-rule-detector-v1.0',
          fallbackDetector: 'cp-rule-detector-v1.0',
          detectorMode: 'rule_only',
        },
      },
    }
  }

  const res = await apiClient.get<IncidentListResponse | Incident[]>('/incidents/', {
    params: buildQueryParams(filters, true),
  })

  if (Array.isArray(res.data)) {
    const summary = computeIncidentSummary(res.data)
    return {
      incidents: res.data,
      meta: {
        ...summary,
        inWindowCount: res.data.length,
        carriedOverActiveCount: 0,
        timeRange: filters?.timeRange || '24h',
        environment: filters?.environment || 'all',
        policy: 'unresolved_incidents_pinned_across_windows',
      },
    }
  }

  return {
    incidents: Array.isArray(res.data?.incidents) ? res.data.incidents : [],
    meta: res.data.meta,
  }
}

/**
 * Get incidents array (backward-compatible helper for Dashboard, Projects, and Investigator).
 */
export async function getIncidents(filters?: IncidentFilters): Promise<Incident[]> {
  try {
    const res = await apiClient.get<Incident[]>('/incidents/', {
      params: buildQueryParams(filters, false),
      signal: filters?.signal,
    })
    if (Array.isArray(res.data)) {
      return res.data
    }
  } catch (err) {
    if (filters?.throwOnError && !isDemoModeActive()) {
      throw err
    }
    if (!isDemoModeActive()) {
      return []
    }
  }

  if (isDemoModeActive()) {
    const demo = await getIncidentsWithMeta(filters)
    return demo.incidents
  }

  return []
}

/**
 * Get organization members eligible for incident assignment.
 */
export async function getOrganizationMembers(): Promise<TeamMember[]> {
  if (isDemoModeActive()) {
    return teamMembers.map((m) => ({ ...m, userId: m.id }))
  }
  try {
    const res = await apiClient.get<TeamMember[]>('/organizations/current/members/')
    return Array.isArray(res.data) ? res.data : []
  } catch {
    return []
  }
}

/**
 * Get a single incident by ID with telemetry evidence and correlated anomalies.
 */
export async function getIncident(id: string): Promise<Incident> {
  try {
    const res = await apiClient.get<Incident>(`/incidents/${id}/`)
    if (res.data && res.data.id) {
      return res.data
    }
  } catch (err: any) {
    if (!isDemoModeActive()) {
      throw new Error(err.response?.data?.message || err.response?.data?.detail || `Incident not found: ${id}`)
    }
  }

  if (isDemoModeActive()) {
    await simulateDelay()
    const normalized = id.toLowerCase().replace(/[-_]/g, '')
    const incident = incidents.find(
      (inc) =>
        inc.id === id ||
        inc.id.toLowerCase().replace(/[-_]/g, '') === normalized ||
        inc.id.replace('inc_', 'inc-00') === id ||
        inc.id.replace('inc_', 'inc-0') === id ||
        id.replace('inc-00', 'inc_') === inc.id ||
        id.replace('inc-0', 'inc_') === inc.id,
    )
    if (!incident) {
      throw new Error(`Incident not found: ${id}`)
    }
    return { ...incident }
  }

  throw new Error(`Incident not found: ${id}`)
}

/**
 * Update the status of an incident (open, acknowledged, investigating, resolved).
 */
export async function updateIncidentStatus(
  id: string,
  status: IncidentStatus,
): Promise<Incident> {
  try {
    const res = await apiClient.patch<Incident>(`/incidents/${id}/`, { status })
    if (res.data && res.data.id) {
      return res.data
    }
  } catch (err: any) {
    if (!isDemoModeActive()) {
      throw new Error(err.response?.data?.message || err.response?.data?.detail || 'Failed to update incident status.')
    }
  }

  if (isDemoModeActive()) {
    await simulateMutationDelay()
    const index = incidents.findIndex((inc) => inc.id === id)
    if (index === -1) throw new Error(`Incident not found: ${id}`)
    const prevStatus = incidents[index].status
    incidents[index] = { ...incidents[index], status }
    incidents[index].timeline.push({
      id: `tl_${generateId()}`,
      type: 'status_change',
      description: `Status changed from ${prevStatus} to ${status}`,
      timestamp: new Date().toISOString(),
      metadata: { from: prevStatus, to: status },
    })
    return { ...incidents[index] }
  }

  throw new Error('Failed to update incident status.')
}

/**
 * Add a comment to an incident.
 */
export async function addComment(
  incidentId: string,
  content: string,
  userId?: string,
): Promise<Incident> {
  try {
    const res = await apiClient.post<Incident>(`/incidents/${incidentId}/comments/`, {
      content,
      ...(userId ? { userId } : {}),
    })
    if (res.data && res.data.id) {
      return res.data
    }
  } catch (err: any) {
    if (!isDemoModeActive()) {
      throw new Error(err.response?.data?.message || err.response?.data?.detail || 'Failed to add comment.')
    }
  }

  if (isDemoModeActive()) {
    await simulateMutationDelay()
    const index = incidents.findIndex((inc) => inc.id === incidentId)
    if (index === -1) throw new Error(`Incident not found: ${incidentId}`)
    const effectiveUserId = userId || 'usr_01'
    const member = teamMembers.find((m) => m.id === effectiveUserId)
    const userName = member?.name || 'Unknown User'
    incidents[index].comments.push({
      id: `cmt_${generateId()}`,
      userId: effectiveUserId,
      userName,
      content,
      createdAt: new Date().toISOString(),
    })
    incidents[index].timeline.push({
      id: `tl_${generateId()}`,
      type: 'comment',
      description: `${userName} added a comment`,
      timestamp: new Date().toISOString(),
      userId: effectiveUserId,
      userName,
    })
    return { ...incidents[index] }
  }

  throw new Error('Failed to add comment.')
}

/**
 * Assign or unassign an incident to a team member in the organization.
 */
export async function assignIncident(
  incidentId: string,
  userId: string | null,
): Promise<Incident> {
  try {
    const res = await apiClient.post<Incident>(`/incidents/${incidentId}/assign/`, {
      userId: userId || '',
    })
    if (res.data && res.data.id) {
      return res.data
    }
  } catch (err: any) {
    if (!isDemoModeActive()) {
      throw new Error(err.response?.data?.message || err.response?.data?.detail || 'Failed to assign incident.')
    }
  }

  if (isDemoModeActive()) {
    await simulateMutationDelay()
    const index = incidents.findIndex((inc) => inc.id === incidentId)
    if (index === -1) throw new Error(`Incident not found: ${incidentId}`)

    if (!userId) {
      incidents[index].assignee = undefined
      incidents[index].timeline.push({
        id: `tl_${generateId()}`,
        type: 'assignment',
        description: 'Incident unassigned',
        timestamp: new Date().toISOString(),
      })
      return { ...incidents[index] }
    }

    const member = teamMembers.find((m) => m.id === userId)
    if (!member) throw new Error(`Team member not found: ${userId}`)
    incidents[index].assignee = {
      id: member.id,
      name: member.name,
      email: member.email,
      role: member.role,
      createdAt: member.joinedAt || new Date().toISOString(),
    }
    incidents[index].timeline.push({
      id: `tl_${generateId()}`,
      type: 'assignment',
      description: `Assigned incident to ${member.name}`,
      timestamp: new Date().toISOString(),
      userId,
      userName: member.name,
    })
    return { ...incidents[index] }
  }

  throw new Error('Failed to assign incident.')
}

export const incidentService = {
  getIncidents,
  getIncidentsWithMeta,
  getOrganizationMembers,
  getIncident,
  updateIncidentStatus,
  addComment,
  assignIncident,
}

export default incidentService
