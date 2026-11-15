import { parse } from 'yaml'
import { type FailedChecks, type FailedCommand } from '../agent/deps.ts'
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

const DEPLOY_KEYWORD = /(deploy|release|publish)/i

/** Jobs that can be the one GitHub names. A matrix adds ` (values)`; an expression hides it. */
function candidateJobs(jobs: Mapping, shown: string): Mapping[] {
  const all = Object.entries(jobs).map(([key, value]) => ({
    label: text(mapping(value).name) ?? key,
    job: mapping(value),
  }))
  const named = all.filter(({ label }) => label === shown || shown.startsWith(`${label} (`))
  return (named.length > 0 ? named : all).map(({ job }) => job)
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

  for (const job of candidateJobs(mapping(workflow.jobs), failed.job)) {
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
    return { ...NO_FAILED_CHECKS, blocked: [`Could not read which CI step failed: ${reason}`] }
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
  let isDeploy = false

  for (const failed of steps) {
    if (
      DEPLOY_KEYWORD.test(failed.workflowPath) ||
      Boolean(failed.workflowName && DEPLOY_KEYWORD.test(failed.workflowName))
    ) {
      isDeploy = true
    }

    const source = await readWorkflow(failed.workflowPath)
    const workflow = source === null ? null : parseWorkflow(source)
    if (!workflow) {
      blocked.push(`CI step "${failed.step}": could not read ${failed.workflowPath}`)
      continue
    }

    const workflowName = text(workflow.name)
    if (workflowName && DEPLOY_KEYWORD.test(workflowName)) {
      isDeploy = true
    }

    for (const job of candidateJobs(mapping(workflow.jobs), failed.job)) {
      const env = jobEnvironment(job)
      if (env) {
        environment ??= env
        isDeploy = true
      }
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
    ...(isDeploy ? { isDeploy: true } : {}),
  }
}
