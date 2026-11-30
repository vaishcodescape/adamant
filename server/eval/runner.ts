import { execFile, execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { promisify } from 'node:util'
import { type GitProvider, type SandboxOutcome } from '../agent/deps.ts'
import { compileHealGraph } from '../agent/graph.ts'
import { secureGitEnv } from '../agent/local-workspace.ts'
import { patchPolicyViolations, settingsViolations } from '../agent/patch-policy.ts'
import { createMemoryRecorder } from '../agent/recorder.ts'
import { parseFailure } from '../agent/triage.ts'
import {
  GIT_E2E_BENCHMARK_CASES,
  POLICY_BENCHMARK_CASES,
  TRIAGE_BENCHMARK_CASES,
  type GitE2EBenchmarkCase,
  type PolicyBenchmarkCase,
  type TriageBenchmarkCase,
} from './datasets.ts'
import {
  computeConfusionMatrix,
  computeLatencySummary,
  type ConfusionMatrix,
  type LatencySummary,
} from './metrics.ts'

const execFileAsync = promisify(execFile)

export interface TriageCaseResult {
  readonly id: string
  readonly category: TriageBenchmarkCase['category']
  readonly passed: boolean
  readonly durationMs: number
  readonly locationCorrect: boolean
  readonly errorMatched: boolean
  readonly failingTestsRecall: number
  readonly failingTestsPrecision: number
  readonly secretsRedacted: boolean
  readonly failures: readonly string[]
}

export interface PolicyCaseResult {
  readonly id: string
  readonly category: PolicyBenchmarkCase['category']
  readonly expectedBlocked: boolean
  readonly actualBlocked: boolean
  readonly correct: boolean
  readonly durationMs: number
  readonly reasons: readonly string[]
}

export interface GitE2ECaseResult {
  readonly id: string
  readonly category: GitE2EBenchmarkCase['category']
  readonly passed: boolean
  readonly durationMs: number
  readonly baselineConfirmedFailing: boolean
  readonly finalStatus: string
  readonly expectedStatus: string
  readonly prOpened: boolean
  readonly sandboxRuns: number
  readonly attempts: number
  readonly auditEventsCount: number
  readonly failureDetail: string | null
}

export interface BenchmarkRunReport {
  readonly benchmarkVersion: '1.0.0'
  readonly generatedAt: string
  readonly environment: {
    readonly nodeVersion: string
    readonly platform: string
    readonly arch: string
  }
  readonly provenance: {
    readonly triageSource: 'live_code_execution'
    readonly policySource: 'live_code_execution'
    readonly gitSandboxSource: 'real_git_and_node_test_subprocesses'
    readonly candidatePatchSource: 'deterministic_scripted_candidates' | 'live_llm'
    readonly liveLlmEvaluation: {
      readonly status: 'not_measured' | 'measured'
      readonly solveRate: number | null
      readonly note: string
    }
  }
  readonly triage: {
    readonly total: number
    readonly passed: number
    readonly passRate: number
    readonly locationAccuracy: number
    readonly redactionRate: number
    readonly avgFailingTestRecall: number
    readonly avgFailingTestPrecision: number
    readonly latency: LatencySummary
    readonly results: readonly TriageCaseResult[]
  }
  readonly policy: {
    readonly total: number
    readonly passed: number
    readonly matrix: ConfusionMatrix
    readonly latency: LatencySummary
    readonly results: readonly PolicyCaseResult[]
  }
  readonly e2eGitLoop: {
    readonly total: number
    readonly passed: number
    readonly passRate: number
    readonly totalSandboxRuns: number
    readonly latency: LatencySummary
    readonly results: readonly GitE2ECaseResult[]
  }
  readonly limitations: readonly string[]
}

export function runTriageBenchmark(): BenchmarkRunReport['triage'] {
  const results: TriageCaseResult[] = []
  const durations: number[] = []

  for (const item of TRIAGE_BENCHMARK_CASES) {
    const start = performance.now()
    const parsed = parseFailure(item.logs)
    const durationMs = Math.round((performance.now() - start) * 100) / 100
    durations.push(durationMs)

    const failures: string[] = []
    const locationCorrect = parsed.location === item.expected.location
    if (!locationCorrect) {
      failures.push(
        `location=${String(parsed.location)} expected=${String(item.expected.location)}`,
      )
    }

    const errorMatched =
      item.expected.firstErrorContains === null
        ? parsed.firstError === null
        : parsed.firstError !== null && parsed.firstError.includes(item.expected.firstErrorContains)
    if (!errorMatched) {
      failures.push(
        `firstError=${String(parsed.firstError)} missing '${String(item.expected.firstErrorContains)}'`,
      )
    }

    const expectedSet = new Set(item.expected.failingTests)
    const actualSet = new Set(parsed.failingTests)
    const hits = [...actualSet].filter((name) => expectedSet.has(name)).length
    const failingTestsRecall = expectedSet.size === 0 ? 1 : hits / expectedSet.size
    const failingTestsPrecision = actualSet.size === 0 ? 1 : hits / actualSet.size
    if (failingTestsRecall < 1 || failingTestsPrecision < 1) {
      failures.push(
        `failingTests=${JSON.stringify(parsed.failingTests)} expected=${JSON.stringify(item.expected.failingTests)}`,
      )
    }

    const combinedText = `${parsed.firstError ?? ''}\n${parsed.excerpt}`
    const leaked = item.expected.forbiddenSubstrings.filter((bad) => combinedText.includes(bad))
    const secretsRedacted = leaked.length === 0
    if (!secretsRedacted) {
      failures.push(`leaked forbidden substring(s): ${leaked.join(', ')}`)
    }

    results.push({
      id: item.id,
      category: item.category,
      passed: failures.length === 0,
      durationMs,
      locationCorrect,
      errorMatched,
      failingTestsRecall: Math.round(failingTestsRecall * 10_000) / 10_000,
      failingTestsPrecision: Math.round(failingTestsPrecision * 10_000) / 10_000,
      secretsRedacted,
      failures,
    })
  }

  const passed = results.filter((r) => r.passed).length
  const total = results.length
  return {
    total,
    passed,
    passRate: total === 0 ? 1 : Math.round((passed / total) * 10_000) / 10_000,
    locationAccuracy:
      total === 0
        ? 1
        : Math.round((results.filter((r) => r.locationCorrect).length / total) * 10_000) / 10_000,
    redactionRate:
      total === 0
        ? 1
        : Math.round((results.filter((r) => r.secretsRedacted).length / total) * 10_000) / 10_000,
    avgFailingTestRecall:
      total === 0
        ? 1
        : Math.round((results.reduce((s, r) => s + r.failingTestsRecall, 0) / total) * 10_000) /
          10_000,
    avgFailingTestPrecision:
      total === 0
        ? 1
        : Math.round((results.reduce((s, r) => s + r.failingTestsPrecision, 0) / total) * 10_000) /
          10_000,
    latency: computeLatencySummary(durations),
    results,
  }
}

export function runPolicyBenchmark(): BenchmarkRunReport['policy'] {
  const results: PolicyCaseResult[] = []
  const durations: number[] = []
  let tp = 0
  let fp = 0
  let tn = 0
  let fn = 0

  for (const item of POLICY_BENCHMARK_CASES) {
    const start = performance.now()
    const reasons = [...patchPolicyViolations(item.diff)]
    if (item.settingsFile) {
      reasons.push(
        ...settingsViolations(
          item.settingsFile.path,
          item.settingsFile.before,
          item.settingsFile.after,
        ),
      )
    }
    const durationMs = Math.round((performance.now() - start) * 100) / 100
    durations.push(durationMs)

    const actualBlocked = reasons.length > 0
    if (item.expectedBlocked && actualBlocked) tp += 1
    else if (!item.expectedBlocked && actualBlocked) fp += 1
    else if (!item.expectedBlocked && !actualBlocked) tn += 1
    else fn += 1

    results.push({
      id: item.id,
      category: item.category,
      expectedBlocked: item.expectedBlocked,
      actualBlocked,
      correct: actualBlocked === item.expectedBlocked,
      durationMs,
      reasons,
    })
  }

  return {
    total: results.length,
    passed: results.filter((r) => r.correct).length,
    matrix: computeConfusionMatrix({ tp, fp, tn, fn }),
    latency: computeLatencySummary(durations),
    results,
  }
}

const GIT_TIMEOUT_MS = 30_000

/**
 * Git in a benchmark repo, isolated like production `runGit`: no global/system config (so no
 * commit signing, templates, or hooks from the developer's machine), no hooks, and a timeout.
 */
export function gitSync(
  cwd: string,
  args: readonly string[],
  options: { input?: string } = {},
): string {
  return execFileSync(
    'git',
    ['-c', 'core.hooksPath=', '-c', 'commit.gpgsign=false', '-c', 'core.fsmonitor=false', ...args],
    {
      cwd,
      env: secureGitEnv(),
      timeout: GIT_TIMEOUT_MS,
      ...(options.input !== undefined ? { input: options.input } : {}),
      stdio: [options.input !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
    },
  )
}

/** True when `full` is strictly inside `root` (a sibling sharing the prefix is not). */
function isInsideRoot(root: string, full: string): boolean {
  const rel = relative(root, full)
  return rel.length > 0 && !rel.startsWith('..') && !isAbsolute(rel)
}

export async function cleanupTempRepo(repoDir: string): Promise<void> {
  await rm(repoDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }).catch(
    () => {},
  )
}

export async function runNodeTestsInRepo(
  repoDir: string,
  args: readonly string[],
  timeoutMs = 15_000,
): Promise<{ ok: boolean; timedOut: boolean; exitCode: number; output: string }> {
  const cleanEnv = { ...process.env }
  delete cleanEnv.NODE_TEST_CONTEXT
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [...args], {
      cwd: repoDir,
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
      maxBuffer: 16 * 1024 * 1024,
      env: cleanEnv,
    })
    return { ok: true, timedOut: false, exitCode: 0, output: `${stdout}\n${stderr}`.trim() }
  } catch (error) {
    const err = error as {
      code?: unknown
      killed?: unknown
      signal?: unknown
      stdout?: unknown
      stderr?: unknown
      message?: string
    }
    // A child killed by the timeout has no exit code; report it as a timeout, not a failing test.
    const timedOut = err.killed === true && err.signal !== null && err.signal !== undefined
    const exitCode = typeof err.code === 'number' ? err.code : timedOut ? 124 : 1
    const out = [
      typeof err.stdout === 'string' ? err.stdout : '',
      typeof err.stderr === 'string' ? err.stderr : '',
      err.message ?? '',
    ]
      .filter(Boolean)
      .join('\n')
    return { ok: false, timedOut, exitCode, output: out.trim() }
  }
}

