import { execFile } from 'node:child_process'
import { z } from 'zod'
import { type RepositoryActivity } from '@adamant/desktop-contract'
import { redactText } from '../../../../server/shared/redact.ts'

const Check = z.object({
  id: z.number().int().positive(),
  name: z.string().nullable(),
  head_sha: z.string(),
  head_branch: z.string().nullable(),
  status: z.string(),
  conclusion: z.string().nullable(),
  html_url: z.url(),
  updated_at: z.string(),
  // GitHub appends `@refs/heads/...` when the run used a workflow from another ref.
  path: z.string().optional(),
})

/** The workflow file, without a ref suffix. Run titles repeat the commit message. */
function workflowFile(path: string | undefined): string | null {
  const file = path?.split('@')[0]?.trim() ?? ''
  return file.length > 0 ? file.slice(0, 300) : null
}

const Commit = z.object({
  sha: z.string(),
  html_url: z.url(),
  commit: z.object({
    message: z.string(),
    author: z.object({ name: z.string(), date: z.string() }).nullable(),
  }),
})

const PullRequest = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  headRefName: z.string(),
  baseRefName: z.string(),
  headRefOid: z.string(),
  mergeable: z.enum(['CONFLICTING', 'MERGEABLE', 'UNKNOWN']),
  url: z.url(),
  updatedAt: z.string(),
  isDraft: z.boolean(),
})

type ReadGithub = (endpoint: string) => Promise<unknown>

const Job = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  conclusion: z.string().nullable(),
})
const MAX_LOG_RUNS = 2
const MAX_LOG_JOBS = 3
const MAX_JOB_LOG_CHARS = 4000
// Actions prefixes every line with an ISO timestamp, which costs room and says nothing here.
const LOG_TIMESTAMP = /^\d{4}-\d\d-\d\dT[\d:.]+Z /gm
// What follows the failed step is the runner tidying up, which would push the error out of the tail.
const POST_JOB = /^Post job cleanup\./m
// Colour and cursor codes are noise to the agent, and no terminal control belongs in a prompt.
const TERMINAL_CODES =
  // eslint-disable-next-line no-control-regex
  /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[\u0000-\u0008\u000b-\u001f\u007f]/g

function readOpenPullRequests(owner: string, name: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    execFile(
      'gh',
      [
        'pr',
        'list',
        '--repo',
        `${owner}/${name}`,
        '--state',
        'open',
        '--limit',
        '30',
        '--json',
        'number,title,headRefName,baseRefName,headRefOid,mergeable,url,updatedAt,isDraft',
      ],
      { timeout: 20_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true },
      (error, stdout) => {
        if (error) {
          reject(new Error('Pull requests unavailable'))
          return
        }
        try {
          resolve(JSON.parse(stdout))
        } catch {
          reject(new Error('Unreadable pull requests'))
        }
      },
    )
  })
}

/** The CLI owns authentication; its token and stderr are never returned to the renderer. */
export function readGithubActivity(endpoint: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    execFile(
      'gh',
      ['api', '--method', 'GET', endpoint],
      {
        timeout: 20_000,
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
      },
      (error, stdout) => {
        if (error) {
          reject(
            new Error('GitHub activity is unavailable. Check gh auth login and repository access.'),
          )
          return
        }
        try {
          resolve(JSON.parse(stdout))
        } catch {
          reject(new Error('GitHub returned unreadable activity.'))
        }
      },
    )
  })
}

/**
 * A job's log as text. `gh api` follows the redirect to the log file; only the end is kept. A
 * newer gh will not print the colour codes logs carry without a flag an older one does not know,
 * so the flag is tried first.
 */
export async function readGithubLog(endpoint: string): Promise<string> {
  const run = (flags: readonly string[]) =>
    new Promise<string>((resolve, reject) => {
      execFile(
        'gh',
        ['api', '--method', 'GET', ...flags, endpoint],
        { timeout: 20_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true },
        (error, stdout) => {
          if (error) reject(new Error('GitHub job log unavailable'))
          else resolve(stdout.slice(-MAX_JOB_LOG_CHARS * 4))
        },
      )
    })
  return run(['--allow-escape-sequences']).catch(() => run([]))
}

/**
 * The ends of the failed jobs' logs for these workflow runs, so the agent reads the error
 * instead of asking for it. A run or job that cannot be read is left out; none gives ''.
 */
