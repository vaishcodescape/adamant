import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { installBrowserStubs } from '../../helpers/renderer-env.ts'

installBrowserStubs()
const SRC = '../../../apps/desktop/src/renderer'
const geometry = await import(`${SRC}/components/browser/browser-geometry.ts`)
const display = await import(`${SRC}/components/browser/browser-tab-display.ts`)
const { createPlacement, STILL_LINGER_MS, STILL_PATIENCE_MS } = await import(
  `${SRC}/components/browser/browser-placement.ts`
)
const { FLOATING_SURFACE_SELECTOR, isCovered, isDrawable, rectsOverlap, sameRect } = geometry
const { browserTabHost, browserTabSecondary, browserTabStateLabel, browserTabTitle } = display

interface Rect {
  x: number
  y: number
  width: number
  height: number
}

const PANE: Rect = { x: 300, y: 80, width: 800, height: 600 }
const WIDER: Rect = { x: 300, y: 80, width: 900, height: 600 }

/** Lets the promise a placement is waiting on run its continuation. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

/** A placement wired to a recorded main, a controllable capture, frames and a clock. */
function harness() {
  const calls: string[] = []
  const captures: ((still: string | null) => void)[] = []
  let frames: (() => void)[] = []
  let timers: { at: number; run: () => void }[] = []
  let now = 0

  const placement = createPlacement({
    setBounds: (bounds: Rect | null) =>
      void calls.push(
        bounds === null
          ? 'hide'
          : `draw ${String(bounds.x)},${String(bounds.y)} ${String(bounds.width)}x${String(bounds.height)}`,
      ),
    capture: () => new Promise<string | null>((resolve) => void captures.push(resolve)),
    showStill: (still: string | null) =>
      void calls.push(still === null ? 'still off' : `still ${still}`),
    afterPaint: (run: () => void) => void frames.push(run),
    after: (ms: number, run: () => void) => {
      const timer = { at: now + ms, run }
      timers.push(timer)
      return () => void (timers = timers.filter((entry) => entry !== timer))
    },
  })

  return {
    placement,
    calls,
    /** How many stills main has been asked for. */
    asked: () => captures.length,
    /** Main answers the oldest outstanding capture. */
    answer: async (still: string | null) => {
      const resolve = captures.shift()
      assert.ok(resolve, 'a capture is outstanding')
      resolve(still)
      await settle()
    },
    /** The pane paints. */
    paint: () => {
      const due = frames
      frames = []
      for (const run of due) run()
    },
    wait: (ms: number) => {
      now += ms
      const due = timers.filter((timer) => timer.at <= now)
      timers = timers.filter((timer) => timer.at > now)
      for (const timer of due) timer.run()
    },
    /** Clears the record, to read only what a later step does. */
    since: () => calls.splice(0),
  }
}

const onScreen = { area: PANE, covered: false, hasPage: true }
const covered = { area: PANE, covered: true, hasPage: true }
const offScreen = { area: null, covered: false, hasPage: true }

