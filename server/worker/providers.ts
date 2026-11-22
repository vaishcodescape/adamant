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
import { runTraversalOracle, HELD_OUT_INPUTS } from '../security/oracle.ts'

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
  })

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
        failedChecks: () =>
          loadFailedChecks(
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

  // Oracle sandbox: CI-first, then traversal oracle over the held-out input set.
  // `codeVuln` was captured above from run.codeVulnerabilityRepair.
  const activeSandbox: SandboxProvider = codeVuln
    ? {
        async runValidation(input) {
          const ciResult = await sandbox.runValidation(input)
          if (ciResult.verdict !== 'pass') return ciResult
          const oracle = await runTraversalOracle(workspacePath, HELD_OUT_INPUTS)
          if (oracle.verdict === 'passed') {
            // Keep CI's commands and output: they are the validation this heal is recorded with.
            return { ...ciResult, commands: [...ciResult.commands, 'traversal oracle'] }
          }
          if (oracle.verdict === 'error') {
            return {
              verdict: 'error',
              commands: ['traversal oracle'],
              output: `Oracle infrastructure error`,
            }
          }
          if (oracle.verdict === 'inconclusive') {
            return {
              verdict: 'error',
              commands: ['traversal oracle'],
              output: 'Oracle inconclusive: cannot verify path containment on this platform',
            }
          }
          return {
            verdict: 'fail',
            commands: ['traversal oracle'],
            output: `Traversal oracle failed on input: ${oracle.firstFailedInput ?? 'unknown'}`,
          }
        },
        async quickCheck(input) {
          const ciResult = await (sandbox.quickCheck
            ? sandbox.quickCheck(input)
            : sandbox.runValidation({ attemptNumber: 1, ...input }))
          if (ciResult.verdict !== 'pass') return ciResult
          const oracle = await runTraversalOracle(workspacePath, HELD_OUT_INPUTS)
          if (oracle.verdict === 'passed') {
            // Keep CI's commands and output: they are the validation this heal is recorded with.
            return { ...ciResult, commands: [...ciResult.commands, 'traversal oracle'] }
          }
          if (oracle.verdict === 'error' || oracle.verdict === 'inconclusive') {
            return {
              verdict: 'error',
              commands: ['traversal oracle'],
              output: `Oracle ${oracle.verdict}`,
            }
          }
          return {
            verdict: 'fail',
            commands: ['traversal oracle'],
            output: `Traversal oracle failed on input: ${oracle.firstFailedInput ?? 'unknown'}`,
          }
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
        ...(run.conflictRepair ? { conflictRepair: run.conflictRepair } : {}),
        ...(run.vulnerabilityRepair ? { vulnerabilityRepair: run.vulnerabilityRepair } : {}),
        ...(run.codeVulnerabilityRepair
          ? { codeVulnerabilityRepair: run.codeVulnerabilityRepair }
          : {}),
      },
      workspace,
      github,
    ),
    sandbox: activeSandbox,
    recorder,
    workspacePath,
    // Containers first: one still running holds the worktree open.
    dispose: async () => {
      await validation.dispose()
      await workspace.cleanup()
    },
  }
}
