import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { boundsArgument, viewRect } from '../../apps/desktop/src/main/browser/bounds.mts'

const WINDOW = { width: 1280, height: 800 }

describe('the rectangle a renderer sends', () => {
  it('is kept when it is four finite numbers', () => {
    assert.deepEqual(boundsArgument({ x: 10, y: 20.5, width: 300, height: 200, extra: 'no' }), {
      x: 10,
      y: 20.5,
      width: 300,
      height: 200,
    })
  })

  it('is refused when any part is missing or not a finite number', () => {
    for (const value of [
      null,
      undefined,
      'bounds',
      7,
      [0, 0, 10, 10],
      { x: 0, y: 0, width: 10 },
      { x: '0', y: 0, width: 10, height: 10 },
      { x: Number.NaN, y: 0, width: 10, height: 10 },
      { x: 0, y: Number.POSITIVE_INFINITY, width: 10, height: 10 },
      { x: 0, y: 0, width: Number.NEGATIVE_INFINITY, height: 10 },
    ]) {
      assert.equal(boundsArgument(value), null, JSON.stringify(value))
    }
  })
})

describe('where a tab is drawn', () => {
  it('draws a pane inside the window where it was asked', () => {
    assert.deepEqual(viewRect({ x: 240, y: 76, width: 800, height: 600 }, WINDOW, 1), {
      x: 240,
      y: 76,
      width: 800,
      height: 600,
    })
  })

  it('cuts a rectangle that runs past the window to the window', () => {
    assert.deepEqual(viewRect({ x: 1000, y: 700, width: 800, height: 600 }, WINDOW, 1), {
      x: 1000,
      y: 700,
      width: 280,
      height: 100,
    })
    assert.deepEqual(viewRect({ x: -50, y: -30, width: 200, height: 100 }, WINDOW, 1), {
      x: 0,
      y: 0,
      width: 150,
      height: 70,
    })
    assert.deepEqual(
      viewRect({ x: -1e308, y: -1e308, width: 1e308, height: 1e308 }, WINDOW, 3),
      null,
    )
    assert.deepEqual(viewRect({ x: -10, y: -10, width: 1e308, height: 1e308 }, WINDOW, 3), {
      x: 0,
      y: 0,
      width: 1280,
      height: 800,
    })
  })

  it('draws nothing for a rectangle with nothing inside the window', () => {
    assert.equal(viewRect({ x: 1300, y: 10, width: 100, height: 100 }, WINDOW, 1), null)
    assert.equal(viewRect({ x: 10, y: -200, width: 100, height: 100 }, WINDOW, 1), null)
    assert.equal(viewRect({ x: 10, y: 10, width: 0, height: 100 }, WINDOW, 1), null)
    assert.equal(viewRect({ x: 10, y: 10, width: -40, height: 100 }, WINDOW, 1), null)
    assert.equal(viewRect({ x: 10, y: 10, width: 0.2, height: 0.2 }, WINDOW, 1), null)
  })

  it('draws nothing in a window whose size cannot be read', () => {
    const pane = { x: 0, y: 0, width: 100, height: 100 }
    assert.equal(viewRect(pane, { width: Number.NaN, height: 800 }, 1), null)
    assert.equal(viewRect(pane, { width: 0, height: 0 }, 1), null)
    assert.equal(viewRect(pane, { width: -5, height: 800 }, 1), null)
  })

  it('scales by the zoom the window is shown at', () => {
    assert.deepEqual(viewRect({ x: 100, y: 50, width: 400, height: 300 }, WINDOW, 1.25), {
      x: 125,
      y: 63,
      width: 500,
      height: 375,
    })
    // A zoom that makes no sense is read as none, not as a reason to draw nowhere or everywhere.
    for (const zoom of [0, -2, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.deepEqual(viewRect({ x: 100, y: 50, width: 400, height: 300 }, WINDOW, zoom), {
        x: 100,
        y: 50,
        width: 400,
        height: 300,
      })
    }
  })

  it('keeps two panes that share an edge sharing it after rounding', () => {
    const left = viewRect({ x: 0, y: 0, width: 333.4, height: 100 }, WINDOW, 1.5)
    const right = viewRect({ x: 333.4, y: 0, width: 333.4, height: 100 }, WINDOW, 1.5)
    assert.ok(left !== null && right !== null)
    assert.equal(left.x + left.width, right.x)
  })
})