describe('browser pane geometry', () => {
  it('tells equal rectangles from different ones', () => {
    assert.equal(sameRect(PANE, { ...PANE }), true)
    assert.equal(sameRect(PANE, WIDER), false)
    assert.equal(sameRect(null, null), true)
    assert.equal(sameRect(PANE, null), false)
  })

  it('treats an element that measures as nothing as not on screen', () => {
    assert.equal(isDrawable(PANE), true)
    assert.equal(isDrawable({ x: 0, y: 0, width: 0, height: 0 }), false)
    assert.equal(isDrawable({ x: 10, y: 10, width: 400, height: 0.4 }), false)
  })

  it('finds a surface that reaches into the pane', () => {
    const menu = { x: 1000, y: 40, width: 220, height: 180 }
    const elsewhere = { x: 20, y: 40, width: 220, height: 180 }
    assert.equal(rectsOverlap(PANE, menu), true)
    assert.equal(rectsOverlap(PANE, elsewhere), false)
    assert.equal(isCovered(PANE, [elsewhere, menu]), true)
    assert.equal(isCovered(PANE, [elsewhere]), false)
    assert.equal(isCovered(PANE, []), false)
  })

  it('does not count a surface that only touches the pane, or one with no size', () => {
    const above = { x: 300, y: 40, width: 800, height: 40 }
    const unmounting = { x: 500, y: 300, width: 0, height: 0 }
    assert.equal(isCovered(PANE, [above]), false)
    assert.equal(isCovered(PANE, [unmounting]), false)
  })

  it('watches every surface the app floats above its page', () => {
    for (const slot of [
      'popover-content',
      'dropdown-menu-content',
      'dropdown-menu-sub-content',
      'context-menu-content',
      'tooltip-content',
      'hover-card-content',
      'select-content',
      'dialog-content',
      'dialog-overlay',
      'sheet-content',
      'drawer-content',
    ]) {
      assert.ok(FLOATING_SURFACE_SELECTOR.includes(`[data-slot="${slot}"]`), slot)
    }
    assert.ok(FLOATING_SURFACE_SELECTOR.includes('[data-sonner-toast]'))
  })
})

describe('browser tab names', () => {
  const tab = (title: string, url: string) => ({ title, url })

  it('uses the page title, then the host, then says it is new', () => {
    assert.equal(
      browserTabTitle(tab('Fix flaky test · acme/eval', 'https://github.com/acme/eval/pull/12')),
      'Fix flaky test · acme/eval',
    )
    assert.equal(browserTabTitle(tab('', 'http://localhost:3000/dashboard')), 'localhost:3000')
    assert.equal(browserTabTitle(tab('   ', 'https://www.example.com/')), 'example.com')
    assert.equal(browserTabTitle(tab('', '')), 'New tab')
  })

  it('shows the host beside a title, but not twice', () => {
    assert.equal(browserTabSecondary(tab('Pull request', 'https://github.com/a/b')), 'github.com')
    assert.equal(browserTabSecondary(tab('', 'https://github.com/a/b')), null)
    assert.equal(browserTabSecondary(tab('github.com', 'https://github.com/')), null)
    assert.equal(browserTabSecondary(tab('', '')), null)
  })

  it('reads no host out of something that is not an address', () => {
    assert.equal(browserTabHost(''), null)
    assert.equal(browserTabHost('not a url'), null)
    assert.equal(browserTabHost('http://127.0.0.1:8787/health'), '127.0.0.1:8787')
  })

  it('says what state a tab is in', () => {
    assert.equal(browserTabStateLabel({ view: 'page', loading: false }), '')
    assert.equal(browserTabStateLabel({ view: 'page', loading: true }), 'loading')
    assert.equal(browserTabStateLabel({ view: 'failed', loading: false }), 'did not load')
    assert.equal(browserTabStateLabel({ view: 'crashed', loading: true }), 'stopped working')
  })
})

describe('where a tab page is drawn', () => {
  it('draws the page on the pane and follows it as it resizes', () => {
    const { placement, calls } = harness()
    placement.update(onScreen)
    placement.update(onScreen)
    placement.update({ ...onScreen, area: WIDER })
    assert.deepEqual(calls, ['draw 300,80 800x600', 'draw 300,80 900x600'])
  })

  it('hides the page at once when its pane leaves the screen', () => {
    const { placement, calls, asked } = harness()
    placement.update(onScreen)
    placement.update(offScreen)
    assert.deepEqual(calls, ['draw 300,80 800x600', 'hide'])
    assert.equal(asked(), 0)
  })

  it('never asks main to draw a pane that starts off screen or covered', () => {
    const { placement, calls } = harness()
    placement.update(offScreen)
    placement.update(covered)
    placement.dispose()
    assert.deepEqual(calls, [])
  })
})

