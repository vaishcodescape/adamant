import { createHash } from 'node:crypto'
import path from 'node:path'
import { type HealModelSettings } from '@adamant/contract'
import { compileDeepHealGraph, type DeepRepairOptions, type HealRouteOptions } from './deep.ts'
import { type AgentState } from './state.ts'
import { type SandboxProvider } from './deps.ts'
import { LocalGitWorkspaceManager } from './local-workspace.ts'
import { LocalGitProvider } from './local-git-provider.ts'
import { LocalRunRecorder } from './local-recorder.ts'
import { checkCodexAuth, type CodexAuthCheck } from './local-codex.ts'
import { createLocalSandboxProvider, type LocalSandboxOptions } from './local-sandbox.ts'
import { type BoundedPatchLimits } from '../security/bounded-patch-policy.ts'
import { type FailedChecks } from './deps.ts'

export interface LocalHealRunRequest {
  readonly runId: string
  readonly repositoryId: string
  readonly repoPath: string
  readonly sourceSha: string
  readonly modelSettings?: HealModelSettings | undefined
  readonly defaultBranch?: string | undefined
  readonly failureLogs?: string | (() => Promise<string>) | undefined
  readonly failedChecks?: (() => Promise<FailedChecks>) | undefined
  readonly setRunKind?: ((kind: 'cd') => Promise<void>) | undefined
  readonly cacheDir?: string | undefined
  readonly workspaceRoot?: string | undefined
  readonly signal?: AbortSignal | undefined
  readonly timeoutMs?: number | undefined
  readonly kind?: 'ci' | 'cd' | 'security' | 'conflict' | undefined
  readonly patchLimits?: BoundedPatchLimits | undefined
}

export interface LocalHealRunResult {
  readonly status: 'awaiting_hitl' | 'failed'
  readonly candidateHash?: string | undefined
  readonly patch?: string | undefined
  readonly prNumber?: number | undefined
  readonly error?: string | undefined
}

export interface LocalHealRunnerDependencies {
  readonly workspaceManager?: LocalGitWorkspaceManager | undefined
  readonly checkAuth?:
    ((env?: NodeJS.ProcessEnv, nowMs?: number) => Promise<CodexAuthCheck>) | undefined
  readonly createSandbox?:
    ((options: LocalSandboxOptions) => SandboxProvider & { dispose(): Promise<void> }) | undefined
  readonly publishCandidate?:
    | ((
        runId: string,
        input: { patch: string; candidateHash: string; diagnosis?: string; plan?: string },
      ) => Promise<unknown>)
    | undefined
  readonly syncEvents?:
    | ((
        runId: string,
        events: readonly { eventType: string; payload: Record<string, unknown> }[],
      ) => Promise<unknown>)
    | undefined
  readonly onProgress?:
    ((event: { eventType: string; payload: Record<string, unknown> }) => void) | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly repairOptions?: (DeepRepairOptions & HealRouteOptions) | undefined
}

export function initialLocalState(input: {
  runId: string
  baseSha: string
  owner?: string | undefined
  name?: string | undefined
  defaultBranch?: string | undefined
  kind?: 'ci' | 'cd' | 'security' | 'conflict' | undefined
}): Partial<AgentState> {
  const isSecurity = input.kind === 'security'
  return {
    runId: input.runId,
    repository: {
      owner: input.owner ?? 'local',
      name: input.name ?? 'repository',
      defaultBranch: input.defaultBranch ?? 'main',
      installationId: 'local',
    },
    baseSha: input.baseSha,
    status: 'diagnosing',
    kind: (input.kind as 'ci' | 'cd' | 'security' | 'conflict') ?? 'ci',
    attemptNumber: 0,
    maxAttempts: isSecurity ? 2 : 3,
    candidatePatch: null,
    candidateHash: null,
    lastAttemptFailure: null,
    untestedCandidate: null,
  }
}

export class LocalHealRunner {
  private readonly workspaceManager: LocalGitWorkspaceManager
  private readonly checkAuth: (env?: NodeJS.ProcessEnv, nowMs?: number) => Promise<CodexAuthCheck>
  private readonly createSandbox: (
    options: LocalSandboxOptions,
  ) => SandboxProvider & { dispose(): Promise<void> }
  private readonly publishCandidate:
    | ((
        runId: string,
        input: { patch: string; candidateHash: string; diagnosis?: string; plan?: string },
      ) => Promise<unknown>)
    | undefined
  private readonly syncEvents:
    | ((
        runId: string,
        events: readonly { eventType: string; payload: Record<string, unknown> }[],
      ) => Promise<unknown>)
    | undefined
  private readonly onProgress:
    ((event: { eventType: string; payload: Record<string, unknown> }) => void) | undefined
  private readonly env: NodeJS.ProcessEnv
  private readonly repairOptions: (DeepRepairOptions & HealRouteOptions) | undefined

  constructor(deps: LocalHealRunnerDependencies = {}) {
    this.workspaceManager = deps.workspaceManager ?? new LocalGitWorkspaceManager()
    this.checkAuth = deps.checkAuth ?? checkCodexAuth
    this.createSandbox = deps.createSandbox ?? createLocalSandboxProvider
    this.publishCandidate = deps.publishCandidate
    this.syncEvents = deps.syncEvents
    this.onProgress = deps.onProgress
    this.env = deps.env ?? process.env
    this.repairOptions = deps.repairOptions
  }

