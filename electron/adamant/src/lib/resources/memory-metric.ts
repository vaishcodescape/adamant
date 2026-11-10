// Ported from traycer clients/gui-app/src/lib/resources/memory-metric.ts (MIT), pruned to what a
// reading of the desktop app alone needs. Traycer's module also picks PSS or RSS across a host's
// process tree (dropped: hosts); Electron reports one working-set figure per process.
import { formatMemoryBytes } from '@/lib/resources/format-resource-usage'

/** What a reading prints while it has no value, wherever a number would be. */
export const UNAVAILABLE_DASH = '—'

export function formatMemoryBytesOrUnavailable(bytes: number | null): string {
  return bytes === null ? 'Unavailable' : formatMemoryBytes(bytes)
}
