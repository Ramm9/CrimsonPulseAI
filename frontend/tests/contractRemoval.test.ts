import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

const frontendRoot = path.resolve(import.meta.dirname, '..')
const readFrontendFile = (relativePath: string) =>
  readFileSync(path.join(frontendRoot, relativePath), 'utf8')

describe('Isolated API Contract Validation Module Removal', () => {
  it('removes ContractsPage.tsx and excludes /contracts routes and nav items', () => {
    assert.equal(existsSync(path.join(frontendRoot, 'src/pages/ContractsPage.tsx')), false)

    const router = readFrontendFile('src/router.tsx')
    assert.equal(router.includes('ContractsPage'), false)
    assert.equal(router.includes("'/contracts'"), false)

    const sidebar = readFrontendFile('src/components/layout/Sidebar.tsx')
    const mobileNav = readFrontendFile('src/components/layout/MobileNavigation.tsx')
    const topbar = readFrontendFile('src/components/layout/Topbar.tsx')
    const palette = readFrontendFile('src/components/shared/CommandPalette.tsx')
    const store = readFrontendFile('src/store/appStore.ts')

    for (const source of [sidebar, mobileNav, topbar, palette, store]) {
      assert.equal(source.includes("'/contracts'"), false)
      assert.equal(source.includes('Contract Validation'), false)
    }

    assert.equal(readFrontendFile('src/pages/ProjectsPage.tsx').includes("'/contracts'"), false)
    assert.equal(readFrontendFile('src/pages/ProjectDetailsPage.tsx').includes("'/contracts'"), false)
    assert.equal(readFrontendFile('src/pages/IntegrationsPage.tsx').includes('Contract Validation page'), false)
    assert.equal(readFrontendFile('src/pages/IntegrationsPage.tsx').includes('openapi_import'), false)
    assert.equal(readFrontendFile('src/pages/IntegrationsPage.tsx').includes('OpenAPI Specification'), false)
    assert.equal(readFrontendFile('src/pages/IntegrationsPage.tsx').includes('Import OpenAPI'), false)
    assert.equal(readFrontendFile('src/pages/RegisterPage.tsx').includes('Contract drift'), false)
  })

  it('preserves all 9 remaining active modules and removes obsolete contract services and types', () => {
    const requiredRoutes = [
      '/dashboard',
      '/projects',
      '/explorer',
      '/traffic',
      '/anomalies',
      '/incidents',
      '/investigator',
      '/integrations',
      '/settings',
    ]

    const router = readFrontendFile('src/router.tsx')
    const sidebar = readFrontendFile('src/components/layout/Sidebar.tsx')
    const mobileNav = readFrontendFile('src/components/layout/MobileNavigation.tsx')

    for (const route of requiredRoutes) {
      assert.equal(router.includes(`'${route}'`), true, `router missing ${route}`)
      assert.equal(sidebar.includes(`'${route}'`), true, `Sidebar missing ${route}`)
      assert.equal(mobileNav.includes(`'${route}'`), true, `MobileNavigation missing ${route}`)
    }

    assert.equal(existsSync(path.join(frontendRoot, 'src/services/contractService.ts')), false)
    assert.equal(readFrontendFile('src/types/index.ts').includes('ContractSpec'), false)
    assert.equal(readFrontendFile('src/types/index.ts').includes('ContractViolation'), false)
    assert.equal(readFrontendFile('src/mock/data.ts').includes('contractSpecs'), false)
    assert.equal(readFrontendFile('src/mock/data.ts').includes('contractViolations'), false)
    assert.equal(readFrontendFile('src/pages/ProjectsPage.tsx').includes('contractService'), false)
    assert.equal(readFrontendFile('src/pages/EndpointDetailsPage.tsx').includes('contractService'), false)
    assert.equal(readFrontendFile('src/pages/EndpointDetailsPage.tsx').includes('Contract Violations'), false)
  })
})
