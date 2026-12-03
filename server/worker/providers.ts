import * as os from 'node:os'
import * as path from 'node:path'
import { type GitProvider, type SandboxProvider } from '../agent/deps.ts'
import { type RunRecorder } from '../agent/recorder.ts'
import { createPostgresRecorder } from './recorder.ts'
import { createGitHubGitProvider } from './git-provider.ts'
import { createGitHubClient, readGitHubAppConfig, type GitHubClient } from './github.ts'
import { GitWorkspace } from './git.ts'
import { loadFailedChecks, NO_FAILED_CHECKS } from './failed-steps.ts'
import { createDockerSandboxProvider } from './sandbox-provider.ts'
import {
  createDetectingSandbox,
  DEFAULT_NODE_INSTALL,
  DEFAULT_NODE_TEST,
  type SandboxSettings,
} from './sandbox-profile.ts'
import { type HealRun } from './runs.ts'
import { type Db } from '../db/client.ts'
import { isVulnerablePackageInWorkspace } from '../security/upgrade.ts'
import { runPatchedWorkspaceOracle } from '../security/worker-reproduction.ts'
import { createPostgresSecurityStore, type SecurityStore } from '../security/scan.ts'
import type { DockerSandbox } from '../sandbox/docker-sandbox.ts'

function unavailable(tool: string): never {
  throw new Error(`${tool} is unavailable: the GitHub App is not configured in this worker`)
}

/**
 * Fail closed when `GITHUB_APP_ID` / `GITHUB_APP_PRIVATE_KEY` are missing.
 * These methods do not talk to GitHub and do not read tokens, so a
 * misconfigured worker fails the run instead of quietly doing nothing.
 */
export function createUnavailableGitProvider(): GitProvider {
  return {
    fetch: async () => unavailable('git fetch'),
    checkout: async () => unavailable('git checkout'),
    applyPatch: async () => unavailable('git apply'),
    commit: async () => unavailable('git commit'),
    push: async () => unavailable('git push'),
    openPr: async () => unavailable('open_pull_request'),
    mergePr: async () => unavailable('merge_pull_request'),
    getFailureLogs: async () => unavailable('get_failure_logs'),
    readFile: async () => unavailable('git_read_file'),
    resetToBase: async () => unavailable('git_reset'),
    listFiles: async () => unavailable('git_list_files'),
    search: async () => unavailable('git_search'),
    conflictStillActive: async () => unavailable('conflict_still_active'),
  }
}

export { type SandboxSettings }

export function readSandboxSettings(env = process.env): SandboxSettings {
  return {
    image: env.ADAMANT_SANDBOX_IMAGE ?? 'node:22-bookworm-slim',
    installCommand: env.ADAMANT_SANDBOX_INSTALL ?? DEFAULT_NODE_INSTALL,
    testCommand: env.ADAMANT_SANDBOX_TEST ?? DEFAULT_NODE_TEST,
    ...(env.ADAMANT_SANDBOX_WORKDIR ? { workdir: env.ADAMANT_SANDBOX_WORKDIR } : {}),
  }
}

export interface RunProviders {
  readonly git: GitProvider
  readonly sandbox: SandboxProvider
  readonly recorder: RunRecorder
  /** The run's checkout, for a provider that repairs through its CLI. Absent without GitHub. */
  readonly workspacePath?: string
  /** What a git command on that checkout must have set to read the run's own repository. */
  readonly gitEnv?: () => Readonly<Record<string, string>>
  /** Removes the run's containers, worktree and askpass helper. Always call it. */
  readonly dispose: () => Promise<void>
}

export interface RunProviderOptions {
  readonly db: Db
  readonly run: HealRun
  readonly workspaceRoot?: string
  /** Package caches, one directory per repository. Null turns them off. */
  readonly cacheRoot?: string | null
  readonly github?: GitHubClient | null
  readonly sandboxSettings?: SandboxSettings
  readonly securityStore?: SecurityStore
  readonly docker?: DockerSandbox
}

/**
 * Builds the tools for one run. Everything is scoped to that run: the
 * worktree path, the push refspec, the recorder's `run_id`, and the
 * installation the token is minted from.
 */
