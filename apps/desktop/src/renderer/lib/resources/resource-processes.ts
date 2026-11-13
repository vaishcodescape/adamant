import {
  type ResourceProcess,
  type ResourceSystem,
  type ResourceUsage,
} from '@adamant/desktop-contract'
import { CPU_WARNING_PERCENT } from '@/lib/layout/reading-density'

export type ResourceSortOption = 'memory' | 'cpu' | 'name'

export const RESOURCE_SORT_OPTIONS: ReadonlyArray<ResourceSortOption> = ['memory', 'cpu', 'name']

export function isResourceSortOption(value: string): value is ResourceSortOption {
  return RESOURCE_SORT_OPTIONS.some((option) => option === value)
}

/** Machine CPU share at or above the shared threshold reads in the warning colour. */
export function isCpuWarning(cpuSharePercent: number | null): boolean {
  return cpuSharePercent !== null && cpuSharePercent >= CPU_WARNING_PERCENT
}

/**
 * Electron reports CPU per core, so a busy eight-core machine reads 800%. Every surface prints
 * the share of the whole machine instead, and keeps the cores figure for the hover.
 */
export function cpuSharePercent(perCorePercent: number, system: ResourceSystem): number | null {
  if (system.cpuCount <= 0) return null
  return perCorePercent / system.cpuCount
}

/** The busy cores behind a share, for hover and accessible detail. */
export function cpuCoresLabel(perCorePercent: number, system: ResourceSystem): string | null {
  if (system.cpuCount <= 0) return null
  return `${(perCorePercent / 100).toFixed(1)} of ${system.cpuCount} cores`
}

export function memorySharePercent(memoryBytes: number, system: ResourceSystem): number | null {
  if (system.totalMemoryBytes <= 0) return null
  return (memoryBytes / system.totalMemoryBytes) * 100
}

/** What Electron's process types are called here. Unknown types keep Electron's own word. */
const PROCESS_TYPE_LABELS: Readonly<Record<string, string>> = {
  Browser: 'Main',
  Tab: 'Renderer',
  GPU: 'GPU',
  Utility: 'Utility',
  Zygote: 'Zygote',
  'Sandbox helper': 'Sandbox helper',
}

export interface ResourceProcessRow {
  readonly pid: number
  /** "Main", "Renderer", or a utility's own name such as "Network Service". */
  readonly label: string
  /** What kind of process it is, when the label is its own name. */
  readonly kind: string | null
  /** Percent of one core, as Electron reports it. */
  readonly cpuPercent: number
  readonly memoryBytes: number
}

export function resourceProcessRow(process: ResourceProcess): ResourceProcessRow {
  const kind = PROCESS_TYPE_LABELS[process.type] ?? process.type
  // A utility process is only useful by what it does; main and the renderer by what they are.
  const named = process.type === 'Utility' && process.name !== null
  return {
    pid: process.pid,
    label: named && process.name !== null ? process.name : kind,
    kind: named ? kind : null,
    cpuPercent: process.cpuPercent,
    memoryBytes: process.memoryBytes,
  }
}

function compareRows(sort: ResourceSortOption) {
  return (a: ResourceProcessRow, b: ResourceProcessRow): number => {
    if (sort === 'memory' && a.memoryBytes !== b.memoryBytes) return b.memoryBytes - a.memoryBytes
    if (sort === 'cpu' && a.cpuPercent !== b.cpuPercent) return b.cpuPercent - a.cpuPercent
    const byName = a.label.localeCompare(b.label)
    // A stable last key, so two renderers do not swap places between samples.
    return byName === 0 ? a.pid - b.pid : byName
  }
}

function matchesSearch(row: ResourceProcessRow, query: string): boolean {
  if (query.length === 0) return true
  return [row.label, row.kind ?? '', String(row.pid)].some((term) =>
    term.toLowerCase().includes(query),
  )
}

/** The panel's rows: every process, filtered by the search and in the chosen order. */
export function resourceProcessRows(
  usage: ResourceUsage,
  sort: ResourceSortOption,
  searchQuery: string,
): ReadonlyArray<ResourceProcessRow> {
  const query = searchQuery.trim().toLowerCase()
  return usage.processes
    .map(resourceProcessRow)
    .filter((row) => matchesSearch(row, query))
    .sort(compareRows(sort))
}
