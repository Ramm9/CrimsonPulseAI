import {
  apiClient,
  clearStoredAuth,
  isDemoModeActive,
  simulateDelay,
  simulateMutationDelay,
  notifyDemoMutation,
} from '@/services/api'
import { currentUser } from '@/mock/data'
import type { User } from '@/types'

const AUTH_TOKEN_KEY = 'cp_auth_token'
const REFRESH_TOKEN_KEY = 'cp_refresh_token'
const USER_KEY = 'cp_user'
const AUTH_FLAG_KEY = 'cp_auth'

interface LoginCredentials {
  email: string
  password: string
}

interface RegisterData {
  name: string
  email: string
  password: string
  organizationName?: string
}

interface AuthResponse {
  user: User
  token: string
  tokens?: {
    access: string
    refresh: string
  }
}

function extractAuthErrorMessage(err: any, fallback: string): string {
  const data = err?.response?.data
  if (typeof data?.message === 'string' && data.message.trim()) return data.message
  if (typeof data?.detail === 'string' && data.detail.trim()) return data.detail
  if (data?.detail && typeof data.detail === 'object') {
    const firstVal = Object.values(data.detail)[0]
    if (Array.isArray(firstVal) && typeof firstVal[0] === 'string') return firstVal[0]
    if (typeof firstVal === 'string') return firstVal
  }
  if (typeof data === 'string' && data.trim()) return data
  return fallback
}

/**
 * User login.
 * Authenticates against Neon PostgreSQL via Django REST Framework.
 * Never creates dummy user or mock token in live mode.
 */
export async function login(credentials: LoginCredentials): Promise<AuthResponse> {
  clearStoredAuth()
  try {
    const res = await apiClient.post<AuthResponse>('/auth/login/', {
      email: credentials.email,
      password: credentials.password,
    })

    if (res.data && res.data.token) {
      localStorage.setItem(AUTH_TOKEN_KEY, res.data.token)
      if (res.data.tokens?.refresh) {
        localStorage.setItem(REFRESH_TOKEN_KEY, res.data.tokens.refresh)
      }
      if (res.data.user) {
        localStorage.setItem(USER_KEY, JSON.stringify(res.data.user))
      }
      localStorage.setItem(AUTH_FLAG_KEY, 'true')
      return res.data
    }
  } catch (err: any) {
    throw new Error(extractAuthErrorMessage(err, 'Invalid email or password.'))
  }

  // Only reached in explicit demo mode
  if (isDemoModeActive()) {
    await simulateDelay()
    notifyDemoMutation('Session Login', 'Authenticated via local demo session.')
    const demoToken = 'demo-token-active'
    localStorage.setItem(AUTH_TOKEN_KEY, demoToken)
    localStorage.setItem(USER_KEY, JSON.stringify(currentUser))
    localStorage.setItem(AUTH_FLAG_KEY, 'true')
    return { user: currentUser, token: demoToken }
  }

  throw new Error('Authentication failed: No token returned from server.')
}

/**
 * User registration.
 * Registers against real Django backend and creates organization in PostgreSQL.
 */
export async function register(data: RegisterData): Promise<AuthResponse> {
  clearStoredAuth()
  try {
    const res = await apiClient.post<AuthResponse>('/auth/register/', {
      name: data.name,
      email: data.email,
      password: data.password,
      organization_name: data.organizationName || `${data.name}'s Workspace`,
    })

    if (res.data && res.data.token) {
      localStorage.setItem(AUTH_TOKEN_KEY, res.data.token)
      if (res.data.tokens?.refresh) {
        localStorage.setItem(REFRESH_TOKEN_KEY, res.data.tokens.refresh)
      }
      if (res.data.user) {
        localStorage.setItem(USER_KEY, JSON.stringify(res.data.user))
      }
      localStorage.setItem(AUTH_FLAG_KEY, 'true')
      return res.data
    }
  } catch (err: any) {
    throw new Error(extractAuthErrorMessage(err, 'Registration failed.'))
  }

  if (isDemoModeActive()) {
    await simulateMutationDelay()
    notifyDemoMutation('User Registration', 'Created demo profile locally.')
    const newUser: User = {
      id: `usr_${Date.now()}`,
      name: data.name,
      email: data.email,
      role: 'owner',
      createdAt: new Date().toISOString(),
    }
    const demoToken = 'demo-token-active'
    localStorage.setItem(AUTH_TOKEN_KEY, demoToken)
    localStorage.setItem(USER_KEY, JSON.stringify(newUser))
    localStorage.setItem(AUTH_FLAG_KEY, 'true')
    return { user: newUser, token: demoToken }
  }

  throw new Error('Registration failed: No token returned from server.')
}

/**
 * Log out the current user.
 * Blacklists refresh token on Django backend and purges local credentials.
 */
export async function logout(): Promise<void> {
  const refreshToken = localStorage.getItem(REFRESH_TOKEN_KEY)
  if (refreshToken) {
    try {
      await apiClient.post('/auth/logout/', { refresh: refreshToken })
    } catch {
      // Backend logout is best-effort
    }
  }

  localStorage.removeItem(AUTH_TOKEN_KEY)
  localStorage.removeItem(REFRESH_TOKEN_KEY)
  localStorage.removeItem(USER_KEY)
  localStorage.removeItem(AUTH_FLAG_KEY)
}

