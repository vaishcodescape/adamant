import { execFile } from 'node:child_process'
import { z } from 'zod'
import { type RepositoryActivity } from '@adamant/shared'
import { redactText } from '../../../server/shared/redact.ts'

const Check = z.object({
  id: z.number().int().positive(),
  name: z.string().nullable(),
  head_sha: z.string(),
  head_branch: z.string().nullable(),
  status: z.string(),
  conclusion: z.string().nullable(),
  html_url: z.url(),
  updated_at: z.string(),
})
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
