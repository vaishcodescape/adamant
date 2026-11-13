import { create } from 'zustand'

/**
 * What the app shows about each open editor buffer: whether it holds unsaved edits, whether a
 * save is in flight, a newer version found on disk while it was being edited, and the inline
 * review it is in. The text itself and its undo history live in `lib/editor/editor-session.ts`,
 * outside React, so a keystroke never re-renders anything that only needs these flags.
 *
 * Buffers last for the session: closing a tab keeps a buffer with unsaved edits, and reopening
 * the file shows them again.
 */

export type BufferKey = string

/** One buffer's key: the folder and the path inside it. */
export function bufferKey(folder: string, path: string): BufferKey {
  return `${folder}\n${path}`
}

export function bufferKeyParts(key: BufferKey): { folder: string; path: string } {
  const cut = key.indexOf('\n')
  return { folder: key.slice(0, cut), path: key.slice(cut + 1) }
}

/** A version of the file on disk the buffer has not taken in, because it had unsaved edits. */
export interface DiskChange {
  readonly revision: string | null
  /** Null when the file was deleted. */
  readonly text: string | null
}

/**
 * An inline review over the buffer. `agent`: the agent's proposal has been put into the buffer,
 * and each chunk can be kept or rejected back to what was there. `disk`: the buffer compared
 * with the version on disk, where rejecting a chunk takes the disk's lines.
 */
export interface BufferReview {
  readonly kind: 'agent' | 'disk'
  readonly original: string
}

export interface BufferMeta {
  /** The disk revision the buffer was last in step with; null for a file not on disk yet. */
  readonly revision: string | null
  readonly dirty: boolean
  readonly saving: boolean
  readonly readOnly: boolean
  readonly diskChange: DiskChange | null
  readonly review: BufferReview | null
}

interface EditorBuffersState {
  readonly buffers: Readonly<Record<BufferKey, BufferMeta>>
  readonly patch: (key: BufferKey, patch: Partial<BufferMeta>) => void
  readonly put: (key: BufferKey, meta: BufferMeta) => void
  readonly drop: (key: BufferKey) => void
}

export const useEditorBuffers = create<EditorBuffersState>()((set) => ({
  buffers: {},
  patch: (key, patch) =>
    set((state) => {
      const current = state.buffers[key]
      if (current === undefined) return state
      const next = { ...current, ...patch }
      const same = (Object.keys(patch) as Array<keyof BufferMeta>).every(
        (field) => current[field] === next[field],
      )
      return same ? state : { buffers: { ...state.buffers, [key]: next } }
    }),
  put: (key, meta) => set((state) => ({ buffers: { ...state.buffers, [key]: meta } })),
  drop: (key) =>
    set((state) => {
      if (!Object.hasOwn(state.buffers, key)) return state
      const rest = Object.fromEntries(
        Object.entries(state.buffers).filter(([entry]) => entry !== key),
      )
      return { buffers: rest }
    }),
}))

/** The paths in one folder whose buffers hold unsaved edits. */
export function dirtyPathsIn(
  buffers: Readonly<Record<BufferKey, BufferMeta>>,
  folder: string,
): ReadonlySet<string> {
  const paths = new Set<string>()
  for (const [key, meta] of Object.entries(buffers)) {
    if (!meta.dirty) continue
    const parts = bufferKeyParts(key)
    if (parts.folder === folder) paths.add(parts.path)
  }
  return paths
}
