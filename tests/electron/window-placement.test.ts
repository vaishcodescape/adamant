import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

const MAIN = '../../apps/desktop/src/main'
const placement = await import(`${MAIN}/window-placement.ts`)
const {
  firstLaunchPlacement,
  INITIAL_WINDOW_HEIGHT,
  INITIAL_WINDOW_WIDTH,
  loadWindowPlacement,
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  parseSavedGeometry,
  placementFromSaved,
} = placement
type WorkArea = { x: number; y: number; width: number; height: number }

const DISPLAY: WorkArea = { x: 0, y: 0, width: 1728, height: 1080 }

describe('window placement', () => {
  it('opens the first window maximized at the restored size', () => {
    assert.deepEqual(firstLaunchPlacement(), {
      width: INITIAL_WINDOW_WIDTH,
      height: INITIAL_WINDOW_HEIGHT,
      maximized: true,
      origin: null,
    })
    assert.equal(INITIAL_WINDOW_WIDTH, 1280)
    assert.equal(INITIAL_WINDOW_HEIGHT, 800)
    assert.equal(MIN_WINDOW_WIDTH, 960)
    assert.equal(MIN_WINDOW_HEIGHT, 600)
  })

  it('restores a saved window that is still on a display', () => {
    const saved = parseSavedGeometry({
      x: 40,
      y: 24,
      width: 1100,
      height: 700,
      maximized: false,
    })
    assert.deepEqual(placementFromSaved(saved, [DISPLAY]), {
      width: 1100,
      height: 700,
      maximized: false,
      origin: { x: 40, y: 24 },
    })
  })

  it('keeps a saved maximized window maximized, at its restored size', () => {
    const saved = parseSavedGeometry({
      x: 0,
      y: 25,
      width: 1280,
      height: 800,
      maximized: true,
    })
    const placement = placementFromSaved(saved, [DISPLAY])
    assert.equal(placement.maximized, true)
    assert.equal(placement.width, 1280)
    assert.deepEqual(placement.origin, { x: 0, y: 25 })
  })

  it('rejects a window that has left every display, and a file that is not geometry', () => {
    const gone = parseSavedGeometry({
      x: 4000,
      y: 0,
      width: 1280,
      height: 800,
      maximized: false,
    })
    assert.deepEqual(placementFromSaved(gone, [DISPLAY]), firstLaunchPlacement())
    assert.equal(parseSavedGeometry({ width: 1280 }), null)
    assert.deepEqual(loadWindowPlacement('not json', [DISPLAY]), firstLaunchPlacement())
    assert.deepEqual(loadWindowPlacement(null, [DISPLAY]), firstLaunchPlacement())
  })

  it('will not restore a window smaller than the minimum', () => {
    const saved = parseSavedGeometry({
      x: 10,
      y: 10,
      width: 400,
      height: 200,
      maximized: false,
    })
    assert.equal(saved?.width, MIN_WINDOW_WIDTH)
    assert.equal(saved?.height, MIN_WINDOW_HEIGHT)
  })
})
