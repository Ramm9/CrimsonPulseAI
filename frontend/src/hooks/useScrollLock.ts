import { useEffect } from 'react'

let activeLocks = 0

/**
 * Locks dashboard scrolling (both document root and the isolated main workspace container)
 * while preserving and restoring the exact scroll positions upon release.
 */
export function useScrollLock(locked: boolean): void {
  useEffect(() => {
    if (!locked || typeof document === 'undefined') return

    const htmlEl = document.documentElement
    const bodyEl = document.body
    const mainEl = document.querySelector<HTMLElement>('[data-scroll-container="main"]')

    const prevWindowX = window.scrollX
    const prevWindowY = window.scrollY
    const prevMainScrollTop = mainEl ? mainEl.scrollTop : 0
    const prevMainScrollLeft = mainEl ? mainEl.scrollLeft : 0

    const prevHtmlOverflow = htmlEl.style.overflow
    const prevBodyOverflow = bodyEl.style.overflow
    const prevBodyOverscroll = bodyEl.style.overscrollBehavior
    const prevMainOverflowY = mainEl ? mainEl.style.overflowY : ''

    activeLocks += 1
    htmlEl.style.overflow = 'hidden'
    bodyEl.style.overflow = 'hidden'
    bodyEl.style.overscrollBehavior = 'none'
    if (mainEl) {
      mainEl.style.overflowY = 'hidden'
    }

    return () => {
      activeLocks = Math.max(0, activeLocks - 1)
      if (activeLocks === 0) {
        htmlEl.style.overflow = prevHtmlOverflow
        bodyEl.style.overflow = prevBodyOverflow
        bodyEl.style.overscrollBehavior = prevBodyOverscroll
        if (mainEl) {
          mainEl.style.overflowY = prevMainOverflowY
          mainEl.scrollTop = prevMainScrollTop
          mainEl.scrollLeft = prevMainScrollLeft
        }
        window.scrollTo(prevWindowX, prevWindowY)
      }
    }
  }, [locked])
}