export async function loadFailedJobLogs(
  owner: string,
  name: string,
  runIds: readonly string[],
  read: ReadGithub = readGithubActivity,
  readLog: (endpoint: string) => Promise<string> = readGithubLog,
): Promise<string> {
  const base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`
  const runs = [...new Set(runIds)].filter((id) => /^\d{1,20}$/.test(id)).slice(0, MAX_LOG_RUNS)
  const jobLists = await Promise.allSettled(
    runs.map((id) =>
      read(`${base}/actions/runs/${id}/jobs?filter=latest&per_page=100`).then(
        (body) => z.object({ jobs: z.array(Job) }).parse(body).jobs,
      ),
    ),
  )
  const failed = jobLists
    .flatMap((list) => (list.status === 'fulfilled' ? list.value : []))
    .filter((job) => job.conclusion === 'failure')
    .slice(0, MAX_LOG_JOBS)
  const sections = await Promise.allSettled(
    failed.map(async (job) => {
      const text = (await readLog(`${base}/actions/jobs/${String(job.id)}/logs`))
        .replace(TERMINAL_CODES, '')
        .replace(LOG_TIMESTAMP, '')
      const end = text.search(POST_JOB)
      const log = (end === -1 ? text : text.slice(0, end)).trimEnd().slice(-MAX_JOB_LOG_CHARS)
      return `=== job: ${redactText(job.name).slice(0, 200)} ===\n${redactText(log)}`
    }),
  )
  return sections
    .flatMap((section) => (section.status === 'fulfilled' ? [section.value] : []))
    .join('\n\n')
}

/** The caller resolves owner/name from the connected-repository list, never renderer paths. */
export async function loadRepositoryActivity(
  owner: string,
  name: string,
  read: ReadGithub = readGithubActivity,
  readPullRequests: () => Promise<unknown> = () => readOpenPullRequests(owner, name),
): Promise<RepositoryActivity> {
  const base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`
  const [checks, commits, pullRequests] = await Promise.allSettled([
    read(`${base}/actions/runs?per_page=20`).then((body) =>
      z.object({ workflow_runs: z.array(Check).max(20) }).parse(body),
    ),
    read(`${base}/commits?per_page=10`).then((body) => z.array(Commit).max(10).parse(body)),
    readPullRequests().then((body) => z.array(PullRequest).max(30).parse(body)),
  ])
  const safeUrl = (url: string): string => {
    const parsed = new URL(url)
    if (
      parsed.origin !== 'https://github.com' ||
      !parsed.pathname.toLowerCase().startsWith(`/${owner}/${name}/`.toLowerCase())
    )
      throw new Error('GitHub returned an unexpected repository link.')
    return url
  }
  return {
    checks:
      checks.status === 'fulfilled'
        ? checks.value.workflow_runs.map((row) => ({
            id: String(row.id),
            name: redactText(row.name ?? 'Workflow').slice(0, 300),
            workflow: workflowFile(row.path),
            sha: row.head_sha,
            branch: row.head_branch,
            status: row.status,
            conclusion: row.conclusion,
            url: safeUrl(row.html_url),
            updatedAt: row.updated_at,
          }))
        : [],
    commits:
      commits.status === 'fulfilled'
        ? commits.value.map((row) => ({
            sha: row.sha,
            message: redactText(row.commit.message).slice(0, 4000),
            author: redactText(row.commit.author?.name ?? 'Unknown author').slice(0, 200),
            date: row.commit.author?.date ?? '',
            url: safeUrl(row.html_url),
          }))
        : [],
    pullRequests:
      pullRequests.status === 'fulfilled'
        ? pullRequests.value.map((pr) => ({
            number: pr.number,
            title: redactText(pr.title).slice(0, 400),
            headBranch: pr.headRefName,
            baseBranch: pr.baseRefName,
            headSha: pr.headRefOid,
            mergeable: pr.mergeable,
            url: safeUrl(pr.url),
            updatedAt: pr.updatedAt,
            draft: pr.isDraft,
          }))
        : [],
    errors: [
      pullRequests.status === 'rejected'
        ? 'Could not load pull requests. Check gh auth login and repository access.'
        : null,
      checks.status === 'rejected'
        ? 'Could not load GitHub Actions. Check gh auth login and repository access.'
        : null,
      commits.status === 'rejected'
        ? 'Could not load recent commits. Check gh auth login and repository access.'
        : null,
    ].filter((message): message is string => message !== null),
    checkedAt: new Date().toISOString(),
  }
}

export interface LocalFailedStep {
  workflowPath: string
  job: string
  step: string
  workflowName?: string
}

const ShaRun = z.object({
  id: z.number().int().positive(),
  conclusion: z.string().nullable(),
  path: z.string().optional(),
  name: z.string().nullable().optional(),
})

const ShaJob = Job.extend({
  steps: z.array(z.object({ name: z.string(), conclusion: z.string().nullable() })).optional(),
})

/**
 * Failed-job logs and the failed steps at one commit, read with the user's `gh` login.
 * An unreadable Actions API answers with nothing, and the heal says so itself.
 */
export async function loadFailedActionsAtSha(
  owner: string,
  name: string,
  sha: string,
  read: ReadGithub = readGithubActivity,
): Promise<{ logs: string; steps: LocalFailedStep[] }> {
  if (!/^[0-9a-f]{40}$/i.test(sha)) return { logs: '', steps: [] }
  const base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`
  let runs: z.infer<typeof ShaRun>[]
  try {
    const body = await read(
      `${base}/actions/runs?head_sha=${encodeURIComponent(sha)}&status=completed&per_page=20`,
    )
    runs = z
      .object({ workflow_runs: z.array(ShaRun).max(20) })
      .parse(body)
      .workflow_runs.filter((run) => run.conclusion === 'failure')
  } catch {
    return { logs: '', steps: [] }
  }
  const logs = await loadFailedJobLogs(
    owner,
    name,
    runs.map((run) => String(run.id)),
    read,
  ).catch(() => '')
  const jobLists = await Promise.allSettled(
    runs.map((run) =>
      read(`${base}/actions/runs/${String(run.id)}/jobs?filter=latest&per_page=100`).then(
        (body) => z.object({ jobs: z.array(ShaJob) }).parse(body).jobs,
      ),
    ),
  )
  const steps: LocalFailedStep[] = []
  for (const [index, list] of jobLists.entries()) {
    const run = runs[index]
    if (!run || list.status !== 'fulfilled' || !run.path) continue
    const workflowPath = run.path.split('@')[0] ?? ''
    if (workflowPath.length === 0) continue
    for (const job of list.value) {
      if (job.conclusion !== 'failure') continue
      for (const step of job.steps ?? []) {
        if (step.conclusion !== 'failure') continue
        steps.push({
          workflowPath,
          job: job.name,
          step: step.name,
          ...(run.name ? { workflowName: run.name } : {}),
        })
      }
    }
  }
  return { logs, steps }
}
