import { parse } from 'yaml'
import * as path from 'node:path'
import { type DeployWorkflow, type FailedChecks, type FailedCommand } from '../agent/deps.ts'
import { mapLimit } from '../shared/concurrency.ts'
import { shellQuote } from './focus.ts'
import { type FailedStep } from './github.ts'

export type { FailedChecks, FailedCommand }

export const NO_FAILED_CHECKS: FailedChecks = { commands: [], blocked: [], installFailed: false }

type Mapping = Record<string, unknown>

const mapping = (value: unknown): Mapping =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Mapping) : {}

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value : null

const defaultsRun = (scope: Mapping) => mapping(mapping(scope.defaults).run)

const INSTALL_LINE =
  /^(npm\s+(ci|install|i)\b|pnpm\s+(i|install)\b|yarn(\s+install)?(\s+--[\w-]+)*$|(python3?\s+-m\s+)?pip3?\s+install\b|poetry\s+install\b|corepack\s+enable\b)/

function isInstallOnly(script: string): boolean {
  const lines = script
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
  return lines.length > 0 && lines.every((line) => INSTALL_LINE.test(line))
}

function stepMatches(step: Mapping, shown: string): boolean {
  const name = text(step.name)
  if (name) return name === shown
  const run = text(step.run)
  // GitHub names an unnamed step after its script's first line, sometimes cut short.
  if (run) {
    const first = run.trim().split('\n')[0]?.trim() ?? ''
    return (
      shown === `Run ${first}` || (shown.startsWith('Run ') && first.startsWith(shown.slice(4)))
    )
  }
  return shown === `Run ${text(step.uses) ?? ''}`
}

function jobEnvironment(job: Mapping): string | null {
  const env = job.environment
  if (typeof env === 'string' && env.trim()) return env.trim()
  if (env !== null && typeof env === 'object') {
    const name = text((env as Mapping).name)
    if (name) return name
  }
  return null
}

/**
 * A deploy named as one: `deploy`, `release` or `publish` starting a word, so `prerelease` and
 * `unpublished` are not, while `deploy-web` and `Deployment` are.
 */
/** Workflow file or name. `cd` is a whole word, so `codec` and `acid` are not deploys. */
export const DEPLOY_KEYWORD = /(?<![a-z])(?:deploy|release|publish|cd(?![a-z]))/i

/** An `environment:` that only scopes CI secrets is not a deploy target. */
const CI_ENVIRONMENT = /^(ci|test|tests|testing)$/i

/** GitHub adds ` (values)` only for a matrix. A fixed job named `test` is not `test (unit)`. */
function mayHaveMatrix(job: Mapping): boolean {
  const strategy = job.strategy
  if (typeof strategy === 'string') return strategy.includes('${{')
  const mapped = mapping(strategy)
  return 'matrix' in mapped && mapped.matrix !== undefined && mapped.matrix !== null
}

/**
 * A name like `Deploy ${{ matrix.site }}` still has literal text once the expressions are
 * removed. Matching that text picks this job and not a sibling whose name is fixed.
 */
