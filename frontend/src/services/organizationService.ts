import { apiClient } from '@/services/api'
import type { Organization, TeamMember } from '@/types'

export interface UpdateOrganizationPayload {
  name?: string
  retentionDays?: number
  preferences?: Record<string, any>
}

export async function getCurrentOrganization(): Promise<Organization> {
  const res = await apiClient.get<Organization>('/organizations/current/')
  if (res.data && res.data.id) {
    return res.data
  }
  throw new Error('Failed to load workspace organization.')
}

export async function updateCurrentOrganization(
  payload: UpdateOrganizationPayload,
): Promise<Organization> {
  try {
    const res = await apiClient.patch<Organization>('/organizations/current/', payload)
    if (res.data && res.data.id) {
      return res.data
    }
    throw new Error('Failed to save workspace settings.')
  } catch (err: any) {
    throw new Error(err.response?.data?.message || err.message || 'Failed to save workspace settings.')
  }
}

export async function getMembers(): Promise<TeamMember[]> {
  const res = await apiClient.get<TeamMember[]>('/organizations/current/members/')
  if (Array.isArray(res.data)) {
    return res.data
  }
  return []
}

export async function inviteMember(
  email: string,
  role: 'admin' | 'developer' | 'viewer' = 'developer',
): Promise<TeamMember> {
  try {
    const res = await apiClient.post<TeamMember>('/organizations/current/members/', { email, role })
    if (res.data && res.data.id) {
      return res.data
    }
    throw new Error('Failed to invite team member.')
  } catch (err: any) {
    throw new Error(err.response?.data?.message || err.message || 'Failed to invite team member.')
  }
}

export async function removeMember(memberId: string): Promise<void> {
  try {
    await apiClient.delete(`/organizations/current/members/${memberId}/`)
  } catch (err: any) {
    throw new Error(err.response?.data?.message || err.message || 'Failed to remove team member.')
  }
}

export const organizationService = {
  getCurrentOrganization,
  updateCurrentOrganization,
  getMembers,
  inviteMember,
  removeMember,
}

export default organizationService
