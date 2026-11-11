const ACCENT_PALETTE = [
  '#ef4444',
  '#f97316',
  '#f59e0b',
  '#84cc16',
  '#10b981',
  '#14b8a6',
  '#06b6d4',
  '#3b82f6',
  '#8b5cf6',
  '#a855f7',
  '#d946ef',
  '#ec4899',
] as const

/** FNV-1a 32-bit, so an account keeps its colour across launches and machines. */
function hashToIndex(seed: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

export function accentColorFor(seed: string): string {
  return ACCENT_PALETTE[hashToIndex(seed) % ACCENT_PALETTE.length] ?? ACCENT_PALETTE[0]
}
