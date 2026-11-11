import { useCallback, useLayoutEffect, useState } from 'react'

const TAB_SELECTOR = '[data-pane-tab]'
const PIXEL_TOLERANCE = 1

interface StripOverflow {
  /** Tabs that are cut off at either edge of the strip, in strip order. */
  readonly hidden: ReadonlyArray<string>
  /** There is more strip to the left of what shows. */
  readonly fadeStart: boolean
  readonly fadeEnd: boolean
}

const NO_OVERFLOW: StripOverflow = { hidden: [], fadeStart: false, fadeEnd: false }

function sameOverflow(a: StripOverflow, b: StripOverflow): boolean {
  return (
    a.fadeStart === b.fadeStart &&
    a.fadeEnd === b.fadeEnd &&
    a.hidden.length === b.hidden.length &&
    a.hidden.every((pane, index) => pane === b.hidden[index])
  )
}

/**
 * Watches a scrolling tab strip: which tabs are cut off, and which edges have more behind them.
 * It measures on scroll, on resize and when tabs come and go, and keeps the showing tab in view
 * when it changes.
 */
export function useStripOverflow(activeTab: string): StripOverflow & {
  /** The strip's scrolling element, once it is mounted. */
  readonly scroller: HTMLDivElement | null
  /** The scrolling element's `ref`. */
  readonly setScroller: (element: HTMLDivElement | null) => void
  readonly reveal: (pane: string) => void
} {
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  const [overflow, setOverflow] = useState<StripOverflow>(NO_OVERFLOW)

  useLayoutEffect(() => {
    if (scroller === null) return
    const measure = (): void => {
      const view = scroller.getBoundingClientRect()
      const hidden: string[] = []
      for (const tab of scroller.querySelectorAll<HTMLElement>(TAB_SELECTOR)) {
        const pane = tab.dataset.paneTab
        const rect = tab.getBoundingClientRect()
        if (pane === undefined || rect.width <= 0) continue
        if (rect.left < view.left - PIXEL_TOLERANCE || rect.right > view.right + PIXEL_TOLERANCE) {
          hidden.push(pane)
        }
      }
      const next: StripOverflow = {
        hidden,
        fadeStart: scroller.scrollLeft > PIXEL_TOLERANCE,
        fadeEnd:
          scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - PIXEL_TOLERANCE,
      }
      setOverflow((previous) => (sameOverflow(previous, next) ? previous : next))
    }
    // Observing fires once at once, which is the first measurement.
    const resizes = new ResizeObserver(measure)
    const observe = (): void => {
      resizes.disconnect()
      resizes.observe(scroller)
      for (const child of scroller.children) resizes.observe(child)
    }
    // A reorder changes what is cut off without resizing anything.
    const mutations = new MutationObserver(() => {
      observe()
      measure()
    })
    mutations.observe(scroller, { childList: true })
    scroller.addEventListener('scroll', measure, { passive: true })
    observe()
    return () => {
      resizes.disconnect()
      mutations.disconnect()
      scroller.removeEventListener('scroll', measure)
    }
  }, [scroller])

  useLayoutEffect(() => {
    scroller
      ?.querySelector<HTMLElement>(`${TAB_SELECTOR}[aria-selected="true"]`)
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [scroller, activeTab])

  const reveal = useCallback(
    (pane: string) => {
      const tab = Array.from(scroller?.querySelectorAll<HTMLElement>(TAB_SELECTOR) ?? []).find(
        (candidate) => candidate.dataset.paneTab === pane,
      )
      tab?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      tab?.focus({ preventScroll: true })
    },
    [scroller],
  )

  return { ...overflow, scroller, setScroller, reveal }
}
