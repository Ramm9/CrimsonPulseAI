import axios from 'axios'
import { useAppStore } from '@/store/appStore'

/**
 * Base Axios instance for CrimsonPulse API.
 * In mock mode, requests are intercepted by service functions.
 * Replace baseURL with production API when ready.
 */
export const apiClient = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000/api/v1',
  timeout: 30_000,
  headers: {
    'Content-Type': 'application/json',
  },
})

/**
 * Returns true only if explicitly configured for demo/mock mode.
 * Defaults to false (live backend mode).
 */
export function isDemoModeActive(): boolean {
  return import.meta.env.VITE_DATA_MODE === 'demo'
}

const PUBLIC_AUTH_ROUTES = [
  '/auth/login',
  '/auth/register',
  '/auth/refresh',
  '/auth/forgot-password',
  '/health',
]

export function isPublicAuthRoute(url?: string): boolean {
  const reqUrl = String(url || '')
  return PUBLIC_AUTH_ROUTES.some((route) => reqUrl.includes(route))
}

export function clearStoredAuth(): void {
  if (typeof localStorage === 'undefined') return
  localStorage.removeItem('cp_auth_token')
  localStorage.removeItem('cp_refresh_token')
  localStorage.removeItem('cp_user')
  localStorage.removeItem('cp_auth')
  localStorage.removeItem('cp_authenticated')
}

// Request interceptor — attach auth token (never on public login/register/refresh/health endpoints)
apiClient.interceptors.request.use(
  (config) => {
    if (isPublicAuthRoute(config.url)) {
      if (config.headers && 'Authorization' in config.headers) {
        delete config.headers.Authorization
      }
      return config
    }
    const token = typeof localStorage !== 'undefined' ? localStorage.getItem('cp_auth_token') : null
    if (token) {
      config.headers.Authorization = `Bearer ${token}`
    }
    return config
  },
  (error) => Promise.reject(error),
)

let refreshPromise: Promise<string | null> | null = null

async function refreshAccessToken(): Promise<string | null> {
  if (typeof localStorage === 'undefined') return null
  const refresh = localStorage.getItem('cp_refresh_token')
  if (!refresh) return null

  if (!refreshPromise) {
    const baseURL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000/api/v1'
    refreshPromise = axios
      .post<{ access?: string; refresh?: string }>(`${baseURL}/auth/refresh/`, { refresh }, { timeout: 10_000 })
      .then((res) => {
        const nextAccess = res.data?.access
        if (!nextAccess) return null
        localStorage.setItem('cp_auth_token', nextAccess)
        if (res.data?.refresh) {
          localStorage.setItem('cp_refresh_token', res.data.refresh)
        }
        return nextAccess
      })
      .catch(() => null)
      .finally(() => {
        refreshPromise = null
      })
  }

  return refreshPromise
}

// Response interceptor — handle token refresh, common errors & connection tracking
apiClient.interceptors.response.use(
  (response) => {
    useAppStore.getState().setBackendConnected(true)
    return response
  },
  async (error) => {
    if (!error.response || error.code === 'ERR_NETWORK' || error.code === 'ECONNREFUSED') {
      useAppStore.getState().setBackendConnected(false)
    }

    const originalRequest = error.config as (typeof error.config & { _retry?: boolean }) | undefined
    const isAuthRoute = isPublicAuthRoute(originalRequest?.url)

    if (error.response?.status === 401 && originalRequest && !originalRequest._retry && !isAuthRoute) {
      originalRequest._retry = true
      const nextToken = await refreshAccessToken()
      if (nextToken) {
        originalRequest.headers = originalRequest.headers || {}
        originalRequest.headers.Authorization = `Bearer ${nextToken}`
        return apiClient(originalRequest)
      }

      clearStoredAuth()
    }
    return Promise.reject(error)
  },
)

/**
 * Actively probe backend health to maintain accurate connection status.
 */
export async function checkBackendHealth(): Promise<boolean> {
  const baseURL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000/api/v1'
  try {
    const probe = axios.create({ baseURL, timeout: 2500 })
    const res = await probe.get('/health/')
    if (res.status === 200) {
      useAppStore.getState().setBackendConnected(true)
      return true
    }
  } catch {
    useAppStore.getState().setBackendConnected(false)
  }
  return false
}

/**
 * Inform user when a state mutation occurs while offline/in demo mode,
 * preventing silent illusion of PostgreSQL database persistence.
 */
export function notifyDemoMutation(operation: string, details?: string): void {
  const isOnline = useAppStore.getState().backendConnected
  if (!isOnline) {
    useAppStore.getState().addToast({
      type: 'warning',
      title: `[Demo Mode] ${operation} Simulated`,
      message: details || 'Backend is currently offline. This action was simulated in local memory and not committed to PostgreSQL.',
    })
  }
}

/**
 * Simulates network delay to mimic real API calls.
 * Returns a promise that resolves after 300-800ms.
 */
export function simulateDelay(minMs = 300, maxMs = 800): Promise<void> {
  const delay = Math.floor(Math.random() * (maxMs - minMs + 1) + minMs)
  return new Promise((resolve) => setTimeout(resolve, delay))
}

/**
 * Simulates a short delay for mutations (150-400ms).
 */
export function simulateMutationDelay(): Promise<void> {
  return simulateDelay(150, 400)
}
