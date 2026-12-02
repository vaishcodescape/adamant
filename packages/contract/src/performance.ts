import { z } from 'zod'

/** How much a finding costs the people using the code, worst first. */
export const PerfImpactSchema = z.enum(['critical', 'high', 'medium', 'low'])
export type PerfImpact = z.infer<typeof PerfImpactSchema>
export const PERF_IMPACTS: readonly PerfImpact[] = PerfImpactSchema.options

export const PerfCategorySchema = z.enum([
  'cpu',
  'memory',
  'io',
  'network',
  'database',
  'rendering',
  'startup',
  'concurrency',
  'other',
])
export type PerfCategory = z.infer<typeof PerfCategorySchema>

export const PerfEffortSchema = z.enum(['small', 'medium', 'large'])
export type PerfEffort = z.infer<typeof PerfEffortSchema>

/**
 * One performance problem the scan found, with the code it read as evidence. Model output, so
 * every field is bounded and an unknown category or effort becomes the neutral value rather than
 * dropping the finding.
 */
export const PerfFindingSchema = z.object({
  title: z.string().trim().min(1).max(200),
  impact: PerfImpactSchema,
  category: PerfCategorySchema.catch('other'),
  file: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .refine((path) => !path.startsWith('/') && !path.split(/[\\/]/).includes('..'), {
      message: 'A finding names a file inside the repository',
    }),
  line: z.number().int().min(1).max(10_000_000).nullable().catch(null),
  evidence: z.string().trim().max(2000).catch(''),
  fix: z.string().trim().max(2000).catch(''),
  effort: PerfEffortSchema.catch('medium'),
})
export type PerfFinding = z.infer<typeof PerfFindingSchema>

export const PERF_MAX_FINDINGS = 25

const EFFORT_ORDER: readonly PerfEffort[] = ['small', 'medium', 'large']

/**
 * The order findings are worked through: worst impact first, and within one impact the cheapest
 * fix first, so the top of the list is what pays back soonest.
 */
export function rankPerfFindings(findings: readonly PerfFinding[]): PerfFinding[] {
  return findings
    .map((finding, index) => ({ finding, index }))
    .sort(
      (a, b) =>
        PERF_IMPACTS.indexOf(a.finding.impact) - PERF_IMPACTS.indexOf(b.finding.impact) ||
        EFFORT_ORDER.indexOf(a.finding.effort) - EFFORT_ORDER.indexOf(b.finding.effort) ||
        a.index - b.index,
    )
    .map(({ finding }) => finding)
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

/** A model sometimes returns the report as a JSON string. One extra parse, not a loop. */
function unwrapJson(value: unknown): unknown {
  if (typeof value !== 'string') return value
  const again = parseJson(value)
  return again === undefined ? value : again
}

function asFindings(value: unknown): { findings: unknown[] } | null {
  if (typeof value !== 'object' || value === null || !('findings' in value)) return null
  const findings = (value as { findings: unknown }).findings
  return Array.isArray(findings) ? { findings } : null
}

/**
 * End index (exclusive) of the object that starts at `start`, ignoring braces inside strings.
 * Null when the object never closes.
 */
function endOfObject(text: string, start: number): number | null {
  let depth = 0
  let inString = false
  let escape = false
  for (let index = start; index < text.length; index++) {
    const char = text.charAt(index)
    if (inString) {
      if (escape) escape = false
      else if (char === '\\') escape = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') inString = true
    else if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return index + 1
    }
  }
  return null
}

/**
 * The report object. The whole summary when it is one; otherwise the last JSON object in it
 * that has a findings array. An empty list does not replace an earlier report that had some,
 * and a `{word}` in a sentence is not an object.
 */
function reportObject(summary: string): { findings: unknown[] } | null {
  const direct = asFindings(unwrapJson(parseJson(summary.trim())))
  if (direct !== null) return direct
  let chosen: { findings: unknown[] } | null = null
  for (let start = 0; start < summary.length; start++) {
    if (summary.charAt(start) !== '{') continue
    const end = endOfObject(summary, start)
    if (end === null) continue
    const parsed = asFindings(unwrapJson(parseJson(summary.slice(start, end))))
    if (parsed === null) continue
    if (chosen === null || parsed.findings.length > 0) chosen = parsed
    start = end - 1
  }
  return chosen
}

/** Impact is matched in lowercase; `High` is the same impact, not a reason to drop the finding. */
function normalizeImpact(entry: unknown): unknown {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return entry
  const record = entry as Record<string, unknown>
  const impact = record.impact
  if (typeof impact !== 'string') return entry
  const lowered = impact.trim().toLowerCase()
  return lowered === impact ? entry : { ...record, impact: lowered }
}

/**
 * Reads the ranker's report out of its summary: the JSON object, even when the model wrapped it
 * in a fence or a sentence. Findings that do not validate are dropped one by one; null when there
 * is no report at all.
 */
export function parsePerfReport(summary: string): PerfFinding[] | null {
  const findings = reportObject(summary)?.findings ?? null
  if (!Array.isArray(findings)) return null
  const valid = findings.flatMap((entry) => {
    const finding = PerfFindingSchema.safeParse(normalizeImpact(entry))
    return finding.success ? [finding.data] : []
  })
  const seen = new Set<string>()
  const unique = valid.filter((finding) => {
    const key = `${finding.file}:${String(finding.line)}:${finding.title.toLowerCase()}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  return rankPerfFindings(unique).slice(0, PERF_MAX_FINDINGS)
}
