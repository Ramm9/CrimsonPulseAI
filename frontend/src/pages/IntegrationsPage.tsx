import { useState, useEffect, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Plug,
  Copy,
  Check,
  Key,
  Trash2,
  Plus,
  RefreshCw,
  Terminal,
  ShieldCheck,
  CheckCircle2,
  FileCode,
  Eye,
  EyeOff,
  AlertTriangle,
  Lock,
  Radio,
} from 'lucide-react'
import { integrationService } from '@/services/integrationService'
import { telemetryService, type LiveTrafficMeta } from '@/services/telemetryService'
import { endpointService } from '@/services/endpointService'
import { projectService } from '@/services/projectService'
import { isDemoModeActive } from '@/services/api'
import type { ApiKey, HttpMethod, TelemetryEvent } from '@/types'
import { Tabs } from '@/components/shared/Tabs'
import { Modal } from '@/components/shared/Modal'
import { ConfirmDialog } from '@/components/shared/ConfirmDialog'
import { formatRelativeTime } from '@/utils/helpers'
import { useAppStore } from '@/store/appStore'

export function IntegrationsPage() {
  const navigate = useNavigate()
  const { addToast, currentProject, currentEnvironment, projects, setProjects } = useAppStore()
  const isDemo = isDemoModeActive()

  const [apiKeys, setApiKeys] = useState<ApiKey[]>([])
  const [activeTab, setActiveTab] = useState('python_sdk')
  const [copiedMap, setCopiedMap] = useState<Record<string, boolean>>({})

  // Live SDK telemetry verification state
  const [telemetryMeta, setTelemetryMeta] = useState<LiveTrafficMeta | null>(null)
  const [recentEvents, setRecentEvents] = useState<TelemetryEvent[]>([])
  const [checkingPing, setCheckingPing] = useState(false)

  // Generate Key Modal
  const [keyModalOpen, setKeyModalOpen] = useState(false)
  const [newKeyName, setNewKeyName] = useState('')
  const [selectedKeyProjectId, setSelectedKeyProjectId] = useState<string>('')
  const [creatingKey, setCreatingKey] = useState(false)
  const [newlyCreatedKey, setNewlyCreatedKey] = useState<string | null>(null)
  const [showNewKey, setShowNewKey] = useState(true)
  const [acknowledgedCopy, setAcknowledgedCopy] = useState(false)

  // Manual route registration state
  const [manualProjectId, setManualProjectId] = useState<string>('')
  const [manualMethod, setManualMethod] = useState<HttpMethod>('GET')
  const [manualPath, setManualPath] = useState('')
  const [registeringEndpoint, setRegisteringEndpoint] = useState(false)

  // Revoke Key state
  const [keyToRevoke, setKeyToRevoke] = useState<ApiKey | null>(null)
  const [rotatingKeyId, setRotatingKeyId] = useState<string | null>(null)

  const refreshTelemetryStatus = useCallback(async () => {
    setCheckingPing(true)
    try {
      const stream = await telemetryService.getLiveTrafficStream({
        projectId: currentProject || undefined,
        environment: currentEnvironment,
        limit: 15,
      })
      setTelemetryMeta(stream.meta)
      setRecentEvents(stream.events)
    } catch {
      // ignore initial failure
    } finally {
      setCheckingPing(false)
    }
  }, [currentProject, currentEnvironment])

  useEffect(() => {
    integrationService.getApiKeys().then(setApiKeys).catch(() => {})
    if (projects.length === 0) {
      projectService.getProjects().then((list) => {
        if (list.length > 0) setProjects(list)
      }).catch(() => {})
    }
  }, [projects.length, setProjects])

  useEffect(() => {
    const defaultProj =
      (currentProject && currentProject !== 'all' ? currentProject : projects[0]?.id) || ''
    if (defaultProj && !selectedKeyProjectId) setSelectedKeyProjectId(defaultProj)
    if (defaultProj && !manualProjectId) setManualProjectId(defaultProj)
  }, [currentProject, projects, selectedKeyProjectId, manualProjectId])

  useEffect(() => {
    refreshTelemetryStatus()
  }, [refreshTelemetryStatus])

  const handleRotateKey = async (k: ApiKey) => {
    try {
      setRotatingKeyId(k.id)
      const res = await integrationService.rotateApiKey(k.id)
      setNewlyCreatedKey(res.fullKey)
      setShowNewKey(true)
      setAcknowledgedCopy(false)
      setKeyModalOpen(true)
      const updatedKeys = await integrationService.getApiKeys()
      setApiKeys(updatedKeys)
      addToast({
        id: Math.random().toString(),
        type: 'success',
        title: 'Key Rotated',
        message: `API key "${k.name}" rotated. Copy the new secret token now.`,
      })
    } catch (err: any) {
      addToast({
        id: Math.random().toString(),
        type: 'error',
        title: 'Rotation Failed',
        message: err.message || 'Failed to rotate key.',
      })
    } finally {
      setRotatingKeyId(null)
    }
  }

  const copyText = (key: string, text: string) => {
    navigator.clipboard.writeText(text)
    setCopiedMap((prev) => ({ ...prev, [key]: true }))
    setTimeout(() => {
      setCopiedMap((prev) => ({ ...prev, [key]: false }))
    }, 2000)
    addToast({
      type: 'success',
      title: 'Copied',
      message: 'Code snippet copied to clipboard',
    })
  }

  const handleGenerateKey = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newKeyName.trim()) return

    try {
      setCreatingKey(true)
      const targetProj =
        selectedKeyProjectId ||
        (currentProject && currentProject !== 'all' ? currentProject : projects[0]?.id)
      const key = await integrationService.generateApiKey(newKeyName.trim(), targetProj)
      setNewlyCreatedKey(key.fullKey || key.key)
      setShowNewKey(true)
      setAcknowledgedCopy(false)
      const refreshed = await integrationService.getApiKeys()
      setApiKeys(refreshed)
      setNewKeyName('')
      addToast({
        type: 'success',
        title: 'API Key Created',
        message: `Key '${key.name}' generated. Copy the secret now.`,
      })
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Generation Failed',
        message: err.message || 'Could not generate API key.',
      })
    } finally {
      setCreatingKey(false)
    }
  }

  const handleRevokeKey = async () => {
    if (!keyToRevoke) return
    try {
      await integrationService.revokeApiKey(keyToRevoke.id)
      const refreshed = await integrationService.getApiKeys()
      setApiKeys(refreshed)
      setKeyToRevoke(null)
      addToast({
        type: 'info',
        title: 'Key Revoked',
        message: 'The selected API key has been revoked',
      })
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Revoke Failed',
        message: err.message || 'Could not revoke API key.',
      })
    }
  }

  const handleManualEndpointSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const targetProj =
      manualProjectId ||
      (currentProject && currentProject !== 'all' ? currentProject : projects[0]?.id)
    if (!targetProj) {
      addToast({
        type: 'error',
        title: 'Project Required',
        message: 'Select a target project before registering an endpoint.',
      })
      return
    }
    if (!manualPath.trim()) return

    try {
      setRegisteringEndpoint(true)
      const created = await endpointService.createEndpoint({
        projectId: targetProj,
        method: manualMethod,
        path: manualPath.trim(),
      })
      setManualPath('')
      addToast({
        type: 'success',
        title: 'Endpoint Registered',
        message: `${created.method} ${created.path} persisted to project endpoint registry.`,
      })
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Registration Failed',
        message: err.response?.data?.message || err.message || 'Could not register endpoint.',
      })
    } finally {
      setRegisteringEndpoint(false)
    }
  }

  const tabs = [
    { id: 'python_sdk', label: 'Python / Django SDK' },
    { id: 'openapi_import', label: 'OpenAPI Specification' },
    { id: 'manual_registration', label: 'Manual Discovery' },
  ]

  const detectedEnv =
    projects.find((p) => p.id === currentProject || p.slug === currentProject)?.environment ||
    currentEnvironment ||
    'development'
  const detectedSdkVersion =
    recentEvents.find((ev) => ev.sdkVersion)?.sdkVersion || 'crimsonpulse-python/1.0.0'
  const activeEnvsList = Array.from(
    new Set(
      [
        ...recentEvents.map((e) => e.environment).filter(Boolean),
        ...projects.map((p) => p.environment).filter(Boolean),
      ].map((env) => env.charAt(0).toUpperCase() + env.slice(1)),
    ),
  )

  const installCode = `pip install crimsonpulse`

  const envExportCode = `export CRIMSONPULSE_PROJECT_KEY="YOUR_PROJECT_KEY"
export CRIMSONPULSE_API_URL="http://127.0.0.1:8000/api/v1/ingest/events/"
export CRIMSONPULSE_ENV="${detectedEnv}"`

  const settingsCode = `# settings.py
import os

CRIMSONPULSE_CONFIG = {
    "ENABLED": True,
    # Best practice: configure via environment variable (or replace with YOUR_PROJECT_KEY)
    "API_KEY": os.environ.get("CRIMSONPULSE_PROJECT_KEY", "YOUR_PROJECT_KEY"),
    "API_URL": os.environ.get("CRIMSONPULSE_API_URL", "http://127.0.0.1:8000/api/v1/ingest/events/"),
    "ENVIRONMENT": os.environ.get("CRIMSONPULSE_ENV", "${detectedEnv}"),
    "CAPTURE_HEADERS": False,  # Default False: never capture Authorization tokens, cookies, or secrets
}

# Add CrimsonPulseMiddleware to the top of MIDDLEWARE for accurate latency
MIDDLEWARE = [
    'crimsonpulse.middleware.CrimsonPulseMiddleware',
    # ... your existing middleware stack
]`

  const middlewareCode = `# settings.py
MIDDLEWARE = [
    'crimsonpulse.middleware.CrimsonPulseMiddleware',
    # ... your existing middleware stack
]`

  const verifyCode = `# Verify SDK middleware is enabled and send a test HTTP request to your instrumented Django service:
python manage.py shell -c "from django.conf import settings; print('CrimsonPulse config:', settings.CRIMSONPULSE_CONFIG.get('ENABLED'), settings.CRIMSONPULSE_CONFIG.get('ENVIRONMENT'))"`

  const sdkConnected = telemetryMeta?.sdkStatus?.connected ?? false
  const sdkHasHistory = Boolean(telemetryMeta?.sdkStatus?.lastSeen)

  return (
    <div className="space-y-6 pb-12">
      {/* Header */}
      <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-cp-text sm:text-3xl flex items-center gap-2.5">
            <Plug className="h-7 w-7 text-cp-crimson" />
            Connect your application to CrimsonPulse AI
          </h1>
          <p className="text-sm text-cp-text-secondary">
            Integrate our high-performance Python telemetry middleware into your Django & FastAPI clusters
          </p>
        </div>
      </div>

      {/* Integration Status Banner */}
      <div className="rounded-xl border border-cp-border bg-cp-card p-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3">
            <div
              className={`flex h-10 w-10 items-center justify-center rounded-lg ${
                isDemo
                  ? 'bg-amber-500/15 text-amber-400'
                  : sdkConnected
                  ? 'bg-cp-healthy/15 text-cp-healthy'
                  : sdkHasHistory
                  ? 'bg-amber-500/15 text-amber-400'
                  : 'bg-cp-elevated text-cp-text-secondary'
              }`}
            >
              {sdkConnected ? (
                <CheckCircle2 className="h-5 w-5" />
              ) : sdkHasHistory ? (
                <Radio className="h-5 w-5" />
              ) : (
                <Plug className="h-5 w-5" />
              )}
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-base font-semibold text-cp-text">
                  {isDemo
                    ? 'Demo Telemetry Simulation Active'
                    : telemetryMeta?.sdkStatus?.message || 'Checking SDK Telemetry Status...'}
                </span>
                {sdkConnected && <span className="h-2 w-2 rounded-full bg-cp-healthy animate-pulse" />}
              </div>
              <p className="text-xs text-cp-text-secondary">
                {isDemo
                  ? 'Synthetic telemetry streaming in demo mode.'
                  : telemetryMeta?.sdkStatus?.lastSeen
                  ? `Last event received ${formatRelativeTime(telemetryMeta.sdkStatus.lastSeen)} • ${(
                      telemetryMeta.totalHistorical ?? telemetryMeta.totalMatching
                    ).toLocaleString()} total events ingested`
                  : `No telemetry ingested yet for ${currentEnvironment} environment.`}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-6 text-xs font-mono">
            <div>
              <span className="text-cp-text-secondary block">Project Environments:</span>
              <span className="text-cp-text font-bold">
                {activeEnvsList.length > 0 ? activeEnvsList.join(', ') : currentEnvironment}
              </span>
            </div>
            <div>
              <span className="text-cp-text-secondary block">SDK Agent:</span>
              <span className="text-cp-healthy font-bold">{detectedSdkVersion}</span>
            </div>
            <button
              type="button"
              onClick={refreshTelemetryStatus}
              disabled={checkingPing}
              className="inline-flex items-center gap-1.5 rounded-lg border border-cp-border bg-cp-elevated px-3 py-1.5 font-sans text-xs font-medium text-cp-text hover:bg-cp-border transition-colors"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${checkingPing ? 'animate-spin' : ''}`} />
              Check SDK Ping
            </button>
          </div>
        </div>
      </div>

      {/* Tabs */}
      <Tabs tabs={tabs} activeTab={activeTab} onChange={setActiveTab} />

      {/* TAB 1: PYTHON / DJANGO SDK */}
      {activeTab === 'python_sdk' && (
        <div className="space-y-6">
          {/* Step 1: Install */}
          <div className="rounded-xl border border-cp-border bg-cp-card p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-cp-text flex items-center gap-2">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-cp-crimson text-white text-[10px] font-bold">
                  1
                </span>
                Install the Python SDK
              </h3>
              <button
                onClick={() => copyText('install', installCode)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-cp-border bg-cp-elevated px-2.5 py-1 text-xs text-cp-text hover:bg-cp-border transition-colors"
              >
                {copiedMap['install'] ? <Check className="h-3.5 w-3.5 text-cp-healthy" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedMap['install'] ? 'Copied' : 'Copy'}
              </button>
            </div>
            <pre className="rounded-lg border border-cp-border bg-cp-secondary p-3 font-mono text-xs text-cp-text overflow-x-auto">
              {installCode}
            </pre>
          </div>

          {/* Step 2: Settings */}
          <div className="rounded-xl border border-cp-border bg-cp-card p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-cp-text flex items-center gap-2">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-cp-crimson text-white text-[10px] font-bold">
                  2
                </span>
                Configure CRIMSONPULSE settings
              </h3>
              <button
                onClick={() => copyText('settings', settingsCode)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-cp-border bg-cp-elevated px-2.5 py-1 text-xs text-cp-text hover:bg-cp-border transition-colors"
              >
                {copiedMap['settings'] ? <Check className="h-3.5 w-3.5 text-cp-healthy" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedMap['settings'] ? 'Copied' : 'Copy'}
              </button>
            </div>
            <pre className="rounded-lg border border-cp-border bg-cp-secondary p-3 font-mono text-xs text-cp-text overflow-x-auto">
              {settingsCode}
            </pre>

            {/* Environment variable export snippet */}
            <div className="space-y-1.5 pt-1">
              <div className="flex items-center justify-between text-xs text-cp-text-secondary">
                <span>Set your project key via shell or container environment:</span>
                <button
                  onClick={() => copyText('envExport', envExportCode)}
                  className="inline-flex items-center gap-1 text-[11px] text-cp-crimson hover:underline"
                >
                  {copiedMap['envExport'] ? <Check className="h-3 w-3 text-cp-healthy" /> : <Copy className="h-3 w-3" />}
                  {copiedMap['envExport'] ? 'Copied' : 'Copy'}
                </button>
              </div>
              <pre className="rounded-lg border border-cp-border/70 bg-cp-secondary p-2.5 font-mono text-[11px] text-cp-text-secondary overflow-x-auto">
                {envExportCode}
              </pre>
            </div>

            {/* SDK Security & Redaction Assurance Box */}
            <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/5 p-3.5 text-xs text-cp-text space-y-1.5">
              <div className="flex items-center gap-2 font-semibold text-cp-healthy">
                <ShieldCheck className="h-4 w-4 shrink-0" />
                <span>Credential Redaction & Zero-Secret Guarantee</span>
              </div>
              <p className="text-cp-text-secondary leading-relaxed">
                <code className="text-cp-text font-mono">CAPTURE_HEADERS</code> is set to <code className="text-cp-healthy font-mono">False</code> by default. The CrimsonPulse SDK automatically scrubs sensitive HTTP headers (<code className="font-mono">Authorization</code>, <code className="font-mono">Proxy-Authorization</code>, <code className="font-mono">Cookie</code>, <code className="font-mono">Set-Cookie</code>, <code className="font-mono">X-Api-Key</code>, <code className="font-mono">X-Auth-Token</code>) client-side before any telemetry payload is dispatched. Bearer tokens, cookies, and secret values are never transmitted or stored.
              </p>
            </div>
          </div>

          {/* Step 3: Middleware */}
          <div className="rounded-xl border border-cp-border bg-cp-card p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-cp-text flex items-center gap-2">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-cp-crimson text-white text-[10px] font-bold">
                  3
                </span>
                Register CrimsonPulseMiddleware
              </h3>
              <button
                onClick={() => copyText('middleware', middlewareCode)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-cp-border bg-cp-elevated px-2.5 py-1 text-xs text-cp-text hover:bg-cp-border transition-colors"
              >
                {copiedMap['middleware'] ? <Check className="h-3.5 w-3.5 text-cp-healthy" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedMap['middleware'] ? 'Copied' : 'Copy'}
              </button>
            </div>
            <pre className="rounded-lg border border-cp-border bg-cp-secondary p-3 font-mono text-xs text-cp-text overflow-x-auto">
              {middlewareCode}
            </pre>
          </div>

          {/* Step 4: Verify */}
          <div className="rounded-xl border border-cp-border bg-cp-card p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-cp-text flex items-center gap-2">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-cp-crimson text-white text-[10px] font-bold">
                  4
                </span>
                Verify Connection
              </h3>
              <button
                onClick={() => copyText('verify', verifyCode)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-cp-border bg-cp-elevated px-2.5 py-1 text-xs text-cp-text hover:bg-cp-border transition-colors"
              >
                {copiedMap['verify'] ? <Check className="h-3.5 w-3.5 text-cp-healthy" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedMap['verify'] ? 'Copied' : 'Copy'}
              </button>
            </div>
            <pre className="rounded-lg border border-cp-border bg-cp-secondary p-3 font-mono text-xs text-cp-text overflow-x-auto">
              {verifyCode}
            </pre>
          </div>
        </div>
      )}

      {/* TAB 2: OPENAPI IMPORT */}
      {activeTab === 'openapi_import' && (
        <div className="rounded-xl border border-dashed border-cp-border bg-cp-card p-12 text-center">
          <FileCode className="mx-auto h-12 w-12 text-cp-crimson" />
          <h3 className="mt-4 text-base font-semibold text-cp-text">Import OpenAPI / Swagger Spec</h3>
          <p className="mt-1 text-xs text-cp-text-secondary max-w-md mx-auto">
            Upload your OpenAPI v3.0 JSON or YAML schema on the Projects page to import route baselines into your project.
          </p>
          <button
            type="button"
            onClick={() => navigate('/projects')}
            className="mt-6 inline-flex items-center gap-2 rounded-lg bg-cp-crimson px-4 py-2 text-xs font-semibold text-white hover:bg-cp-red transition-colors"
          >
            Open Projects & Spec Importer
          </button>
        </div>
      )}

      {/* TAB 3: MANUAL REGISTRATION */}
      {activeTab === 'manual_registration' && (
        <form
          onSubmit={handleManualEndpointSubmit}
          className="rounded-xl border border-cp-border bg-cp-card p-6 space-y-4 max-w-xl"
        >
          <h3 className="text-base font-semibold text-cp-text">Manual Route Registration</h3>
          <p className="text-xs text-cp-text-secondary">
            Manually register internal endpoints directly into PostgreSQL before SDK traffic arrives.
          </p>
          <div className="space-y-3">
            {projects.length > 0 && (
              <div>
                <label className="block text-xs font-medium text-cp-text-secondary mb-1">Target Project</label>
                <select
                  value={manualProjectId}
                  onChange={(e) => setManualProjectId(e.target.value)}
                  className="w-full rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-xs text-cp-text"
                >
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.environment})
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-cp-text-secondary mb-1">Method</label>
              <select
                value={manualMethod}
                onChange={(e) => setManualMethod(e.target.value as HttpMethod)}
                className="w-full rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-xs text-cp-text"
              >
                <option value="GET">GET</option>
                <option value="POST">POST</option>
                <option value="PUT">PUT</option>
                <option value="PATCH">PATCH</option>
                <option value="DELETE">DELETE</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-cp-text-secondary mb-1">Endpoint Path</label>
              <input
                type="text"
                value={manualPath}
                onChange={(e) => setManualPath(e.target.value)}
                placeholder="/api/v1/internal/healthz"
                required
                className="w-full rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-xs font-mono text-cp-text"
              />
            </div>
            <button
              type="submit"
              disabled={registeringEndpoint || !manualPath.trim()}
              className="rounded-lg bg-cp-crimson px-4 py-2 text-xs font-semibold text-white hover:bg-cp-red disabled:opacity-50"
            >
              {registeringEndpoint ? 'Registering...' : 'Add Endpoint'}
            </button>
          </div>
        </form>
      )}

      {/* API Keys Management Section */}
      <div className="rounded-xl border border-cp-border bg-cp-card p-5 space-y-4">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="text-base font-semibold text-cp-text flex items-center gap-2">
              <Key className="h-4 w-4 text-cp-crimson" /> API Ingest Keys
            </h3>
            <p className="text-xs text-cp-text-secondary">
              API ingest keys authenticate telemetry streams dispatched by the CrimsonPulse SDK to our ingestion pipeline
            </p>
          </div>

          <button
            onClick={() => {
              setNewlyCreatedKey(null)
              setAcknowledgedCopy(false)
              setKeyModalOpen(true)
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-cp-crimson px-3.5 py-2 text-xs font-semibold text-white hover:bg-cp-red transition-colors self-start sm:self-auto"
          >
            <Plus className="h-3.5 w-3.5" /> Generate Ingest Key
          </button>
        </div>

        {/* API Keys Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-cp-border bg-cp-secondary/80 text-cp-text-secondary uppercase">
              <tr>
                <th className="py-2.5 px-4">Key Label</th>
                <th className="py-2.5 px-4">API Key Token</th>
                <th className="py-2.5 px-4">Status</th>
                <th className="py-2.5 px-4 text-right">Created</th>
                <th className="py-2.5 px-4 text-right">Last Used</th>
                <th className="py-2.5 px-4 text-center">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-cp-border/40 font-mono">
              {apiKeys.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 px-4 text-center font-sans text-xs text-cp-text-secondary">
                    No ingest keys generated yet. Create a key above to start collecting SDK telemetry.
                  </td>
                </tr>
              ) : (
                apiKeys.map((k) => {
                  return (
                    <tr key={k.id} className="hover:bg-cp-elevated/40">
                      <td className="py-3 px-4 font-sans font-semibold text-cp-text">
                        <div>{k.name}</div>
                        {k.projectName && (
                          <div className="text-[10px] font-normal text-cp-text-secondary">{k.projectName}</div>
                        )}
                      </td>
                    <td className="py-3 px-4 text-cp-text-secondary">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-cp-text">{k.key}</span>
                        <span
                          className="inline-flex items-center gap-1 rounded bg-cp-elevated px-1.5 py-0.5 text-[10px] text-cp-text-secondary"
                          title="Stored securely as SHA-256 hash. Plaintext secret is never readable after generation."
                        >
                          <Lock className="h-2.5 w-2.5 text-cp-text-secondary" /> Hashed
                        </span>
                        <button
                          type="button"
                          onClick={() => copyText(k.id, k.key)}
                          className="rounded p-1 text-cp-text-secondary/70 hover:text-cp-text hover:bg-cp-elevated transition-colors"
                          title="Copy masked identifier"
                        >
                          {copiedMap[k.id] ? (
                            <Check className="h-3 w-3 text-cp-healthy" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                        </button>
                      </div>
                    </td>
                    <td className="py-3 px-4">
                      <span
                        className={`inline-block px-2 py-0.5 rounded text-[10px] font-sans font-bold capitalize ${
                          k.status === 'active'
                            ? 'bg-cp-healthy/15 text-cp-healthy'
                            : 'bg-cp-critical/15 text-cp-critical'
                        }`}
                      >
                        {k.status}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right text-cp-text-secondary font-sans">
                      {formatRelativeTime(k.createdAt)}
                    </td>
                    <td className="py-3 px-4 text-right text-cp-text-secondary font-sans">
                      {k.lastUsed ? formatRelativeTime(k.lastUsed) : 'Never'}
                    </td>
                    <td className="py-3 px-4 text-center">
                      {k.status === 'active' && (
                        <div className="flex items-center justify-center gap-1">
                          <button
                            onClick={() => handleRotateKey(k)}
                            disabled={rotatingKeyId === k.id}
                            className="rounded p-1.5 text-cp-text-secondary hover:text-cp-warning hover:bg-cp-elevated transition-colors"
                            title="Rotate key (immediately revokes old key and issues new token)"
                          >
                            <RefreshCw className={`h-3.5 w-3.5 ${rotatingKeyId === k.id ? 'animate-spin' : ''}`} />
                          </button>
                          <button
                            onClick={() => setKeyToRevoke(k)}
                            className="rounded p-1.5 text-cp-text-secondary hover:text-cp-critical hover:bg-cp-elevated transition-colors"
                            title="Revoke key"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
              )
              })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Generate Key Modal */}
      <Modal
        open={keyModalOpen}
        onClose={() => setKeyModalOpen(false)}
        title="Generate Telemetry Ingest Key"
      >
        {newlyCreatedKey ? (
          <div className="space-y-4">
            {/* Warning banner */}
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs text-amber-300 space-y-1">
              <div className="flex items-center gap-2 font-semibold text-amber-400">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>One-Time Secret Display Warning</span>
              </div>
              <p className="text-amber-300/80 leading-relaxed">
                This secret API key is only displayed once. CrimsonPulse AI stores cryptographic hashes and cannot retrieve the raw token. Save this secret in your secure vault now.
              </p>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-medium text-cp-text-secondary">Raw Secret Key</label>
              <div className="flex items-center gap-2">
                <input
                  type={showNewKey ? 'text' : 'password'}
                  readOnly
                  value={newlyCreatedKey}
                  className="w-full rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 font-mono text-xs text-cp-text select-all"
                />
                <button
                  type="button"
                  onClick={() => setShowNewKey(!showNewKey)}
                  className="rounded-lg border border-cp-border bg-cp-elevated p-2 text-cp-text-secondary hover:text-cp-text hover:bg-cp-border transition-colors"
                  title={showNewKey ? 'Hide key' : 'Show key'}
                >
                  {showNewKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
                <button
                  type="button"
                  onClick={() => copyText('new_key', newlyCreatedKey)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-cp-elevated px-3 py-2 text-xs font-semibold text-cp-text hover:bg-cp-border border border-cp-border shrink-0 transition-colors"
                >
                  {copiedMap['new_key'] ? <Check className="h-4 w-4 text-cp-healthy" /> : <Copy className="h-4 w-4" />}
                  {copiedMap['new_key'] ? 'Copied' : 'Copy Key'}
                </button>
              </div>
            </div>

            {/* Checkbox verification */}
            <label className="flex items-start gap-2.5 cursor-pointer text-xs text-cp-text-secondary pt-1">
              <input
                type="checkbox"
                checked={acknowledgedCopy}
                onChange={(e) => setAcknowledgedCopy(e.target.checked)}
                className="mt-0.5 rounded border-cp-border bg-cp-secondary accent-cp-crimson"
              />
              <span>
                I have securely copied and stored this API key in a secure secrets manager or environment configuration.
              </span>
            </label>

            <button
              onClick={() => setKeyModalOpen(false)}
              disabled={!acknowledgedCopy}
              className="w-full rounded-lg bg-cp-crimson py-2 text-xs font-semibold text-white hover:bg-cp-red disabled:opacity-50 disabled:cursor-not-allowed transition-all"
            >
              Done & Close Window
            </button>
          </div>
        ) : (
          <form onSubmit={handleGenerateKey} className="space-y-4">
            {projects.length > 0 && (
              <div>
                <label className="block text-xs font-medium text-cp-text-secondary mb-1">
                  Target Project
                </label>
                <select
                  value={selectedKeyProjectId}
                  onChange={(e) => setSelectedKeyProjectId(e.target.value)}
                  className="w-full rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-sm text-cp-text focus:outline-none focus:border-cp-crimson"
                >
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.environment})
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-cp-text-secondary mb-1">
                Key Label / Environment
              </label>
              <input
                type="text"
                value={newKeyName}
                onChange={(e) => setNewKeyName(e.target.value)}
                placeholder="e.g. HomeSyncAI Local Worker"
                className="w-full rounded-lg border border-cp-border bg-cp-secondary px-3 py-2 text-sm text-cp-text focus:outline-none focus:border-cp-crimson"
                required
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setKeyModalOpen(false)}
                className="rounded-lg border border-cp-border bg-cp-elevated px-4 py-2 text-xs font-semibold text-cp-text"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creatingKey}
                className="rounded-lg bg-cp-crimson px-4 py-2 text-xs font-semibold text-white hover:bg-cp-red disabled:opacity-50"
              >
                {creatingKey ? 'Generating...' : 'Generate Key'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Revoke Key Dialog */}
      <ConfirmDialog
        open={Boolean(keyToRevoke)}
        onClose={() => setKeyToRevoke(null)}
        onConfirm={handleRevokeKey}
        title="Revoke Ingest Key?"
        message={`Are you sure you want to revoke '${keyToRevoke?.name}'? Telemetry sent with this key will be rejected immediately.`}
        confirmText="Revoke Key"
        variant="danger"
      />
    </div>
  )
}
export default IntegrationsPage

