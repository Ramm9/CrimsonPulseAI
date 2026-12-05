import {
  Sparkles,
  Plus,
  Search,
  X,
  PanelLeftClose,
  Loader2,
  AlertCircle,
  RotateCcw,
} from 'lucide-react'
import type { Incident } from '@/types'
import { SeverityBadge } from '@/components/shared/SeverityBadge'
import { StatusBadge } from '@/components/shared/StatusBadge'
import { MethodBadge } from '@/components/shared/MethodBadge'
import { formatRelativeTime } from '@/utils/helpers'
import { cn } from '@/utils/cn'

interface IncidentHistorySidebarProps {
  incidents: Incident[]
  filteredIncidents: Incident[]
  selectedIncidentId?: string
  searchQuery: string
  onSearchChange: (q: string) => void
  onSelectIncident: (inc: Incident) => void
  onNewInvestigation: () => void
  onCollapseDesktop: () => void
  isLoadingIncidents: boolean
  incidentsError?: string | null
  onRetryIncidents?: () => void
  isCollapsedDesktop: boolean
  mobileDrawerOpen: boolean
  onCloseMobileDrawer: () => void
  environmentLabel: string
}

export function IncidentHistorySidebar({
  incidents,
  filteredIncidents,
  selectedIncidentId,
  searchQuery,
  onSearchChange,
  onSelectIncident,
  onNewInvestigation,
  onCollapseDesktop,
  isLoadingIncidents,
  incidentsError,
  onRetryIncidents,
  isCollapsedDesktop,
  mobileDrawerOpen,
  onCloseMobileDrawer,
  environmentLabel,
}: IncidentHistorySidebarProps) {
  const renderSidebarInner = (isMobileDrawer: boolean) => (
    <div className="flex h-full w-[260px] lg:w-[280px] flex-col bg-cp-sidebar text-cp-text">
      {/* Sidebar Top Header */}
      <div className="flex items-center justify-between gap-2 border-b border-cp-border px-4 py-3.5 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-purple-500/15 border border-purple-500/30 text-purple-400">
            <Sparkles className="h-3.5 w-3.5" />
          </div>
          <h2 className="text-sm font-semibold tracking-tight text-cp-text truncate">
            AI Investigator
          </h2>
        </div>

        {isMobileDrawer ? (
          <button
            type="button"
            onClick={onCloseMobileDrawer}
            aria-label="Close incident sidebar"
            className="rounded-md p-1.5 text-cp-text-secondary transition-colors hover:bg-cp-elevated hover:text-cp-text shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        ) : (
          <button
            type="button"
            onClick={onCollapseDesktop}
            aria-label="Collapse incident history sidebar"
            title="Collapse sidebar"
            className="rounded-md p-1.5 text-cp-text-secondary transition-colors hover:bg-cp-elevated hover:text-cp-text shrink-0"
          >
            <PanelLeftClose className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Prominent New Investigation CTA & Search */}
      <div className="space-y-2.5 border-b border-cp-border/70 p-3 shrink-0">
        <button
          type="button"
          onClick={() => {
            onNewInvestigation()
            if (isMobileDrawer) onCloseMobileDrawer()
          }}
          className="flex w-full items-center justify-center gap-2 rounded-lg bg-purple-600 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-purple-500 focus:outline-none focus:ring-2 focus:ring-purple-500/40"
        >
          <Plus className="h-4 w-4" />
          New Investigation
        </button>

        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-cp-text-secondary" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search incidents or endpoints..."
            aria-label="Search incidents"
            className="w-full rounded-lg border border-cp-border bg-cp-secondary pl-8 pr-7 py-1.5 text-xs text-cp-text placeholder:text-cp-text-secondary/60 focus:border-purple-500/60 focus:outline-none focus:ring-1 focus:ring-purple-500/30 transition-colors"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => onSearchChange('')}
              aria-label="Clear incident search"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-cp-text-secondary hover:text-cp-text"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {/* Incident History Heading */}
      <div className="flex items-center justify-between px-4 pt-3 pb-1.5 shrink-0">
        <span className="text-[11px] font-medium uppercase tracking-wider text-cp-text-secondary">
          Incident History
        </span>
        <span className="text-[11px] font-mono text-cp-text-secondary">
          {filteredIncidents.length}
          {searchQuery && incidents.length !== filteredIncidents.length ? `/${incidents.length}` : ''}
        </span>
      </div>

      {/* Independently Scrollable Incident List */}
      <div className="flex-1 min-h-0 overflow-y-auto px-2.5 pb-4 space-y-1.5">
        {isLoadingIncidents ? (
          <div className="flex flex-col items-center justify-center gap-2 py-12 text-xs text-cp-text-secondary">
            <Loader2 className="h-5 w-5 animate-spin text-purple-400" />
            <span>Loading incidents...</span>
          </div>
        ) : incidentsError ? (
          <div className="mx-1 mt-2 rounded-lg border border-cp-critical/40 bg-cp-critical/10 p-3.5 text-xs space-y-2">
            <div className="flex items-start gap-2 text-cp-critical font-medium">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>Failed to load incidents</span>
            </div>
            <p className="text-[11px] text-cp-text-secondary break-words">{incidentsError}</p>
            {onRetryIncidents && (
              <button
                type="button"
                onClick={onRetryIncidents}
                className="inline-flex items-center gap-1 rounded-md border border-cp-critical/40 bg-cp-critical/15 px-2.5 py-1 text-[11px] font-medium text-cp-critical hover:bg-cp-critical/25 transition-colors"
              >
                <RotateCcw className="h-3 w-3" />
                Retry
              </button>
            )}
          </div>
        ) : filteredIncidents.length === 0 ? (
          <div className="mx-1 mt-2 rounded-lg border border-cp-border/70 bg-cp-secondary/50 p-4 text-center text-xs text-cp-text-secondary space-y-2">
            <AlertCircle className="h-4 w-4 mx-auto text-cp-text-secondary/70" />
            {incidents.length === 0 ? (
              <p>
                No incidents recorded for environment <span className="font-mono text-cp-text">{environmentLabel}</span>.
              </p>
            ) : (
              <>
                <p className="break-words">No incidents match &ldquo;{searchQuery}&rdquo;.</p>
                <button
                  type="button"
                  onClick={() => onSearchChange('')}
                  className="inline-flex items-center gap-1 rounded-md border border-cp-border bg-cp-card px-2.5 py-1 text-[11px] font-medium text-cp-text hover:bg-cp-elevated transition-colors"
                >
                  Clear search
                </button>
              </>
            )}
          </div>
        ) : (
          filteredIncidents.map((inc) => {
            const isSelected = selectedIncidentId === inc.id
            return (
              <button
                key={inc.id}
                type="button"
                onClick={() => {
                  onSelectIncident(inc)
                  if (isMobileDrawer) onCloseMobileDrawer()
                }}
                aria-current={isSelected ? 'true' : undefined}
                className={cn(
                  'group relative w-full rounded-lg border p-2.5 text-left transition-colors focus:outline-none focus:ring-1 focus:ring-purple-500/40',
                  isSelected
                    ? 'border-purple-500/60 bg-cp-elevated'
                    : 'border-transparent bg-transparent hover:border-cp-border hover:bg-cp-secondary/70',
                )}
              >
                {isSelected && (
                  <span className="absolute left-0 top-2 bottom-2 w-0.5 rounded-r bg-purple-500" />
                )}

                <p
                  title={inc.title}
                  className={cn(
                    'text-xs font-medium leading-snug line-clamp-2 break-words',
                    isSelected ? 'text-cp-text' : 'text-cp-text/90 group-hover:text-cp-text',
                  )}
                >
                  {inc.title}
                </p>

                <div
                  title={`${inc.method} ${inc.endpoint}`}
                  className="mt-1.5 flex items-center gap-1.5 text-[11px] font-mono text-cp-text-secondary min-w-0"
                >
                  <MethodBadge method={inc.method} className="shrink-0 text-[9px] px-1.5 py-0" />
                  <span className="truncate">{inc.endpoint}</span>
                </div>

                <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5">
                  <div className="flex flex-wrap items-center gap-1">
                    <SeverityBadge severity={inc.severity} className="text-[10px] px-1.5 py-0.5" />
                    <StatusBadge status={inc.status} className="text-[10px] px-1.5 py-0.5" />
                  </div>
                  <span className="text-[10px] font-mono text-cp-text-secondary shrink-0">
                    {formatRelativeTime(inc.lastOccurred)}
                  </span>
                </div>
              </button>
            )
          })
        )}
      </div>
    </div>
  )

  return (
    <>
      {/* Desktop & Tablet Inline Collapsible Sidebar */}
      <aside
        aria-label="Incident History"
        className={cn(
          'hidden md:block shrink-0 border-r border-cp-border bg-cp-sidebar transition-[width] duration-200 ease-in-out overflow-hidden h-full',
          isCollapsedDesktop ? 'w-0 border-r-0' : 'w-[260px] lg:w-[280px]',
        )}
      >
        {!isCollapsedDesktop && renderSidebarInner(false)}
      </aside>

      {/* Mobile Slide-Out Drawer */}
      {mobileDrawerOpen && (
        <div
          className="fixed inset-0 z-50 flex md:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Incident History Drawer"
        >
          <div
            className="fixed inset-0 bg-black/60 backdrop-blur-[1px]"
            onClick={onCloseMobileDrawer}
          />
          <div className="relative z-10 h-full w-[280px] max-w-[85vw] border-r border-cp-border bg-cp-sidebar shadow-2xl">
            {renderSidebarInner(true)}
          </div>
        </div>
      )}
    </>
  )
}
export default IncidentHistorySidebar
