import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { undoStep } from '../../../apps/desktop/src/renderer/lib/editor/proposal-undo.ts'

describe('proposal undo', () => {
  const edited = { path: 'src/a.ts', before: 'old\n', revision: 'r2' }
  const created = { path: 'src/new.ts', before: null, revision: 'r1' }

  it('restores the text a file had, guarded by the revision written', () => {
    assert.deepEqual(undoStep(edited, 'r2'), {
      kind: 'restore',
      text: 'old\n',
      expectedRevision: 'r2',
    })
  })

  it('moves a file the patch created to the Trash', () => {
    assert.deepEqual(undoStep(created, 'r1'), { kind: 'trash' })
  })

  it('refuses when the file changed or went away since the write', () => {
    assert.equal(undoStep(edited, 'r3').kind, 'refuse')
    assert.equal(undoStep(edited, null).kind, 'refuse')
    assert.equal(undoStep(created, null).kind, 'refuse')
    assert.equal(undoStep(created, 'r9').kind, 'refuse')
  })
})
