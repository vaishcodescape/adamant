import { type PullRequestDetail } from '@adamant/desktop-contract'

export interface TimelineCommit {
  readonly sha: string
  readonly subject: string
  readonly author: string
  readonly date: string
}

const DAY = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
const RELATIVE = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })

export function dayOf(date: string): string {
  const parsed = new Date(date)
  return Number.isNaN(parsed.getTime()) ? 'Unknown date' : DAY.format(parsed)
}

export function ago(date: string): string {
  const time = new Date(date).getTime()
  if (Number.isNaN(time)) return ''
  const minutes = Math.round((time - Date.now()) / 60_000)
  if (Math.abs(minutes) < 60) return RELATIVE.format(minutes, 'minute')
  const hours = Math.round(minutes / 60)
  if (Math.abs(hours) < 24) return RELATIVE.format(hours, 'hour')
  const days = Math.round(hours / 24)
  if (Math.abs(days) < 30) return RELATIVE.format(days, 'day')
  return `on ${DAY.format(new Date(time))}`
}

/**
 * Commits grouped by the day they were authored, as GitHub lists them: newest first on a branch,
 * oldest first inside a pull request, so its story reads top to bottom.
 */
export function groupCommitsByDay<T extends TimelineCommit>(
  commits: ReadonlyArray<T>,
  order: 'newest' | 'oldest',
): ReadonlyArray<{ readonly day: string; readonly commits: ReadonlyArray<T> }> {
  const sign = order === 'newest' ? -1 : 1
  const sorted = [...commits].sort(
    (a, b) => sign * ((new Date(a.date).getTime() || 0) - (new Date(b.date).getTime() || 0)),
  )
  const groups: Array<{ day: string; commits: T[] }> = []
  for (const commit of sorted) {
    const day = dayOf(commit.date)
    const last = groups.at(-1)
    if (last?.day === day) last.commits.push(commit)
    else groups.push({ day, commits: [commit] })
  }
  return groups
}

/** What GitHub says stands between this pull request and a merge, in its own words. */
export function mergeNotes(pr: PullRequestDetail): ReadonlyArray<{
  readonly tone: 'ok' | 'warn' | 'bad'
  readonly text: string
}> {
  const failing = pr.checks.filter((check) => check.state === 'failure').length
  const pending = pr.checks.filter((check) => check.state === 'pending').length
  const notes: Array<{ tone: 'ok' | 'warn' | 'bad'; text: string }> = []
  if (pr.checks.length > 0) {
    notes.push(
      failing > 0
        ? { tone: 'bad', text: `${failing} of ${pr.checks.length} checks failed` }
        : pending > 0
          ? { tone: 'warn', text: `${pending} of ${pr.checks.length} checks still running` }
          : { tone: 'ok', text: 'All checks have passed' },
    )
  }
  if (pr.reviewDecision === 'APPROVED') notes.push({ tone: 'ok', text: 'Approved' })
  else if (pr.reviewDecision === 'CHANGES_REQUESTED')
    notes.push({ tone: 'bad', text: 'Changes requested' })
  else if (pr.reviewDecision === 'REVIEW_REQUIRED')
    notes.push({ tone: 'warn', text: 'Review required' })
  if (pr.mergeable === 'CONFLICTING')
    notes.push({ tone: 'bad', text: 'This branch has conflicts that must be resolved' })
  else if (pr.mergeState === 'BEHIND')
    notes.push({ tone: 'warn', text: 'This branch is out of date with the base branch' })
  else if (pr.mergeState === 'BLOCKED')
    notes.push({ tone: 'warn', text: 'Branch protection is blocking the merge' })
  else if (pr.mergeable === 'MERGEABLE')
    notes.push({ tone: 'ok', text: 'No conflicts with the base branch' })
  else notes.push({ tone: 'warn', text: 'GitHub is still checking for conflicts' })
  return notes
}
