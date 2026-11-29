import { execFile } from 'node:child_process'
import { loadFailedChecks } from '../../../../server/worker/failed-steps.ts'
import { type FailedChecks } from '../../../../server/agent/deps.ts'
import { loadFailedActionsAtSha, type LocalFailedStep } from './repository-activity.mjs'

const COMMIT_SHA = /^[0-9a-f]{40}$/i

/** `owner/name` from the folder's origin, when it is a GitHub remote. The URL itself is not kept. */
export function githubSlug(repoPath: string): Promise<{ owner: string; name: string } | null> {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['-C', repoPath, 'remote', 'get-url', 'origin'],
      { timeout: 5_000, windowsHide: true },
      (error, stdout) => {
        if (error) {
          resolve(null)
          return
        }
        const match = /github\.com[:/]([^/\s]+)\/([^/\s.]+)/i.exec(stdout.trim())
        const owner = match?.[1]
        const name = match?.[2]
        resolve(owner && name ? { owner, name } : null)
      },
    )
  })
}

function gitShow(repoPath: string, sha: string, file: string): Promise<string | null> {
  if (!COMMIT_SHA.test(sha)) return Promise.resolve(null)
  if (
    !file.startsWith('.github/workflows/') ||
    file.includes('..') ||
    file.includes('\0') ||
    file.startsWith('-')
  ) {
    return Promise.resolve(null)
  }
  return new Promise((resolve) => {
    execFile(
      'git',
      ['-C', repoPath, 'show', `${sha}:${file}`],
      { timeout: 10_000, maxBuffer: 1024 * 1024, windowsHide: true },
      (error, stdout) => resolve(error ? null : stdout),
    )
  })
}

/** The failed steps at this commit, with their workflow files read from the local checkout. */
export async function localFailedChecks(
  repoPath: string,
  sha: string,
  steps: readonly LocalFailedStep[],
): Promise<FailedChecks> {
  return loadFailedChecks(
    async () =>
      steps.map((step) => ({
        workflowPath: step.workflowPath,
        job: step.job,
        step: step.step,
        ...(step.workflowName ? { workflowName: step.workflowName } : {}),
      })),
    async (file) => gitShow(repoPath, sha, file),
  )
}

/** Logs and failed steps for a desktop heal. Missing `gh` or a non-GitHub remote yields nothing. */
export async function localFailure(
  repoPath: string,
  sha: string,
): Promise<{ logs: string; steps: LocalFailedStep[] }> {
  const slug = await githubSlug(repoPath)
  if (!slug) return { logs: '', steps: [] }
  return loadFailedActionsAtSha(slug.owner, slug.name, sha).catch(() => ({ logs: '', steps: [] }))
}
