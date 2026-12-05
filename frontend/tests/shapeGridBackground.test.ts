import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

const frontendRoot = path.resolve(import.meta.dirname, '..')
const readFrontend = (relPath: string) => readFileSync(path.join(frontendRoot, relPath), 'utf8')

describe('Public Pages ShapeGrid Background Integration', () => {
  it('provides ShapeGrid.tsx, ShapeGrid.css, and shared ShapeGridBackdrop wrapper with fixed and contained modes', () => {
    assert.equal(existsSync(path.join(frontendRoot, 'src/ShapeGrid.tsx')), true)
    assert.equal(existsSync(path.join(frontendRoot, 'src/ShapeGrid.css')), true)
    assert.equal(existsSync(path.join(frontendRoot, 'src/components/shared/ShapeGridBackground.tsx')), true)

    const css = readFrontend('src/ShapeGrid.css')
    assert.equal(css.includes('.shape-grid {'), true)
    assert.equal(css.includes('.shape-grid-canvas {'), true)
    assert.equal(css.includes('transform-origin: 0 0;'), true)

    const tsx = readFrontend('src/ShapeGrid.tsx')
    assert.equal(tsx.includes("window.addEventListener('pointermove', onMove, { passive: true })"), true)
    assert.equal(tsx.includes("window.addEventListener('pointerdown', onDown, { passive: true })"), true)

    const backdrop = readFrontend('src/components/shared/ShapeGridBackground.tsx')
    assert.equal(backdrop.includes("import ShapeGrid from '../../ShapeGrid'"), true)
    assert.equal(backdrop.includes('pointer-events-none inset-0 z-0 h-full w-full overflow-hidden'), true)
    assert.equal(backdrop.includes("contained ? 'absolute' : 'fixed'"), true)
    assert.equal(backdrop.includes("contentClassName = 'relative z-10 min-h-screen'"), true)
    assert.equal(backdrop.includes('<div className={contentClassName}>{children}</div>'), true)
    assert.equal(backdrop.includes('shape="dot"'), true)
    assert.equal(backdrop.includes('direction="diagonal"'), true)
    assert.equal(backdrop.includes('lineColor="#2a2734"'), true)
    assert.equal(backdrop.includes('hoverColor="#2a2734"'), true)
    assert.equal(backdrop.includes('hoverFillColor="#2a2734"'), true)
    assert.equal(backdrop.includes('fillOpacity={0.15}'), true)
    assert.equal(backdrop.includes('cellSize={40}'), true)
    assert.equal(backdrop.includes('speed={0.5}'), true)
    assert.equal(backdrop.includes('rainbow={true}'), true)
    assert.equal(backdrop.includes('radius={1.5}'), true)
    assert.equal(backdrop.includes('trail={0}'), true)
    assert.equal(backdrop.includes('glow={1}'), true)
    assert.equal(backdrop.includes('fade={1}'), true)
    assert.equal(backdrop.includes('clickCascade={false}'), true)
    assert.equal(backdrop.includes('intro={false}'), true)
  })

  it('mounts full-page ShapeGridBackdrop on LandingPage and right-side only on LoginPage and RegisterPage', () => {
    const landing = readFrontend('src/pages/LandingPage.tsx')
    assert.equal(landing.includes('<ShapeGridBackdrop>'), true)

    for (const pagePath of ['src/pages/LoginPage.tsx', 'src/pages/RegisterPage.tsx']) {
      const src = readFrontend(pagePath)
      assert.equal(src.includes('flex min-h-screen bg-cp-bg text-cp-text'), true, `${pagePath} missing bg-cp-bg layout`)
      assert.equal(
        src.includes('overflow-hidden bg-cp-secondary lg:flex'),
        true,
        `${pagePath} BrandedPanel should keep opaque bg-cp-secondary`,
      )
      assert.equal(src.includes('bg-cp-secondary/75'), false, `${pagePath} left panel should not be translucent`)

      const brandedIdx = src.indexOf('<BrandedPanel />')
      const backdropIdx = src.indexOf('<ShapeGridBackdrop')
      assert.notEqual(brandedIdx, -1, `${pagePath} missing <BrandedPanel />`)
      assert.notEqual(backdropIdx, -1, `${pagePath} missing <ShapeGridBackdrop`)
      assert.equal(
        brandedIdx < backdropIdx,
        true,
        `${pagePath} must render <BrandedPanel /> outside and before right-side <ShapeGridBackdrop>`,
      )
      assert.equal(
        src.slice(backdropIdx).includes('contained'),
        true,
        `${pagePath} right panel ShapeGridBackdrop must be contained`,
      )
    }
  })

  it('keeps ShapeGrid absent from App.tsx and AppLayout.tsx so dashboard pages remain clean', () => {
    assert.equal(readFrontend('src/App.tsx').includes('ShapeGrid'), false)
    assert.equal(readFrontend('src/components/layout/AppLayout.tsx').includes('ShapeGrid'), false)
    assert.equal(
      readFrontend('src/components/layout/AppLayout.tsx').includes('flex h-screen bg-cp-bg text-cp-text'),
      true,
    )
  })
})
