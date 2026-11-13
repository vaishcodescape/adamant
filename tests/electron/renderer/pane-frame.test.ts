import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { installBrowserStubs } from '../../helpers/renderer-env.ts'

installBrowserStubs()
const SRC = '../../../apps/desktop/src/renderer'
const frame = await import(`${SRC}/components/workspace-shell/pane-frame-class.ts`)
const { paneFrameClass } = frame

describe('pane frame', () => {
  it('draws the box, and leaves off the edge the status bar or the right-hand tabs already draw', () => {
    const open = paneFrameClass({ tabEdge: 'left', statusBar: false })
    assert.match(open, /\bborder\b/)
    assert.match(open, /border-canvas-border\/70/)
    assert.doesNotMatch(open, /border-e-0/)
    assert.doesNotMatch(open, /border-b-0/)

    const againstStatus = paneFrameClass({ tabEdge: 'left', statusBar: true })
    assert.match(againstStatus, /md:border-b-0/)
    assert.doesNotMatch(againstStatus, /border-e-0/)

    const againstTabs = paneFrameClass({ tabEdge: 'right', statusBar: true })
    assert.match(againstTabs, /md:border-e-0/)
    assert.match(againstTabs, /md:border-b-0/)
  })
})