describe('a pane the app floats something over', () => {
  it('puts a still in place before it hides the page', async () => {
    const { placement, calls, answer, paint, since } = harness()
    placement.update(onScreen)
    since()

    placement.update(covered)
    assert.deepEqual(calls, [], 'the page stays until there is a still to show for it')
    await answer('data:image/jpeg;base64,AAAA')
    assert.deepEqual(calls, ['still data:image/jpeg;base64,AAAA'])
    paint()
    assert.deepEqual(calls, ['still data:image/jpeg;base64,AAAA', 'hide'])
  })

  it('hides the page anyway when main has no still to give', async () => {
    const { placement, answer, since } = harness()
    placement.update(onScreen)
    since()
    placement.update(covered)
    await answer(null)
    assert.deepEqual(since(), ['hide'])
  })

  it('does not keep a menu waiting on a slow still, and uses the still when it comes', async () => {
    const { placement, answer, wait, paint, since } = harness()
    placement.update(onScreen)
    since()
    placement.update(covered)
    wait(STILL_PATIENCE_MS)
    assert.deepEqual(since(), ['hide'])
    await answer('data:late')
    paint()
    assert.deepEqual(since(), ['still data:late'])
  })

  it('hides the page without a still when the tab has no page', () => {
    const { placement, asked, since } = harness()
    placement.update(onScreen)
    since()
    placement.update({ ...covered, hasPage: false })
    assert.deepEqual(since(), ['hide'])
    assert.equal(asked(), 0)
  })

  it('leaves the page alone when what covered it is gone before the still arrives', async () => {
    const { placement, answer, wait, paint, since } = harness()
    placement.update(onScreen)
    since()
    placement.update(covered)
    placement.update(onScreen)
    await answer('data:stale')
    paint()
    wait(STILL_PATIENCE_MS + STILL_LINGER_MS)
    // Drawn again, and the only word about a still is that there is none: no hide, nothing stale.
    assert.deepEqual(since(), ['draw 300,80 800x600', 'still off'])
  })

  it('stops waiting for the still when the pane itself leaves the screen', async () => {
    const { placement, answer, since } = harness()
    placement.update(onScreen)
    since()
    placement.update(covered)
    placement.update({ ...covered, area: null })
    assert.deepEqual(since(), ['hide'])
    await answer('data:too-late')
    assert.deepEqual(since(), [])
  })

  it('draws the page again once uncovered, and only then lets the still go', async () => {
    const { placement, answer, paint, wait, since } = harness()
    placement.update(onScreen)
    placement.update(covered)
    await answer('data:still')
    paint()
    since()

    placement.update(onScreen)
    assert.deepEqual(since(), ['draw 300,80 800x600'])
    wait(STILL_LINGER_MS)
    assert.deepEqual(since(), ['still off'])
  })

  it('keeps the still when it is covered again before the still was let go', async () => {
    const { placement, answer, paint, wait, since } = harness()
    placement.update(onScreen)
    placement.update(covered)
    await answer('data:first')
    paint()
    placement.update(onScreen)
    since()

    placement.update(covered)
    wait(STILL_LINGER_MS)
    assert.deepEqual(since(), [], 'the old still stays up while the new one is taken')
    await answer('data:second')
    paint()
    assert.deepEqual(since(), ['still data:second', 'hide'])
  })
})

describe('a pane that unmounts', () => {
  it('takes its page off screen', () => {
    const { placement, since } = harness()
    placement.update(onScreen)
    since()
    placement.dispose()
    assert.deepEqual(since(), ['hide'])
  })

  it('takes its page off screen even while a still was being taken', async () => {
    const { placement, answer, paint, since } = harness()
    placement.update(onScreen)
    placement.update(covered)
    since()
    placement.dispose()
    assert.deepEqual(since(), ['hide'])
    await answer('data:orphan')
    paint()
    assert.deepEqual(since(), [])
  })
})
