import { format } from 'date-fns'
import type { Endpoint, EnvironmentType } from '../types/index.ts'

export interface ProjectEndpointStats {
  totalInWindow: number
  appEndpoints: Endpoint[]
  preflightEndpoints: Endpoint[]
  appCount: number
  preflightCount: number
  uniqueAppPaths: number
  appRequestsInWindow: number
  preflightRequestsInWindow: number
}

export interface ProjectSettingsErrors {
  name?: string
  baseUrl?: string
}

/**
 * Formats ISO metric window timestamps cleanly for Analytics charts based on active window.
 */
export function formatAnalyticsAxisTick(iso: string, timeRange: string): string {
  const dt = new Date(iso)
  if (Number.isNaN(dt.getTime())) return iso
  const norm = (timeRange || '24h').trim().toLowerCase()
  if (norm === '30d') {
    return format(dt, 'MMM d')
  }
  if (norm === '7d') {
    return format(dt, 'MMM d HH:mm')
  }
  return format(dt, 'HH:mm')
}

/**
 * Formats full local and UTC timestamp labels for chart hover tooltips.
 */
export function formatAnalyticsTooltipTime(iso: string): {
  localLabel: string
  utcLabel: string
} {
  const dt = new Date(iso)
  if (Number.isNaN(dt.getTime())) {
    return { localLabel: iso, utcLabel: iso }
  }
  return {
    localLabel: format(dt, 'MMM d, yyyy HH:mm:ss'),
    utcLabel: dt.toISOString().replace('T', ' ').slice(0, 19) + ' UTC',
  }
}

/**
 * Computes consistent endpoint counts separating application endpoints from
 * CORS OPTIONS preflight rows, and calculates unique paths vs (method, path) routes.
 */
export function computeProjectEndpointStats(endpoints: Endpoint[]): ProjectEndpointStats {
  const appEndpoints = endpoints.filter((ep) => ep.method !== 'OPTIONS')
  const preflightEndpoints = endpoints.filter((ep) => ep.method === 'OPTIONS')
  const uniqueAppPaths = new Set(appEndpoints.map((ep) => ep.path)).size

  const appRequestsInWindow = appEndpoints.reduce((sum, ep) => sum + (ep.requestCount || 0), 0)
  const preflightRequestsInWindow = preflightEndpoints.reduce(
    (sum, ep) => sum + (ep.requestCount || 0),
    0,
  )

  return {
    totalInWindow: endpoints.length,
    appEndpoints,
    preflightEndpoints,
    appCount: appEndpoints.length,
    preflightCount: preflightEndpoints.length,
    uniqueAppPaths,
    appRequestsInWindow,
    preflightRequestsInWindow,
  }
}

/**
 * Filters project endpoints consistently by method, CORS preflight visibility, and search query.
 */
export function filterProjectEndpoints(
  endpoints: Endpoint[],
  options: {
    methodFilter: string
    hidePreflight: boolean
    search?: string
  },
): Endpoint[] {
  const q = (options.search || '').trim().toLowerCase()
  return endpoints.filter((ep) => {
    if (options.hidePreflight && ep.method === 'OPTIONS') return false
    if (options.methodFilter !== 'ALL' && ep.method !== options.methodFilter) return false
    if (q && !ep.path.toLowerCase().includes(q) && !ep.method.toLowerCase().includes(q)) {
      return false
    }
    return true
  })
}

/**
 * Returns true if the provided key value is masked/hashed/placeholder rather than a usable raw secret.
 */
export function isMaskedOrUnrecoverableKey(keyValue?: string | null): boolean {
  const val = (keyValue || '').trim()
  if (!val) return true
  if (val === 'cpk_none') return true
  if (val.includes('*')) return true
  return false
}

/**
 * Validates Project Settings inputs matching backend CreateProjectSerializer constraints.
 */
export function validateProjectSettings(input: {
  name: string
  baseUrl: string
  environment: EnvironmentType
}): { valid: boolean; errors: ProjectSettingsErrors } {
  const errors: ProjectSettingsErrors = {}
  const trimmedName = (input.name || '').trim()
  const trimmedUrl = (input.baseUrl || '').trim()

  if (trimmedName.length < 2) {
    errors.name = 'Project name must be at least 2 characters long.'
  } else if (trimmedName.length > 255) {
    errors.name = 'Project name cannot exceed 255 characters.'
  }

  if (!trimmedUrl) {
    errors.baseUrl = 'Base URL is required.'
  } else if (trimmedUrl.includes('@')) {
    errors.baseUrl = 'Embedded credentials (@) are not permitted in Base URL.'
  } else {
    try {
      const parsed = new URL(trimmedUrl)
      if (!['http:', 'https:'].includes(parsed.protocol)) {
        errors.baseUrl = 'Base URL must use http:// or https://.'
      } else if (!parsed.hostname) {
        errors.baseUrl = 'Base URL must include a valid host or domain name.'
      } else if (parsed.username || parsed.password) {
        errors.baseUrl = 'Embedded credentials are not permitted in Base URL.'
      } else if (input.environment === 'production') {
        const isLoopback = ['localhost', '127.0.0.1', '::1', '0.0.0.0'].includes(parsed.hostname)
        if (!isLoopback && parsed.protocol !== 'https:') {
          errors.baseUrl = 'Production projects require an HTTPS URL unless using a local loopback address.'
        }
      }
    } catch {
      errors.baseUrl = 'Must be a valid URL (e.g. http://127.0.0.1:8001 or https://api.example.com).'
    }
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
  }
}
