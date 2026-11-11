import { type RepositoryActivity } from '@adamant/shared'

const PERFORMANCE_CHECK =
  /\b(?:perf(?:ormance)?|benchmarks?|lighthouse|latency|bundle(?:size)?|web[ -]vitals)\b/i
const FAILED = new Set(['failure', 'timed_out', 'action_required', 'startup_failure'])

/** Newest result per workflow/branch; an older failure cannot override a successful rerun. */
export function repositoryHealth(activity: RepositoryActivity | undefined) {
  const checks = [...(activity?.checks ?? [])].sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  )
  const latest = new Map<string, RepositoryActivity['checks'][number]>()
  for (const check of checks) {
    const key = `${check.name}:${check.branch ?? ''}`
    if (!latest.has(key)) latest.set(key, check)
  }
  const current = [...latest.values()]
  return {
    current,
    failures: checks.filter((check) => FAILED.has(check.conclusion ?? '')),
    openFailures: current.filter((check) => FAILED.has(check.conclusion ?? '')),
    performance: current.filter((check) => PERFORMANCE_CHECK.test(check.name)),
    resolvedPerformance: current.filter(
      (check) =>
        PERFORMANCE_CHECK.test(check.name) &&
        check.conclusion === 'success' &&
        checks.some(
          (previous) =>
            previous.id !== check.id &&
            previous.name === check.name &&
            previous.branch === check.branch &&
            FAILED.has(previous.conclusion ?? ''),
        ),
    ),
    conflicts: activity?.pullRequests.filter((pr) => pr.mergeable === 'CONFLICTING') ?? [],
  }
}