export function createRunProviders(options: RunProviderOptions): RunProviders {
  const { db, run } = options
  const recorder = createPostgresRecorder(db, {
    runId: run.runId,
    repositoryId: run.repositoryId,
    execution: run.execution ?? 'worker',
    ...(run.lease ? { lease: run.lease } : {}),
    ...(run.correlationId ? { correlationId: run.correlationId } : {}),
  })
  const securityStore = options.securityStore ?? createPostgresSecurityStore(db)

  const config = readGitHubAppConfig()
  const github = options.github ?? (config ? createGitHubClient(config) : null)

  if (!github) {
    return {
      git: createUnavailableGitProvider(),
      sandbox: { runValidation: async () => unavailable('sandbox') },
      recorder,
      dispose: async () => {},
    }
  }

  const workspaceRoot = options.workspaceRoot ?? path.join(os.tmpdir(), 'adamant-workspaces')
  const workspacePath = path.join(workspaceRoot, run.runId)
  // Keyed by repository, so a run reads only what earlier runs of the same
  // repository wrote. Under the workspace root because the sandbox host mounts
  // that root into the install container.
  const cacheDir =
    options.cacheRoot === null
      ? undefined
      : path.join(options.cacheRoot ?? path.join(workspaceRoot, '.cache'), run.repositoryId)

  const workspace = new GitWorkspace({
    runId: run.runId,
    dir: workspacePath,
    owner: run.owner,
    name: run.name,
    token: () => github.installationToken(run.installationId),
    mirrorRoot: path.join(workspaceRoot, '.mirrors'),
  })

  const validation = createDetectingSandbox(
    workspacePath,
    options.sandboxSettings ?? readSandboxSettings(),
    (settings) =>
      createDockerSandboxProvider({
        runId: run.runId,
        workspacePath,
        image: settings.image,
        installCommand: settings.installCommand,
        testCommand: settings.testCommand,
        ...(settings.workdir ? { workdir: settings.workdir } : {}),
        ...(settings.user ? { user: settings.user } : {}),
        ...(settings.env ? { env: settings.env } : {}),
        ...(cacheDir ? { cacheDir } : {}),
        // A vulnerability heal is proven by the install, the whole suite and the advisory's own
        // check, not by the commit's failed CI steps, which have nothing to do with it. A step
        // there that cannot be re-run (a deploy that needs secrets) made every validation of a
        // correct upgrade an error, which reads as "Docker is down": the heal parked and retried
        // for good. Retrieve already leaves them out for security heals.
        failedChecks: () =>
          run.vulnerabilityRepair || run.codeVulnerabilityRepair
            ? Promise.resolve(NO_FAILED_CHECKS)
            : loadFailedChecks(
                () =>
                  github.failedSteps({
                    installationId: run.installationId,
                    owner: run.owner,
                    name: run.name,
                    headSha: run.baseSha,
                  }),
                async (file) => {
                  // readFile falls back to a shorter suffix, which would be some other file.
                  const found = await workspace.readFile(file)
                  return found?.path === file ? found.text : null
                },
              ),
      }),
  )

  const vuln = run.vulnerabilityRepair
  const codeVuln = run.codeVulnerabilityRepair
  const sandbox: SandboxProvider = run.conflictRepair
    ? {
        async runValidation(input) {
          try {
            await workspace.assertConflictResolved()
          } catch (error) {
            return {
              verdict: 'fail',
              commands: ['git grep conflict markers'],
              output: error instanceof Error ? error.message : 'Conflict markers remain',
            }
          }
          return validation.runValidation(input)
        },
        async quickCheck(input) {
          try {
            await workspace.assertConflictResolved()
          } catch (error) {
            return {
              verdict: 'fail',
              commands: ['git grep conflict markers'],
              output: error instanceof Error ? error.message : 'Conflict markers remain',
            }
          }
          if (validation.quickCheck) return validation.quickCheck(input)
          return validation.runValidation({ attemptNumber: 1, ...input })
        },
        prepare: () => validation.prepare?.() ?? Promise.resolve(),
        async check(focus) {
          try {
            await workspace.assertConflictResolved()
          } catch (error) {
            return {
              verdict: 'fail',
              commands: ['git grep conflict markers'],
              output: error instanceof Error ? error.message : 'Conflict markers remain',
            }
          }
          return (await validation.check?.(focus)) ?? null
        },
        failedChecks: () => validation.failedChecks?.() ?? Promise.resolve(NO_FAILED_CHECKS),
        unavailable: async () => (await validation.unavailable?.()) ?? null,
      }
    : vuln
      ? {
          async runValidation(input) {
            const vulnerable = await isVulnerablePackageInWorkspace(
              workspacePath,
              vuln.packageName,
              vuln.installedVersion,
            )
            if (vulnerable) {
              return {
                verdict: 'fail',
                commands: ['check lockfile for vulnerable package'],
                output: `Package ${vuln.packageName} is still at vulnerable version ${vuln.installedVersion}`,
              }
            }
            return validation.runValidation(input)
          },
          async quickCheck(input) {
            const vulnerable = await isVulnerablePackageInWorkspace(
              workspacePath,
              vuln.packageName,
              vuln.installedVersion,
            )
            if (vulnerable) {
              return {
                verdict: 'fail',
                commands: ['check lockfile for vulnerable package'],
                output: `Package ${vuln.packageName} is still at vulnerable version ${vuln.installedVersion}`,
              }
            }
            if (validation.quickCheck) return validation.quickCheck(input)
            return validation.runValidation({ attemptNumber: 1, ...input })
          },
          prepare: () => validation.prepare?.() ?? Promise.resolve(),
          check: (focus) => validation.check?.(focus) ?? Promise.resolve(null),
          failedChecks: () =>
            validation.failedChecks?.() ??
            Promise.resolve({ commands: [], blocked: [], installFailed: false }),
          unavailable: async () => (await validation.unavailable?.()) ?? null,
        }
      : validation

  // Oracle sandbox: CI-first, then live dual-container oracle on the patched candidate workspace.
  // `codeVuln` was captured above from run.codeVulnerabilityRepair.
  const activeSandbox: SandboxProvider = codeVuln
    ? {
        async runValidation(input) {
          // Gate 1: CI test suite
          const ciResult = await sandbox.runValidation(input)
          if (ciResult.verdict !== 'pass') return ciResult

          // Gate 2: Patched workspace oracle
          const oracle = await runPatchedWorkspaceOracle({
            runId: run.runId,
            finding: {
              findingId: codeVuln.findingId,
              affectedFile: codeVuln.affectedFile,
              ...(codeVuln.cweId ? { cweId: codeVuln.cweId } : {}),
              ...(codeVuln.advisoryId ? { advisoryId: codeVuln.advisoryId } : {}),
              ...(typeof codeVuln.affectedLine === 'number'
                ? { affectedLine: codeVuln.affectedLine }
                : {}),
              ...(codeVuln.targetSha ? { targetSha: codeVuln.targetSha } : {}),
            },
            workspacePath,
            ...(options.docker ? { docker: options.docker } : {}),
          })

          const blockedProbe = (code: number | undefined) =>
            code === 400 || code === 403 || code === 404
          const probesBlocked =
            blockedProbe(oracle.evidence?.canaryStatus) &&
            blockedProbe(oracle.evidence?.passwdStatus)
          if (oracle.status === 'not_reproduced' && probesBlocked) {
            await securityStore
              .markFindingOracleStatus(codeVuln.findingId, 'passed')
              .catch(() => {})
            await recorder
              .audit('run.oracle_evaluated', {
                stage: 'sandbox',
                attempt: input.attemptNumber,
                candidateHash: input.candidateHash,
                oracleVerdict: 'passed',
                proofType: oracle.evidence?.proofType,
                canaryStatus: oracle.evidence?.canaryStatus,
              })
              .catch(() => {})
            return {
              ...ciResult,
              commands: [...ciResult.commands, 'traversal oracle'],
              output: ciResult.output,
              oracleStatus: 'passed',
            }
          }

          if (oracle.status === 'execution_error') {
            // Infrastructure error: preserve status, do not mark finding as failed
            await recorder
              .audit('run.oracle_evaluated', {
                stage: 'sandbox',
                attempt: input.attemptNumber,
                candidateHash: input.candidateHash,
                oracleVerdict: 'error',
                reason: oracle.reason,
              })
              .catch(() => {})
            return {
              verdict: 'error',
              commands: ['traversal oracle'],
              output: `Oracle infrastructure error: ${oracle.reason ?? 'unknown'}`,
              oracleStatus: null,
            }
          }

          if (oracle.status === 'inconclusive') {
            await securityStore
              .markFindingOracleStatus(codeVuln.findingId, 'inconclusive')
              .catch(() => {})
            await recorder
              .audit('run.oracle_evaluated', {
                stage: 'sandbox',
                attempt: input.attemptNumber,
                candidateHash: input.candidateHash,
                oracleVerdict: 'inconclusive',
                reason: oracle.reason,
              })
              .catch(() => {})

            if (
              oracle.reason?.includes('Could not extract deterministic route contract') ||
              oracle.reason?.includes('No legitimate test resource discovered')
            ) {
              return {
                ...ciResult,
                commands: [...ciResult.commands, 'traversal oracle (unverified)'],
                output: `Oracle inconclusive (unsupported framework or missing static resource): ${oracle.reason}`,
                unverifiedSecurity: true,
                oracleStatus: 'inconclusive',
              }
            }

            return {
              verdict: 'fail',
              commands: ['traversal oracle'],
              output: `Security candidate validation failed: ${oracle.reason ?? 'endpoint broken'}`,
              oracleStatus: 'inconclusive',
            }
          }

          if (oracle.status === 'not_reproduced') {
            await securityStore
              .markFindingOracleStatus(codeVuln.findingId, 'inconclusive')
              .catch(() => {})
            await recorder
              .audit('run.oracle_evaluated', {
                stage: 'sandbox',
                attempt: input.attemptNumber,
                candidateHash: input.candidateHash,
                oracleVerdict: 'inconclusive',
                reason: 'Traversal probes were not shown to be blocked',
                canaryStatus: oracle.evidence?.canaryStatus,
              })
              .catch(() => {})
            return {
              verdict: 'fail',
              commands: ['traversal oracle'],
              output:
                'Security candidate validation failed: traversal probes were not shown to be blocked',
              oracleStatus: 'inconclusive',
            }
          }

          // oracle.status === 'reproduced':
          await securityStore.markFindingOracleStatus(codeVuln.findingId, 'failed').catch(() => {})
          await recorder
            .audit('run.oracle_evaluated', {
              stage: 'sandbox',
              attempt: input.attemptNumber,
              candidateHash: input.candidateHash,
              oracleVerdict: 'failed',
              proofType: oracle.evidence?.proofType,
              traversalStatus: oracle.evidence?.traversalStatus,
            })
            .catch(() => {})

          return {
            verdict: 'fail',
            commands: ['traversal oracle'],
            output: `Security vulnerability CWE-22 still active: canary token disclosed via ${oracle.contract?.path ?? 'endpoint'}`,
            oracleStatus: 'failed',
          }
        },
        async quickCheck(input) {
          // Option B: quickCheck is lightweight regression testing only (NO dual-container oracle)
          return sandbox.quickCheck
            ? sandbox.quickCheck(input)
            : sandbox.runValidation({ attemptNumber: 1, ...input })
        },
        prepare: () => sandbox.prepare?.() ?? Promise.resolve(),
        check: (focus) => sandbox.check?.(focus) ?? Promise.resolve(null),
        failedChecks: () =>
          sandbox.failedChecks?.() ??
          Promise.resolve({ commands: [], blocked: [], installFailed: false }),
        unavailable: async () => (await sandbox.unavailable?.()) ?? null,
      }
    : sandbox

  return {
    git: createGitHubGitProvider(
      {
        runId: run.runId,
        owner: run.owner,
        name: run.name,
        installationId: run.installationId,
        baseSha: run.baseSha,
        defaultBranch: run.defaultBranch,
        ...(run.kind ? { kind: run.kind } : {}),
        ...(run.conflictRepair ? { conflictRepair: run.conflictRepair } : {}),
        ...(run.vulnerabilityRepair ? { vulnerabilityRepair: run.vulnerabilityRepair } : {}),
        ...(run.codeVulnerabilityRepair
          ? { codeVulnerabilityRepair: run.codeVulnerabilityRepair }
          : {}),
        db,
        ...(run.lease ? { leaseContext: run.lease } : {}),
        recorder,
        ...(config ? { botAppId: config.appId } : {}),
        ...(config?.appSlug ? { botLogin: `${config.appSlug.trim().toLowerCase()}[bot]` } : {}),
        ...(config?.botUserId !== undefined ? { botUserId: config.botUserId } : {}),
      },
      workspace,
      github,
    ),
    sandbox: activeSandbox,
    recorder,
    workspacePath,
    gitEnv: () => workspace.checkoutEnv(),
    // Containers first: one still running holds the worktree open.
    dispose: async () => {
      await validation.dispose()
      await workspace.cleanup()
    },
  }
}