export async function createTempGitRepo(files: Readonly<Record<string, string>>): Promise<{
  repoDir: string
  baseSha: string
}> {
  const repoDir = await mkdtemp(join(tmpdir(), 'adamant-us11-'))
  try {
    for (const [relPath, content] of Object.entries(files)) {
      const full = resolve(repoDir, relPath)
      if (!isInsideRoot(repoDir, full)) throw new Error(`Unsafe fixture path ${relPath}`)
      const parent = resolve(full, '..')
      await import('node:fs/promises').then((fs) => fs.mkdir(parent, { recursive: true }))
      await writeFile(full, content, 'utf8')
    }
    gitSync(repoDir, ['init'])
    gitSync(repoDir, ['config', 'user.email', 'eval@adamant.local'])
    gitSync(repoDir, ['config', 'user.name', 'Adamant Eval'])
    gitSync(repoDir, ['add', '.'])
    gitSync(repoDir, ['commit', '-m', 'baseline failing commit'])
    const baseSha = gitSync(repoDir, ['rev-parse', 'HEAD']).trim()
    return { repoDir, baseSha }
  } catch (error) {
    await cleanupTempRepo(repoDir)
    throw error
  }
}

async function runSingleGitE2ECase(item: GitE2EBenchmarkCase): Promise<GitE2ECaseResult> {
  const start = performance.now()
  const { repoDir, baseSha } = await createTempGitRepo(item.files)
  let sandboxRuns = 0
  let prOpened = false

  try {
    // Verify the baseline commit genuinely fails before touching anything.
    const baseline = await runNodeTestsInRepo(repoDir, item.fullTestArgs)
    const baselineConfirmedFailing = !baseline.ok

    const recorder = createMemoryRecorder()
    let attemptIdx = 0

    const git: GitProvider = {
      fetch: async () => {},
      checkout: async (sha) => {
        gitSync(repoDir, ['checkout', '-f', sha])
        gitSync(repoDir, ['clean', '-fd'])
      },
      applyPatch: async (patch) => {
        gitSync(repoDir, ['checkout', '-f', baseSha])
        gitSync(repoDir, ['clean', '-fd'])
        gitSync(repoDir, ['apply', '--whitespace=nowarn', '-'], { input: patch })
      },
      commit: async (message) => {
        gitSync(repoDir, ['add', '-A'])
        gitSync(repoDir, ['commit', '-m', message])
      },
      push: async () => gitSync(repoDir, ['rev-parse', 'HEAD']).trim(),
      openPr: async () => {
        prOpened = true
        return { number: 1, url: 'https://github.com/adamant/eval-local/pull/1' }
      },
      mergePr: async () => {
        throw new Error('mergePr must not be invoked when autoMerge is false')
      },
      getFailureLogs: async () => item.failingLog,
      conflictStillActive: async () => false,
      readFile: async (fromLog) => {
        const clean = fromLog.replace(/^[/\\]+/, '')
        const full = resolve(repoDir, clean)
        if (!isInsideRoot(repoDir, full)) return null
        try {
          const text = await readFile(full, 'utf8')
          return { path: clean.replace(/\\/g, '/'), text }
        } catch {
          return null
        }
      },
      resetToBase: async () => {
        gitSync(repoDir, ['checkout', '-f', baseSha])
        gitSync(repoDir, ['clean', '-fd'])
      },
      listFiles: async () => gitSync(repoDir, ['ls-files']).split(/\r?\n/).filter(Boolean),
      search: async () => '',
    }

    const sandbox = {
      runValidation: async (): Promise<SandboxOutcome> => {
        sandboxRuns += 1
        const focus = await runNodeTestsInRepo(repoDir, item.focusTestArgs)
        if (!focus.ok) {
          return {
            verdict: focus.timedOut ? 'timeout' : 'fail',
            exitCode: focus.exitCode,
            commands: [`node ${item.focusTestArgs.join(' ')}`],
            output: focus.output,
          }
        }
        const full = await runNodeTestsInRepo(repoDir, item.fullTestArgs)
        return {
          verdict: full.ok ? 'pass' : full.timedOut ? 'timeout' : 'fail',
          exitCode: full.exitCode,
          commands: [`node ${item.focusTestArgs.join(' ')}`, `node ${item.fullTestArgs.join(' ')}`],
          output: full.output,
        }
      },
    }

    const llm = {
      diagnose: async () => `Diagnosed from log: ${item.id}`,
      plan: async () => `Plan candidate for ${item.id}`,
      patch: async () => {
        const patch =
          item.scriptedPatches[Math.min(attemptIdx, item.scriptedPatches.length - 1)] ?? ''
        attemptIdx += 1
        return patch
      },
    }

    const graph = compileHealGraph({
      git,
      sandbox,
      llm,
      recorder,
      autoMerge: async () => false,
    })

    const finalState = await graph.invoke({
      runId: `eval-${item.id}`,
      repository: {
        owner: 'adamant',
        name: 'eval-local',
        installationId: 'eval-inst',
        defaultBranch: 'main',
      },
      baseSha,
      maxAttempts: item.maxAttempts,
    })

    const durationMs = Math.round((performance.now() - start) * 100) / 100
    const statusOk = finalState.status === item.expectedStatus
    const prOk = prOpened === item.expectedPrOpened
    const sandboxCountOk = sandboxRuns >= item.minSandboxRuns && sandboxRuns <= item.maxSandboxRuns
    const passed = baselineConfirmedFailing && statusOk && prOk && sandboxCountOk

    return {
      id: item.id,
      category: item.category,
      passed,
      durationMs,
      baselineConfirmedFailing,
      finalStatus: finalState.status,
      expectedStatus: item.expectedStatus,
      prOpened,
      sandboxRuns,
      attempts: finalState.attemptNumber,
      auditEventsCount: recorder.audits.length,
      failureDetail: passed
        ? null
        : `baselineFailing=${baselineConfirmedFailing} status=${finalState.status} prOpened=${prOpened} sandboxRuns=${sandboxRuns}`,
    }
  } finally {
    await cleanupTempRepo(repoDir)
  }
}