  async run(request: LocalHealRunRequest): Promise<LocalHealRunResult> {
    const { runId, sourceSha, repoPath, signal } = request

    if (signal?.aborted) {
      return { status: 'failed', error: 'Run was aborted' }
    }

    // 1. Validate repository
    const validatedRepo = await this.workspaceManager.validateRepository(repoPath, signal)

    // 2. Pre-flight check: verify local Codex CLI availability & authentication, when Codex is
    // the chosen provider (another provider is checked by the heal graph itself)
    if ((request.modelSettings?.provider ?? 'codex') === 'codex') {
      const auth = await this.checkAuth(this.env)
      if (auth.status !== 'authenticated') {
        const errMessage = `Local Codex unavailable (${auth.status}): ${auth.reason ?? 'Authentication required'}`
        return { status: 'failed', error: errMessage }
      }
    }

    // 3. Create isolated detached worktree at sourceSha
    const worktreePath = await this.workspaceManager.createWorktree({
      repoPath: validatedRepo,
      runId,
      sourceSha,
      workspaceRoot: request.workspaceRoot,
      signal,
    })

    let sandboxInstance: (SandboxProvider & { dispose(): Promise<void> }) | null = null
    const stopSandbox = () => {
      void sandboxInstance?.dispose()
    }
    signal?.addEventListener('abort', stopSandbox)

    try {
      // 4. Setup local providers
      const git = new LocalGitProvider({
        worktreePath,
        baseSha: sourceSha,
        defaultBranch: request.defaultBranch,
        failureLogs: request.failureLogs,
        repoPath: validatedRepo,
        signal,
        kind: request.kind,
        limits: request.patchLimits,
      })

      const syncEvents = this.syncEvents
      const recorder = new LocalRunRecorder({
        runId,
        onProgress: this.onProgress,
        syncFn: syncEvents ? (events) => syncEvents(runId, events).then(() => {}) : undefined,
      })

      sandboxInstance = this.createSandbox({
        runId,
        workspacePath: worktreePath,
        ...(request.failedChecks ? { failedChecks: request.failedChecks } : {}),
        ...(request.cacheDir ? { cacheDir: request.cacheDir } : {}),
      })

      // 5. Pre-flight check: verify sandbox availability
      const sandboxUnavailable = await sandboxInstance.unavailable?.()
      if (sandboxUnavailable) {
        await recorder.audit('run.failed', { reason: sandboxUnavailable })
        await recorder.flush()
        return {
          status: 'failed',
          error: `Sandbox is unavailable: ${sandboxUnavailable}`,
        }
      }

      // 6. Compile and execute deep heal graph
      const classifyLocalRun = async (kind: 'ci' | 'cd' | 'security' | 'conflict') => {
        if (kind === 'cd') await request.setRunKind?.('cd')
      }
      const graph = compileDeepHealGraph(
        {
          runId,
          git,
          sandbox: sandboxInstance,
          recorder,
          autoMerge: async () => false, // Local runs never auto-merge
          ...(request.setRunKind ? { setRunKind: classifyLocalRun } : {}),
        },
        {
          workspacePath: worktreePath,
          settings: request.modelSettings ?? { provider: 'codex' },
          env: this.env,
          cliOnly: true,
          ...(signal ? { signal } : {}),
          ...(request.kind ? { kind: request.kind } : {}),
          ...(this.repairOptions ?? {}),
        },
      )

      const initial = initialLocalState({
        runId,
        baseSha: sourceSha,
        name: path.basename(validatedRepo),
        defaultBranch: request.defaultBranch,
        kind: request.kind,
      })

      const finalState = (await graph.invoke(initial, {
        configurable: { thread_id: runId },
        ...(signal ? { signal } : {}),
      })) as AgentState

      // 7. Process candidate patch and publication
      if (finalState.sandboxResult?.verdict === 'pass' && finalState.candidatePatch) {
        const patch = finalState.candidatePatch
        const candidateHash = createHash('sha256').update(patch).digest('hex')

        // Publish through VPS API (sets run to awaiting_hitl on the server)
        if (this.publishCandidate) {
          try {
            await this.publishCandidate(runId, {
              patch,
              candidateHash,
              ...(finalState.diagnostics ? { diagnosis: finalState.diagnostics } : {}),
              ...(finalState.plan ? { plan: finalState.plan } : {}),
            })
          } catch (publishErr) {
            await recorder
              .audit('run.publish_failed', {
                error: publishErr instanceof Error ? publishErr.message : String(publishErr),
              })
              .catch(() => {})
            await recorder.flush().catch(() => {})
            return {
              status: 'failed',
              candidateHash,
              patch,
              error: `Failed to publish candidate: ${publishErr instanceof Error ? publishErr.message : String(publishErr)}`,
            }
          }
        }

        // Flush all buffered audit events
        await recorder.flush()

        return {
          status: 'awaiting_hitl',
          candidateHash,
          patch,
          prNumber: 0,
        }
      }

      await recorder.flush()
      return {
        status: 'failed',
        error: finalState.error ?? 'Healing run completed without a passing patch',
      }
    } catch (err: unknown) {
      const isAbort =
        signal?.aborted ||
        (err instanceof Error &&
          (err.name === 'AbortError' || err.message.toLowerCase().includes('abort')))
      return {
        status: 'failed',
        error: isAbort ? 'Run was aborted' : err instanceof Error ? err.message : String(err),
      }
    } finally {
      signal?.removeEventListener('abort', stopSandbox)
      if (sandboxInstance) {
        await sandboxInstance.dispose().catch(() => {})
      }
      // Clean up isolated worktree
      await this.workspaceManager.removeWorktree(validatedRepo, worktreePath).catch(() => {})
    }
  }
}