/**
 * Get the currently authenticated user.
 * Validates session against GET /auth/me/ on Django backend.
 */
export async function getCurrentUser(): Promise<User | null> {
  const token = localStorage.getItem(AUTH_TOKEN_KEY)
  if (!token) return null

  try {
    const res = await apiClient.get<User>('/auth/me/')
    if (res.data && res.data.id) {
      localStorage.setItem(USER_KEY, JSON.stringify(res.data))
      return res.data
    }
  } catch {
    if (!isDemoModeActive()) {
      // Token is invalid or expired
      localStorage.removeItem(AUTH_TOKEN_KEY)
      localStorage.removeItem(REFRESH_TOKEN_KEY)
      localStorage.removeItem(USER_KEY)
      localStorage.removeItem(AUTH_FLAG_KEY)
      return null
    }
  }

  if (isDemoModeActive()) {
    const cached = localStorage.getItem(USER_KEY)
    if (cached) {
      try {
        return JSON.parse(cached)
      } catch {
        // fallback
      }
    }
    return currentUser
  }

  return null
}

/**
 * Update the currently authenticated user's profile.
 */
export async function updateCurrentUser(data: { name?: string; email?: string }): Promise<User> {
  try {
    const res = await apiClient.patch<User>('/auth/me/', data)
    if (res.data && res.data.id) {
      localStorage.setItem(USER_KEY, JSON.stringify(res.data))
      return res.data
    }
    throw new Error('Failed to update profile.')
  } catch (err: any) {
    const msg =
      err.response?.data?.message ||
      err.response?.data?.email?.[0] ||
      err.response?.data?.name?.[0] ||
      err.message ||
      'Failed to update profile.'
    throw new Error(msg)
  }
}

/**
 * Change password for the currently authenticated user.
 */
export async function changePassword(oldPassword: string, newPassword: string): Promise<void> {
  try {
    await apiClient.post('/auth/change-password/', {
      old_password: oldPassword,
      new_password: newPassword,
    })
  } catch (err: any) {
    const msg =
      err.response?.data?.message ||
      err.response?.data?.new_password?.[0] ||
      err.response?.data?.old_password?.[0] ||
      'Failed to change password.'
    throw new Error(msg)
  }
}

/**
 * Check if the user is currently authenticated.
 */
export function isAuthenticated(): boolean {
  return !!localStorage.getItem(AUTH_TOKEN_KEY)
}

export interface RequestPasswordResetOtpResult {
  message: string
  cooldownSeconds: number
  expiresInMinutes: number
}

export interface VerifyPasswordResetOtpResult {
  verified: boolean
  resetToken: string
  message: string
}

export async function requestPasswordResetOtp(email: string): Promise<RequestPasswordResetOtpResult> {
  if (isDemoModeActive()) {
    throw new Error('Password reset via email OTP is unavailable in demo mode.')
  }
  try {
    const res = await apiClient.post<RequestPasswordResetOtpResult>('/auth/forgot-password/request-otp/', {
      email: email.trim().toLowerCase(),
    })
    return {
      message: res.data?.message || 'If an account exists for this email address, a 6-digit verification code has been sent.',
      cooldownSeconds: Number(res.data?.cooldownSeconds ?? 60),
      expiresInMinutes: Number(res.data?.expiresInMinutes ?? 10),
    }
  } catch (err: any) {
    throw new Error(extractAuthErrorMessage(err, 'Unable to send verification code. Please try again.'))
  }
}

export async function verifyPasswordResetOtp(
  email: string,
  otp: string,
): Promise<VerifyPasswordResetOtpResult> {
  if (isDemoModeActive()) {
    throw new Error('Password reset via email OTP is unavailable in demo mode.')
  }
  try {
    const res = await apiClient.post<any>('/auth/forgot-password/verify-otp/', {
      email: email.trim().toLowerCase(),
      otp: otp.trim(),
    })
    const resetToken = res.data?.reset_token || res.data?.resetToken || ''
    if (!res.data?.verified || !resetToken) {
      throw new Error('Invalid or expired verification code.')
    }
    return {
      verified: true,
      resetToken,
      message: res.data?.message || 'Verification code confirmed.',
    }
  } catch (err: any) {
    throw new Error(extractAuthErrorMessage(err, 'Invalid or expired verification code.'))
  }
}

export async function resetPasswordWithOtp(params: {
  email: string
  resetToken: string
  newPassword: string
  confirmPassword: string
}): Promise<{ message: string }> {
  if (isDemoModeActive()) {
    throw new Error('Password reset via email OTP is unavailable in demo mode.')
  }
  try {
    const res = await apiClient.post<{ message?: string }>('/auth/forgot-password/reset-password/', {
      email: params.email.trim().toLowerCase(),
      reset_token: params.resetToken,
      new_password: params.newPassword,
      confirm_password: params.confirmPassword,
    })
    return {
      message: res.data?.message || 'Password reset successfully.',
    }
  } catch (err: any) {
    throw new Error(extractAuthErrorMessage(err, 'Unable to reset password. Please check your input and try again.'))
  }
}

export const authService = {
  login,
  register,
  logout,
  getCurrentUser,
  updateCurrentUser,
  changePassword,
  requestPasswordResetOtp,
  verifyPasswordResetOtp,
  resetPasswordWithOtp,
  isAuthenticated,
}

export default authService
