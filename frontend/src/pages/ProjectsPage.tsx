import { useState, useMemo, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { motion, AnimatePresence } from 'framer-motion'
import {
  Plus,
  Globe,
  Layers,
  BarChart3,
  AlertTriangle,
  Trash2,
  FileCode,
  ArrowRight,
  Sparkles,
  ShieldCheck,
  Copy,
  Check,
  Upload,
  Info,
  Key,
  Code2,
  CheckCircle2,
  X,
  FileText,
  AlertCircle,
  ExternalLink,
} from 'lucide-react'
import { cn } from '@/utils/cn'
import { formatNumber, formatPercentage } from '@/utils/helpers'
import { SearchInput } from '@/components/shared/SearchInput'
import { HealthBadge } from '@/components/shared/HealthBadge'
import { Modal } from '@/components/shared/Modal'
import { useAppStore } from '@/store/appStore'
import { projectService } from '@/services/projectService'
import { contractService } from '@/services/contractService'
import type { Project, EnvironmentType } from '@/types'

const environmentColors: Record<EnvironmentType, { bg: string; text: string; label: string }> = {
  production: { bg: 'bg-emerald-500/10', text: 'text-emerald-400', label: 'Production' },
  staging: { bg: 'bg-amber-500/10', text: 'text-amber-400', label: 'Staging' },
  development: { bg: 'bg-blue-500/10', text: 'text-blue-400', label: 'Development' },
}

const createProjectSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, 'Project name must be at least 2 characters')
      .max(255, 'Project name cannot exceed 255 characters'),
    description: z.string().optional(),
    baseUrl: z
      .string()
      .trim()
      .refine((val) => {
        if (!val) return true
        try {
          const parsed = new URL(val)
          if (parsed.username || parsed.password) return false
          return ['http:', 'https:'].includes(parsed.protocol)
        } catch {
          return false
        }
      }, 'Must be a valid HTTP/HTTPS URL (e.g. http://127.0.0.1:8001 or https://api.example.com)')
      .refine((val) => {
        if (!val) return true
        return !val.includes('@')
      }, 'Embedded credentials (@) are not permitted in base URL'),
    environment: z.enum(['production', 'staging', 'development']),
  })
  .refine(
    (data) => {
      if (data.environment === 'production' && data.baseUrl) {
        try {
          const parsed = new URL(data.baseUrl)
          const isLoopback = ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname)
          if (!isLoopback && parsed.protocol !== 'https:') {
            return false
          }
        } catch {
          return false
        }
      }
      return true
    },
    {
      message: 'Production projects require an HTTPS URL unless using a local loopback address',
      path: ['baseUrl'],
    }
  )

type CreateProjectForm = z.infer<typeof createProjectSchema>

function EnvironmentBadge({ environment }: { environment: EnvironmentType }) {
  const config = environmentColors[environment] || environmentColors.development
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium',
        config.bg,
        config.text
      )}
    >
      {config.label}
    </span>
  )
}

function DeleteConfirmModal({
  open,
  onClose,
  onConfirm,
  title,
  message,
}: {
  open: boolean
  onClose: () => void
  onConfirm: () => void
  title: string
  message: string
}) {
  return (
    <Modal open={open} onClose={onClose} title={title} size="sm">
      <p className="text-sm text-cp-text-secondary">{message}</p>
      <div className="mt-6 flex justify-end gap-3">
        <button
          onClick={onClose}
          className="rounded-lg border border-cp-border bg-cp-secondary px-4 py-2 text-sm font-medium text-cp-text transition-colors hover:bg-cp-elevated"
        >
          Cancel
        </button>
        <button
          onClick={onConfirm}
          className="rounded-lg bg-cp-critical px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-cp-critical/80"
        >
          Delete
        </button>
      </div>
    </Modal>
  )
}

/**
 * In-page OpenAPI Spec Import Modal with file upload, raw text, syntax validation,
 * and endpoint registration status.
 */
