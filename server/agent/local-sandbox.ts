import { type FailedChecks, type SandboxOutcome, type SandboxProvider } from './deps.ts'
import { DockerSandbox } from '../sandbox/docker-sandbox.ts'
import { createDockerSandboxProvider, type DockerSandboxProvider } from '../worker/sandbox-provider.ts'
import { createDetectingSandbox, type SandboxSettings } from '../worker/sandbox-profile.ts'
import { readSandboxSettings } from '../worker/providers.ts'

export interface LocalSandboxOptions {
  readonly runId: string
  readonly workspacePath: string
  readonly sandboxSettings?: SandboxSettings | undefined
  readonly failedChecks?: (() => Promise<FailedChecks>) | undefined
  readonly dockerSandbox?: DockerSandbox | undefined
  readonly timeoutMs?: number | undefined
  readonly installTimeoutMs?: number | undefined
}

export interface LocalSandboxProviderInstance extends SandboxProvider {
  dispose(): Promise<void>
}

/**
 * Creates a local Docker sandbox provider for the local interactive healing runner.
 * Enforces strict fail-closed security:
 * - If Docker is unavailable, fails closed without executing repository commands on host.
 * - Runs commands in isolated Docker containers with network disabled during tests.
 */
export function createLocalSandboxProvider(options: LocalSandboxOptions): LocalSandboxProviderInstance {
  const { runId, workspacePath } = options
  const docker = options.dockerSandbox ?? new DockerSandbox()

  const defaultSettings: SandboxSettings = options.sandboxSettings ?? readSandboxSettings()

  let activeProvider: DockerSandboxProvider | null = null

  const detecting = createDetectingSandbox(
    workspacePath,
    defaultSettings,
    (settings) => {
      const provider = createDockerSandboxProvider({
        runId,
        workspacePath,
        image: settings.image,
        installCommand: settings.installCommand,
        testCommand: settings.testCommand,
        ...(settings.workdir ? { workdir: settings.workdir } : {}),
        ...(settings.user ? { user: settings.user } : {}),
        ...(settings.env ? { env: settings.env } : {}),
        ...(options.failedChecks ? { failedChecks: options.failedChecks } : {}),
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
        ...(options.installTimeoutMs !== undefined ? { installTimeoutMs: options.installTimeoutMs } : {}),
        sandbox: docker,
      })
      activeProvider = provider
      return provider
    },
  )

  return {
    async unavailable(): Promise<string | null> {
      return docker.unavailable(defaultSettings.image)
    },

    async runValidation(input: {
      attemptNumber: number
      candidateHash: string
      focus?: readonly string[]
    }): Promise<SandboxOutcome> {
      // Pre-flight check: ensure Docker engine is available before attempting validation
      const reason = await docker.unavailable(defaultSettings.image)
      if (reason) {
        return {
          verdict: 'error',
          commands: [],
          output: `Docker sandbox is unavailable: ${reason}. Make sure Docker Desktop is running.`,
        }
      }
      return detecting.runValidation(input)
    },

    async prepare(): Promise<void> {
      if (detecting.prepare) {
        await detecting.prepare()
      }
    },

    async check(focus: readonly string[]): Promise<SandboxOutcome | null> {
      if (detecting.check) {
        return detecting.check(focus)
      }
      return null
    },

    async dispose(): Promise<void> {
      if (activeProvider) {
        await activeProvider.dispose().catch(() => {})
      }
      await docker.removeRunContainers(runId).catch(() => {})
    },
  }
}
