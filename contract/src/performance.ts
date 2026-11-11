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

/**
 * Reads the ranker's report out of its summary: the JSON object, even when the model wrapped it
 * in a fence or a sentence. Findings that do not validate are dropped one by one; null when there
 * is no report at all.
 */
export function parsePerfReport(summary: string): PerfFinding[] | null {
  const start = summary.indexOf('{')
  const end = summary.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(summary.slice(start, end + 1))
  } catch {
    return null
  }
  const findings =
    typeof parsed === 'object' && parsed !== null && 'findings' in parsed
      ? (parsed as { findings: unknown }).findings
      : null
  if (!Array.isArray(findings)) return null
  const valid = findings.flatMap((entry) => {
    const finding = PerfFindingSchema.safeParse(entry)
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
