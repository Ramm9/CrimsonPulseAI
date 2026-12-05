import { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import { useSearchParams, useLocation, Link } from 'react-router-dom'
import {
  Send,
  AlertTriangle,
  Sparkles,
  Loader2,
  RotateCcw,
  PanelLeftOpen,
  Layers,
  Cpu,
  BookOpen,
  ExternalLink,
  Search,
  RefreshCw,
  MessageSquarePlus,
  X,
  ArrowDown,
  Clock,
} from 'lucide-react'
import { incidentService } from '@/services/incidentService'
import { aiService } from '@/services/aiService'
import { isDemoModeActive } from '@/services/api'
import type {
  Incident,
  AIMessage,
  EvidenceCard,
  DebugChecklistItem,
  AIHypothesis,
  RAGSourceRef,
  RAGIndexedSource,
  RAGStatusSummary,
} from '@/types'
import { SeverityBadge } from '@/components/shared/SeverityBadge'
import { StatusBadge } from '@/components/shared/StatusBadge'
import { MethodBadge } from '@/components/shared/MethodBadge'
import { Modal } from '@/components/shared/Modal'
import { IncidentHistorySidebar } from '@/components/investigator/IncidentHistorySidebar'
import { ChatMessageBubble } from '@/components/investigator/ChatMessageBubble'
import {
  InvestigationContextDrawer,
  type EvidenceFilterType,
  type ContextDrawerTab,
} from '@/components/investigator/InvestigationContextDrawer'
import { formatTimestampCompact, type ParsedCitation } from '@/utils/investigator'
import { formatRelativeTime } from '@/utils/helpers'
import { useAppStore } from '@/store/appStore'
import { cn } from '@/utils/cn'

export function AIInvestigatorPage() {
  const [searchParams] = useSearchParams()
  const location = useLocation()
  const currentProject = useAppStore((s) => s.currentProject)
  const currentEnvironment = useAppStore((s) => s.currentEnvironment)
  const addToast = useAppStore((s) => s.addToast)
  const isDemo = isDemoModeActive()

  // Core Backend State (strictly isolated per incident)
  const [incidents, setIncidents] = useState<Incident[]>([])
  const [selectedIncident, setSelectedIncident] = useState<Incident | null>(null)
  const [incidentDetail, setIncidentDetail] = useState<Incident | null>(null)
  const [investigationId, setInvestigationId] = useState<string | null>(null)
  const [messages, setMessages] = useState<AIMessage[]>([])
  const [evidenceCards, setEvidenceCards] = useState<EvidenceCard[]>([])
  const [hypotheses, setHypotheses] = useState<AIHypothesis[]>([])
  const [suggestedActions, setSuggestedActions] = useState<string[]>([])
  const [suggestedQuestions, setSuggestedQuestions] = useState<string[]>([])
  const [checklist, setChecklist] = useState<DebugChecklistItem[]>([])
  const [indexedSources, setIndexedSources] = useState<RAGIndexedSource[]>([])
  const [ragStatus, setRagStatus] = useState<RAGStatusSummary | null>(null)

  // Loading & Error States
  const [isLoadingIncidents, setIsLoadingIncidents] = useState(true)
  const [incidentsError, setIncidentsError] = useState<string | null>(null)
  const [isLoadingInvestigation, setIsLoadingInvestigation] = useState(false)
  const [investigationLoadError, setInvestigationLoadError] = useState<string | null>(null)
  const [isTyping, setIsTyping] = useState(false)
  const [chatError, setChatError] = useState<{
    message: string
    code?: string
    failedQuestion?: string
  } | null>(null)

  // Composer & Workspace UI State
  const [inputMessage, setInputMessage] = useState('')
  const [sidebarSearchQuery, setSidebarSearchQuery] = useState('')
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false)
  const [contextDrawerOpen, setContextDrawerOpen] = useState(false)
  const [activeContextTab, setActiveContextTab] = useState<ContextDrawerTab>('evidence')
  const [evidenceFilter, setEvidenceFilter] = useState<EvidenceFilterType>('all')
  const [selectedCitation, setSelectedCitation] = useState<ParsedCitation | null>(null)
  const [showJumpToLatest, setShowJumpToLatest] = useState(false)

  // New Investigation Modal State
  const [newModalOpen, setNewModalOpen] = useState(false)
  const [modalSearchQuery, setModalSearchQuery] = useState('')
  const [modalStatusFilter, setModalStatusFilter] = useState<'all' | 'open' | 'resolved'>('all')
  const [isRefreshingIncidents, setIsRefreshingIncidents] = useState(false)

  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const isNearBottomRef = useRef<boolean>(true)
  const activeIncidentRef = useRef<string | null>(null)
  const incidentsRef = useRef<Incident[]>([])
  const fetchSequenceRef = useRef<number>(0)

  useEffect(() => {
    incidentsRef.current = incidents
  }, [incidents])

  // Escape key dismisses active drawers
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (contextDrawerOpen) setContextDrawerOpen(false)
        if (mobileSidebarOpen) setMobileSidebarOpen(false)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [contextDrawerOpen, mobileSidebarOpen])

  // Auto-resize composer textarea cleanly
  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    const nextHeight = Math.min(Math.max(el.scrollHeight, 40), 160)
    el.style.height = `${nextHeight}px`
  }, [inputMessage])

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    messagesEndRef.current?.scrollIntoView({ behavior })
    isNearBottomRef.current = true
    setShowJumpToLatest(false)
  }, [])

  const handleChatScroll = () => {
    const el = scrollContainerRef.current
    if (!el) return
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    const nearBottom = distanceFromBottom < 120
    isNearBottomRef.current = nearBottom
    setShowJumpToLatest(!nearBottom && messages.length > 0)
  }

  // Respect user scroll position: only auto-scroll when near bottom
  useEffect(() => {
    if (isNearBottomRef.current) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
    }
  }, [messages.length, isTyping])

  const loadInvestigation = useCallback(
    async (incidentId: string, currentInc?: Incident) => {
      activeIncidentRef.current = incidentId
      setIsLoadingInvestigation(true)
      setInvestigationLoadError(null)
      setChatError(null)
      setSelectedCitation(null)
      setIncidentDetail(null)

      try {
        const [inv, liveIncDetail] = await Promise.all([
          aiService.getInvestigation(incidentId),
          incidentService.getIncident(incidentId).catch(() => null),
        ])
        if (activeIncidentRef.current !== incidentId) return

        if (liveIncDetail) {
          setIncidentDetail(liveIncDetail)
        }

        if (inv && inv.incidentId === incidentId) {
          setInvestigationId(inv.id)
          setMessages(inv.messages)
          setEvidenceCards(inv.evidenceCards)
          setHypotheses(inv.hypotheses || [])
          setSuggestedActions(inv.suggestedActions || [])
          setSuggestedQuestions(inv.suggestedQuestions || [])
          setChecklist(inv.debugChecklist)
          setIndexedSources(inv.indexedSources || [])
          setRagStatus(inv.ragStatus || null)
          isNearBottomRef.current = true
          setShowJumpToLatest(false)
        } else {
          setInvestigationId(null)
          const inc = currentInc || incidentsRef.current.find((i) => i.id === incidentId)
          setMessages([])
          setEvidenceCards([])
          setHypotheses([])
          setSuggestedActions([])
          setSuggestedQuestions([])
          setChecklist([])
          setIndexedSources([])
          setRagStatus(null)
          setInvestigationLoadError(
            inc
              ? `Unable to load AI investigation context for "${inc.title}" (${inc.method} ${inc.endpoint}). Check backend connectivity and retry.`
              : 'Unable to load AI investigation context. Check backend connectivity and retry.',
          )
        }
      } catch (err: any) {
        if (activeIncidentRef.current !== incidentId) return
        console.error('Failed to load investigation:', err)
        setInvestigationLoadError(
          err?.message || 'Failed to load investigation context from backend.',
        )
      } finally {
        if (activeIncidentRef.current === incidentId) {
          setIsLoadingInvestigation(false)
        }
      }
    },
    [],
  )

  const fetchIncidents = useCallback(
    async (preferredIncidentId?: string | null, isManualRefresh = false) => {
      const seqId = ++fetchSequenceRef.current
      if (isManualRefresh) {
        setIsRefreshingIncidents(true)
      } else {
        setIsLoadingIncidents(true)
        activeIncidentRef.current = null
      }
      setIncidentsError(null)

      try {
        const incList = await incidentService.getIncidents({
          projectId: currentProject || undefined,
          environment: currentEnvironment,
          throwOnError: true,
        })

        if (fetchSequenceRef.current !== seqId) return
        setIncidents(incList)

        if (incList.length > 0) {
          const targetId =
            preferredIncidentId ||
            searchParams.get('incident') ||
            (location.state as { incidentId?: string } | null)?.incidentId ||
            activeIncidentRef.current

          const matched = targetId ? incList.find((i) => i.id === targetId) : null
          const nextInc = matched || incList[0]

          setSelectedIncident(nextInc)
          if (!isManualRefresh || activeIncidentRef.current !== nextInc.id) {
            activeIncidentRef.current = nextInc.id
            await loadInvestigation(nextInc.id, nextInc)
          }
        } else {
          setSelectedIncident(null)
          setIncidentDetail(null)
          setInvestigationId(null)
          activeIncidentRef.current = null
          setMessages([])
          setEvidenceCards([])
          setHypotheses([])
          setSuggestedActions([])
          setSuggestedQuestions([])
          setChecklist([])
          setIndexedSources([])
          setRagStatus(null)
          setSelectedCitation(null)
          setInvestigationLoadError(null)
          setChatError(null)
        }
      } catch (err: any) {
        if (fetchSequenceRef.current !== seqId) return
        console.error('Failed to load incidents:', err)
        setIncidentsError(err?.message || 'Could not retrieve incidents from backend API.')
      } finally {
        if (fetchSequenceRef.current === seqId) {
          setIsLoadingIncidents(false)
          setIsRefreshingIncidents(false)
        }
      }
    },
    [currentProject, currentEnvironment, searchParams, location.state, loadInvestigation],
  )

  useEffect(() => {
    fetchIncidents()
  }, [fetchIncidents])

  const handleSelectIncident = async (inc: Incident) => {
    if (selectedIncident?.id === inc.id) {
      textareaRef.current?.focus()
      return
    }
    setSelectedIncident(inc)
    setIncidentDetail(null)
    setInvestigationId(null)
    setMessages([])
    setEvidenceCards([])
    setHypotheses([])
    setSuggestedActions([])
    setSuggestedQuestions([])
    setChecklist([])
    setIndexedSources([])
    setSelectedCitation(null)
    setInvestigationLoadError(null)
    setChatError(null)
    setInputMessage('')
    setIsTyping(false)
    setIsLoadingInvestigation(true)
    setShowJumpToLatest(false)
    isNearBottomRef.current = true
    await loadInvestigation(inc.id, inc)
    setTimeout(() => textareaRef.current?.focus(), 50)
  }

  const handleSendMessage = async (textToSend?: string) => {
    const text = (textToSend ?? inputMessage).trim()
    if (!text || !selectedIncident || isTyping) return

    const targetIncidentId = selectedIncident.id
    setChatError(null)
    setInvestigationLoadError(null)

    let activeInvId = investigationId
    if (!activeInvId) {
      try {
        const inv = await aiService.getInvestigation(targetIncidentId)
        if (activeIncidentRef.current !== targetIncidentId) return
        if (!inv) {
          addToast({
            type: 'error',
            title: 'Investigation Unavailable',
            message: 'Could not initialize investigation session for this incident.',
          })
          return
        }
        activeInvId = inv.id
        setInvestigationId(inv.id)
      } catch (err: any) {
        if (activeIncidentRef.current !== targetIncidentId) return
        addToast({
          type: 'error',
          title: 'Investigation Unavailable',
          message: err?.message || 'Could not initialize investigation session.',
        })
        return
      }
    }

    const tempMsgId = `local_usr_${Date.now()}`
    const userMsg: AIMessage = {
      id: tempMsgId,
      role: 'user',
      content: text,
      timestamp: new Date().toISOString(),
    }

    setMessages((prev) => [...prev, userMsg])
    if (!textToSend) {
      setInputMessage('')
    }
    setIsTyping(true)
    isNearBottomRef.current = true
    setTimeout(() => scrollToBottom('smooth'), 40)

    try {
      const aiMsg = await aiService.sendMessage(activeInvId, text)
      if (activeIncidentRef.current !== targetIncidentId) return
      setMessages((prev) => [...prev, aiMsg])
    } catch (err: any) {
      if (activeIncidentRef.current !== targetIncidentId) return
      // Roll back the unsaved local user bubble so retries do not create duplicate prompts
      setMessages((prev) => prev.filter((m) => m.id !== tempMsgId))
      setInputMessage(text)
      const msgText = err.message || 'Failed to get AI Investigator response.'
      setChatError({
        message: msgText,
        code: err.code,
        failedQuestion: text,
      })
      addToast({
        type: 'error',
        title: err.code === 'GEMINI_RATE_LIMITED' ? 'Gemini Rate Limit' : 'AI Response Error',
        message: msgText,
      })
    } finally {
      if (activeIncidentRef.current === targetIncidentId) {
        setIsTyping(false)
        if (isNearBottomRef.current) {
          setTimeout(() => scrollToBottom('smooth'), 40)
        }
      }
    }
  }

  const toggleChecklist = async (id: string) => {
    const target = checklist.find((item) => item.id === id)
    if (!target) return
    const nextCompleted = !target.completed
    setChecklist((prev) =>
      prev.map((item) => (item.id === id ? { ...item, completed: nextCompleted } : item)),
    )
    if (isDemo) return
    try {
      await aiService.toggleChecklistItem(id, nextCompleted)
    } catch (err: any) {
      setChecklist((prev) =>
        prev.map((item) => (item.id === id ? { ...item, completed: !nextCompleted } : item)),
      )
      addToast({
        type: 'error',
        title: 'Update Failed',
        message: err.message || 'Could not save checklist status.',
      })
    }
  }

  const filteredSidebarIncidents = useMemo(() => {
    const q = sidebarSearchQuery.trim().toLowerCase()
    if (!q) return incidents
    return incidents.filter(
      (inc) =>
        inc.title.toLowerCase().includes(q) ||
        inc.endpoint.toLowerCase().includes(q) ||
        inc.method.toLowerCase().includes(q) ||
        inc.severity.toLowerCase().includes(q) ||
        inc.status.toLowerCase().includes(q),
    )
  }, [incidents, sidebarSearchQuery])

  const filteredModalIncidents = useMemo(() => {
    const q = modalSearchQuery.trim().toLowerCase()
    return incidents.filter((inc) => {
      if (modalStatusFilter === 'open' && inc.status === 'resolved') return false
      if (modalStatusFilter === 'resolved' && inc.status !== 'resolved') return false
      if (!q) return true
      return (
        inc.title.toLowerCase().includes(q) ||
        inc.endpoint.toLowerCase().includes(q) ||
        inc.method.toLowerCase().includes(q) ||
        inc.severity.toLowerCase().includes(q)
      )
    })
  }, [incidents, modalSearchQuery, modalStatusFilter])

  const latestRagRefs = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i]
      if (m.role === 'assistant' && Array.isArray(m.evidenceRefs) && m.evidenceRefs.length > 0) {
        const structured = m.evidenceRefs.filter(
          (ref): ref is RAGSourceRef => typeof ref === 'object' && ref !== null,
        )
        if (structured.length > 0) {
          return structured
        }
      }
    }
    return []
  }, [messages])

  const openEvidenceDrawer = (tab: ContextDrawerTab = 'evidence') => {
    setActiveContextTab(tab)
    setContextDrawerOpen(true)
  }

  const handleInspectCitation = (citation: ParsedCitation) => {
    setSelectedCitation(citation)
    setActiveContextTab('evidence')
    setContextDrawerOpen(true)
  }

  return (
    <div className="flex h-[calc(100vh-3.5rem)] w-full overflow-hidden bg-cp-bg text-cp-text">
      {/* LEFT PANEL: Incident History Sidebar */}
      <IncidentHistorySidebar
        incidents={incidents}
        filteredIncidents={filteredSidebarIncidents}
        selectedIncidentId={selectedIncident?.id}
        searchQuery={sidebarSearchQuery}
        onSearchChange={setSidebarSearchQuery}
        onSelectIncident={handleSelectIncident}
        onNewInvestigation={() => {
          setModalSearchQuery('')
          setNewModalOpen(true)
        }}
        onCollapseDesktop={() => setSidebarCollapsed(true)}
        isLoadingIncidents={isLoadingIncidents}
        incidentsError={incidentsError}
        onRetryIncidents={() => fetchIncidents()}
        isCollapsedDesktop={sidebarCollapsed}
        mobileDrawerOpen={mobileSidebarOpen}
        onCloseMobileDrawer={() => setMobileSidebarOpen(false)}
        environmentLabel={currentEnvironment}
      />

      {/* RIGHT PANEL: Full AI Chat Workspace */}
      <section className="flex flex-1 flex-col min-w-0 h-full bg-cp-bg">
        {/* Chat Workspace Header */}
        <header className="flex items-start sm:items-center justify-between gap-3 border-b border-cp-border bg-cp-bg px-3.5 py-3 sm:px-6 shrink-0">
          <div className="flex items-start sm:items-center gap-2.5 min-w-0">
            {/* Mobile drawer toggle */}
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(true)}
              aria-label="Open incident history"
              className="inline-flex md:hidden items-center justify-center rounded-lg border border-cp-border bg-cp-secondary p-2 text-cp-text-secondary hover:bg-cp-elevated hover:text-cp-text transition-colors shrink-0 mt-0.5 sm:mt-0"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>

            {/* Desktop/tablet expand button when sidebar is collapsed */}
            {sidebarCollapsed && (
              <button
                type="button"
                onClick={() => setSidebarCollapsed(false)}
                aria-label="Expand incident history sidebar"
                title="Show Incident History"
                className="hidden md:inline-flex items-center justify-center rounded-lg border border-cp-border bg-cp-secondary p-2 text-cp-text-secondary hover:bg-cp-elevated hover:text-cp-text transition-colors shrink-0"
              >
                <PanelLeftOpen className="h-4 w-4" />
              </button>
            )}

            {selectedIncident ? (
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                  <h1 className="text-sm sm:text-base font-semibold tracking-tight text-cp-text break-words line-clamp-1">
                    {selectedIncident.title}
                  </h1>
                  <SeverityBadge severity={selectedIncident.severity} className="text-[10px] sm:text-[11px] shrink-0" />
                  <StatusBadge status={selectedIncident.status} className="text-[10px] sm:text-[11px] shrink-0" />
                </div>

                <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-cp-text-secondary min-w-0">
                  <div
                    className="flex items-center gap-1.5 font-mono min-w-0 max-w-full"
                    title={`${selectedIncident.method} ${selectedIncident.endpoint}`}
                  >
                    <MethodBadge method={selectedIncident.method} className="text-[10px] px-1.5 py-0 shrink-0" />
                    <span className="truncate text-cp-text-secondary">{selectedIncident.endpoint}</span>
                  </div>
                  <span className="hidden sm:inline-flex items-center gap-1 font-mono text-[10px] text-cp-text-secondary shrink-0">
                    <Clock className="h-3 w-3" />
                    {selectedIncident.environment || currentEnvironment} · {formatTimestampCompact(selectedIncident.firstDetected)} → {formatTimestampCompact(selectedIncident.lastOccurred)}
                  </span>
                  <Link
                    to={`/incidents/${selectedIncident.id}`}
                    className="hidden md:inline-flex items-center gap-1 text-[11px] text-cp-text-secondary hover:text-purple-400 transition-colors shrink-0"
                    title="Open full incident details"
                  >
                    <ExternalLink className="h-3 w-3" />
                    <span>Details</span>
                  </Link>
                </div>
              </div>
            ) : (
              <div className="min-w-0">
                <h1 className="text-sm sm:text-base font-semibold text-cp-text">AI Investigator</h1>
                <p className="text-xs text-cp-text-secondary">
                  Select or start an incident investigation
                </p>
              </div>
            )}
          </div>

          {/* Right Header Controls */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {/* Compact RAG Model Status */}
            <div className="hidden lg:flex items-center gap-1.5 rounded-lg border border-cp-border bg-cp-secondary px-2.5 py-1.5 text-[11px] font-mono text-cp-text-secondary">
              <Cpu
                className={cn(
                  'h-3.5 w-3.5',
                  isDemo
                    ? 'text-amber-400'
                    : ragStatus?.geminiConfigured
                      ? 'text-cp-healthy'
                      : 'text-purple-400',
                )}
              />
              <span>
                {isDemo
                  ? 'Demo Mode'
                  : ragStatus
                    ? ragStatus.geminiEnabled && ragStatus.geminiConfigured
                      ? ragStatus.generationModel
                      : !ragStatus.geminiEnabled
                        ? 'Gemini Disabled'
                        : 'API Key Missing'
                    : 'Gemini RAG'}
              </span>
              {!isDemo && ragStatus && (
                <span className="hidden xl:inline-flex items-center gap-1 border-l border-cp-border pl-2 text-cp-text-secondary">
                  <BookOpen className="h-3 w-3 text-purple-400" />
                  {ragStatus.documentsCount} docs
                </span>
              )}
            </div>

            {selectedIncident && (
              <>
                <button
                  type="button"
                  onClick={() => loadInvestigation(selectedIncident.id, selectedIncident)}
                  disabled={isLoadingInvestigation || isTyping}
                  title="Refresh investigation context"
                  aria-label="Refresh investigation context"
                  className="inline-flex items-center justify-center rounded-lg border border-cp-border bg-cp-secondary p-2 text-cp-text-secondary hover:bg-cp-elevated hover:text-cp-text disabled:opacity-50 transition-colors"
                >
                  <RefreshCw className={cn('h-3.5 w-3.5', isLoadingInvestigation && 'animate-spin')} />
                </button>

                <button
                  type="button"
                  onClick={() => setContextDrawerOpen((prev) => !prev)}
                  title={`${evidenceCards.length} evidence records · ${hypotheses.length} hypotheses · ${suggestedActions.length + checklist.length} actions`}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors',
                    contextDrawerOpen
                      ? 'border-purple-500/50 bg-purple-500/15 text-purple-300'
                      : 'border-cp-border bg-cp-secondary text-cp-text-secondary hover:bg-cp-elevated hover:text-cp-text',
                  )}
                >
                  <Layers className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Context</span>
                  <span className="rounded bg-cp-elevated px-1.5 py-0.2 text-[10px] font-mono text-cp-text">
                    {evidenceCards.length} records
                  </span>
                </button>
              </>
            )}
          </div>
        </header>

        {/* Chat Scrollable Workspace + Bottom Composer */}
        <div className="relative flex flex-1 flex-col min-w-0 min-h-0">
          {/* Messages Stream */}
          <div
            ref={scrollContainerRef}
            onScroll={handleChatScroll}
            className="flex-1 min-h-0 overflow-y-auto"
          >
            <div className="mx-auto flex w-full max-w-4xl flex-col px-3.5 py-6 sm:px-6 min-h-full">
              {isLoadingIncidents ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 py-16 text-center">
                  <Loader2 className="h-7 w-7 animate-spin text-purple-400" />
                  <p className="text-sm font-medium text-cp-text">Loading AI Investigator workspace...</p>
                </div>
              ) : incidentsError ? (
                <div className="my-auto mx-auto max-w-md rounded-xl border border-cp-critical/40 bg-cp-critical/10 p-6 text-center space-y-3">
                  <AlertTriangle className="h-7 w-7 text-cp-critical mx-auto" />
                  <div className="space-y-1">
                    <h2 className="text-sm font-semibold text-cp-text">Unable to Load Incidents</h2>
                    <p className="text-xs text-cp-text-secondary break-words">{incidentsError}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => fetchIncidents()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-purple-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-purple-500 transition-colors"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Retry
                  </button>
                </div>
              ) : !selectedIncident ? (
                <div className="my-auto mx-auto max-w-md rounded-xl border border-cp-border bg-cp-card p-8 text-center space-y-3">
                  <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-purple-500/30 bg-purple-500/15 text-purple-400 mx-auto">
                    <Sparkles className="h-5 w-5" />
                  </div>
                  <div className="space-y-1">
                    <h2 className="text-base font-semibold text-cp-text">No Active Incidents Found</h2>
                    <p className="text-xs text-cp-text-secondary leading-relaxed">
                      No incidents were found for the current project and environment ({currentEnvironment}).
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => fetchIncidents()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-cp-border bg-cp-secondary px-3 py-1.5 text-xs font-medium text-cp-text hover:bg-cp-elevated transition-colors"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      Refresh
                    </button>
                    <Link
                      to="/incidents"
                      className="inline-flex items-center gap-1.5 rounded-lg bg-purple-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-purple-500 transition-colors"
                    >
                      Go to Incidents
                    </Link>
                  </div>
                </div>
              ) : isLoadingInvestigation ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 py-16 text-center">
                  <Loader2 className="h-7 w-7 animate-spin text-purple-400" />
                  <div className="space-y-1">
                    <p className="text-sm font-medium text-cp-text">Loading Investigation History...</p>
                    <p className="text-xs font-mono text-cp-text-secondary">
                      Correlating telemetry, anomalies & pgvector index for {selectedIncident.endpoint}
                    </p>
                  </div>
                </div>
              ) : (
                <div className="flex flex-1 flex-col space-y-5">
                  {investigationLoadError && (
                    <div className="rounded-xl border border-cp-critical/40 bg-cp-critical/10 p-4 flex items-start justify-between gap-3">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <AlertTriangle className="h-4 w-4 text-cp-critical shrink-0 mt-0.5" />
                        <div className="space-y-1 min-w-0">
                          <p className="text-xs font-semibold text-cp-critical">
                            Investigation Context Unavailable
                          </p>
                          <p className="text-xs text-cp-text break-words">
                            {investigationLoadError}
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => loadInvestigation(selectedIncident.id, selectedIncident)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-cp-critical/40 bg-cp-critical/15 px-2.5 py-1.5 text-xs font-medium text-cp-critical hover:bg-cp-critical/25 shrink-0 transition-colors"
                      >
                        <RotateCcw className="h-3 w-3" />
                        Retry
                      </button>
                    </div>
                  )}

                  {messages.length === 0 && !investigationLoadError ? (
                    <div className="my-auto mx-auto max-w-xl py-10 text-center space-y-5">
                      <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-purple-500/30 bg-purple-500/15 text-purple-400 mx-auto">
                        <Sparkles className="h-6 w-6" />
                      </div>
                      <div className="space-y-1.5">
                        <h2 className="text-lg font-semibold text-cp-text">
                          Investigate {selectedIncident.title}
                        </h2>
                        <p className="text-xs sm:text-sm text-cp-text-secondary leading-relaxed">
                          Ask questions grounded in PostgreSQL telemetry, anomalies, and indexed source code for{' '}
                          <span className="font-mono text-cp-text">
                            {selectedIncident.method} {selectedIncident.endpoint}
                          </span>
                          .
                        </p>
                      </div>

                      {suggestedQuestions.length > 0 && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2 text-left">
                          {suggestedQuestions.map((q) => (
                            <button
                              key={q}
                              type="button"
                              onClick={() => handleSendMessage(q)}
                              disabled={isTyping}
                              className="rounded-xl border border-cp-border bg-cp-card p-3 text-xs text-cp-text-secondary hover:border-purple-500/40 hover:bg-cp-elevated hover:text-cp-text transition-colors text-left"
                            >
                              {q}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : (
                    messages.map((m) => (
                      <ChatMessageBubble
                        key={m.id}
                        message={m}
                        onOpenEvidence={() => openEvidenceDrawer('evidence')}
                        onInspectCitation={handleInspectCitation}
                      />
                    ))
                  )}

                  {isTyping && (
                    <div className="flex items-start gap-2.5 sm:gap-3 justify-start">
                      <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-purple-500/30 bg-purple-500/15 text-purple-400">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      </div>
                      <div className="rounded-2xl rounded-tl-sm border border-cp-border bg-cp-card px-4 py-3 text-xs text-cp-text-secondary flex items-center gap-2.5">
                        <span>Retrieving PostgreSQL telemetry, pgvector code chunks & querying Gemini...</span>
                      </div>
                    </div>
                  )}

                  <div ref={messagesEndRef} />
                </div>
              )}
            </div>
          </div>

          {/* Floating Jump-to-Latest Button when scrolled up */}
          {showJumpToLatest && (
            <div className="pointer-events-none absolute bottom-32 left-0 right-0 flex justify-center z-20">
              <button
                type="button"
                onClick={() => scrollToBottom('smooth')}
                className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-cp-border bg-cp-elevated px-3 py-1.5 text-xs font-medium text-cp-text shadow-lg hover:border-purple-500/50 transition-colors"
              >
                <ArrowDown className="h-3.5 w-3.5 text-purple-400" />
                <span>Jump to latest</span>
              </button>
            </div>
          )}

          {/* Bottom Error + Suggested Follow-ups + Fixed Chat Composer */}
          <div className="shrink-0 border-t border-cp-border bg-cp-bg/95 px-3.5 py-3 sm:px-6">
            <div className="mx-auto w-full max-w-4xl space-y-2.5">
              {chatError && (
                <div className="rounded-xl border border-cp-critical/40 bg-cp-critical/10 px-3.5 py-2.5 text-xs flex items-start justify-between gap-3">
                  <div className="flex items-start gap-2 min-w-0">
                    <AlertTriangle className="h-4 w-4 text-cp-critical shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <p className="font-semibold text-cp-critical">
                        {chatError.code ? `${chatError.code}: ` : ''}AI Response Error
                      </p>
                      <p className="text-[11px] text-cp-text break-words">{chatError.message}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {chatError.failedQuestion && (
                      <button
                        type="button"
                        onClick={() => handleSendMessage(chatError.failedQuestion)}
                        disabled={isTyping}
                        className="inline-flex items-center gap-1 rounded-md border border-cp-critical/40 bg-cp-critical/15 px-2.5 py-1 text-[11px] font-medium text-cp-critical hover:bg-cp-critical/25 disabled:opacity-50 transition-colors"
                      >
                        <RotateCcw className="h-3 w-3" />
                        Retry
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setChatError(null)}
                      aria-label="Dismiss error"
                      className="rounded-md p-1 text-cp-text-secondary hover:text-cp-text transition-colors"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              )}

              {selectedIncident && messages.length > 0 && suggestedQuestions.length > 0 && (
                <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                  {suggestedQuestions.map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => handleSendMessage(q)}
                      disabled={isLoadingInvestigation || isTyping}
                      className="shrink-0 rounded-full border border-cp-border bg-cp-secondary px-2.5 py-1 text-[11px] text-cp-text-secondary hover:border-purple-500/50 hover:bg-cp-elevated hover:text-cp-text disabled:opacity-50 transition-colors"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              )}

              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  handleSendMessage()
                }}
                className="flex items-end gap-2 rounded-xl border border-cp-border bg-cp-secondary px-3 py-2 focus-within:border-purple-500/60 focus-within:ring-1 focus-within:ring-purple-500/30 transition-colors"
              >
                <textarea
                  ref={textareaRef}
                  rows={1}
                  value={inputMessage}
                  onChange={(e) => setInputMessage(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      handleSendMessage()
                    }
                  }}
                  disabled={!selectedIncident || isLoadingInvestigation}
                  placeholder="Ask anything about this incident..."
                  aria-label="Ask anything about this incident"
                  className="max-h-40 min-h-[36px] flex-1 resize-none bg-transparent py-1.5 text-sm text-cp-text placeholder:text-cp-text-secondary/60 focus:outline-none disabled:opacity-50 leading-relaxed"
                />

                <button
                  type="submit"
                  disabled={
                    !selectedIncident ||
                    !inputMessage.trim() ||
                    isTyping ||
                    isLoadingInvestigation
                  }
                  aria-label="Send message"
                  className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-purple-600 text-white transition-colors hover:bg-purple-500 disabled:opacity-40 disabled:pointer-events-none"
                >
                  {isTyping ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Send className="h-4 w-4" />
                  )}
                </button>
              </form>

              <div className="flex items-center justify-between px-1 text-[10px] text-cp-text-secondary">
                <span>Enter to send · Shift+Enter for a new line</span>
                {selectedIncident && !isDemo && ragStatus && (
                  <span className="font-mono hidden sm:inline">
                    {ragStatus.embeddedCompatibleChunks}/{ragStatus.chunksCount} embedded chunks active
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Responsive Context Overlay Drawer (Evidence / Causes / Actions) */}
      {selectedIncident && (
        <InvestigationContextDrawer
          open={contextDrawerOpen}
          onClose={() => setContextDrawerOpen(false)}
          activeTab={activeContextTab}
          onTabChange={setActiveContextTab}
          incident={selectedIncident}
          incidentDetail={incidentDetail}
          isLoading={isLoadingInvestigation}
          isDemo={isDemo}
          evidenceCards={evidenceCards}
          evidenceFilter={evidenceFilter}
          onEvidenceFilterChange={setEvidenceFilter}
          latestRagRefs={latestRagRefs}
          indexedSources={indexedSources}
          ragStatus={ragStatus}
          hypotheses={hypotheses}
          suggestedActions={suggestedActions}
          checklist={checklist}
          onToggleChecklist={toggleChecklist}
          selectedCitation={selectedCitation}
          onSelectCitation={setSelectedCitation}
        />
      )}

      {/* New Investigation Launcher Modal (uses live backend incidents) */}
      <Modal
        open={newModalOpen}
        onClose={() => setNewModalOpen(false)}
        title="Start or Switch Investigation"
        size="lg"
      >
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-cp-text-secondary" />
              <input
                type="text"
                value={modalSearchQuery}
                onChange={(e) => setModalSearchQuery(e.target.value)}
                placeholder="Search incidents by title, endpoint, severity..."
                autoFocus
                className="w-full rounded-lg border border-cp-border bg-cp-secondary pl-9 pr-3 py-2 text-xs text-cp-text placeholder:text-cp-text-secondary/60 focus:border-purple-500/60 focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-1 rounded-lg border border-cp-border bg-cp-secondary p-1 text-xs">
              {(['all', 'open', 'resolved'] as const).map((statusKey) => (
                <button
                  key={statusKey}
                  type="button"
                  onClick={() => setModalStatusFilter(statusKey)}
                  className={cn(
                    'rounded-md px-2.5 py-1 capitalize transition-colors',
                    modalStatusFilter === statusKey
                      ? 'bg-purple-600 text-white font-medium'
                      : 'text-cp-text-secondary hover:text-cp-text',
                  )}
                >
                  {statusKey}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => fetchIncidents(selectedIncident?.id, true)}
              disabled={isRefreshingIncidents}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-xs text-cp-text-secondary hover:bg-cp-elevated hover:text-cp-text transition-colors shrink-0"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', isRefreshingIncidents && 'animate-spin')} />
              <span>Sync</span>
            </button>
          </div>

          <div className="max-h-80 overflow-y-auto space-y-2 pr-1">
            {filteredModalIncidents.length === 0 ? (
              <div className="rounded-lg border border-cp-border bg-cp-secondary/50 p-6 text-center text-xs text-cp-text-secondary">
                No matching incidents in <span className="font-mono text-cp-text">{currentEnvironment}</span>.
              </div>
            ) : (
              filteredModalIncidents.map((inc) => {
                const isActive = selectedIncident?.id === inc.id
                return (
                  <button
                    key={inc.id}
                    type="button"
                    onClick={async () => {
                      setNewModalOpen(false)
                      await handleSelectIncident(inc)
                    }}
                    className={cn(
                      'flex w-full items-center justify-between gap-3 rounded-lg border p-3 text-left transition-colors',
                      isActive
                        ? 'border-purple-500/50 bg-purple-500/10'
                        : 'border-cp-border bg-cp-secondary/50 hover:bg-cp-elevated',
                    )}
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-2">
                        <MessageSquarePlus className="h-3.5 w-3.5 text-purple-400 shrink-0" />
                        <span className="text-xs font-semibold text-cp-text truncate">
                          {inc.title}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-cp-text-secondary">
                        <MethodBadge method={inc.method} className="text-[10px] px-1.5 py-0" />
                        <span className="truncate">{inc.endpoint}</span>
                        <span>·</span>
                        <span>{formatRelativeTime(inc.lastOccurred)}</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <SeverityBadge severity={inc.severity} className="text-[10px]" />
                      <StatusBadge status={inc.status} className="text-[10px]" />
                    </div>
                  </button>
                )
              })
            )}
          </div>
        </div>
      </Modal>
    </div>
  )
}
export default AIInvestigatorPage