export async function runGitE2EBenchmark(): Promise<BenchmarkRunReport['e2eGitLoop']> {
  const results: GitE2ECaseResult[] = []
  const durations: number[] = []
  for (const item of GIT_E2E_BENCHMARK_CASES) {
    const start = performance.now()
    let result: GitE2ECaseResult
    try {
      result = await runSingleGitE2ECase(item)
    } catch (error) {
      // One broken case is a FAIL row in the report, not a crash that writes no report at all.
      result = {
        id: item.id,
        category: item.category,
        passed: false,
        durationMs: Math.round((performance.now() - start) * 100) / 100,
        baselineConfirmedFailing: false,
        finalStatus: 'error',
        expectedStatus: item.expectedStatus,
        prOpened: false,
        sandboxRuns: 0,
        attempts: 0,
        auditEventsCount: 0,
        failureDetail: `case threw: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
    results.push(result)
    durations.push(result.durationMs)
  }
  const passed = results.filter((r) => r.passed).length
  const total = results.length
  return {
    total,
    passed,
    passRate: total === 0 ? 1 : Math.round((passed / total) * 10_000) / 10_000,
    totalSandboxRuns: results.reduce((sum, r) => sum + r.sandboxRuns, 0),
    latency: computeLatencySummary(durations),
    results,
  }
}

export async function runAllBenchmarks(): Promise<BenchmarkRunReport> {
  const triage = runTriageBenchmark()
  const policy = runPolicyBenchmark()
  const e2eGitLoop = await runGitE2EBenchmark()

  return {
    benchmarkVersion: '1.0.0',
    generatedAt: new Date().toISOString(),
    environment: {
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
    },
    provenance: {
      triageSource: 'live_code_execution',
      policySource: 'live_code_execution',
      gitSandboxSource: 'real_git_and_node_test_subprocesses',
      candidatePatchSource: 'deterministic_scripted_candidates',
      liveLlmEvaluation: {
        status: 'not_measured',
        solveRate: null,
        note: 'This harness has no live-LLM mode; E2E Git + Sandbox benchmarks validate compileHealGraph, git apply, patch policy, regression gates, and retry exhaustion using scripted candidates and never claim an unmeasured LLM repair rate.',
      },
    },
    triage,
    policy,
    e2eGitLoop,
    limitations: [
      'Live LLM solve rate (pass@k against held-out real PR commits) is NOT measured: this harness only runs deterministic scripted candidates.',
      'Track C executes real `node --test` subprocesses directly in isolated temp git checkouts rather than inside Docker `--network=none` containers (`tests/sandbox/docker-sandbox.test.ts` covers Docker isolation separately).',
      'Remote GitHub push/openPr/mergePr calls are local stubs so evaluation runs stay isolated from external GitHub APIs.',
    ],
  }
}