function expressionPattern(label: string): RegExp | null {
  if (!label.includes('${{')) return null
  const parts = label.split(/\$\{\{[\s\S]*?\}\}/)
  if (parts.length < 2) return null
  let body = ''
  for (let i = 0; i < parts.length; i += 1) {
    if (i > 0) body += '.+?'
    body += (parts[i] ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${body}$`)
}

function expressionMatches(label: string, shown: string): boolean {
  const pattern = expressionPattern(label)
  if (!pattern) return false
  if (pattern.test(shown)) return true
  // One matrix dimension can still be appended after a name that already has expressions.
  const stripped = shown.replace(/ \([^()]*\)$/, '')
  return stripped !== shown && pattern.test(stripped)
}

function expressionLiteralLength(label: string): number {
  return label.split(/\$\{\{[\s\S]*?\}\}/).reduce((sum, part) => sum + part.length, 0)
}

/**
 * Jobs that can be the one GitHub names. A matrix adds ` (values)`; a shorter fixed name must
 * not claim that title, or its environment and steps land on a different job. An expression
 * name is matched by the words that stay. When nothing matches, every job is a candidate and
 * `exact` is false, so a sibling environment is not applied.
 */
function candidateJobs(jobs: Mapping, shown: string): { jobs: Mapping[]; exact: boolean } {
  const all = Object.entries(jobs).map(([key, value]) => ({
    label: text(mapping(value).name) ?? key,
    job: mapping(value),
  }))

  const equal = all.filter(({ label }) => label === shown)
  if (equal.length > 0) return { jobs: equal.map(({ job }) => job), exact: true }

  const prefixed = all.filter(
    ({ label, job }) => mayHaveMatrix(job) && shown.startsWith(`${label} (`),
  )
  if (prefixed.length > 0) {
    const longest = Math.max(...prefixed.map(({ label }) => label.length))
    return {
      jobs: prefixed.filter(({ label }) => label.length === longest).map(({ job }) => job),
      exact: true,
    }
  }

  const expressions = all.filter(({ label }) => expressionMatches(label, shown))
  if (expressions.length > 0) {
    const scored = expressions.map(({ label, job }) => ({
      job,
      literals: expressionLiteralLength(label),
    }))
    const best = Math.max(...scored.map((item) => item.literals))
    const winners = scored.filter((item) => item.literals === best)
    // Two expression names can match one title. They are not one job, so a sibling
    // environment must not mark the run as a deploy.
    return { jobs: winners.map((item) => item.job), exact: winners.length === 1 }
  }

  return { jobs: all.map(({ job }) => job), exact: false }
}

const usesSecret = (value: unknown) => typeof value === 'string' && /\bsecrets\./.test(value)

/** A secret the script can reach: on the step, or named in the script from further out. */
function needsSecret(step: Mapping, job: Mapping, workflow: Mapping, script: string): boolean {
  if (usesSecret(script) || Object.values(mapping(step.env)).some(usesSecret)) return true
  return [mapping(job.env), mapping(workflow.env)].some((env) =>
    Object.entries(env).some(([name, value]) => usesSecret(value) && script.includes(name)),
  )
}

type Resolved =
  | { readonly kind: 'command'; readonly command: FailedCommand }
  | { readonly kind: 'blocked'; readonly reason: string }
  | { readonly kind: 'install' }

function resolveStep(failed: FailedStep, workflow: Mapping): Resolved {
  const blocked = (why: string): Resolved => ({
    kind: 'blocked',
    reason: `CI step "${failed.step}" in job "${failed.job}" ${why}`,
  })

  for (const job of candidateJobs(mapping(workflow.jobs), failed.job).jobs) {
    const steps = Array.isArray(job.steps) ? job.steps.map(mapping) : []
    const step = steps.find((candidate) => stepMatches(candidate, failed.step))
    if (!step) continue

    const uses = text(step.uses)
    if (uses) return blocked(`runs the action ${uses}, which the sandbox cannot run`)
    const script = text(step.run)
    if (!script) return blocked('has no command to run')
    if (needsSecret(step, job, workflow, script)) return blocked('needs CI secrets')
    if (script.includes('${{')) return blocked('depends on GitHub expressions')

    const shell =
      text(step.shell) ??
      text(defaultsRun(job).shell) ??
      text(defaultsRun(workflow).shell) ??
      'bash'
    if (shell !== 'bash' && shell !== 'sh') return blocked(`runs under ${shell}`)

    const directory =
      text(step['working-directory']) ??
      text(defaultsRun(job)['working-directory']) ??
      text(defaultsRun(workflow)['working-directory']) ??
      '.'
    if (
      directory.includes('${{') ||
      directory.startsWith('/') ||
      directory.split('/').includes('..')
    ) {
      return blocked('runs in a folder the sandbox cannot resolve')
    }

    if (isInstallOnly(script)) return { kind: 'install' }
    return {
      kind: 'command',
      command: {
        script: script.trim(),
        // `-e` is how GitHub runs a step: the first failing line fails it.
        command: `${shell} -e -c ${shellQuote(script.trim())}`,
        workdir: directory,
      },
    }
  }
  return blocked('could not be found in its workflow')
}

function parseWorkflow(source: string): Mapping | null {
  try {
    return mapping(parse(source))
  } catch {
    return null
  }
}

/**
 * Never throws. Not knowing what failed is reported as a blocked step, so a
 * passing test run cannot stand in for a check nobody could identify.
 */
export async function loadFailedChecks(
  steps: () => Promise<readonly FailedStep[]>,
  readWorkflow: (path: string) => Promise<string | null>,
): Promise<FailedChecks> {
  try {
    return await commandsForFailedSteps(await steps(), readWorkflow)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return {
      ...NO_FAILED_CHECKS,
      blocked: [`Could not read which CI step failed: ${reason}`],
      unreadable: true,
    }
  }
}

/** `readWorkflow` answers null when the file is not in the checkout. */
export async function commandsForFailedSteps(
  steps: readonly FailedStep[],
  readWorkflow: (path: string) => Promise<string | null>,
): Promise<FailedChecks> {
  const commands = new Map<string, FailedCommand>()
  const blocked: string[] = []
  let installFailed = false
  let environment: string | null = null
  let deployWorkflow: DeployWorkflow | null = null
  const sources = new Map<string, string | null>()
  const paths = [...new Set(steps.map((failed) => failed.workflowPath))]
  await mapLimit(paths, 4, async (workflowPath) => {
    sources.set(workflowPath, await readWorkflow(workflowPath))
  })

  for (const failed of steps) {
    const source = sources.get(failed.workflowPath) ?? null
    const workflow = source === null ? null : parseWorkflow(source)
    const workflowName = text(workflow?.name) ?? failed.workflowName ?? null
    let deploy =
      DEPLOY_KEYWORD.test(path.posix.basename(failed.workflowPath)) ||
      Boolean(workflowName && DEPLOY_KEYWORD.test(workflowName))

    if (workflow) {
      // Only the failed job's own environment counts: a sibling deploy job's would make a
      // failing test job look like a deploy.
      const candidates = candidateJobs(mapping(workflow.jobs), failed.job)
      for (const job of candidates.exact ? candidates.jobs : []) {
        const env = jobEnvironment(job)
        if (env && !CI_ENVIRONMENT.test(env)) {
          environment ??= env
          deploy = true
        }
      }
    }
    if (deploy) deployWorkflow ??= { path: failed.workflowPath, name: workflowName }

    if (!workflow) {
      blocked.push(`CI step "${failed.step}": could not read ${failed.workflowPath}`)
      continue
    }

    const resolved = resolveStep(failed, workflow)
    if (resolved.kind === 'blocked') blocked.push(resolved.reason)
    else if (resolved.kind === 'install') installFailed = true
    // A matrix fails the same step once per entry; running it once is enough.
    else commands.set(`${resolved.command.workdir}\0${resolved.command.script}`, resolved.command)
  }

  return {
    commands: [...commands.values()],
    blocked,
    installFailed,
    ...(environment !== null ? { environment } : {}),
    ...(deployWorkflow !== null ? { isDeploy: true, deployWorkflow } : {}),
  }
}
