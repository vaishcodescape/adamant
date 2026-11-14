import { sameRect, type PaneRect } from '@/components/browser/browser-geometry'

/** How long a covered pane waits for its still before it hides the page anyway. */
export const STILL_PATIENCE_MS = 160

/**
 * How long a still stays under a page that has been shown again. Main draws the page over it, so
 * lingering costs nothing, and leaving early would flash the empty pane if main were slow.
 */
export const STILL_LINGER_MS = 150

export interface PlacementReading {
  /** Where the page area is on screen. Null while the pane is hidden or has no size. */
  readonly area: PaneRect | null
  /** Something the app floats (a dialog, a menu, a tooltip) reaches into the area. */
  readonly covered: boolean
  /** The tab has a page for main to draw. */
  readonly hasPage: boolean
}

/** What a placement needs from the outside, so it can be exercised without a DOM or main. */
export interface PlacementPort {
  /** Tells main where to draw the page. Null hides it. */
  setBounds(bounds: PaneRect | null): void
  /** Asks main for a still of the page as it is drawn now. */
  capture(): Promise<string | null>
  /** Puts a still in the pane, or takes it away. */
  showStill(still: string | null): void
  /** Runs `run` once the pane has painted what it was last given. */
  afterPaint(run: () => void): void
  /** Runs `run` after `ms`. Returns a function that cancels it. */
  after(ms: number, run: () => void): () => void
}

export interface Placement {
  update(reading: PlacementReading): void
  /** Hides the page if this placement had it drawn. */
  dispose(): void
}

/**
 * Decides when a tab's page is drawn. The page is a native view above the whole DOM: it must go
 * the moment its pane leaves the screen, and when the app floats something over the pane it
 * must go without the pane blinking to empty. So a covered pane first gets a still of the page,
 * and only once that still has painted is the real page hidden behind whatever covers it.
 */
export function createPlacement(port: PlacementPort): Placement {
  /** What main was last asked to draw. */
  let drawn: PaneRect | null = null
  /** A hide is waiting on its still, so main is still drawing the page. */
  let hiding = false
  /** Counts changes of mind, so a step that finishes late can tell it is no longer wanted. */
  let turn = 0
  let cancelWait: () => void = () => {}

  const nextTurn = (): number => {
    cancelWait()
    cancelWait = () => {}
    turn += 1
    return turn
  }

  const hideNow = (): void => {
    hiding = false
    port.setBounds(null)
  }

  const show = (area: PaneRect): void => {
    const wasHidden = drawn === null
    if (wasHidden || !sameRect(drawn, area)) port.setBounds(area)
    drawn = area
    if (!wasHidden) return
    const mine = nextTurn()
    hiding = false
    cancelWait = port.after(STILL_LINGER_MS, () => {
      if (turn === mine) port.showStill(null)
    })
  }

  const hide = (reading: PlacementReading): void => {
    if (drawn === null) {
      // Already hiding. A pane that has itself left the screen cannot wait for its still.
      if (hiding && reading.area === null) {
        nextTurn()
        hideNow()
      }
      return
    }
    drawn = null
    const mine = nextTurn()
    // An off-screen pane has nowhere to show a still, and without a page there is nothing to
    // take one of.
    if (reading.area === null || !reading.hasPage) {
      hideNow()
      return
    }
    hiding = true
    const finish = (): void => {
      if (turn !== mine || !hiding) return
      cancelWait()
      cancelWait = () => {}
      hideNow()
    }
    cancelWait = port.after(STILL_PATIENCE_MS, finish)
    port.capture().then((still) => {
      if (turn !== mine) return
      if (still === null) {
        finish()
        return
      }
      // A still that arrives after patience ran out still beats the empty pane.
      port.showStill(still)
      if (hiding) port.afterPaint(finish)
    }, finish)
  }

  return {
    update(reading) {
      if (reading.area !== null && !reading.covered) show(reading.area)
      else hide(reading)
    },
    dispose() {
      const mainMayDraw = drawn !== null || hiding
      nextTurn()
      drawn = null
      hiding = false
      if (mainMayDraw) port.setBounds(null)
    },
  }
}
