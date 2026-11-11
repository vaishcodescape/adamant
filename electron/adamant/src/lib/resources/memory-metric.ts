import { formatMemoryBytes } from '@/lib/resources/format-resource-usage'

/** What a reading prints while it has no value, wherever a number would be. */
export const UNAVAILABLE_DASH = '—'

export function formatMemoryBytesOrUnavailable(bytes: number | null): string {
  return bytes === null ? 'Unavailable' : formatMemoryBytes(bytes)
}
