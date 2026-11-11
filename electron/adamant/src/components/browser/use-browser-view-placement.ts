import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import {
  FLOATING_SURFACE_SELECTOR,
  isCovered,
  isDrawable,
  sameRect,
  type PaneRect,
} from '@/components/browser/browser-geometry'
import { createPlacement, type Placement } from '@/components/browser/browser-placement'
import { useTileBodyVisible } from '@/components/epic-canvas/hooks/use-tile-body-visible'
import { useAnyMenuOpen } from '@/components/ui/open-menus'
import { usePortalConcealed } from '@/components/ui/portal-concealment-context'
import { useBrowserTabCapture, useBrowserTabPresenter } from '@/hooks/api/use-browser-tabs'
import { useBackdropDimStore } from '@/stores/layout/backdrop-dim-store'

/** How an ancestor takes a mounted pane off screen, and how a floating surface moves. */
const WATCHED_ATTRIBUTES = ['class', 'style', 'hidden', 'data-state']

function rectOf(element: Element): PaneRect {
  const box = element.getBoundingClientRect()
  return { x: box.left, y: box.top, width: box.width, height: box.height }
}

/** Where the page area is on screen, or null when it is not: unmounted, hidden, or without size. */
function measureArea(area: HTMLElement): PaneRect | null {
  if (!area.isConnected) return null
  // A pane kept mounted but off screen: `display: none`, `invisible`, or faded out by an ancestor.
  if (!area.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return null
  const rect = rectOf(area)
  return isDrawable(rect) ? rect : null
}

function floatingSurfaces(): PaneRect[] {
  return [...document.querySelectorAll(FLOATING_SURFACE_SELECTOR)].map(rectOf)
}

function sameRects(a: readonly PaneRect[], b: readonly PaneRect[]): boolean {
  return a.length === b.length && a.every((rect, index) => sameRect(rect, b[index] ?? null))
}

/**
 * Keeps main's view of a tab's page on the pane's page area. The view is drawn above the whole
 * DOM, so this watches everything that should take it off screen: the pane being hidden or
 * unmounted, a modal backdrop, and any menu, popover, tooltip or toast that reaches into the
 * area. Give `setArea` to the element the page belongs in; `still` is the frozen picture to
 * show there while the real page is hidden behind something.
 */
export function useBrowserViewPlacement(
  tabId: string,
  hasPage: boolean,
): {
  readonly setArea: (element: HTMLDivElement | null) => void
  readonly still: string | null
} {
  const [area, setArea] = useState<HTMLDivElement | null>(null)
  const [still, setStill] = useState<string | null>(null)
  const tabBodyVisible = useTileBodyVisible()
  const concealed = usePortalConcealed()
  const modalOpen = useBackdropDimStore((state) => state.backdrops.length > 0)
  // Not read below: a menu opening or closing is a reason to look again.
  const menuOpen = useAnyMenuOpen()
  const present = useBrowserTabPresenter(tabId)
  const capture = useBrowserTabCapture()
  const placementRef = useRef<Placement | null>(null)

  useEffect(() => {
    const placement = createPlacement({
      setBounds: present,
      capture: () => capture(tabId),
      // Committed at once, so the still is in the next frame and the page can go after it.
      showStill: (next) => {
        if (next === null) setStill(null)
        else flushSync(() => setStill(next))
      },
      afterPaint: (run) => {
        requestAnimationFrame(() => requestAnimationFrame(run))
      },
      after: (ms, run) => {
        const timer = window.setTimeout(run, ms)
        return () => window.clearTimeout(timer)
      },
    })
    placementRef.current = placement
    return () => {
      placementRef.current = null
      placement.dispose()
    }
  }, [tabId, present, capture])

  useEffect(() => {
    if (area === null) return
    const onScreen = tabBodyVisible && !concealed
    let frame: number | null = null
    let lastArea: PaneRect | null = null
    let lastSurfaces: readonly PaneRect[] = []

    const request = (): void => {
      if (frame === null) frame = requestAnimationFrame(sync)
    }
    const sync = (): void => {
      frame = null
      const placement = placementRef.current
      if (placement === null) return
      const rect = onScreen ? measureArea(area) : null
      // Under a modal the answer is already known, so its surfaces are not measured.
      const surfaces = rect === null || modalOpen ? [] : floatingSurfaces()
      placement.update({
        area: rect,
        covered: modalOpen || (rect !== null && isCovered(rect, surfaces)),
        hasPage,
      })
      // A pane or a surface that moved since the last frame may still be moving.
      const settled = sameRect(rect, lastArea) && sameRects(surfaces, lastSurfaces)
      lastArea = rect
      lastSurfaces = surfaces
      if (!settled) request()
    }

    const resizes = new ResizeObserver(request)
    resizes.observe(area)

    const ancestors = new MutationObserver(request)
    for (let node = area.parentElement; node !== null; node = node.parentElement) {
      ancestors.observe(node, { attributes: true, attributeFilter: WATCHED_ATTRIBUTES })
    }

    // Menus, popovers, tooltips and dialogs are portalled to the end of <body>; toasts live in
    // their own branch of the app. Each is watched as it arrives, the app's own tree is not.
    const floating: MutationObserverInit = {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: WATCHED_ATTRIBUTES,
    }
    const portals = new MutationObserver((records) => {
      for (const record of records) {
        if (record.target !== document.body) continue
        for (const node of record.addedNodes) {
          if (node instanceof Element) portals.observe(node, floating)
        }
      }
      request()
    })
    portals.observe(document.body, { childList: true })
    for (const child of document.body.children) {
      if (child.id !== 'root') portals.observe(child, floating)
    }
    const toasts = document.querySelector('[data-slot="toaster-branch"]')
    if (toasts !== null) portals.observe(toasts, floating)

    window.addEventListener('resize', request)
    document.addEventListener('scroll', request, { capture: true, passive: true })
    document.addEventListener('transitionend', request)
    document.addEventListener('animationend', request)
    sync()

    return () => {
      resizes.disconnect()
      ancestors.disconnect()
      portals.disconnect()
      window.removeEventListener('resize', request)
      document.removeEventListener('scroll', request, { capture: true })
      document.removeEventListener('transitionend', request)
      document.removeEventListener('animationend', request)
      if (frame !== null) cancelAnimationFrame(frame)
    }
  }, [area, tabBodyVisible, concealed, modalOpen, menuOpen, hasPage])

  return { setArea, still }
}