function ImportOpenApiModal({
  open,
  onClose,
  projects,
  onSuccess,
}: {
  open: boolean
  onClose: () => void
  projects: Project[]
  onSuccess: () => void
}) {
  const navigate = useNavigate()
  const [projectId, setProjectId] = useState<string>(projects[0]?.id || '')
  const [specName, setSpecName] = useState('OpenAPI Contract Spec')
  const [specVersion, setSpecVersion] = useState('1.0.0')
  const [inputMode, setInputMode] = useState<'file' | 'raw'>('file')
  const [file, setFile] = useState<File | null>(null)
  const [rawText, setRawText] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [successStats, setSuccessStats] = useState<{
    specName: string
    version: string
    operationsParsed: number
    endpointsRegistered: number
    duplicatesSkipped: number
  } | null>(null)

  useEffect(() => {
    if (projects.length > 0 && !projectId) {
      setProjectId(projects[0].id)
    }
  }, [projects, projectId])

  const handleReset = () => {
    setFile(null)
    setRawText('')
    setError(null)
    setSuccessStats(null)
  }

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setError(null)
    if (e.target.files && e.target.files[0]) {
      const selected = e.target.files[0]
      if (selected.size > 5 * 1024 * 1024) {
        setError('File size exceeds the 5MB maximum limit.')
        return
      }
      setFile(selected)
      if (!specName || specName === 'OpenAPI Contract Spec') {
        const cleanName = selected.name.replace(/\.(json|yaml|yml)$/i, '')
        setSpecName(cleanName.charAt(0).toUpperCase() + cleanName.slice(1))
      }
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)

    if (inputMode === 'file' && !file) {
      setError('Please choose an OpenAPI spec file (.json, .yaml, or .yml).')
      return
    }
    if (inputMode === 'raw' && !rawText.trim()) {
      setError('Please paste your OpenAPI spec content in JSON or YAML format.')
      return
    }

    try {
      setLoading(true)
      const res = await contractService.uploadSpec({
        projectId: projectId || undefined,
        name: specName.trim() || 'OpenAPI Spec',
        version: specVersion.trim() || '1.0.0',
        file: inputMode === 'file' && file ? file : undefined,
        content: inputMode === 'raw' ? rawText : undefined,
      })

      setSuccessStats({
        specName: res.name || specName,
        version: res.version || specVersion,
        operationsParsed: res.operationsParsed ?? res.endpointCount ?? 0,
        endpointsRegistered: res.endpointsRegistered ?? res.endpointCount ?? 0,
        duplicatesSkipped: res.duplicatesSkipped ?? 0,
      })
      onSuccess()
    } catch (err: any) {
      setError(err.message || 'Failed to parse and import OpenAPI specification.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={() => {
        handleReset()
        onClose()
      }}
      title="Import OpenAPI Specification"
      size="lg"
    >
      {successStats ? (
        <div className="space-y-4 py-2">
          <div className="flex items-center gap-3 rounded-lg border border-emerald-500/20 bg-emerald-500/10 p-4 text-emerald-400">
            <CheckCircle2 className="h-6 w-6 shrink-0" />
            <div>
              <h4 className="text-sm font-semibold text-cp-text">Specification Imported Successfully</h4>
              <p className="mt-0.5 text-xs text-cp-text-secondary">
                {successStats.specName} (v{successStats.version}) registered with active contract baseline.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3 rounded-lg border border-cp-border bg-cp-secondary p-3 text-center">
            <div>
              <div className="text-lg font-bold font-mono text-cp-text">{successStats.operationsParsed}</div>
              <div className="text-[11px] text-cp-text-secondary">Parsed Operations</div>
            </div>
            <div>
              <div className="text-lg font-bold font-mono text-emerald-400">{successStats.endpointsRegistered}</div>
              <div className="text-[11px] text-cp-text-secondary">Endpoints Registered</div>
            </div>
            <div>
              <div className="text-lg font-bold font-mono text-cp-text-secondary">{successStats.duplicatesSkipped}</div>
              <div className="text-[11px] text-cp-text-secondary">Duplicates Skipped</div>
            </div>
          </div>

          <p className="text-xs text-cp-text-secondary">
            Contract endpoints have been pre-registered into your endpoint inventory with initial status <span className="font-mono text-cp-text">unknown</span> until live telemetry is observed.
          </p>

          <div className="mt-6 flex justify-end gap-3 pt-2">
            <button
              onClick={() => {
                handleReset()
                onClose()
              }}
              className="rounded-lg border border-cp-border bg-cp-secondary px-4 py-2 text-sm font-medium text-cp-text transition-colors hover:bg-cp-elevated"
            >
              Close
            </button>
            <button
              onClick={() => {
                onClose()
                navigate('/contracts')
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-cp-crimson px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-cp-red"
            >
              <span>View in Contract Validation</span>
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <div className="flex items-start gap-2.5 rounded-lg border border-cp-critical/30 bg-cp-critical/10 p-3 text-xs text-cp-critical">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <div className="flex-1 font-mono break-words">{error}</div>
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-cp-text">Target Project</label>
              <select
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-sm text-cp-text focus:border-cp-crimson/50 focus:outline-none focus:ring-1 focus:ring-cp-crimson/30"
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.environment})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-cp-text">Spec Version</label>
              <input
                type="text"
                value={specVersion}
                onChange={(e) => setSpecVersion(e.target.value)}
                placeholder="1.0.0"
                className="mt-1.5 w-full rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-sm font-mono text-cp-text focus:border-cp-crimson/50 focus:outline-none focus:ring-1 focus:ring-cp-crimson/30"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-cp-text">Specification Name</label>
            <input
              type="text"
              value={specName}
              onChange={(e) => setSpecName(e.target.value)}
              placeholder="e.g. Core API Spec"
              className="mt-1.5 w-full rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-sm text-cp-text focus:border-cp-crimson/50 focus:outline-none focus:ring-1 focus:ring-cp-crimson/30"
            />
          </div>

          {/* Mode Switch */}
          <div>
            <div className="flex items-center justify-between">
              <label className="block text-xs font-medium text-cp-text">Input Format</label>
              <div className="flex rounded-md border border-cp-border p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setInputMode('file')}
                  className={cn(
                    'rounded px-2.5 py-1 font-medium transition-colors',
                    inputMode === 'file'
                      ? 'bg-cp-crimson text-white'
                      : 'text-cp-text-secondary hover:text-cp-text'
                  )}
                >
                  Upload File
                </button>
                <button
                  type="button"
                  onClick={() => setInputMode('raw')}
                  className={cn(
                    'rounded px-2.5 py-1 font-medium transition-colors',
                    inputMode === 'raw'
                      ? 'bg-cp-crimson text-white'
                      : 'text-cp-text-secondary hover:text-cp-text'
                  )}
                >
                  Paste JSON / YAML
                </button>
              </div>
            </div>

            {inputMode === 'file' ? (
              <div className="mt-2 flex flex-col items-center justify-center rounded-lg border border-dashed border-cp-border bg-cp-secondary/50 p-6 text-center hover:bg-cp-secondary transition-colors">
                <Upload className="h-8 w-8 text-cp-text-secondary/60" />
                <p className="mt-2 text-xs font-medium text-cp-text">
                  {file ? file.name : 'Select an OpenAPI or Swagger file'}
                </p>
                <p className="text-[11px] text-cp-text-secondary">Supports JSON, YAML, or YML up to 5MB</p>
                <label className="mt-3 inline-flex cursor-pointer items-center rounded-lg border border-cp-border bg-cp-secondary px-3 py-1.5 text-xs font-medium text-cp-text hover:bg-cp-elevated">
                  <span>Browse File</span>
                  <input
                    type="file"
                    accept=".json,.yaml,.yml"
                    onChange={handleFileChange}
                    className="sr-only"
                  />
                </label>
              </div>
            ) : (
              <div className="mt-2">
                <textarea
                  rows={8}
                  value={rawText}
                  onChange={(e) => setRawText(e.target.value)}
                  placeholder={`openapi: 3.0.0\ninfo:\n  title: Sample API\n  version: 1.0.0\npaths:\n  /api/v1/health:\n    get:\n      responses:\n        '200':\n          description: OK`}
                  className="w-full rounded-lg border border-cp-border bg-cp-secondary p-3 font-mono text-xs text-cp-text focus:border-cp-crimson/50 focus:outline-none focus:ring-1 focus:ring-cp-crimson/30"
                />
              </div>
            )}
          </div>

          <div className="mt-6 flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-cp-border bg-cp-secondary px-4 py-2 text-sm font-medium text-cp-text transition-colors hover:bg-cp-elevated"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading}
              className="inline-flex items-center gap-2 rounded-lg bg-cp-crimson px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-cp-red disabled:opacity-50"
            >
              {loading ? 'Validating & Importing...' : 'Import Specification'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  )
}

/**
 * SDK Settings Snippet Modal for Developer Quickstart Step 2.
 */
function SdkSnippetModal({
  open,
  onClose,
  defaultApiKey,
}: {
  open: boolean
  onClose: () => void
  defaultApiKey?: string
}) {
  const [copied, setCopied] = useState(false)
  const addToast = useAppStore((s) => s.addToast)

  const snippet = `# 1. In your Django settings.py, add the middleware:
MIDDLEWARE = [
    'crimsonpulse.middleware.CrimsonPulseMiddleware',
    # ... other standard middleware
]

# 2. Add CrimsonPulse telemetry configuration:
CRIMSONPULSE_CONFIG = {
    'API_KEY': '${defaultApiKey || 'YOUR_PROJECT_API_KEY'}',
    'CAPTURE_HEADERS': False,      # Strips Authorization, Cookie & tokens (PII safe)
    'COLLECT_BODY': False,         # Only collect metadata by default
    'ASYNC_BUFFER_SIZE': 100,      # High-throughput non-blocking queue
    'FLUSH_INTERVAL_SECONDS': 2.0, # Async flush interval
}`

  const handleCopy = () => {
    navigator.clipboard.writeText(snippet)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
    addToast({
      type: 'success',
      title: 'Copied',
      message: 'Django settings snippet copied to clipboard',
    })
  }

  return (
    <Modal open={open} onClose={onClose} title="Django SDK Settings Configuration" size="lg">
      <div className="space-y-4">
        <p className="text-xs text-cp-text-secondary">
          Add the following configuration to your Django service <code className="text-cp-text font-mono">settings.py</code> to automatically stream telemetry to CrimsonPulse with zero runtime latency.
        </p>

        <div className="relative">
          <pre className="overflow-x-auto rounded-lg border border-cp-border bg-cp-secondary p-4 font-mono text-xs text-cp-text">
            {snippet}
          </pre>
          <button
            onClick={handleCopy}
            className="absolute top-2 right-2 inline-flex items-center gap-1.5 rounded-md border border-cp-border bg-cp-card px-2.5 py-1 text-xs font-medium text-cp-text hover:bg-cp-elevated transition-colors"
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-400" />
                <span className="text-emerald-400">Copied</span>
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                <span>Copy Snippet</span>
              </>
            )}
          </button>
        </div>

        <div className="rounded-lg border border-cp-border/60 bg-cp-secondary/50 p-3 text-xs text-cp-text-secondary space-y-1">
          <div className="flex items-center gap-1.5 text-cp-text font-semibold">
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
            <span>Zero-PII Token Scrubbing Guaranteed</span>
          </div>
          <p>
            When <code className="text-cp-text font-mono">CAPTURE_HEADERS = False</code>, authorization headers, bearer tokens, and session cookies are completely stripped prior to transmission.
          </p>
        </div>

        <div className="flex justify-end pt-2">
          <button
            onClick={onClose}
            className="rounded-lg bg-cp-crimson px-4 py-2 text-sm font-medium text-white hover:bg-cp-red transition-colors"
          >
            Done
          </button>
        </div>
      </div>
    </Modal>
  )
}

