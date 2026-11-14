import { useCallback } from 'react'
import { AdamantMark } from '@/components/brand/adamant-mark'
import { cn } from '@/lib/utils'
import {
  STATUS_ANIMATION_PULSE_CADENCE_MS,
  useStatusAnimation,
} from '@/lib/animation/status-animation-clock'

/**
 * The glow both layers share, in the colours of the mark's concept drawing: an ice-white core,
 * falling through steel blue to a deep blue edge, with two fainter pools either side of it.
 */
const BLOOM_LIGHT =
  'bg-[radial-gradient(60%_55%_at_52%_46%,oklch(0.9_0.05_215/0.95)_0%,oklch(0.66_0.09_225/0.75)_32%,oklch(0.36_0.07_245/0.5)_58%,transparent_78%),radial-gradient(38%_34%_at_30%_62%,oklch(0.72_0.1_205/0.5)_0%,transparent_70%),radial-gradient(30%_26%_at_72%_40%,oklch(0.78_0.08_255/0.5)_0%,transparent_72%)]'

/** One slow breath of the bloom, there and back. */
const DRIFT_PERIOD_MS = 18_000

/**
 * Shared cinematic backdrop for the signed-out surface. Two stacked copies of
 * one light - a dimmed full-bleed base plus a brighter masked bloom rising
 * from the bottom - under a black contrast wash.
 *
 * The bloom drifts a few percent, slowly enough to read as light rather than
 * as motion. It is written from the shared status animation clock, not a CSS
 * animation: the page can sit for the whole of a device-flow sign-in, and an
 * always-on CSS animation is exactly the cost `status-animation-clock.ts`
 * exists to avoid. Under reduced motion the clock never writes and the bloom
 * is still.
 */
export function PhotoBloom() {
  const write = useCallback((element: HTMLDivElement, elapsedMs: number) => {
    const wave = Math.sin(((elapsedMs % DRIFT_PERIOD_MS) / DRIFT_PERIOD_MS) * Math.PI * 2)
    element.style.transform = `translate3d(${(-41 + wave * 1.5).toFixed(2)}%, ${(-wave).toFixed(2)}%, 0) scale(${(1.02 + wave * 0.02).toFixed(3)})`
    element.style.opacity = (0.93 + wave * 0.07).toFixed(3)
  }, [])
  const clear = useCallback((element: HTMLDivElement) => {
    element.style.transform = ''
    element.style.opacity = ''
  }, [])
  const bloomRef = useStatusAnimation(write, clear, STATUS_ANIMATION_PULSE_CADENCE_MS)
  return (
    <div aria-hidden="true" className="absolute inset-0 overflow-hidden">
      <div
        className={cn(
          'absolute inset-0 opacity-90 brightness-28 contrast-126 saturate-95',
          BLOOM_LIGHT,
        )}
      />
      <div className="absolute inset-x-0 bottom-0 h-[74svh] overflow-hidden [mask-image:linear-gradient(to_bottom,transparent_0%,rgba(0,0,0,0.4)_22%,black_42%,black_100%)]">
        <div
          ref={bloomRef}
          className={cn(
            'absolute top-0 left-1/2 h-[145%] w-[138%] max-w-none -translate-x-[41%] brightness-68 contrast-116 saturate-104',
            BLOOM_LIGHT,
          )}
        />
      </div>
      {/* The mark itself, very large and very faint, so the light has an edge to catch. */}
      <AdamantMark className="absolute top-1/2 left-1/2 h-[96svh] w-auto -translate-x-1/2 -translate-y-[44%] text-white/[0.035]" />
      <div className="absolute inset-0 bg-[linear-gradient(to_bottom,rgba(0,0,0,0.8)_0%,rgba(0,0,0,0.86)_36%,rgba(0,0,0,0.66)_55%,rgba(0,0,0,0.18)_82%,rgba(0,0,0,0.38)_100%)]" />
    </div>
  )
}

interface BrandMarkProps {
  readonly className: string
}

/** Adamant's mark on the brand surface. White by construction: it only sits on the dark ground. */
export function BrandMark(props: BrandMarkProps) {
  return <AdamantMark className={props.className} />
}
