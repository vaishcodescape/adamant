import { type RepositoryActivity } from '@adamant/desktop-contract'

const PERFORMANCE_CHECK =
  /\b(?:perf(?:ormance)?|benchmarks?|lighthouse|latency|bundle(?:size)?|web[ -]vitals)\b/i
const FAILED = new Set(['failure', 'timed_out', 'action_required', 'startup_failure'])

type Check = RepositoryActivity['checks'][number]

/** A branch with at least one check whose newest result is a failure. */
export interface FailingBranch {
  /** Null when GitHub named no branch for the check. */
  readonly branch: string | null
  /** Its failing checks, newest first. */
  readonly checks: readonly Check[]
}

/** Groups failing checks by branch: the default branch first, then the most recently failed. */
export function failingBranches(
  openFailures: readonly Check[],
  defaultBranch: string | null,
): readonly FailingBranch[] {
  const byBranch = new Map<string | null, Check[]>()
  for (const check of openFailures) {
    const list = byBranch.get(check.branch)
    if (list) list.push(check)
    else byBranch.set(check.branch, [check])
  }
  const newest = (branch: FailingBranch): string => branch.checks[0]?.updatedAt ?? ''
  return [...byBranch.entries()]
    .map(([branch, checks]) => ({
      branch,
      checks: [...checks].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    }))
    .sort((a, b) => {
      if (defaultBranch !== null && a.branch !== b.branch) {
        if (a.branch === defaultBranch) return -1
        if (b.branch === defaultBranch) return 1
      }
      return newest(b).localeCompare(newest(a))
    })
}

/**
 * CI and CD on one push often share a commit-message title and a branch. The workflow file is
 * the row; without one, the run title is all GitHub gave us.
 */
function checkIdentity(check: Check): string {
  return check.workflow ?? check.name
}

/** Newest result per workflow/branch; an older failure cannot override a successful rerun. */
export function repositoryHealth(activity: RepositoryActivity | undefined) {
  const checks = [...(activity?.checks ?? [])].sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  )
  const latest = new Map<string, RepositoryActivity['checks'][number]>()
  for (const check of checks) {
    const key = `${checkIdentity(check)}:${check.branch ?? ''}`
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
            checkIdentity(previous) === checkIdentity(check) &&
            previous.branch === check.branch &&
            FAILED.has(previous.conclusion ?? ''),
        ),
    ),
    conflicts: activity?.pullRequests.filter((pr) => pr.mergeable === 'CONFLICTING') ?? [],
  }
}
