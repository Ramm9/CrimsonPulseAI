import { useEffect, useState } from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Mail,
  RefreshCw,
} from 'lucide-react'
import { authService } from '@/services/authService'
import { cn } from '@/utils/cn'

type ForgotStep = 'email' | 'otp' | 'reset'

interface ForgotPasswordFormProps {
  initialEmail?: string
  onBackToLogin: () => void
  onResetComplete: (email: string, successMessage: string) => void
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function ForgotPasswordForm({
  initialEmail = '',
  onBackToLogin,
  onResetComplete,
}: ForgotPasswordFormProps) {
  const [step, setStep] = useState<ForgotStep>('email')
  const [email, setEmail] = useState(initialEmail.trim())
  const [otp, setOtp] = useState('')
  const [resetToken, setResetToken] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showNewPassword, setShowNewPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)

  const [isLoading, setIsLoading] = useState(false)
  const [isResending, setIsResending] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [infoMsg, setInfoMsg] = useState<string | null>(null)
  const [cooldownSeconds, setCooldownSeconds] = useState(0)
  const [expiresInMinutes, setExpiresInMinutes] = useState(10)

  useEffect(() => {
    if (cooldownSeconds <= 0) return
    const timer = window.setInterval(() => {
      setCooldownSeconds((prev) => (prev <= 1 ? 0 : prev - 1))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [cooldownSeconds])

  const handleRequestOtp = async (e: React.FormEvent) => {
    e.preventDefault()
    const normalized = email.trim().toLowerCase()
    if (!EMAIL_PATTERN.test(normalized)) {
      setErrorMsg('Enter a valid registered email address.')
      return
    }

    setIsLoading(true)
    setErrorMsg(null)
    setInfoMsg(null)

    try {
      const res = await authService.requestPasswordResetOtp(normalized)
      setEmail(normalized)
      setOtp('')
      setResetToken('')
      setExpiresInMinutes(res.expiresInMinutes || 10)
      setCooldownSeconds(res.cooldownSeconds || 60)
      setInfoMsg(res.message)
      setStep('otp')
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to send verification code.')
    } finally {
      setIsLoading(false)
    }
  }

  const handleResendOtp = async () => {
    if (cooldownSeconds > 0 || isResending || isLoading) return
    setIsResending(true)
    setErrorMsg(null)

    try {
      const res = await authService.requestPasswordResetOtp(email)
      setOtp('')
      setResetToken('')
      setExpiresInMinutes(res.expiresInMinutes || 10)
      setCooldownSeconds(res.cooldownSeconds || 60)
      setInfoMsg(res.message)
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to resend verification code.')
    } finally {
      setIsResending(false)
    }
  }

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault()
    if (otp.length !== 6) {
      setErrorMsg('Enter the 6-digit verification code sent to your email.')
      return
    }

    setIsLoading(true)
    setErrorMsg(null)

    try {
      const res = await authService.verifyPasswordResetOtp(email, otp)
      setResetToken(res.resetToken)
      setOtp('')
      setInfoMsg(res.message || 'Verification code confirmed. Set your new password below.')
      setStep('reset')
    } catch (err: any) {
      setErrorMsg(err?.message || 'Invalid or expired verification code.')
    } finally {
      setIsLoading(false)
    }
  }

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault()
    if (newPassword.length < 8) {
      setErrorMsg('New password must be at least 8 characters long.')
      return
    }
    if (newPassword !== confirmPassword) {
      setErrorMsg('New password and confirm password do not match.')
      return
    }

    setIsLoading(true)
    setErrorMsg(null)

    try {
      const res = await authService.resetPasswordWithOtp({
        email,
        resetToken,
        newPassword,
        confirmPassword,
      })
      setResetToken('')
      setNewPassword('')
      setConfirmPassword('')
      onResetComplete(email, res.message)
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to update password. Please verify a new code if expired.')
    } finally {
      setIsLoading(false)
    }
  }

  return (
    <div>
      <div className="text-center lg:text-left">
        <button
          type="button"
          onClick={onBackToLogin}
          className="mb-4 inline-flex items-center gap-1.5 text-xs font-medium text-cp-text-secondary hover:text-cp-text transition-colors"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Sign in
        </button>

        <h1 className="text-2xl font-bold text-cp-text">
          {step === 'email' && 'Reset your password'}
          {step === 'otp' && 'Verify your email'}
          {step === 'reset' && 'Create a new password'}
        </h1>
        <p className="mt-2 text-sm text-cp-text-secondary">
          {step === 'email' &&
            'Enter your registered email address and we will send a 6-digit verification code.'}
          {step === 'otp' &&
            `Enter the 6-digit verification code for ${email}. Codes expire in ${expiresInMinutes} minutes.`}
          {step === 'reset' &&
            `Set a strong new password for ${email}.`}
        </p>
      </div>

      {/* Step indicator */}
      <div className="mt-5 flex items-center gap-2 text-xs text-cp-text-secondary">
        <span
          className={cn(
            'rounded-full px-2.5 py-0.5 font-medium',
            step === 'email'
              ? 'bg-cp-crimson/20 text-cp-crimson border border-cp-crimson/40'
              : 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30',
          )}
        >
          1. Email
        </span>
        <span className="h-px flex-1 bg-cp-border" />
        <span
          className={cn(
            'rounded-full px-2.5 py-0.5 font-medium',
            step === 'otp'
              ? 'bg-cp-crimson/20 text-cp-crimson border border-cp-crimson/40'
              : step === 'reset'
                ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                : 'bg-cp-card text-cp-text-secondary border border-cp-border',
          )}
        >
          2. OTP
        </span>
        <span className="h-px flex-1 bg-cp-border" />
        <span
          className={cn(
            'rounded-full px-2.5 py-0.5 font-medium',
            step === 'reset'
              ? 'bg-cp-crimson/20 text-cp-crimson border border-cp-crimson/40'
              : 'bg-cp-card text-cp-text-secondary border border-cp-border',
          )}
        >
          3. Password
        </span>
      </div>

      {infoMsg && !errorMsg && (
        <div className="mt-5 flex items-start gap-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-sm text-emerald-300">
          <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-400" />
          <div className="flex-1 leading-snug">{infoMsg}</div>
        </div>
      )}

      {errorMsg && (
        <div className="mt-5 flex items-start gap-3 rounded-lg border border-red-500/30 bg-red-500/10 p-3.5 text-sm text-red-400">
          <AlertTriangle className="h-5 w-5 shrink-0 text-red-400" />
          <div className="flex-1 leading-snug">{errorMsg}</div>
        </div>
      )}

      {step === 'email' && (
        <form onSubmit={handleRequestOtp} className="mt-6 space-y-5">
          <div>
            <label htmlFor="forgot-email" className="mb-1.5 block text-sm font-medium text-cp-text">
              Registered Email
            </label>
            <div className="relative">
              <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-cp-text-secondary" />
              <input
                id="forgot-email"
                type="email"
                autoComplete="email"
                autoFocus
                required
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value)
                  if (errorMsg) setErrorMsg(null)
                }}
                placeholder="you@company.com"
                className="w-full rounded-lg border border-cp-border bg-cp-card py-2.5 pl-10 pr-4 text-sm text-cp-text placeholder:text-cp-text-secondary/50 outline-none transition-all focus:border-cp-crimson/50 focus:ring-2 focus:ring-cp-crimson/40"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={isLoading}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-cp-crimson py-2.5 text-sm font-semibold text-white shadow-lg shadow-cp-crimson/25 transition-all hover:bg-cp-red hover:shadow-xl hover:shadow-cp-crimson/30 disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {isLoading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Sending Verification Code…
              </>
            ) : (
              'Send Verification Code'
            )}
          </button>
        </form>
      )}

      {step === 'otp' && (
        <form onSubmit={handleVerifyOtp} className="mt-6 space-y-5">
          <div>
            <label htmlFor="forgot-otp" className="mb-1.5 block text-sm font-medium text-cp-text">
              6-Digit Verification Code
            </label>
            <input
              id="forgot-otp"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              autoFocus
              maxLength={6}
              required
              value={otp}
              onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="000000"
              className="w-full rounded-lg border border-cp-border bg-cp-card px-4 py-3 text-center font-mono text-xl font-bold tracking-[0.45em] text-cp-text placeholder:text-cp-text-secondary/40 outline-none transition-all focus:border-cp-crimson/50 focus:ring-2 focus:ring-cp-crimson/40"
            />
            <p className="mt-1.5 text-xs text-cp-text-secondary">
              This verification code can only be used once.
            </p>
          </div>

          <button
            type="submit"
            disabled={isLoading || otp.length !== 6}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-cp-crimson py-2.5 text-sm font-semibold text-white shadow-lg shadow-cp-crimson/25 transition-all hover:bg-cp-red hover:shadow-xl hover:shadow-cp-crimson/30 disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {isLoading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Verifying Code…
              </>
            ) : (
              'Verify Code'
            )}
          </button>

          <div className="flex items-center justify-between text-xs text-cp-text-secondary">
            <button
              type="button"
              onClick={() => {
                setErrorMsg(null)
                setInfoMsg(null)
                setOtp('')
                setResetToken('')
                setStep('email')
              }}
              className="hover:text-cp-text transition-colors"
            >
              Change email
            </button>

            <button
              type="button"
              disabled={cooldownSeconds > 0 || isResending}
              onClick={handleResendOtp}
              className="inline-flex items-center gap-1.5 font-medium text-cp-crimson hover:text-cp-red disabled:text-cp-text-secondary/60 disabled:cursor-not-allowed transition-colors"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', isResending && 'animate-spin')} />
              {cooldownSeconds > 0 ? `Resend code in ${cooldownSeconds}s` : 'Resend code'}
            </button>
          </div>
        </form>
      )}

      {step === 'reset' && (
        <form onSubmit={handleResetPassword} className="mt-6 space-y-5">
          <div>
            <label htmlFor="forgot-new-password" className="mb-1.5 block text-sm font-medium text-cp-text">
              New Password
            </label>
            <div className="relative">
              <KeyRound className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-cp-text-secondary" />
              <input
                id="forgot-new-password"
                type={showNewPassword ? 'text' : 'password'}
                autoComplete="new-password"
                autoFocus
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Minimum 8 characters"
                className="w-full rounded-lg border border-cp-border bg-cp-card py-2.5 pl-10 pr-10 text-sm text-cp-text placeholder:text-cp-text-secondary/50 outline-none transition-all focus:border-cp-crimson/50 focus:ring-2 focus:ring-cp-crimson/40"
              />
              <button
                type="button"
                tabIndex={-1}
                onClick={() => setShowNewPassword((prev) => !prev)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-cp-text-secondary hover:text-cp-text"
              >
                {showNewPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <div>
            <label htmlFor="forgot-confirm-password" className="mb-1.5 block text-sm font-medium text-cp-text">
              Confirm Password
            </label>
            <div className="relative">
              <KeyRound className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-cp-text-secondary" />
              <input
                id="forgot-confirm-password"
                type={showConfirmPassword ? 'text' : 'password'}
                autoComplete="new-password"
                required
                minLength={8}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter your new password"
                className="w-full rounded-lg border border-cp-border bg-cp-card py-2.5 pl-10 pr-10 text-sm text-cp-text placeholder:text-cp-text-secondary/50 outline-none transition-all focus:border-cp-crimson/50 focus:ring-2 focus:ring-cp-crimson/40"
              />
              <button
                type="button"
                tabIndex={-1}
                onClick={() => setShowConfirmPassword((prev) => !prev)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-cp-text-secondary hover:text-cp-text"
              >
                {showConfirmPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={isLoading}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-cp-crimson py-2.5 text-sm font-semibold text-white shadow-lg shadow-cp-crimson/25 transition-all hover:bg-cp-red hover:shadow-xl hover:shadow-cp-crimson/30 disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {isLoading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Updating Password…
              </>
            ) : (
              'Update Password'
            )}
          </button>
        </form>
      )}
    </div>
  )
}
