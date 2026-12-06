import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const frontendRoot = path.resolve(import.meta.dirname, '..')

function readSrc(relPath: string): string {
  return readFileSync(path.join(frontendRoot, 'src', relPath), 'utf8')
}

describe('Live Telemetry Wiring Across All Application Pages', () => {
  it('removes hardcoded notifications from appStore and wires Topbar click navigation & refresh', () => {
    const store = readSrc('store/appStore.ts')
    assert.equal(store.includes('POST /api/payments'), false)
    assert.equal(store.includes('/incidents/inc-1'), false)

    const topbar = readSrc('components/layout/Topbar.tsx')
    assert.equal(topbar.includes('incidentService.getIncidents('), true)
    assert.equal(topbar.includes('anomalyService.getAnomalies('), true)
    assert.equal(topbar.includes('navigate(notif.link)'), true)

    const api = readSrc('services/api.ts')
    assert.equal(api.includes('/auth/refresh/'), true)
    assert.equal(api.includes('isPublicAuthRoute'), true)
    assert.equal(api.includes('clearStoredAuth'), true)

    const authSvc = readSrc('services/authService.ts')
    assert.equal(authSvc.includes('clearStoredAuth()'), true)
  })

  it('removes hardcoded latency and delta mocks from ProjectDetailsPage and fixes tab typo', () => {
    const details = readSrc('pages/ProjectDetailsPage.tsx')
    assert.equal(details.includes('142 ms'), false)
    assert.equal(details.includes('Nominal range'), false)
    assert.equal(details.includes('+8.4% vs last week'), false)
    assert.equal(details.includes('-0.05% vs baseline'), false)
    assert.equal(details.includes("setActiveTab('integration')"), false)
    assert.equal(details.includes("setActiveTab('integrations')"), true)
    assert.equal(details.includes('getDashboardSummary('), true)
  })

  it('wires real TelemetryEvent stream into EndpointDetailsPage and filters environment/timeRange in APIExplorerPage', () => {
    const epDetails = readSrc('pages/EndpointDetailsPage.tsx')
    assert.equal(epDetails.includes('Simulated real-time request telemetry stream'), false)
    assert.equal(epDetails.includes('10.0.4.12'), false)
    assert.equal(epDetails.includes('getLiveTrafficStream('), true)
    assert.equal(epDetails.includes('contractService.getViolations'), false)

    const explorer = readSrc('pages/APIExplorerPage.tsx')
    assert.equal(explorer.includes('currentEnvironment'), true)
    assert.equal(explorer.includes('windowScoped: true'), true)
    assert.equal(explorer.includes("ep.method !== 'OPTIONS'"), true)
  })

  it('replaces fake AIInvestigatorPage chat/hypotheses with real backend investigation APIs', () => {
    const ai = readSrc('pages/AIInvestigatorPage.tsx')
    assert.equal(ai.includes('mockHypotheses'), false)
    assert.equal(ai.includes('REFRESH MATERIALIZED VIEW'), false)
    assert.equal(ai.includes('orders_analytics'), false)
    assert.equal(ai.includes('aiService.sendMessage('), true)
    assert.equal(ai.includes('aiService.toggleChecklistItem('), true)
  })

  it('connects IntegrationsPage and SettingsPage to real PostgreSQL backends', () => {
    const integrations = readSrc('pages/IntegrationsPage.tsx')
    assert.equal(integrations.includes('pip install crimsonpulse-sdk'), false)
    assert.equal(integrations.includes('pip install crimsonpulse'), true)
    assert.equal(integrations.includes('integrationService.getApiKeys('), true)
    assert.equal(integrations.includes('manual_registration'), false)
    assert.equal(integrations.includes('Manual Discovery'), false)
    assert.equal(integrations.includes('openapi_import'), false)
    assert.equal(integrations.includes("navigate('/projects')"), false)

    const settings = readSrc('pages/SettingsPage.tsx')
    assert.equal(settings.includes('Alex Chen'), false)
    assert.equal(settings.includes('Acme Corporation'), false)
    assert.equal(settings.includes('authService.updateCurrentUser('), true)
    assert.equal(settings.includes('organizationService.updateCurrentOrganization('), true)
    assert.equal(settings.includes('organizationService.removeMember('), true)
  })

  it('enables Light Theme switching in SettingsPage with CSS variables and theme-aware surfaces', () => {
    const settings = readSrc('pages/SettingsPage.tsx')
    assert.equal(settings.includes('opacity-50 cursor-not-allowed'), false)
    assert.equal(settings.includes("setTheme('light')"), true)
    assert.equal(settings.includes("setTheme('dark')"), true)

    const css = readSrc('index.css')
    assert.equal(css.includes('html.light'), true)
    assert.equal(css.includes('--cp-bg: 255 255 255'), true)
    assert.equal(css.includes('--cp-sidebar: 255 255 255'), true)
    assert.equal(css.includes('--cp-card: 255 255 255'), true)
    assert.equal(css.includes(':where(html.light) .bg-cp-bg'), true)
    assert.equal(css.includes(':where(html.light) .text-cp-text'), true)
    assert.equal(css.includes('html.light .cp-code-string'), true)

    const app = readSrc('App.tsx')
    assert.equal(app.includes('applyThemeToDocument(useAppStore.getState().theme, false)'), true)

    const tailwindCfg = readFileSync(path.join(frontendRoot, 'tailwind.config.js'), 'utf8')
    assert.equal(tailwindCfg.includes('rgb(var(--cp-'), true)

    const store = readSrc('store/appStore.ts')
    assert.equal(store.includes('applyThemeToDocument'), true)

    const md = readSrc('components/shared/MarkdownRenderer.tsx')
    const integrations = readSrc('pages/IntegrationsPage.tsx')
    const projDetails = readSrc('pages/ProjectDetailsPage.tsx')
    const trafficChart = readSrc('components/dashboard/TrafficChart.tsx')
    const metricCard = readSrc('components/dashboard/MetricCard.tsx')
    const landing = readSrc('pages/LandingPage.tsx')
    const epDetails = readSrc('pages/EndpointDetailsPage.tsx')
    const incDetails = readSrc('pages/IncidentDetailsPage.tsx')
    const anomDetails = readSrc('pages/AnomalyDetailsPage.tsx')
    assert.equal(md.includes('bg-[#0B0C0E]'), false)
    assert.equal(integrations.includes('bg-[#0D0E12]'), false)
    assert.equal(projDetails.includes('bg-[#0D0E12]'), false)
    assert.equal(trafficChart.includes('#090A0D'), false)
    assert.equal(trafficChart.includes('#292C35'), false)
    assert.equal(metricCard.includes('#3a3d48'), false)
    assert.equal(landing.includes('#292C35'), false)
    assert.equal(landing.includes('#A5D6FF'), false)
    assert.equal(epDetails.includes('#292C35'), false)
    assert.equal(incDetails.includes('#292C35'), false)
    assert.equal(projDetails.includes('#292C35'), false)
    assert.equal(anomDetails.includes('#292C35'), false)
  })
})
