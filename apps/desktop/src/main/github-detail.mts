import { execFile } from 'node:child_process'
import { z } from 'zod'
import {
  type CommitDetail,
  type MergeMethod,
  type PullRequestCheckState,
  type PullRequestDetail,
} from '@adamant/desktop-contract'
import { redactText } from '../../../../server/shared/redact.ts'

/**
 * Commit and pull-request detail, and merging, through the user's own `gh`. The CLI owns the
 * GitHub credentials; nothing here sees or returns a token. Every argument is checked before it
 * reaches `execFile`, which never runs a shell.
 */

export const SHA = /^[0-9a-f]{7,40}$/i
const FULL_SHA = /^[0-9a-f]{40}$/i
const MAX_DIFF_BYTES = 1024 * 1024
const READ_TIMEOUT_MS = 20_000
const MERGE_TIMEOUT_MS = 60_000
const RESERVED_BRANCH = 'adamant/'
// GitHub's own order of preference; mirrors MERGE_METHODS in @adamant/desktop-contract.
const MERGE_METHODS: readonly MergeMethod[] = ['squash', 'merge', 'rebase']

export type GhResult =
  | { readonly ok: true; readonly stdout: string; readonly truncated: boolean }
  | { readonly ok: false; readonly stderr: string }

export type RunGh = (
  args: readonly string[],
  options: { readonly maxBytes: number; readonly timeout: number },
) => Promise<GhResult>

export const runGh: RunGh = (args, options) =>
  new Promise((resolve) => {
    try {
      execFile(
        'gh',
        [...args],
        { timeout: options.timeout, maxBuffer: options.maxBytes, windowsHide: true },
        (error, stdout, stderr) => {
          if (error === null) resolve({ ok: true, stdout, truncated: false })
          // Node stops reading at the buffer limit and keeps what it had: a long diff's start.
          else if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
            resolve({ ok: true, stdout, truncated: true })
          else resolve({ ok: false, stderr })
        },
      )
    } catch {
      resolve({ ok: false, stderr: '' })
    }
  })

/** The first useful line of gh's complaint, redacted and short enough for a toast. */
function ghMessage(stderr: string, fallback: string): string {
  const line = stderr
    .split('\n')
    .map((text) => text.trim())
    .find((text) => text.length > 0)
  return line === undefined ? fallback : redactText(line).slice(0, 300)
}

async function readJson(run: RunGh, args: readonly string[], failure: string): Promise<unknown> {
  const result = await run(args, { maxBytes: 4 * 1024 * 1024, timeout: READ_TIMEOUT_MS })
  if (!result.ok || result.truncated) throw new Error(failure)
  try {
    return JSON.parse(result.stdout)
  } catch {
    throw new Error(failure)
  }
}

async function readDiff(
  run: RunGh,
  args: readonly string[],
): Promise<{ diff: string; truncated: boolean }> {
  const result = await run(args, { maxBytes: MAX_DIFF_BYTES, timeout: READ_TIMEOUT_MS })
  if (!result.ok) throw new Error('GitHub did not return the diff. Check gh auth login.')
  if (!result.truncated) return { diff: result.stdout, truncated: false }
  // Half a line would parse as a broken hunk; stop at the last whole one.
  const end = result.stdout.lastIndexOf('\n')
  return { diff: end < 0 ? '' : result.stdout.slice(0, end + 1), truncated: true }
}

const CommitJson = z.object({
  sha: z.string().regex(FULL_SHA),
  html_url: z.url(),
  commit: z.object({
    message: z.string(),
    author: z.object({ name: z.string(), date: z.string() }).nullable(),
  }),
  parents: z.array(z.object({ sha: z.string().regex(FULL_SHA) })).max(16),
})

export async function loadCommitDetail(
  owner: string,
  name: string,
  sha: string,
  run: RunGh = runGh,
): Promise<CommitDetail> {
  if (!SHA.test(sha)) throw new Error('That is not a commit SHA.')
  const endpoint = `/repos/${owner}/${name}/commits/${sha}`
  const [body, diff] = await Promise.all([
    readJson(run, ['api', '--method', 'GET', endpoint], 'GitHub did not return that commit.'),
    readDiff(run, [
      'api',
      '--method',
      'GET',
      '-H',
      'Accept: application/vnd.github.diff',
      endpoint,
    ]),
  ])
  const commit = CommitJson.parse(body)
  return {
    sha: commit.sha,
    message: redactText(commit.commit.message).slice(0, 8000),
    author: redactText(commit.commit.author?.name ?? 'Unknown author').slice(0, 200),
    date: commit.commit.author?.date ?? '',
    url: commit.html_url,
    parents: commit.parents.map((parent) => parent.sha),
    ...diff,
  }
}

