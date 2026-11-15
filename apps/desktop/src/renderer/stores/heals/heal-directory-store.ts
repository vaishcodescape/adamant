import { create } from 'zustand'
import {
  type Repository,
  type RunKind,
  type RunStatus,
  type RunSummary,
} from '@adamant/desktop-contract'
import { TAB_COLORS } from '@/stores/tabs/tab-groups'

/**
 * What the strip, the palette and the keybindings need to know about each heal and repository,
 * synchronously. The source of truth is the TanStack Query cache of `runs:list` and
 * `repos:list`; `HealDirectoryBridge` copies each new answer here, because the tab layer
 * resolves tabs outside React (keybinding dispatch, close flows) where a query hook cannot run.
 */
export interface HealEntry {
  readonly runId: string
  readonly repositoryId: string
  readonly sourceSha: string
  readonly status: RunStatus
  readonly kind?: RunKind
  readonly createdAt: string
  readonly updatedAt: string
  /** "repo · short sha", the tab title. */
  readonly title: string
}

export interface RepositoryEntry {
  readonly id: string
  readonly owner: string
  readonly name: string
  readonly defaultBranch: string
  /** The strip group's colour: a stable pick from the Chrome-style tab palette. */
  readonly color: string
}

interface HealDirectoryState {
  readonly heals: Readonly<Record<string, HealEntry>>
  readonly repositories: Readonly<Record<string, RepositoryEntry>>
  /** Run ids in the order the API listed them, newest first. */
  readonly order: ReadonlyArray<string>
  readonly loaded: boolean
  readonly setDirectory: (runs: ReadonlyArray<RunSummary>, repos: ReadonlyArray<Repository>) => void
  readonly reset: () => void
}

/** FNV-1a over the id, so a repository keeps its colour across launches and machines. */
export function repositoryColor(repositoryId: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < repositoryId.length; index += 1) {
    hash ^= repositoryId.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  // Gray is the neutral; a repository always gets a real colour.
  const colors = TAB_COLORS.slice(1)
  const color = colors[(hash >>> 0) % colors.length]
  return color === undefined ? TAB_COLORS[0].value : color.value
}

export function healTitle(repositoryName: string | null, sourceSha: string): string {
  return `${repositoryName ?? 'repository'} · ${sourceSha.slice(0, 7)}`
}

export const useHealDirectoryStore = create<HealDirectoryState>((set) => ({
  heals: {},
  repositories: {},
  order: [],
  loaded: false,
  setDirectory: (runs, repos) => {
    const repositories: Record<string, RepositoryEntry> = {}
    for (const repo of repos) {
      repositories[repo.id] = { ...repo, color: repositoryColor(repo.id) }
    }
    const heals: Record<string, HealEntry> = {}
    for (const run of runs) {
      heals[run.id] = {
        runId: run.id,
        repositoryId: run.repositoryId,
        sourceSha: run.sourceSha,
        status: run.status,
        ...(run.kind ? { kind: run.kind } : {}),
        createdAt: run.createdAt,
        updatedAt: run.updatedAt,
        title: healTitle(repositories[run.repositoryId]?.name ?? null, run.sourceSha),
      }
    }
    set({ heals, repositories, order: runs.map((run) => run.id), loaded: true })
  },
  reset: () => set({ heals: {}, repositories: {}, order: [], loaded: false }),
}))

export function getHealEntry(runId: string): HealEntry | null {
  return useHealDirectoryStore.getState().heals[runId] ?? null
}

export function getRepositoryEntry(repositoryId: string): RepositoryEntry | null {
  return useHealDirectoryStore.getState().repositories[repositoryId] ?? null
}

export function useHealEntry(runId: string | null): HealEntry | null {
  return useHealDirectoryStore((state) => (runId === null ? null : (state.heals[runId] ?? null)))
}

export function useRepositoryEntry(repositoryId: string | null): RepositoryEntry | null {
  return useHealDirectoryStore((state) =>
    repositoryId === null ? null : (state.repositories[repositoryId] ?? null),
  )
}
