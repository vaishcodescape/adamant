import { Annotation } from '@langchain/langgraph'
import { type DeployWorkflow, type SourceExcerpt } from './deps.ts'
import { type UntestedCandidate } from './sandbox-unavailable.ts'
import { type FailureContext } from './triage.ts'

export interface RepositoryInfo {
  readonly owner: string
  readonly name: string
  readonly installationId: string
  /** PR base. A SHA is not a valid base, so this comes from the run's repo row. */
  readonly defaultBranch: string
}

export interface SandboxResult {
  readonly verdict: 'pass' | 'fail' | 'timeout' | 'error'
  readonly exitCode?: number
  readonly commands: readonly string[]
}

// Keep the old value only when a node did not write the key. `b ?? a` also
// ignored an explicit null, so a field could never be cleared.
const last = <T>(a: T, b: T | undefined) => (b === undefined ? a : b)

export const AgentStateAnnotation = Annotation.Root({
  runId: Annotation<string>(),
  repository: Annotation<RepositoryInfo>(),
  baseSha: Annotation<string>(),
  sourceSha: Annotation<string | null>({ reducer: last, default: () => null }),
  status: Annotation<
    | 'queued'
    | 'retrieving'
    | 'diagnosing'
    | 'planning'
    | 'patching'
    | 'sandboxing'
    | 'publishing'
    | 'awaiting_hitl'
    | 'completed'
    | 'failed'
  >({
    reducer: last,
    default: () => 'queued',
  }),
  /** Classification of the run: ci, cd, security, or conflict. */
  kind: Annotation<'ci' | 'cd' | 'security' | 'conflict'>({
    reducer: last,
    default: () => 'ci',
  }),
  /** True when a `security` run upgrades a dependency, so the bounded source-code patch policy is off. */
  dependencyRepair: Annotation<boolean>({ reducer: last, default: () => false }),
  /** The deployment environment when kind is cd (e.g. production, staging). */
  deployEnvironment: Annotation<string | null>({ reducer: last, default: () => null }),
  /** The deploy workflow that failed when kind is cd; its next run settles the heal. */
  deployWorkflow: Annotation<DeployWorkflow | null>({ reducer: last, default: () => null }),
  /** Parsed once in retrieve; every later attempt reuses it. */
  failure: Annotation<FailureContext | null>({ reducer: last, default: () => null }),
  /** Local reproduction output from unchanged code, fed to repair prompt when confirmed failing. */
  reproduction: Annotation<string | null>({ reducer: last, default: () => null }),
  /** Read once in retrieve, beside the failure, and shown to every model step. */
  sources: Annotation<readonly SourceExcerpt[]>({ reducer: last, default: () => [] }),
  diagnostics: Annotation<string | null>({ reducer: last, default: () => null }),
  plan: Annotation<string | null>({ reducer: last, default: () => null }),
  candidatePatch: Annotation<string | null>({ reducer: last, default: () => null }),
  candidateHash: Annotation<string | null>({ reducer: last, default: () => null }),
  /** Candidate SHA-256 hashes seen so far across all attempts, for full-history duplicate detection. */
  candidateHashes: Annotation<readonly string[]>({
    reducer: (current, update) => {
      if (!update) return current ?? []
      return Array.from(new Set([...(current ?? []), ...(update ?? [])]))
    },
    default: () => [],
  }),
  /** Why the last candidate failed. This is what makes attempt 2 differ from 1. */
  lastAttemptFailure: Annotation<string | null>({ reducer: last, default: () => null }),
  attemptNumber: Annotation<number>({ reducer: last, default: () => 0 }),
  maxAttempts: Annotation<number>({ reducer: last, default: () => 2 }),
  /** A candidate a deferred pass made but could not test; the next patch step tests it as is. */
  untestedCandidate: Annotation<UntestedCandidate | null>({ reducer: last, default: () => null }),
  sandboxResult: Annotation<SandboxResult | null>({ reducer: last, default: () => null }),
  error: Annotation<string | null>({ reducer: last, default: () => null }),
  prNumber: Annotation<number | null>({ reducer: last, default: () => null }),
  prUrl: Annotation<string | null>({ reducer: last, default: () => null }),
  /** Flag indicating whether the passing candidate could not be verified by runtime oracle (e.g. unsupported framework). */
  unverifiedCandidate: Annotation<boolean>({ reducer: last, default: () => false }),
  /** Status of the security runtime oracle evaluation ('pending', 'passed', 'failed', 'inconclusive', null). */
  securityOracleStatus: Annotation<'pending' | 'passed' | 'failed' | 'inconclusive' | null>({
    reducer: last,
    default: () => null,
  }),
})

export type AgentState = typeof AgentStateAnnotation.State
