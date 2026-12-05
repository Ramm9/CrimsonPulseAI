import { useMemo, useState } from 'react'
import {
  Sparkles,
  Copy,
  Check,
  Code2,
  Activity,
  FileText,
  ChevronDown,
  ChevronUp,
  BookOpen,
  AlertTriangle,
} from 'lucide-react'
import type { AIMessage } from '@/types'
import { MarkdownRenderer } from '@/components/shared/MarkdownRenderer'
import {
  countEvidenceBreakdown,
  parseCitationDetails,
  type ParsedCitation,
} from '@/utils/investigator'

interface ChatMessageBubbleProps {
  message: AIMessage
  onOpenEvidence?: () => void
  onInspectCitation?: (citation: ParsedCitation) => void
}

function formatResponseModeLabel(mode?: string): string | null {
  if (!mode) return null
  const labels: Record<string, string> = {
    simple_factual: 'Direct Answer',
    conceptual: 'Explanation',
    incident_investigation: 'Investigation',
    metrics_or_status: 'Metrics',
    source_code: 'Code Trace',
    root_cause: 'Root Cause Analysis',
    remediation: 'Remediation',
    follow_up: 'Follow-Up',
  }
  return labels[mode] || mode.replace(/_/g, ' ')
}

export function ChatMessageBubble({
  message,
  onOpenEvidence,
  onInspectCitation,
}: ChatMessageBubbleProps) {
  const [copied, setCopied] = useState(false)
  const [showAllRefs, setShowAllRefs] = useState(false)

  const isAssistant = message.role === 'assistant'
  const refs = Array.isArray(message.evidenceRefs) ? message.evidenceRefs : []
  const breakdown = useMemo(() => countEvidenceBreakdown(refs), [refs])
  const parsedRefs = useMemo(
    () => refs.map((ref, idx) => parseCitationDetails(ref, idx)),
    [refs],
  )

  const maxCollapsedRefs = 5
  const visibleRefs = showAllRefs ? parsedRefs : parsedRefs.slice(0, maxCollapsedRefs)
  const hiddenRefsCount = Math.max(0, parsedRefs.length - maxCollapsedRefs)

  const responseModeLabel = formatResponseModeLabel(message.retrievalMetadata?.responseMode)

  const handleCopyResponse = async () => {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(message.content)
      } else {
        const el = document.createElement('textarea')
        el.value = message.content
        el.style.position = 'fixed'
        el.style.opacity = '0'
        document.body.appendChild(el)
        el.focus()
        el.select()
        document.execCommand('copy')
        document.body.removeChild(el)
      }
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // Ignore clipboard permission errors
    }
  }

  const handleCitationClick = (citation: ParsedCitation) => {
    if (onInspectCitation) {
      onInspectCitation(citation)
    } else if (onOpenEvidence) {
      onOpenEvidence()
    }
  }

  if (!isAssistant) {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] sm:max-w-[75%] space-y-1">
          <div className="rounded-2xl rounded-br-sm bg-purple-600 px-4 py-2.5 text-[13px] leading-relaxed text-white">
            <div className="whitespace-pre-wrap break-words font-sans">{message.content}</div>
          </div>
          <div className="flex justify-end px-1 text-[10px] font-mono text-cp-text-secondary">
            <span>{new Date(message.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
          </div>
        </div>
      </div>
    )
  }

  const breakdownParts: string[] = []
  if (breakdown.ragChunks > 0) {
    breakdownParts.push(`${breakdown.ragChunks} retrieved chunk${breakdown.ragChunks === 1 ? '' : 's'}`)
  }
  if (breakdown.telemetryEvents > 0) {
    breakdownParts.push(`${breakdown.telemetryEvents} telemetry`)
  }
  if (breakdown.anomalies > 0) {
    breakdownParts.push(`${breakdown.anomalies} anomal${breakdown.anomalies === 1 ? 'y' : 'ies'}`)
  }
  if (breakdown.other > 0) {
    breakdownParts.push(`${breakdown.other} ref${breakdown.other === 1 ? '' : 's'}`)
  }

  return (
    <div className="flex items-start gap-2.5 sm:gap-3 justify-start">
      {/* Assistant Avatar */}
      <div
        aria-hidden="true"
        className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-purple-500/30 bg-purple-500/15 text-purple-400"
      >
        <Sparkles className="h-3.5 w-3.5" />
      </div>

      {/* Assistant Response Container */}
      <div className="min-w-0 flex-1 max-w-[calc(100%-2.5rem)] rounded-2xl rounded-tl-sm border border-cp-border bg-cp-card px-4 py-3.5 sm:px-5 sm:py-4">
        {/* Response Header Bar */}
        <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-cp-border/50 pb-2">
          <div className="flex flex-wrap items-center gap-2 min-w-0 text-[11px] font-mono text-cp-text-secondary">
            <span className="font-sans font-semibold text-cp-text">CrimsonPulse AI</span>
            {message.modelUsed && (
              <>
                <span className="text-cp-border">•</span>
                <span className="truncate">{message.modelUsed}</span>
              </>
            )}
            {responseModeLabel && (
              <span className="rounded border border-cp-border bg-cp-secondary px-1.5 py-0.5 text-[10px] font-sans text-cp-text-secondary">
                {responseModeLabel}
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={handleCopyResponse}
            aria-label="Copy AI response"
            className="inline-flex items-center gap-1 rounded-md border border-transparent px-2 py-1 text-[11px] font-medium text-cp-text-secondary transition-colors hover:border-cp-border hover:bg-cp-elevated hover:text-cp-text shrink-0"
          >
            {copied ? (
              <>
                <Check className="h-3 w-3 text-cp-healthy" />
                <span className="text-cp-healthy">Copied</span>
              </>
            ) : (
              <>
                <Copy className="h-3 w-3" />
                <span>Copy</span>
              </>
            )}
          </button>
        </div>

        {/* Markdown Body */}
        <div className="min-w-0 overflow-hidden">
          <MarkdownRenderer content={message.content} />
        </div>

        {/* Evidence Citations & Source References */}
        {parsedRefs.length > 0 && (
          <div className="mt-3.5 border-t border-cp-border/60 pt-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-cp-text-secondary">
                  <FileText className="h-3 w-3 text-purple-400" />
                  Source References ({breakdown.total})
                </span>
                {breakdownParts.length > 0 && (
                  <span className="text-[10px] font-mono text-cp-text-secondary/90">
                    {breakdownParts.join(' · ')}
                  </span>
                )}
              </div>
              {onOpenEvidence && (
                <button
                  type="button"
                  onClick={onOpenEvidence}
                  className="text-[11px] font-medium text-purple-400 hover:underline shrink-0"
                >
                  Inspect Evidence & Sources →
                </button>
              )}
            </div>

            <div className="flex flex-wrap gap-1.5">
              {visibleRefs.map((citation) => (
                <button
                  key={`${message.id}_${citation.key}`}
                  type="button"
                  onClick={() => handleCitationClick(citation)}
                  title={`${citation.categoryLabel} — ${citation.subtitle}${
                    typeof citation.similarityPct === 'number'
                      ? ` (${citation.similarityPct}% vector match · ${citation.similarityTier})`
                      : ''
                  }`}
                  className="inline-flex items-center gap-1.5 rounded-md border border-cp-border bg-cp-secondary px-2 py-1 text-[11px] font-mono text-cp-text-secondary transition-colors hover:border-purple-500/50 hover:bg-cp-elevated hover:text-cp-text text-left max-w-full"
                >
                  {citation.category === 'anomaly' ? (
                    <AlertTriangle className="h-3 w-3 shrink-0 text-amber-400" />
                  ) : citation.category === 'telemetry' ? (
                    <Activity className="h-3 w-3 shrink-0 text-cp-healthy" />
                  ) : citation.category === 'documentation' ? (
                    <BookOpen className="h-3 w-3 shrink-0 text-blue-400" />
                  ) : (
                    <Code2 className="h-3 w-3 shrink-0 text-purple-400" />
                  )}
                  <span className="truncate max-w-[230px] sm:max-w-[280px] text-cp-text">
                    {citation.label}
                  </span>
                  {citation.docTypeLabel && (
                    <span className="hidden sm:inline text-[9px] text-cp-text-secondary font-sans">
                      {citation.docTypeLabel}
                    </span>
                  )}
                  {typeof citation.similarityPct === 'number' && (
                    <span className="rounded bg-purple-500/15 px-1 py-0.2 text-[10px] text-purple-300 shrink-0">
                      {citation.similarityPct}%
                    </span>
                  )}
                </button>
              ))}

              {hiddenRefsCount > 0 && (
                <button
                  type="button"
                  onClick={() => setShowAllRefs((prev) => !prev)}
                  className="inline-flex items-center gap-1 rounded-md border border-cp-border bg-cp-secondary px-2 py-1 text-[11px] font-mono text-cp-text-secondary hover:bg-cp-elevated hover:text-cp-text transition-colors"
                >
                  {showAllRefs ? (
                    <>
                      Show less
                      <ChevronUp className="h-3 w-3" />
                    </>
                  ) : (
                    <>
                      +{hiddenRefsCount} more
                      <ChevronDown className="h-3 w-3" />
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
        )}

        {/* Footer Metadata */}
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-cp-text-secondary">
          <div className="flex flex-wrap items-center gap-2">
            {typeof message.tokenUsage?.totalTokens === 'number' && (
              <span>{message.tokenUsage.totalTokens} tokens</span>
            )}
            {message.retrievalMetadata?.fallbackUsed && (
              <span className="rounded border border-cp-border bg-cp-secondary px-1.5 py-0.5 text-[10px]">
                fallback model
              </span>
            )}
          </div>
          <span className="ml-auto">
            {new Date(message.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </span>
        </div>
      </div>
    </div>
  )
}
export default ChatMessageBubble