const Check = z.union([
  z.object({
    __typename: z.literal('CheckRun'),
    name: z.string(),
    status: z.string(),
    conclusion: z.string().nullable(),
    // Present on current gh. Older releases omit it, and GraphQL may send null.
    workflowName: z.string().nullable().optional(),
  }),
  z.object({ __typename: z.literal('StatusContext'), context: z.string(), state: z.string() }),
])

/** Job names repeat across workflows. The workflow keeps CI and CD as separate checks. */
function checkLabel(check: z.infer<typeof Check>): string {
  if (check.__typename === 'StatusContext') return check.context
  const workflow = check.workflowName?.trim()
  if (!workflow || workflow === check.name) return check.name
  return `${workflow} / ${check.name}`
}

const PullRequestJson = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  body: z.string(),
  author: z.object({ login: z.string() }).nullable(),
  url: z.url(),
  state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
  isDraft: z.boolean(),
  headRefName: z.string(),
  baseRefName: z.string(),
  headRefOid: z.string().regex(FULL_SHA),
  mergeable: z.enum(['CONFLICTING', 'MERGEABLE', 'UNKNOWN']),
  mergeStateStatus: z.string(),
  reviewDecision: z
    .enum(['APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED', ''])
    .nullable()
    .transform((value) => (value === '' ? null : value)),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  changedFiles: z.number().int().nonnegative(),
  createdAt: z.string(),
  commits: z
    .array(
      z.object({
        oid: z.string().regex(FULL_SHA),
        messageHeadline: z.string(),
        messageBody: z.string(),
        authoredDate: z.string(),
        authors: z.array(z.object({ name: z.string(), login: z.string().optional() })).max(20),
      }),
    )
    .max(250),
  // Unknown kinds are dropped rather than failing the whole pull request.
  statusCheckRollup: z.array(z.unknown()).max(500),
})

const RepositoryJson = z.object({
  mergeCommitAllowed: z.boolean(),
  squashMergeAllowed: z.boolean(),
  rebaseMergeAllowed: z.boolean(),
  viewerPermission: z.string().nullable(),
})

const PULL_FIELDS =
  'number,title,body,author,url,state,isDraft,headRefName,baseRefName,headRefOid,mergeable,mergeStateStatus,reviewDecision,additions,deletions,changedFiles,createdAt,commits,statusCheckRollup'

export function checkState(check: z.infer<typeof Check>): PullRequestCheckState {
  const value = (
    check.__typename === 'CheckRun' ? (check.conclusion ?? check.status) : check.state
  ).toUpperCase()
  if (value === 'SUCCESS') return 'success'
  if (
    ['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE'].includes(
      value,
    )
  )
    return 'failure'
  if (['NEUTRAL', 'SKIPPED', 'STALE'].includes(value)) return 'neutral'
  return 'pending'
}

/** Why the user cannot merge from Adamant, or null when they can try. GitHub has the last word. */
export function mergeBlockedReason(input: {
  readonly state: PullRequestDetail['state']
  readonly draft: boolean
  readonly headBranch: string
  readonly permission: string | null
  readonly methods: readonly MergeMethod[]
}): string | null {
  if (input.state === 'MERGED') return 'Already merged.'
  if (input.state === 'CLOSED') return 'This pull request is closed.'
  if (input.headBranch.startsWith(RESERVED_BRANCH))
    return 'Adamant’s fixes merge through their heal review, after a passing sandbox result.'
  if (!['ADMIN', 'MAINTAIN', 'WRITE'].includes(input.permission ?? ''))
    return 'You need write access to this repository to merge.'
  if (input.draft) return 'Drafts cannot be merged. Mark it ready for review on GitHub first.'
  if (input.methods.length === 0) return 'This repository allows no merge method.'
  return null
}