/**
 * Reveal API Key Modal shown immediately when a new project is created.
 */
function ApiKeyRevealModal({
  open,
  onClose,
  project,
}: {
  open: boolean
  onClose: () => void
  project: Project | null
}) {
  const navigate = useNavigate()
  const [copied, setCopied] = useState(false)
  const addToast = useAppStore((s) => s.addToast)

  if (!project) return null

  const keyToDisplay = project.fullKey || project.apiKey

  const handleCopy = () => {
    navigator.clipboard.writeText(keyToDisplay)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
    addToast({
      type: 'success',
      title: 'Copied',
      message: 'API Key copied to clipboard',
    })
  }

  return (
    <Modal open={open} onClose={onClose} title="Project Created & API Key" size="md">
      <div className="space-y-4">
        <div className="flex items-center gap-2.5 rounded-lg border border-emerald-500/20 bg-emerald-500/10 p-3 text-emerald-400">
          <CheckCircle2 className="h-5 w-5 shrink-0" />
          <div className="text-xs">
            <span className="font-semibold text-cp-text">{project.name}</span> has been created in{' '}
            <span className="font-semibold uppercase text-cp-text">{project.environment}</span>.
          </div>
        </div>

        <div className="rounded-lg border border-amber-500/20 bg-amber-500/10 p-3 text-xs text-amber-300 space-y-1">
          <div className="flex items-center gap-1.5 font-semibold">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>Save Your Project API Key</span>
          </div>
          <p className="text-[11px] text-amber-200/80">
            This secret key is only displayed once. Store it in your application's environment configuration before navigating away.
          </p>
        </div>

        <div>
          <label className="block text-xs font-medium text-cp-text">Project API Key</label>
          <div className="mt-1.5 flex items-center gap-2">
            <input
              type="text"
              readOnly
              value={keyToDisplay}
              className="flex-1 rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 font-mono text-xs text-cp-text focus:outline-none"
            />
            <button
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 rounded-lg border border-cp-border bg-cp-card px-3 py-2 text-xs font-semibold text-cp-text hover:bg-cp-elevated transition-colors"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                  <span className="text-emerald-400">Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  <span>Copy</span>
                </>
              )}
            </button>
          </div>
        </div>

        <div className="flex justify-end gap-3 pt-2">
          <button
            onClick={onClose}
            className="rounded-lg border border-cp-border bg-cp-secondary px-4 py-2 text-sm font-medium text-cp-text hover:bg-cp-elevated"
          >
            Stay on Projects
          </button>
          <button
            onClick={() => {
              onClose()
              navigate(`/projects/${project.id}`)
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-cp-crimson px-4 py-2 text-sm font-medium text-white hover:bg-cp-red transition-colors"
          >
            <span>Open Project Details</span>
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      </div>
    </Modal>
  )
}

