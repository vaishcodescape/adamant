import { createHash } from 'node:crypto'

/**
 * The rules behind saving a file from the editor or applying an agent's patch, kept free of
 * Electron and the filesystem so each one can be tested on its own. `workspace-file-writes.ts`
 * does the disk side and writes nothing these functions have not allowed.
 *
 * A save is a compare-and-swap on the file's bytes: the renderer names the revision it edited
 * from, and the write happens only while the disk still holds it. That is what stops a save from
 * silently replacing a change an agent, a formatter or another editor made in the meantime.
 */

const REVISION = /^[0-9a-f]{64}$/

/** The SHA-256 of a file's exact bytes, as lowercase hex: its revision. */
export function fileRevision(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export function isRevision(value: unknown): value is string {
  return typeof value === 'string' && REVISION.test(value)
}

/**
 * Whether the bytes are UTF-8 that decodes and encodes back to the same bytes. Text that is not
 * would come back changed from a save even where nobody edited it, so the editor opens it
 * read-only instead.
 */
export function isLosslessUtf8(bytes: Uint8Array): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    return true
  } catch {
    return false
  }
}

export type WriteDecision = 'write' | 'already-saved' | 'conflict'

/**
 * What a save does, given the revision on disk now (null: no file there) and the one the text
 * was edited from (null: the save creates the file).
 *  - The disk holds the expected revision: write.
 *  - The disk already holds exactly this text: nothing to write; a retried save lands here.
 *  - Anything else: a conflict, and nothing is written.
 */
export function writeDecision(facts: {
  readonly current: string | null
  readonly expected: string | null
  readonly next: string
}): WriteDecision {
  if (facts.current === facts.expected) {
    return facts.current === facts.next ? 'already-saved' : 'write'
  }
  if (facts.current !== null && facts.current === facts.next) return 'already-saved'
  return 'conflict'
}

/**
 * The temporary name a save writes before renaming over the file: beside it, so the rename
 * stays on one filesystem and is atomic, and hidden, so a watcher or a tree rarely shows it.
 */
export function temporarySiblingName(name: string, nonce: string): string {
  return `.${name}.adamant-${nonce}.tmp`
}