export async function loadPullRequestDetail(
  owner: string,
  name: string,
  number: number,
  run: RunGh = runGh,
): Promise<PullRequestDetail> {
  const repo = `${owner}/${name}`
  const [pullBody, repoBody, diff] = await Promise.all([
    readJson(
      run,
      ['pr', 'view', String(number), '--repo', repo, '--json', PULL_FIELDS],
      'GitHub did not return that pull request.',
    ),
    readJson(
      run,
      [
        'repo',
        'view',
        repo,
        '--json',
        'mergeCommitAllowed,squashMergeAllowed,rebaseMergeAllowed,viewerPermission',
      ],
      'GitHub did not return the repository’s merge settings.',
    ),
    readDiff(run, ['pr', 'diff', String(number), '--repo', repo]),
  ])
  const pr = PullRequestJson.parse(pullBody)
  const settings = RepositoryJson.parse(repoBody)
  const allowed: Record<MergeMethod, boolean> = {
    squash: settings.squashMergeAllowed,
    merge: settings.mergeCommitAllowed,
    rebase: settings.rebaseMergeAllowed,
  }
  const methods = MERGE_METHODS.filter((method) => allowed[method])
  const blocked = mergeBlockedReason({
    state: pr.state,
    draft: pr.isDraft,
    headBranch: pr.headRefName,
    permission: settings.viewerPermission,
    methods,
  })
  return {
    number: pr.number,
    title: redactText(pr.title).slice(0, 400),
    body: redactText(pr.body).slice(0, 20_000),
    author: pr.author?.login ?? 'ghost',
    url: pr.url,
    state: pr.state,
    draft: pr.isDraft,
    headBranch: pr.headRefName,
    baseBranch: pr.baseRefName,
    headSha: pr.headRefOid,
    mergeable: pr.mergeable,
    mergeState: pr.mergeStateStatus,
    reviewDecision: pr.reviewDecision,
    additions: pr.additions,
    deletions: pr.deletions,
    changedFiles: pr.changedFiles,
    createdAt: pr.createdAt,
    commits: pr.commits.map((commit) => ({
      sha: commit.oid,
      subject: redactText(commit.messageHeadline).slice(0, 400),
      body: redactText(commit.messageBody).slice(0, 4000),
      author: redactText(commit.authors[0]?.login ?? commit.authors[0]?.name ?? 'Unknown').slice(
        0,
        200,
      ),
      date: commit.authoredDate,
    })),
    checks: pr.statusCheckRollup.flatMap((item) => {
      const check = Check.safeParse(item)
      if (!check.success) return []
      return [
        { name: redactText(checkLabel(check.data)).slice(0, 200), state: checkState(check.data) },
      ]
    }),
    mergeMethods: methods,
    canMerge: blocked === null,
    mergeBlockedReason: blocked,
    ...diff,
  }
}

const MergeCheckJson = z.object({
  state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
  isDraft: z.boolean(),
  headRefName: z.string(),
  headRefOid: z.string().regex(FULL_SHA),
})

/**
 * Merges as the user. The refusals are re-read from GitHub here rather than trusted from what
 * the renderer last showed; `--match-head-commit` makes GitHub refuse if someone pushed since.
 */
export async function mergePullRequest(
  owner: string,
  name: string,
  number: number,
  method: MergeMethod,
  headSha: string,
  run: RunGh = runGh,
): Promise<void> {
  if (!FULL_SHA.test(headSha)) throw new Error('Reload the pull request and try again.')
  const repo = `${owner}/${name}`
  const [pullBody, repoBody] = await Promise.all([
    readJson(
      run,
      [
        'pr',
        'view',
        String(number),
        '--repo',
        repo,
        '--json',
        'state,isDraft,headRefName,headRefOid',
      ],
      'GitHub did not return that pull request.',
    ),
    readJson(
      run,
      [
        'repo',
        'view',
        repo,
        '--json',
        'mergeCommitAllowed,squashMergeAllowed,rebaseMergeAllowed,viewerPermission',
      ],
      'GitHub did not return the repository’s merge settings.',
    ),
  ])
  const pr = MergeCheckJson.parse(pullBody)
  const settings = RepositoryJson.parse(repoBody)
  const methods = MERGE_METHODS.filter(
    (candidate) =>
      ({
        squash: settings.squashMergeAllowed,
        merge: settings.mergeCommitAllowed,
        rebase: settings.rebaseMergeAllowed,
      })[candidate],
  )
  const blocked = mergeBlockedReason({
    state: pr.state,
    draft: pr.isDraft,
    headBranch: pr.headRefName,
    permission: settings.viewerPermission,
    methods,
  })
  if (blocked !== null) throw new Error(blocked)
  if (!methods.includes(method))
    throw new Error('This repository does not allow that merge method.')
  if (pr.headRefOid.toLowerCase() !== headSha.toLowerCase())
    throw new Error('New commits were pushed. Review them, then merge again.')
  const merged = await run(
    ['pr', 'merge', String(number), '--repo', repo, `--${method}`, '--match-head-commit', headSha],
    { maxBytes: 256 * 1024, timeout: MERGE_TIMEOUT_MS },
  )
  if (!merged.ok) throw new Error(ghMessage(merged.stderr, 'GitHub refused the merge.'))
}
