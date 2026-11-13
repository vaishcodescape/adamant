/**
 * What it takes to put one file back as it was before an agent's changes were written to it.
 * `before` is null when the agent's patch created the file; `revision` is the file's revision
 * right after the write, so an undo can tell whether anything has touched it since.
 */
export interface ProposalUndo {
  readonly path: string
  readonly before: string | null
  readonly revision: string
}

export type UndoStep =
  | { readonly kind: 'restore'; readonly text: string; readonly expectedRevision: string }
  | { readonly kind: 'trash' }
  | { readonly kind: 'refuse'; readonly reason: string }

/**
 * Decides how to undo a write, given the file's revision on disk now (null when it is gone).
 * Anything that changed the file after the write — an edit, a save, another agent — wins: the
 * undo is refused rather than throwing that work away.
 */
export function undoStep(undo: ProposalUndo, currentRevision: string | null): UndoStep {
  if (currentRevision === null) {
    return undo.before === null
      ? { kind: 'refuse', reason: 'The file is already gone.' }
      : { kind: 'refuse', reason: 'The file was removed after the changes were applied.' }
  }
  if (currentRevision !== undo.revision) {
    return { kind: 'refuse', reason: 'The file changed after the changes were applied.' }
  }
  if (undo.before === null) return { kind: 'trash' }
  return { kind: 'restore', text: undo.before, expectedRevision: undo.revision }
}
