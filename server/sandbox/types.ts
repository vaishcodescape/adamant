import type { ChildProcess } from 'node:child_process'

export type SandboxFailureReason =
  | 'COMPLETED'
  | 'TIMEOUT'
  | 'INFRA_FAILURE'
  | 'INVALID_WORKSPACE'
  | 'INVALID_MOUNT'
  | 'INVALID_ARGUMENT'

export interface ExtraMount {
  readonly hostPath: string
  readonly containerPath: string
  readonly readonly?: boolean
}

export interface SandboxExecutionOptions {
  /** Traceable run ID for tool_invocations / audit_events */
  runId?: string
  /** Absolute path to disposable workspace clone */
  workspacePath: string
  /** Subdirectory inside workspace to set as working directory (e.g. "packages/app") */
  workdir?: string
  /** Command to execute inside container */
  command: string
  /** Max execution time in milliseconds (default: 60000ms) */
  timeoutMs?: number
  /** Docker image (default: "node:22-bookworm-slim") */
  image?: string
  /**
   * Docker network (default: "none"). Tests always run with "none"; an
   * install step may ask for a network, and nothing else may.
   */
  network?: string
  /** Connect to another container's network namespace: --network container:<id> */
  networkContainer?: string
  /** Optional custom container name */
  containerName?: string
  /** Memory cap (default: "1g") */
  memoryLimit?: string
  /** CPU cap (default: "1.0") */
  cpuLimit?: string
  /** PID limit to prevent fork bombs (default: "100") */
  pidsLimit?: string
  /** User to execute inside container (default: "node") */
  user?: string
  /** Safe environment variables (filtered for secrets) */
  env?: Record<string, string>
  /**
   * Absolute host directory mounted at `/adamant-cache` for package
   * manager caches.
   */
  cacheDir?: string
  /** Whether the workspace bind-mount should be mounted readonly (default: false) */
  readOnlyWorkspace?: boolean
  /** Whether the cacheDir bind-mount should be mounted readonly (default: false) */
  readOnlyCache?: boolean
  /** Extra vetted bind mounts */
  extraMounts?: readonly ExtraMount[]
  /** Whether to run container in background (detached: -d) */
  detached?: boolean
}

export interface SandboxResult {
  success: boolean
  exitCode: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  durationMs: number
  reason: SandboxFailureReason
  error?: string
}

export type SpawnFunction = (command: string, args: string[]) => ChildProcess
