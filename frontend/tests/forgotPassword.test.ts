import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const frontendRoot = path.resolve(import.meta.dirname, '..')

function readSrc(relPath: string): string {
  return readFileSync(path.join(frontendRoot, 'src', relPath), 'utf8')
}

describe('Forgot Password with Email OTP Frontend Integration', () => {
  it('registers forgot-password as a public route in apiClient without stale bearer retry loops', () => {
    const api = readSrc('services/api.ts')
    assert.equal(api.includes("'/auth/forgot-password'"), true)
    assert.equal(api.includes('isPublicAuthRoute'), true)
  })

  it('exposes forgot-password request, OTP verify, and reset endpoints in authService while keeping changePassword intact', () => {
    const authSvc = readSrc('services/authService.ts')
    assert.equal(authSvc.includes('/auth/forgot-password/request-otp/'), true)
    assert.equal(authSvc.includes('/auth/forgot-password/verify-otp/'), true)
    assert.equal(authSvc.includes('/auth/forgot-password/reset-password/'), true)
    assert.equal(authSvc.includes('requestPasswordResetOtp'), true)
    assert.equal(authSvc.includes('verifyPasswordResetOtp'), true)
    assert.equal(authSvc.includes('resetPasswordWithOtp'), true)
    assert.equal(authSvc.includes('/auth/change-password/'), true)
  })

  it('wires interactive ForgotPasswordForm inside LoginPage without dead anchor links', () => {
    const loginPage = readSrc('pages/LoginPage.tsx')
    assert.equal(loginPage.includes('href="#"'), false)
    assert.equal(loginPage.includes('ForgotPasswordForm'), true)
    assert.equal(loginPage.includes('setIsForgotPassword(true)'), true)
    assert.equal(loginPage.includes('Forgot password?'), true)
  })

  it('implements 3-step email -> 6-digit OTP -> new/confirm password UI with cooldown, stays on email step when unknown, and avoids localStorage OTP persistence', () => {
    const forgotForm = readSrc('components/auth/ForgotPasswordForm.tsx')
    assert.equal(forgotForm.includes("useState<ForgotStep>('email')"), true)
    assert.equal(forgotForm.includes("setStep('otp')"), true)
    assert.equal(forgotForm.includes("setStep('reset')"), true)
    assert.equal(forgotForm.includes('setErrorMsg(err?.message'), true)
    assert.equal(forgotForm.includes('maxLength={6}'), true)
    assert.equal(forgotForm.includes('New Password'), true)
    assert.equal(forgotForm.includes('Confirm Password'), true)
    assert.equal(forgotForm.includes('Resend code in'), true)
    assert.equal(forgotForm.includes('localStorage'), false)
    assert.equal(forgotForm.includes('console.log'), false)
  })

  it('preserves SettingsPage Change Password workflow without OTP prompts', () => {
    const settingsPage = readSrc('pages/SettingsPage.tsx')
    assert.equal(settingsPage.includes('authService.changePassword(oldPassword, newPassword)'), true)
    assert.equal(settingsPage.includes('forgot-password'), false)
    assert.equal(settingsPage.includes('requestPasswordResetOtp'), false)
  })
})
