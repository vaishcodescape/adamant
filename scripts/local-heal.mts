#!/usr/bin/env node
/**
 * scripts/local-heal.mts
 *
 * Runs the desktop app's local heal (apps/desktop/src/main/ipc/runs.ts, execution 'local')
 * from the terminal, on a red commit of a GitHub repository you have checked out. It reads
 * the failed Actions run with `gh`, repairs with your Codex CLI login and validates the fix
 * in the Docker sandbox. It never calls the hosted API, pushes or opens a pull request: it
 * prints the heal's events and the patch.
 *
 * Needs: Docker running, `gh auth login`, `codex login`.
 *
 *   node --env-file-if-exists=.env --experimental-strip-types scripts/local-heal.mts \
 *     <path to checkout> [commit sha, default HEAD]
 */
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const load = (file: string) => import(pathToFileURL(path.join(ROOT, file)).href)

const [repoArg, shaArg] = process.argv.slice(2)
if (!repoArg) {
  console.error('usage: local-heal.mts <path to checkout> [commit sha]')
  process.exit(2)
}
const repoPath = path.resolve(repoArg)
const git = (...args: string[]) =>
  execFileSync('git', ['-C', repoPath, ...args], { encoding: 'utf8' }).trim()

const slug = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?$/i.exec(
  git('remote', 'get-url', 'origin'),
)
if (!slug?.[1] || !slug[2]) {
  console.error('The checkout has no GitHub origin, so its failed Actions run cannot be read.')
  process.exit(2)
}
const [owner, name] = [slug[1], slug[2]]
const sha = git('rev-parse', shaArg ?? 'HEAD')

const { LocalHealRunner } = await load('server/agent/local-runner.ts')
const { loadFailedActionsAtSha } = await load('apps/desktop/src/main/repository-activity.mts')
const { loadFailedChecks } = await load('server/worker/failed-steps.ts')

const started = Date.now()
const at = () => `${((Date.now() - started) / 1000).toFixed(1).padStart(6)}s`
const print = (line: string) => console.log(`${at()} ${line}`)

print(`${owner}/${name} at ${sha}`)
const failure: { logs: string; steps: Record<string, string>[] } = await loadFailedActionsAtSha(
  owner,
  name,
  sha,
)
if (failure.steps.length === 0) print('no failed Actions run found for this commit')
print(`failed steps: ${JSON.stringify(failure.steps)}`)

const failedChecks = () =>
  loadFailedChecks(
    async () =>
      failure.steps.map((step) => ({
        workflowPath: step.workflowPath,
        job: step.job,
        step: step.step,
        ...(step.workflowName ? { workflowName: step.workflowName } : {}),
      })),
    async (file: string) => {
      try {
        return git('show', `${sha}:${file}`)
      } catch {
        return null
      }
    },
  )
print(`commands to rerun: ${JSON.stringify(await failedChecks())}`)

const runner = new LocalHealRunner({
  onProgress: (event: { eventType: string; payload: Record<string, unknown> }) => {
    const payload = JSON.stringify(event.payload)
    print(`${event.eventType} ${payload.length > 400 ? `${payload.slice(0, 400)}…` : payload}`)
  },
})
const result = await runner.run({
  runId: randomUUID(),
  repositoryId: 'local-heal-script',
  repoPath,
  sourceSha: sha,
  ...(failure.logs.length > 0 ? { failureLogs: failure.logs } : {}),
  failedChecks,
  cacheDir: path.join(tmpdir(), 'adamant-sandbox-cache', `${owner}-${name}`),
})

console.log(`\n${at()} RESULT ${result.status}${result.error ? `: ${result.error}` : ''}`)
if (result.patch) console.log(`\n${result.patch}`)
process.exitCode = result.status === 'awaiting_hitl' ? 0 : 1