export default function ProjectsPage() {
  const navigate = useNavigate()
  const addToast = useAppStore((s) => s.addToast)

  const [projects, setProjects] = useState<Project[]>([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [envFilter, setEnvFilter] = useState<EnvironmentType | 'all'>('all')

  const [createModalOpen, setCreateModalOpen] = useState(false)
  const [openApiModalOpen, setOpenApiModalOpen] = useState(false)
  const [sdkSnippetModalOpen, setSdkSnippetModalOpen] = useState(false)
  const [createdProjectForReveal, setCreatedProjectForReveal] = useState<Project | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Project | null>(null)

  // Quickstart dismiss persistent state
  const [showQuickstart, setShowQuickstart] = useState(() => {
    try {
      return localStorage.getItem('cp_dismiss_quickstart') !== 'true'
    } catch {
      return true
    }
  })

  // Debounce search input
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search)
    }, 250)
    return () => clearTimeout(timer)
  }, [search])

  const loadProjects = async (sTerm = debouncedSearch, eFilter = envFilter) => {
    try {
      setLoading(true)
      const data = await projectService.getProjects({
        search: sTerm || undefined,
        environment: eFilter === 'all' ? undefined : eFilter,
      })
      setProjects(data)
    } catch (err) {
      console.error('Failed to load projects:', err)
    } finally {
      setLoading(false)
    }
  }

  // Reload when debouncedSearch or envFilter change
  useEffect(() => {
    loadProjects(debouncedSearch, envFilter)
  }, [debouncedSearch, envFilter])

  const handleDismissQuickstart = () => {
    try {
      localStorage.setItem('cp_dismiss_quickstart', 'true')
    } catch {
      // ignore
    }
    setShowQuickstart(false)
  }

  const handleReopenQuickstart = () => {
    try {
      localStorage.removeItem('cp_dismiss_quickstart')
    } catch {
      // ignore
    }
    setShowQuickstart(true)
  }

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<CreateProjectForm>({
    resolver: zodResolver(createProjectSchema),
    defaultValues: {
      name: '',
      description: '',
      baseUrl: '',
      environment: 'development',
    },
  })

  // Client-side instant filter over projects
  const filteredProjects = useMemo(() => {
    const q = search.trim().toLowerCase()
    return projects.filter((p) => {
      const matchesSearch =
        !q ||
        p.name.toLowerCase().includes(q) ||
        (p.description && p.description.toLowerCase().includes(q)) ||
        (p.baseUrl && p.baseUrl.toLowerCase().includes(q)) ||
        (p.slug && p.slug.toLowerCase().includes(q))

      const matchesEnv = envFilter === 'all' || p.environment === envFilter
      return matchesSearch && matchesEnv
    })
  }, [projects, search, envFilter])

  const onCreateProject = async (data: CreateProjectForm) => {
    try {
      const created = await projectService.createProject({
        name: data.name.trim(),
        description: data.description?.trim() ?? '',
        environment: data.environment,
        baseUrl: data.baseUrl.trim(),
      })
      setProjects((prev) => [created, ...prev])
      setCreateModalOpen(false)
      reset()
      setCreatedProjectForReveal(created)
      addToast({
        type: 'success',
        title: 'Project Created',
        message: `${created.name} has been created successfully.`,
      })
    } catch (err: any) {
      const errorMsg =
        err.response?.data?.message ||
        err.response?.data?.detail ||
        (err.response?.data?.name ? `Name: ${err.response.data.name[0]}` : null) ||
        (err.response?.data?.baseUrl ? `Base URL: ${err.response.data.baseUrl[0]}` : null) ||
        'Failed to create project.'
      addToast({
        type: 'error',
        title: 'Error Creating Project',
        message: errorMsg,
      })
    }
  }

  const onDeleteProject = async () => {
    if (!deleteTarget) return
    try {
      await projectService.deleteProject(deleteTarget.id)
      setProjects((prev) => prev.filter((p) => p.id !== deleteTarget.id))
      addToast({
        type: 'success',
        title: 'Project Deleted',
        message: `${deleteTarget.name} has been permanently deleted.`,
      })
      setDeleteTarget(null)
    } catch {
      addToast({
        type: 'error',
        title: 'Error',
        message: 'Failed to delete project',
      })
    }
  }

  return (
    <div className="space-y-6 pb-12">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-cp-text sm:text-3xl">Projects</h1>
          <p className="mt-1 text-sm text-cp-text-secondary">
            Manage your API projects, monitor ingress health, and configure telemetry collectors
          </p>
        </div>
        <div className="flex items-center gap-2">
          {!showQuickstart && (
            <button
              onClick={handleReopenQuickstart}
              className="inline-flex items-center gap-1.5 rounded-lg border border-cp-border bg-cp-card px-3 py-2.5 text-xs font-medium text-cp-text hover:bg-cp-elevated transition-colors"
              title="Show Developer Quickstart Guide"
            >
              <Sparkles className="h-3.5 w-3.5 text-cp-crimson" />
              <span>Quickstart Guide</span>
            </button>
          )}
          <button
            onClick={() => setOpenApiModalOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-cp-border bg-cp-card px-3.5 py-2.5 text-xs font-semibold text-cp-text hover:bg-cp-elevated transition-colors"
          >
            <FileCode className="h-4 w-4 text-cp-text-secondary" />
            <span>Import OpenAPI Spec</span>
          </button>
          <button
            onClick={() => setCreateModalOpen(true)}
            className="inline-flex items-center gap-2 rounded-lg bg-cp-crimson px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-cp-red"
          >
            <Plus className="h-4 w-4" />
            <span>Create Project</span>
          </button>
        </div>
      </div>

      {/* Developer Quickstart Banner */}
      {showQuickstart && (
        <div className="relative overflow-hidden rounded-xl border border-cp-border bg-cp-card p-5">
          <div className="flex items-start justify-between">
            <div className="flex items-center gap-2.5 text-cp-text font-semibold text-sm">
              <Sparkles className="h-4 w-4 text-cp-crimson" />
              <span>Developer Quickstart: Onboard an API Service in 3 Steps</span>
            </div>
            <button
              onClick={handleDismissQuickstart}
              className="text-xs text-cp-text-secondary hover:text-cp-text p-1"
              title="Dismiss quickstart banner"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <p className="mt-1 text-xs text-cp-text-secondary">
            Follow this quick integration path to begin live telemetry ingestion and AI anomaly tracking:
          </p>

          <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3">
            {/* Step 1 */}
            <div className="rounded-lg border border-cp-border/70 bg-cp-secondary p-3.5 space-y-1.5">
              <div className="flex items-center gap-2 font-mono text-xs font-semibold text-cp-crimson">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-cp-crimson text-white text-[10px]">
                  1
                </span>
                Install Python SDK
              </div>
              <p className="text-[11px] text-cp-text-secondary">
                Install the official client into your Django environment:
              </p>
              <pre className="rounded bg-cp-card p-2 font-mono text-[11px] text-cp-text border border-cp-border overflow-x-auto">
                pip install crimsonpulse
              </pre>
              <p className="text-[10px] text-cp-text-secondary/70">
                Or editable: <code className="text-cp-text">pip install -e /path/to/sdk/python</code>
              </p>
            </div>

            {/* Step 2 */}
            <div className="rounded-lg border border-cp-border/70 bg-cp-secondary p-3.5 space-y-1.5">
              <div className="flex items-center gap-2 font-mono text-xs font-semibold text-cp-crimson">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-cp-crimson text-white text-[10px]">
                  2
                </span>
                Configure Middleware
              </div>
              <p className="text-[11px] text-cp-text-secondary">
                Set <code className="text-cp-text">CAPTURE_HEADERS = False</code> in settings.py to prevent token leakage.
              </p>
              <button
                type="button"
                onClick={() => setSdkSnippetModalOpen(true)}
                className="inline-flex items-center gap-1 text-[11px] text-cp-crimson hover:underline font-medium pt-1"
              >
                <span>View SDK Settings snippet</span>
                <ArrowRight className="h-3 w-3" />
              </button>
            </div>

            {/* Step 3 */}
            <div className="rounded-lg border border-cp-border/70 bg-cp-secondary p-3.5 space-y-1.5">
              <div className="flex items-center gap-2 font-mono text-xs font-semibold text-cp-crimson">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-cp-crimson text-white text-[10px]">
                  3
                </span>
                Register Endpoints
              </div>
              <p className="text-[11px] text-cp-text-secondary">
                Automatic runtime discovery or pre-seed baseline via OpenAPI:
              </p>
              <button
                type="button"
                onClick={() => setOpenApiModalOpen(true)}
                className="inline-flex items-center gap-1 text-[11px] text-cp-crimson hover:underline font-medium pt-1"
              >
                <span>Upload OpenAPI 3.0 / 3.1 Spec</span>
                <ArrowRight className="h-3 w-3" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Filters */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <SearchInput
          value={search}
          onChange={setSearch}
          placeholder="Search projects by name, slug, or URL..."
          className="w-full sm:w-80"
        />
        <select
          value={envFilter}
          onChange={(e) => setEnvFilter(e.target.value as EnvironmentType | 'all')}
          className="rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-sm text-cp-text transition-colors focus:border-cp-crimson/50 focus:outline-none focus:ring-1 focus:ring-cp-crimson/30"
        >
          <option value="all">All Environments</option>
          <option value="production">Production</option>
          <option value="staging">Staging</option>
          <option value="development">Development</option>
        </select>
        <div className="text-xs text-cp-text-secondary ml-auto hidden sm:block">
          Showing <span className="font-semibold text-cp-text">{filteredProjects.length}</span> of {projects.length} projects
        </div>
      </div>

      {/* Project Grid */}
      {loading ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="h-48 rounded-xl bg-cp-card animate-pulse border border-cp-border" />
          ))}
        </div>
      ) : filteredProjects.length === 0 ? (
        <div className="rounded-xl border border-cp-border bg-cp-card p-12 text-center">
          <Layers className="mx-auto h-10 w-10 text-cp-text-secondary/40" />
          <h3 className="mt-3 text-base font-semibold text-cp-text">No Projects Found</h3>
          <p className="mt-1 text-xs text-cp-text-secondary max-w-sm mx-auto">
            {search || envFilter !== 'all'
              ? 'No projects matched your search criteria. Try adjusting your filters or clearing your query.'
              : 'Get started by creating your first project or importing an OpenAPI specification.'}
          </p>
          <div className="mt-4 flex items-center justify-center gap-3">
            {(search || envFilter !== 'all') && (
              <button
                onClick={() => {
                  setSearch('')
                  setEnvFilter('all')
                }}
                className="rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-xs font-semibold text-cp-text hover:bg-cp-elevated transition-colors"
              >
                Clear Filters
              </button>
            )}
            <button
              onClick={() => setCreateModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-cp-crimson px-4 py-2 text-xs font-semibold text-white hover:bg-cp-red transition-colors"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Create Project</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          <AnimatePresence mode="popLayout">
            {filteredProjects.map((project) => (
              <motion.div
                key={project.id}
                layout
                initial={{ opacity: 0, scale: 0.95 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.95 }}
                transition={{ duration: 0.2 }}
                onClick={() => navigate(`/projects/${project.id}`)}
                className="group cursor-pointer rounded-xl border border-cp-border bg-cp-card p-5 transition-all hover:border-cp-crimson/30 hover:bg-cp-elevated flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-start justify-between">
                    <div className="min-w-0 flex-1">
                      <h3 className="text-lg font-semibold text-cp-text group-hover:text-cp-crimson transition-colors truncate">
                        {project.name}
                      </h3>
                      <div className="mt-1.5 flex items-center gap-2">
                        <EnvironmentBadge environment={project.environment} />
                        <div title={project.healthReason || `Project health: ${project.health}`}>
                          <HealthBadge status={project.health} />
                        </div>
                      </div>
                    </div>
                    <button
                      onClick={(e) => {
                        e.stopPropagation()
                        setDeleteTarget(project)
                      }}
                      className="rounded-lg p-1.5 text-cp-text-secondary opacity-0 transition-all hover:bg-cp-card hover:text-cp-critical group-hover:opacity-100"
                      title="Delete project"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>

                  {project.healthReason && (
                    <div className="mt-2 text-[11px] text-cp-text-secondary/80 truncate" title={project.healthReason}>
                      <span className="text-cp-text-secondary">Health: </span>
                      {project.healthReason}
                    </div>
                  )}

                  <p className="mt-2.5 line-clamp-2 text-xs text-cp-text-secondary">
                    {project.description || 'No description provided.'}
                  </p>

                  <div className="mt-3 flex items-center gap-1.5 text-xs font-mono text-cp-text-secondary">
                    <Globe className="h-3.5 w-3.5 shrink-0 text-cp-text-secondary/60" />
                    <span className="truncate">{project.baseUrl || 'No base URL configured'}</span>
                  </div>
                </div>

                <div className="mt-4 flex items-center justify-between border-t border-cp-border pt-3 text-xs">
                  <div className="flex items-center gap-1 text-cp-text-secondary" title={`${project.endpointCount} registered endpoints`}>
                    <Layers className="h-3.5 w-3.5" />
                    <span className="font-mono text-cp-text">{project.endpointCount}</span>
                    <span>endpoints</span>
                  </div>
                  <div
                    className="flex flex-col text-right text-cp-text-secondary"
                    title={
                      project.preflightRequests
                        ? `${project.totalRequests} total (${project.appRequests ?? project.totalRequests} app reqs, ${project.preflightRequests} OPTIONS preflights)`
                        : `${project.totalRequests} total requests`
                    }
                  >
                    <div className="flex items-center gap-1 justify-end">
                      <BarChart3 className="h-3.5 w-3.5" />
                      <span className="font-mono text-cp-text">{formatNumber(project.totalRequests)}</span>
                      <span>reqs</span>
                    </div>
                    {project.preflightRequests !== undefined && project.preflightRequests > 0 && (
                      <span className="text-[10px] text-cp-text-secondary/70">
                        {formatNumber(project.appRequests ?? project.totalRequests)} app · {formatNumber(project.preflightRequests)} preflight
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1 text-cp-text-secondary" title={`Error Rate: ${formatPercentage(project.errorRate)}`}>
                    <AlertTriangle className="h-3.5 w-3.5 text-cp-warning" />
                    <span
                      className={cn(
                        'font-mono',
                        project.errorRate > 0.05 ? 'text-cp-critical font-semibold' : 'text-cp-text'
                      )}
                    >
                      {formatPercentage(project.errorRate)}
                    </span>
                  </div>
                </div>
              </motion.div>
            ))}
          </AnimatePresence>
        </div>
      )}

      {/* Create Project Modal */}
      <Modal
        open={createModalOpen}
        onClose={() => setCreateModalOpen(false)}
        title="Create New Project"
      >
        <form onSubmit={handleSubmit(onCreateProject)} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-cp-text">Project Name</label>
            <input
              {...register('name')}
              placeholder="e.g. Nexus Commerce API"
              className={cn(
                'mt-1.5 w-full rounded-lg border bg-cp-secondary px-3 py-2 text-sm text-cp-text placeholder:text-cp-text-secondary/50',
                'focus:outline-none focus:ring-1 transition-colors',
                errors.name
                  ? 'border-cp-critical focus:ring-cp-critical/30'
                  : 'border-cp-border focus:border-cp-crimson/50 focus:ring-cp-crimson/30'
              )}
            />
            {errors.name && (
              <p className="mt-1 text-xs text-cp-critical">{errors.name.message}</p>
            )}
          </div>

          <div>
            <label className="block text-sm font-medium text-cp-text">Description</label>
            <textarea
              {...register('description')}
              rows={3}
              placeholder="Brief description of the service..."
              className="mt-1.5 w-full rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-sm text-cp-text placeholder:text-cp-text-secondary/50 focus:border-cp-crimson/50 focus:outline-none focus:ring-1 focus:ring-cp-crimson/30 transition-colors"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-cp-text">Base URL</label>
            <input
              {...register('baseUrl')}
              placeholder="http://127.0.0.1:8001 or https://api.example.com"
              className={cn(
                'mt-1.5 w-full rounded-lg border bg-cp-secondary px-3 py-2 text-sm font-mono text-cp-text placeholder:text-cp-text-secondary/50',
                'focus:outline-none focus:ring-1 transition-colors',
                errors.baseUrl
                  ? 'border-cp-critical focus:ring-cp-critical/30'
                  : 'border-cp-border focus:border-cp-crimson/50 focus:ring-cp-crimson/30'
              )}
            />
            {errors.baseUrl && (
              <p className="mt-1 text-xs text-cp-critical">{errors.baseUrl.message}</p>
            )}
            <p className="mt-1 text-[11px] text-cp-text-secondary">
              Local addresses (<code className="text-cp-text">localhost</code>, <code className="text-cp-text">127.0.0.1</code>) allowed in development and staging.
            </p>
          </div>

          <div>
            <label className="block text-sm font-medium text-cp-text">Environment</label>
            <select
              {...register('environment')}
              className="mt-1.5 w-full rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-sm text-cp-text focus:border-cp-crimson/50 focus:outline-none focus:ring-1 focus:ring-cp-crimson/30 transition-colors"
            >
              <option value="development">Development</option>
              <option value="staging">Staging</option>
              <option value="production">Production</option>
            </select>
          </div>

          <div className="mt-6 flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => setCreateModalOpen(false)}
              className="rounded-lg border border-cp-border bg-cp-secondary px-4 py-2 text-sm font-medium text-cp-text transition-colors hover:bg-cp-elevated"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="rounded-lg bg-cp-crimson px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-cp-red disabled:opacity-50"
            >
              {isSubmitting ? 'Creating...' : 'Create Project'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Delete Confirmation Modal */}
      <DeleteConfirmModal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={onDeleteProject}
        title="Delete Project"
        message={`Are you sure you want to delete "${deleteTarget?.name}"? All associated telemetry and incidents will be permanently removed.`}
      />

      {/* In-page OpenAPI Spec Import Modal */}
      <ImportOpenApiModal
        open={openApiModalOpen}
        onClose={() => setOpenApiModalOpen(false)}
        projects={projects}
        onSuccess={() => loadProjects()}
      />

      {/* SDK Snippet Modal */}
      <SdkSnippetModal
        open={sdkSnippetModalOpen}
        onClose={() => setSdkSnippetModalOpen(false)}
        defaultApiKey={projects[0]?.apiKey}
      />

      {/* API Key Reveal Modal on Creation */}
      <ApiKeyRevealModal
        open={Boolean(createdProjectForReveal)}
        onClose={() => setCreatedProjectForReveal(null)}
        project={createdProjectForReveal}
      />
    </div>
  )
}
