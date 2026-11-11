const TOKEN_UNITS = [
  { suffix: 'K', size: 1e3 },
  { suffix: 'M', size: 1e6 },
  { suffix: 'B', size: 1e9 },
  { suffix: 'T', size: 1e12 },
] as const

/**
 * A token count at a glance: `980`, `340K`, `1.2M`. One decimal below a hundred of a unit and
 * none from there up, and never a trailing `.0`, so a column of them stays three figures wide.
 */
export function formatTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0'
  const whole = Math.round(tokens)
  if (whole < 1000) return String(whole)
  let index = 0
  for (const [candidate, unit] of TOKEN_UNITS.entries()) {
    if (whole >= unit.size) index = candidate
  }
  for (;;) {
    const unit = TOKEN_UNITS[index]
    if (unit === undefined) return String(whole)
    const scaled = whole / unit.size
    const rounded = scaled < 99.95 ? Math.round(scaled * 10) / 10 : Math.round(scaled)
    // 999,950 rounds up to a thousand K: say it as 1M instead.
    if (rounded >= 1000 && index < TOKEN_UNITS.length - 1) {
      index += 1
      continue
    }
    return `${rounded}${unit.suffix}`
  }
}

/** A count with its noun: `1 message`, `247 messages`. */
export function countNoun(count: number, noun: string): string {
  return `${count.toLocaleString()} ${noun}${count === 1 ? '' : 's'}`
}
