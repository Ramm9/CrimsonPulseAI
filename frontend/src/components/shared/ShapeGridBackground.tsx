import type { ReactNode } from 'react'
import { cn } from '@/utils/cn'
import { useAppStore } from '@/store/appStore'
import ShapeGrid from '../../ShapeGrid'

interface ShapeGridBackdropProps {
  children: ReactNode
  className?: string
  contentClassName?: string
  contained?: boolean
}

/**
 * Renders the non-blocking interactive ShapeGrid canvas behind public pages
 * or scoped auth form panels without intercepting UI pointer events or scrolling.
 */
export function ShapeGridBackdrop({
  children,
  className = 'min-h-screen',
  contentClassName = 'relative z-10 min-h-screen',
  contained = false,
}: ShapeGridBackdropProps) {
  const theme = useAppStore((s) => s.theme)
  const isLight = theme === 'light'

  return (
    <div className={cn('relative bg-cp-bg text-cp-text', className)}>
      <div
        aria-hidden="true"
        className={cn(
          'pointer-events-none inset-0 z-0 h-full w-full overflow-hidden',
          contained ? 'absolute' : 'fixed',
          isLight && 'opacity-20',
        )}
      >
        <ShapeGrid
          shape="dot"
          direction="diagonal"
          lineColor="#2a2734"
          hoverColor="#2a2734"
          hoverFillColor="#2a2734"
          fillOpacity={0.15}
          cellSize={40}
          speed={0.5}
          tiltX={0}
          tiltY={0}
          rainbow={true}
          lineWidth={1}
          radius={1.5}
          trail={0}
          glow={1}
          twinkle={0}
          fade={1}
          clickCascade={false}
          intro={false}
        />
      </div>
      <div className={contentClassName}>{children}</div>
    </div>
  )
}
