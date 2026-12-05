import { Sparkles, ArrowRight, CheckCircle2, ShieldCheck, AlertTriangle, Database, WifiOff } from 'lucide-react'
import { motion } from 'framer-motion'
import { Link } from 'react-router-dom'
import { cn } from '@/utils/cn'
import type { Anomaly } from '@/types'
import type { AISignalPresentation } from '@/utils/dashboard'
import { Skeleton } from '@/components/shared/SkeletonLoader'

interface AISignalCardProps {
  anomaly?: Anomaly | null
  presentation?: AISignalPresentation
  className?: string
}

export function AISignalCard({ anomaly, presentation, className }: AISignalCardProps) {
  const effectiveMode = presentation?.mode ?? (anomaly ? 'anomaly' : 'nominal')
  const activeAnomaly = presentation?.anomaly ?? anomaly ?? null

  const isAnomaly = effectiveMode === 'anomaly' && activeAnomaly !== null
  const isCriticalOrAlert = isAnomaly || effectiveMode === 'critical'
  const isWarning = effectiveMode === 'warning'
  const isNoTelemetry = effectiveMode === 'no_telemetry' || effectiveMode === 'insufficient_data'
  const isError = effectiveMode === 'error'
  const isLoading = effectiveMode === 'loading'
  const isNominal = effectiveMode === 'nominal'

  const isLatencyMetric = activeAnomaly?.metric.toLowerCase().includes('latency')
  const unit = isLatencyMetric ? 'ms' : '%'

  const changePct =
    activeAnomaly && activeAnomaly.baselineValue > 0
      ? Math.round(((activeAnomaly.observedValue - activeAnomaly.baselineValue) / activeAnomaly.baselineValue) * 100)
      : null

  const targetLink = activeAnomaly?.relatedIncidentId
    ? `/incidents/${activeAnomaly.relatedIncidentId}`
    : '/anomalies'

  const leftBorderClass = isLoading
    ? 'border-l-2 border-l-cp-border'
    : isCriticalOrAlert || isError
      ? 'border-l-2 border-l-cp-crimson'
      : isWarning
        ? 'border-l-2 border-l-amber-500'
        : isNoTelemetry
          ? 'border-l-2 border-l-zinc-500'
          : 'border-l-2 border-l-emerald-500'

  const glowClass = isLoading
    ? 'bg-cp-elevated/10'
    : isCriticalOrAlert || isError
      ? 'bg-cp-crimson/5'
      : isWarning
        ? 'bg-amber-500/5'
        : isNoTelemetry
          ? 'bg-zinc-500/5'
          : 'bg-emerald-500/5'

  const iconBoxClass = isLoading
    ? 'bg-cp-elevated text-cp-text-secondary'
    : isCriticalOrAlert || isError
      ? 'bg-cp-crimson/10 text-cp-crimson'
      : isWarning
        ? 'bg-amber-500/10 text-amber-400'
        : isNoTelemetry
          ? 'bg-zinc-500/10 text-zinc-400'
          : 'bg-emerald-500/10 text-emerald-400'

  const dotColorClass = isLoading
    ? 'bg-cp-text-secondary'
    : isCriticalOrAlert || isError
      ? 'bg-cp-crimson'
      : isWarning
        ? 'bg-amber-400'
        : isNoTelemetry
          ? 'bg-zinc-400'
          : 'bg-emerald-400'

  const badgeTextClass = isLoading
    ? 'text-cp-text-secondary'
    : isCriticalOrAlert || isError
      ? 'text-cp-crimson'
      : isWarning
        ? 'text-amber-400'
        : isNoTelemetry
          ? 'text-zinc-400'
          : 'text-emerald-400'

  const renderIcon = () => {
    if (isLoading) return <Sparkles size={16} className="animate-pulse" />
    if (isError) return <WifiOff size={16} />
    if (isNoTelemetry) return <Database size={16} />
    if (isWarning || effectiveMode === 'critical') return <AlertTriangle size={16} />
    if (isAnomaly) return <Sparkles size={16} />
    return <ShieldCheck size={16} />
  }

  return (
    <div
      className={cn(
        'relative overflow-hidden rounded-xl border border-cp-border bg-cp-card',
        leftBorderClass,
        className
      )}
    >
      {/* Subtle glow at top */}
      <div
        className={cn(
          'absolute -top-24 left-1/2 h-32 w-64 -translate-x-1/2 rounded-full blur-3xl',
          glowClass
        )}
      />

      <div className="relative p-5 h-full flex flex-col">
        {/* Header */}
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className={cn('flex h-8 w-8 items-center justify-center rounded-lg', iconBoxClass)}>
              {renderIcon()}
            </div>
            <div>
              <span className="text-sm font-semibold text-cp-text">AI Signal</span>
              <p className="text-[10px] font-mono text-cp-text-secondary truncate max-w-[170px]">
                {presentation?.subtitleText || (activeAnomaly ? (activeAnomaly.modelVersion || 'Rule-Based Engine') : 'Continuous Monitoring')}
              </p>
            </div>
          </div>

          {/* Status badge */}
          <div className="flex items-center gap-2">
            <span className="relative flex h-2 w-2">
              {(isNominal || isCriticalOrAlert || isWarning || isLoading) && (
                <span
                  className={cn(
                    'absolute inline-flex h-full w-full animate-ping rounded-full opacity-75',
                    dotColorClass
                  )}
                />
              )}
              <span className={cn('relative inline-flex h-2 w-2 rounded-full', dotColorClass)} />
            </span>
            <span className={cn('text-[11px] font-medium uppercase tracking-wider', badgeTextClass)}>
              {presentation?.badgeText || (activeAnomaly ? activeAnomaly.severity || 'Active' : 'Nominal')}
            </span>
          </div>
        </div>

        {isLoading ? (
          <div className="flex-1 flex flex-col justify-between space-y-4 py-1" data-testid="ai-signal-loading">
            <div className="space-y-2.5">
              <Skeleton className="h-4 w-4/5" />
              <Skeleton className="h-3 w-full" />
              <Skeleton className="h-3 w-3/4" />
            </div>
            <div className="space-y-2">
              <Skeleton className="h-10 w-full rounded-lg" />
              <Skeleton className="h-9 w-full rounded-lg" />
            </div>
            <Skeleton className="h-9 w-full rounded-lg" />
          </div>
        ) : isAnomaly && activeAnomaly ? (
          <div className="flex-1 flex flex-col justify-between">
            <div>
              {/* Signal description */}
              <p className="mb-4 text-sm leading-relaxed text-cp-text font-medium">
                {activeAnomaly.description || `${activeAnomaly.endpoint || 'Endpoint'} deviated from baseline.`}
              </p>

              {/* Evidence */}
              <div className="mb-5 space-y-2.5">
                <p className="text-[11px] font-medium uppercase tracking-wider text-cp-text-secondary">
                  Evidence & Supporting Telemetry
                </p>

                <motion.div
                  initial={{ opacity: 0, x: -4 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ delay: 0.1, duration: 0.25 }}
                  className="flex items-center justify-between rounded-lg bg-cp-secondary/80 px-3 py-2.5"
                >
                  <div className="flex items-center gap-2">
                    <div
                      className={cn(
                        'h-1.5 w-1.5 rounded-full',
                        activeAnomaly.severity === 'critical' ? 'bg-cp-critical' : 'bg-cp-warning'
                      )}
                    />
                    <span className="text-xs text-cp-text-secondary">{activeAnomaly.metric}:</span>
                  </div>
                  <div className="text-xs">
                    <span className="font-mono text-cp-text-secondary">
                      {activeAnomaly.baselineValue}
                      {unit}
                    </span>
                    <span className="mx-1.5 text-cp-text-secondary">→</span>
                    <span
                      className={cn(
                        'font-mono font-medium',
                        activeAnomaly.severity === 'critical' ? 'text-cp-critical' : 'text-cp-warning'
                      )}
                    >
                      {activeAnomaly.observedValue}
                      {unit}
                    </span>
                    {changePct !== null && (
                      <span className="ml-1.5 text-[11px] font-mono text-cp-crimson">
                        ({changePct > 0 ? `+${changePct}%` : `${changePct}%`})
                      </span>
                    )}
                  </div>
                </motion.div>

                <motion.div
                  initial={{ opacity: 0, x: -4 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ delay: 0.2, duration: 0.25 }}
                  className="flex items-center justify-between rounded-lg bg-cp-secondary/80 px-3 py-2"
                >
                  <span className="text-xs text-cp-text-secondary">Affected Route:</span>
                  <span className="font-mono text-xs text-cp-text truncate max-w-[200px]">
                    {activeAnomaly.method ? `[${activeAnomaly.method}] ` : ''}
                    {activeAnomaly.endpoint}
                  </span>
                </motion.div>
              </div>
            </div>

            <Link
              to={targetLink}
              className="group/btn flex w-full items-center justify-center gap-2 rounded-lg border border-cp-crimson/30 bg-cp-crimson/10 px-4 py-2.5 text-sm font-medium text-cp-crimson transition-all hover:bg-cp-crimson/20 hover:border-cp-crimson/50"
            >
              {activeAnomaly.relatedIncidentId ? 'Inspect Incident' : 'View Anomaly Details'}
              <ArrowRight size={14} className="transition-transform group-hover/btn:translate-x-0.5" />
            </Link>
          </div>
        ) : isWarning || effectiveMode === 'critical' ? (
          <div className="flex-1 flex flex-col justify-between py-1">
            <div className="mb-5 space-y-2.5">
              <div
                className={cn(
                  'flex items-center gap-2',
                  effectiveMode === 'critical' ? 'text-cp-crimson' : 'text-amber-400'
                )}
              >
                <AlertTriangle size={16} className="shrink-0" />
                <span className="text-sm font-medium">{presentation?.headline}</span>
              </div>
              <p className="text-xs text-cp-text-secondary leading-relaxed">
                {presentation?.explanation}
              </p>
              {presentation?.thresholdContext && (
                <div className="rounded-lg bg-cp-secondary/80 px-3 py-2 text-[11px] font-mono text-cp-text-secondary">
                  {presentation.thresholdContext}
                </div>
              )}
            </div>

            <div className="flex items-center gap-2">
              <Link
                to="/anomalies"
                className={cn(
                  'group/btn flex flex-1 items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-all',
                  effectiveMode === 'critical'
                    ? 'border-cp-crimson/30 bg-cp-crimson/10 text-cp-crimson hover:bg-cp-crimson/20'
                    : 'border-amber-500/30 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20'
                )}
              >
                Review Anomalies
                <ArrowRight size={12} className="transition-transform group-hover/btn:translate-x-0.5" />
              </Link>
              {(presentation?.openIncidents ?? 0) > 0 && (
                <Link
                  to="/incidents"
                  className="inline-flex items-center justify-center rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-xs font-medium text-cp-text-secondary hover:bg-cp-elevated hover:text-cp-text transition-colors"
                >
                  Incidents ({presentation?.openIncidents})
                </Link>
              )}
            </div>
          </div>
        ) : isNoTelemetry || isError ? (
          <div className="flex-1 flex flex-col justify-between py-2">
            <div className="mb-6 space-y-2">
              <div className={cn('flex items-center gap-2', isError ? 'text-cp-crimson' : 'text-zinc-300')}>
                {isError ? <WifiOff size={16} /> : <Database size={16} />}
                <span className="text-sm font-medium">{presentation?.headline || 'No Telemetry Available'}</span>
              </div>
              <p className="text-xs text-cp-text-secondary leading-relaxed">
                {presentation?.explanation}
              </p>
              {presentation?.thresholdContext && (
                <p className="text-[11px] font-mono text-cp-text-secondary/80">
                  {presentation.thresholdContext}
                </p>
              )}
            </div>

            <Link
              to={isError ? '/integrations' : '/anomalies'}
              className="group/btn flex w-full items-center justify-center gap-2 rounded-lg border border-cp-border bg-cp-secondary px-4 py-2 text-xs font-medium text-cp-text-secondary transition-all hover:bg-cp-elevated hover:text-cp-text"
            >
              {isError ? 'Check Backend & SDK Integrations' : 'View Detection History'}
              <ArrowRight size={12} className="transition-transform group-hover/btn:translate-x-0.5" />
            </Link>
          </div>
        ) : (
          <div className="flex-1 flex flex-col justify-between py-2">
            <div className="mb-6 space-y-2">
              <div className="flex items-center gap-2 text-emerald-400">
                <CheckCircle2 size={16} />
                <span className="text-sm font-medium">{presentation?.headline || 'All Baselines Healthy'}</span>
              </div>
              <p className="text-xs text-cp-text-secondary leading-relaxed">
                {presentation?.explanation ||
                  'No active performance anomalies or error rate deviations detected in the selected project scope and environment.'}
              </p>
            </div>

            <Link
              to="/anomalies"
              className="group/btn flex w-full items-center justify-center gap-2 rounded-lg border border-cp-border bg-cp-secondary px-4 py-2 text-xs font-medium text-cp-text-secondary transition-all hover:bg-cp-elevated hover:text-cp-text"
            >
              View Detection History
              <ArrowRight size={12} className="transition-transform group-hover/btn:translate-x-0.5" />
            </Link>
          </div>
        )}
      </div>
    </div>
  )
}
