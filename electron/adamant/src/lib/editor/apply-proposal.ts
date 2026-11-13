import { desktopBridge, bridgeMessage } from '@/lib/api/data-client'
import { applyHunks } from '@/lib/editor/apply-hunks'
import { bufferText, hasBuffer, openBuffer, proposeIntoBuffer } from '@/lib/editor/editor-session'
import { type DiffFile } from '@/lib/diff/parse-unified-diff'
import { undoStep, type ProposalUndo } from '@/lib/editor/proposal-undo'
import { queryClient } from '@/lib/query-client'
import { filesQueryKeys } from '@/lib/query-keys/files'
import { bufferKey } from '@/stores/editor/editor-buffers'

/**
 * Brings the hunks a person chose from an agent's patch into their folder. The agent worked in
 * an isolated snapshot of HEAD, so its patch is applied by matching each hunk's context against
 * the file as it is now, uncommitted and unsaved edits included (see `apply-hunks.ts`).
 *
 * Where the text goes is decided by what the person has open:
 *  - A file open in the editor gets the hunks in its buffer, as one undoable change under an
 *    inline review, and nothing is written until they save. Their unsaved edits stay.
 *  - Any other file is written on disk with the same revision check a save uses, so a file that
 *    changes while the patch is applied is reported, not overwritten.
 */

export type ProposalOutcome =
  | { readonly status: 'in-editor'; readonly applied: number; readonly failed: number }
  | {
      readonly status: 'written'
      readonly applied: number
      readonly failed: number
      /** How to put the file back; see `undoProposalFile`. */
      readonly undo: ProposalUndo
    }
  | { readonly status: 'not-applied'; readonly reason: string }

/** Why a file of the patch cannot be applied from here, or null when it can. */
export function unsupportedReason(file: DiffFile): string | null {
  if (file.binary) return 'Binary changes are not applied from here.'
  if (file.status === 'deleted') return 'Deleting files is not applied from here yet.'
  if (file.status === 'renamed') return 'Renames are not applied from here yet.'
  if (file.path === '') return 'The patch does not name this file.'
  return null
}

function counts(chosen: ReadonlySet<number>, applied: ReadonlyArray<number>) {
  return { applied: applied.length, failed: chosen.size - applied.length }
}

/**
 * Applies the chosen hunks of one file. `review` opens the file's buffer for an inline review
 * even when it was not open, instead of writing to disk.
 */
export async function applyProposalFile(
  folder: string,
  file: DiffFile,
  chosen: ReadonlySet<number>,
  review: boolean,
): Promise<ProposalOutcome> {
  const unsupported = unsupportedReason(file)
  if (unsupported !== null) return { status: 'not-applied', reason: unsupported }
  if (chosen.size === 0) return { status: 'not-applied', reason: 'No changes were chosen.' }
  const bridge = desktopBridge()
  if (bridge === null) return { status: 'not-applied', reason: 'Available in the desktop app.' }
  const key = bufferKey(folder, file.path)

  try {
    if (file.status !== 'added' && (hasBuffer(key) || review)) {
      if (!hasBuffer(key)) {
        const content = await bridge.readWorkspaceFile(folder, file.path)
        if (content.state !== 'text') {
          return { status: 'not-applied', reason: 'That file is not text the editor can open.' }
        }
        openBuffer(folder, file.path, content)
      }
      const current = bufferText(key) ?? ''
      const result = applyHunks(current, file.hunks, chosen)
      if (result.applied.length === 0) {
        return { status: 'not-applied', reason: 'The file has changed where these edits go.' }
      }
      if (!proposeIntoBuffer(key, result.text)) {
        return { status: 'not-applied', reason: 'That file is open read-only.' }
      }
      return { status: 'in-editor', ...counts(chosen, result.applied) }
    }

    let text = ''
    let revision: string | null = null
    if (file.status !== 'added') {
      const content = await bridge.readWorkspaceFile(folder, file.path)
      if (content.state !== 'text' || !content.editable) {
        return { status: 'not-applied', reason: 'That file is not UTF-8 text.' }
      }
      text = content.text
      revision = content.revision
    }
    const result = applyHunks(text, file.hunks, chosen)
    if (result.applied.length === 0) {
      return { status: 'not-applied', reason: 'The file has changed where these edits go.' }
    }
    const written = await bridge.writeWorkspaceFile({
      folder,
      path: file.path,
      text: result.text,
      expectedRevision: revision,
    })
    if (written.status === 'conflict') {
      return {
        status: 'not-applied',
        reason:
          revision === null
            ? 'A file with that name already exists.'
            : 'The file changed while the edits were being applied. Try again.',
      }
    }
    void queryClient.invalidateQueries({ queryKey: filesQueryKeys.ofFolder(folder) })
    return {
      status: 'written',
      ...counts(chosen, result.applied),
      undo: {
        path: file.path,
        before: file.status === 'added' ? null : text,
        revision: written.revision,
      },
    }
  } catch (err) {
    return { status: 'not-applied', reason: bridgeMessage(err, 'Could not apply these edits.') }
  }
}

/**
 * Puts a file back as it was before `applyProposalFile` wrote it: its old text, or the Trash for
 * a file the patch created. Refused when the file changed since. Null when it was undone.
 */
export async function undoProposalFile(folder: string, undo: ProposalUndo): Promise<string | null> {
  const bridge = desktopBridge()
  if (bridge === null) return 'Available in the desktop app.'
  try {
    const content = await bridge.readWorkspaceFile(folder, undo.path)
    const step = undoStep(
      undo,
      content.state === 'text' ? content.revision : content.state === 'missing' ? null : '',
    )
    if (step.kind === 'refuse') return step.reason
    if (step.kind === 'trash') await bridge.trashWorkspacePath(folder, undo.path)
    else {
      const written = await bridge.writeWorkspaceFile({
        folder,
        path: undo.path,
        text: step.text,
        expectedRevision: step.expectedRevision,
      })
      if (written.status === 'conflict') return 'The file changed after the changes were applied.'
    }
    void queryClient.invalidateQueries({ queryKey: filesQueryKeys.ofFolder(folder) })
    return null
  } catch (err) {
    return bridgeMessage(err, 'Could not undo these changes.')
  }
}
