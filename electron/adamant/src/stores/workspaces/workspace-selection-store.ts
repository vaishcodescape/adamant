import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { basePersistOptions, localSettingsStorage, persistKey, STORE_KEYS } from '@/lib/persist'
import {
  CURRENT_SOURCE,
  parseWorktreeSource,
  type WorktreeSource,
} from '@/lib/worktree/worktree-source'

/** Where local agent work runs: the checkout itself, a worktree to be made, or one that exists. */
export type WorkspaceMode = 'local' | 'new-worktree' | 'existing-worktree'

export const WORKSPACE_MODES: ReadonlyArray<WorkspaceMode> = [
  'local',
  'new-worktree',
  'existing-worktree',
]

// As long as a branch name main accepts; a longer saved draft is not one the form produced.
const MAX_DRAFT_LENGTH = 200

/**
 * The workspace chip's choice. It holds paths, not the workspace or the worktree themselves:
 * those are read from git through main each time, so a folder or worktree that has gone since
 * the choice was saved shows up as missing instead of being trusted.
 */
interface WorkspaceSelectionState {
  /** The chosen workspace's path, or null before there is one. */
  readonly workspacePath: string | null
  readonly mode: WorkspaceMode
  /** The linked worktree chosen in `existing-worktree` mode, or null. */
  readonly worktreePath: string | null
  /** The branch name in the new-worktree form; empty until the form has offered one. */
  readonly draftBranch: string
  /** Where the new worktree starts: the current commit, with its changes, or another branch. */
  readonly draftSource: WorktreeSource
  readonly selectWorkspace: (path: string | null) => void
  readonly setMode: (mode: WorkspaceMode) => void
  /** Chooses an existing worktree, which also switches to `existing-worktree` mode. */
  readonly selectWorktree: (path: string) => void
  readonly setDraftBranch: (branch: string) => void
  readonly setDraftSource: (source: WorktreeSource) => void
}

type PersistedWorkspaceSelection = Pick<
  WorkspaceSelectionState,
  'workspacePath' | 'mode' | 'worktreePath' | 'draftBranch' | 'draftSource'
>

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

const isMode = (value: unknown): value is WorkspaceMode =>
  WORKSPACE_MODES.some((mode) => mode === value)

const pathOrNull = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null

export const useWorkspaceSelectionStore = create<WorkspaceSelectionState>()(
  persist(
    (set) => ({
      workspacePath: null,
      mode: 'local',
      worktreePath: null,
      draftBranch: '',
      draftSource: CURRENT_SOURCE,
      selectWorkspace: (path) =>
        set((state) => {
          if (state.workspacePath === path) return state
          // A worktree belongs to one workspace, so the choice of one does not carry over, and
          // neither do another folder's branches.
          return {
            workspacePath: path,
            worktreePath: null,
            draftSource: CURRENT_SOURCE,
            mode: state.mode === 'existing-worktree' ? 'local' : state.mode,
          }
        }),
      setMode: (mode) => set({ mode }),
      selectWorktree: (path) => set({ mode: 'existing-worktree', worktreePath: path }),
      setDraftBranch: (draftBranch) => set({ draftBranch: draftBranch.slice(0, MAX_DRAFT_LENGTH) }),
      setDraftSource: (draftSource) => set({ draftSource }),
    }),
    {
      ...basePersistOptions(persistKey(STORE_KEYS.workspace)),
      storage: createJSONStorage(() => localSettingsStorage),
      partialize: (state): PersistedWorkspaceSelection => ({
        workspacePath: state.workspacePath,
        mode: state.mode,
        worktreePath: state.worktreePath,
        draftBranch: state.draftBranch,
        draftSource: state.draftSource,
      }),
      // The saved value is a file on disk: each field is re-checked rather than merged as-is.
      merge: (persistedState, currentState) => {
        const saved: Record<string, unknown> = isRecord(persistedState) ? persistedState : {}
        return {
          ...currentState,
          workspacePath: pathOrNull(saved.workspacePath),
          mode: isMode(saved.mode) ? saved.mode : 'local',
          worktreePath: pathOrNull(saved.worktreePath),
          draftBranch:
            typeof saved.draftBranch === 'string'
              ? saved.draftBranch.slice(0, MAX_DRAFT_LENGTH)
              : '',
          draftSource: parseWorktreeSource(saved.draftSource),
        }
      },
    },
  ),
)
