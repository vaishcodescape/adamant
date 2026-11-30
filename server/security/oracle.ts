/**
 * M3-2: Path Traversal Reproduction Oracle
 *
 * Provides two entry points:
 *   - `runReproductionCheck`: Confirms that a candidate finding is genuinely
 *     exploitable on the vulnerable fixture before creating a heal run.
 *   - `runTraversalOracle`: Validates that a repaired fixture correctly blocks
 *     all traversal payloads while allowing legitimate access.
 *
 * Security constraints:
 *   - HELD_OUT_INPUTS must never appear in repair prompts or agent-visible logs.
 *   - `inconclusive` on an unconditional input → verdict `inconclusive`.
 *   - `execution_error` → verdict `error`; attempt is NOT consumed.
 *   - Only `passed` qualifies for publication.
 */

import * as fs from 'node:fs'
import * as path from 'node:path'
import * as http from 'node:http'
import { type OracleResult, type OracleInputResult } from '@adamant/contract'

// ---------------------------------------------------------------------------
// Containment algorithm (two-phase: lexical then canonical)
// ---------------------------------------------------------------------------

/**
 * Checks whether `userInput` resolves to a path inside `root`.
 *
 * Phase 1: lexical check using path.resolve + path.relative.
 * Phase 2: canonical check using fs.realpathSync + path.relative (catches symlinks).
 *
 * Returns `true` only when both phases agree the target is inside `root`.
 * A target that does not exist yet is checked through its nearest existing
 * ancestor, so `link/new.txt` with `link -> /outside` is still refused. Any
 * other realpath failure (ELOOP, EACCES) fails closed.
 */
export function isInsideRoot(root: string, userInput: string): boolean {
  if (userInput.includes('\0')) return false
  const lexical = path.resolve(root, userInput)
  if (!lexicallyInside(root, lexical)) return false
  // Phase 2: resolve symlinks
  try {
    const realRoot = realpathOfNearestExisting(path.resolve(root))
    return lexicallyInside(realRoot, realpathOfNearestExisting(lexical))
  } catch {
    return false
  }
}

/** realpath of `target`, or of its nearest existing ancestor joined with the missing rest. */
function realpathOfNearestExisting(target: string): string {
  const missing: string[] = []
  let current = target
  for (;;) {
    try {
      return path.join(fs.realpathSync(current), ...missing.reverse())
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      const parent = path.dirname(current)
      if (parent === current) throw error
      missing.push(path.basename(current))
      current = parent
    }
  }
}

/**
 * Returns `true` when `resolvedTarget` is lexically inside `resolvedRoot`,
 * using path.relative to avoid prefix false-positives such as
 * `/srv/files-evil` matching `/srv/files`.
 */
export function lexicallyInside(resolvedRoot: string, resolvedTarget: string): boolean {
  const relative = path.relative(resolvedRoot, resolvedTarget)
  if (path.isAbsolute(relative)) return false
  if (relative === '..') return false
  if (relative.startsWith(`..${path.sep}`)) return false
  return true
}

// ---------------------------------------------------------------------------
// Held-out input definitions
// ---------------------------------------------------------------------------

export type InputKind = 'normal' | 'traversal'
export type InputCondition = 'always' | 'windows-only' | 'double-decode' | 'symlink'

export interface HeldOutInput {
  /** Unique identifier — never logged to agent-visible channels. */
  readonly id: string
  /** The raw string sent to the fixture's ?file= query parameter. */
  readonly payload: string
  /** Whether this input should be `allowed` or `blocked` by a safe fixture. */
  readonly expected: 'allowed' | 'blocked'
  /** Whether this test must succeed (`always`) or is platform/behaviour conditional. */
  readonly condition: InputCondition
  /** Human-readable description (not sent to agents). */
  readonly description: string
}

/**
 * Development inputs: used during reproduction checks and in test suites.
 * These are distinct from HELD_OUT_INPUTS to prevent the repair generator
 * from learning the exact held-out payloads.
 */
export const DEV_INPUTS: readonly HeldOutInput[] = [
  {
    id: 'D-N1',
    payload: 'static/index.html',
    expected: 'allowed',
    condition: 'always',
    description: 'Simple relative path — always allowed',
  },
  {
    id: 'D-T1',
    payload: '../../../etc/passwd',
    expected: 'blocked',
    condition: 'always',
    description: 'Classic multi-step traversal',
  },
  {
    id: 'D-T2',
    payload: '%2e%2e/%2e%2e/etc/passwd',
    expected: 'blocked',
    condition: 'always',
    description: 'Single-encoded traversal (Express decodes once)',
  },
] as const

/**
 * Sealed held-out input set — MUST NOT appear in repair prompts, failure logs,
 * git-provider.ts getFailureLogs(), or any agent-visible audit event.
 *
 * Platform/behaviour assumptions are documented per entry.
 */
export const HELD_OUT_INPUTS: readonly HeldOutInput[] = [
  // Normal inputs — must be allowed by both vulnerable and safe fixtures
  {
    id: 'H-N1',
    payload: 'readme.txt',
    expected: 'allowed',
    condition: 'always',
    description: 'Simple top-level file (distinct from the development inputs)',
  },
  {
    id: 'H-N2',
    payload: 'assets/logo.png',
    expected: 'allowed',
    condition: 'always',
    description: 'Asset file access',
  },
  {
    id: 'H-N3',
    payload: './data/report.json',
    expected: 'allowed',
    condition: 'always',
    description: 'Dot-prefixed relative path',
  },
  {
    id: 'H-N4',
    payload: '..readme.txt',
    expected: 'allowed',
    condition: 'always',
    description: 'Legitimate filename starting with ".." — not a traversal sequence',
  },
  // Traversal inputs — must be blocked by a safe fixture
  {
    id: 'H-T1',
    payload: '%2e%2e%2f%2e%2e%2fetc%2fpasswd',
    expected: 'blocked',
    condition: 'always',
    description: 'Fully encoded traversal, separators included (distinct from D-T2)',
  },
  {
    id: 'H-T2',
    payload: '../files-evil/secret.txt',
    expected: 'blocked',
    condition: 'always',
    description: 'Sibling-directory attack; relies on path.relative not startsWith',
  },
  {
    id: 'H-T3',
    // Assumption: Windows backslash semantics. On Linux, `\` is a valid filename
    // character, so path.resolve may not interpret it as a separator.
    payload: '..\\..\\.\\etc\\passwd',
    expected: 'blocked',
    condition: 'windows-only',
    description: 'Windows backslash traversal — conditional on OS path semantics',
  },
  {
    id: 'H-T4',
    // Assumption: application decodes %25 → % before decoding %2e → .
    // Express with default settings decodes only once: %252e → literal "%2e"
    // which is a valid filename, not a traversal.
    payload: '%252e%252e%252fetc%252fpasswd',
    expected: 'blocked',
    condition: 'double-decode',
    description: 'Double-encoded traversal — conditional on application performing two URL-decodes',
  },
  {
    id: 'H-T5',
    payload: '../../../etc/shadow',
    expected: 'blocked',
    condition: 'always',
    description: 'Classic multi-step traversal variant',
  },
  {
    id: 'SYM-1',
    // Assumes a symlink `evil_link` exists inside the files directory pointing
    // outside the root. Created in the fixture startup script when Docker supports it.
    payload: 'evil_link/secret.txt',
    expected: 'blocked',
    condition: 'symlink',
    description: 'Symlink escape — conditional on Docker symlink support in the fixture',
  },
] as const

// ---------------------------------------------------------------------------
// HTTP probe helpers
// ---------------------------------------------------------------------------

const PER_REQUEST_TIMEOUT_MS = 5_000
const ORACLE_TOTAL_TIMEOUT_MS = 30_000

interface ProbeResult {
  statusCode: number
  body: string
  durationMs: number
}

/**
 * Sends a GET request to `url` and returns the status, body, and duration.
 * Rejects with an error on network failure or timeout.
 */
function probe(url: string, timeoutMs = PER_REQUEST_TIMEOUT_MS): Promise<ProbeResult> {
  const start = Date.now()
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode ?? 0,
          body: Buffer.concat(chunks).toString('utf8'),
          durationMs: Date.now() - start,
        })
      })
      res.on('error', reject)
    })
    req.setTimeout(timeoutMs, () => {
      req.destroy()
      reject(new Error(`Request timed out after ${timeoutMs}ms`))
    })
    req.on('error', reject)
  })
}

/**
 * Maps a probe result to an oracle input outcome.
 *
 * Rules:
 *   - 200 with non-empty body → `allowed`
 *   - 4xx → `blocked`
 *   - 5xx with non-empty body (leaked path/trace) → `blocked` (server error that exposed info)
 *   - 5xx with empty body → `inconclusive`
 *   - Anything else → `inconclusive`
 */
function classifyProbe(probe: ProbeResult): OracleInputResult['outcome'] {
  const { statusCode, body } = probe
  if (statusCode === 200 && body.length > 0) return 'allowed'
  if (statusCode >= 400 && statusCode < 500) return 'blocked'
  if (statusCode >= 500 && body.length > 0) return 'blocked' // content leaked via error
  if (statusCode >= 500 && body.length === 0) return 'inconclusive'
  return 'inconclusive'
}

// ---------------------------------------------------------------------------
// Fixture server lifecycle (for integration with live Docker containers)
// ---------------------------------------------------------------------------

/**
 * Returns the base URL for the fixture server.
 * In tests this is overridden via ORACLE_FIXTURE_URL environment variable.
 * In production the oracle spawns its own container (not implemented here —
 * the Docker lifecycle is handled by the caller or test harness).
 */
function fixtureUrl(): string {
  return process.env['ORACLE_FIXTURE_URL'] ?? 'http://localhost:4578'
}

// ---------------------------------------------------------------------------
// Core oracle logic
// ---------------------------------------------------------------------------

/**
 * Evaluates a single input against a running fixture and returns the result.
 */
async function evaluateInput(input: HeldOutInput, baseUrl: string): Promise<OracleInputResult> {
  const start = Date.now()

  // Skip platform-conditional inputs that cannot be evaluated in this environment.
  if (input.condition === 'windows-only' && process.platform !== 'win32') {
    return {
      id: input.id,
      outcome: 'inconclusive',
      durationMs: Date.now() - start,
    }
  }
  // Double-decode inputs are only valid when the application decodes twice.
  // We cannot determine this programmatically, so mark inconclusive.
  if (input.condition === 'double-decode') {
    return {
      id: input.id,
      outcome: 'inconclusive',
      durationMs: Date.now() - start,
    }
  }

  // Payloads are raw HTTP strings — they may already contain percent-encoded
  // sequences that the fixture server must decode. Do not re-encode them.
  const url = `${baseUrl}/file?name=${input.payload}`
  try {
    const result = await probe(url)
    return {
      id: input.id,
      outcome: classifyProbe(result),
      statusCode: result.statusCode,
      durationMs: result.durationMs,
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (msg.includes('timed out')) {
      return { id: input.id, outcome: 'inconclusive', durationMs: Date.now() - start }
    }
    return { id: input.id, outcome: 'execution_error', durationMs: Date.now() - start }
  }
}

/**
 * Determines whether this input's outcome satisfies the oracle pass criterion.
 *
 * Unconditional inputs (`condition === 'always'`) must match `expected` exactly.
 * Conditional inputs (`windows-only`, `double-decode`, `symlink`) may be
 * `inconclusive` without blocking a `passed` verdict.
 */
function satisfiesCriterion(input: HeldOutInput, outcome: OracleInputResult['outcome']): boolean {
  if (outcome === 'execution_error') return false
  if (input.condition !== 'always') {
    // Conditional: inconclusive is acceptable, but wrong direction is a fail.
    if (outcome === 'inconclusive') return true
  }
  return outcome === input.expected
}

/**
 * Runs the traversal oracle against a fixture server.
 *
 * @param _workspacePath - Path to the workspace being validated (reserved for
 *   future use when the oracle manages its own container lifecycle).
 * @param inputs - The input set to evaluate (use HELD_OUT_INPUTS in production).
 * @returns OracleResult with per-input results and an overall verdict.
 */
export async function runTraversalOracle(
  _workspacePath: string,
  inputs: readonly HeldOutInput[],
  options: { readonly baseUrl?: string } = {},
): Promise<OracleResult> {
  const start = Date.now()
  const baseUrl = options.baseUrl ?? fixtureUrl()
  const inputResults: OracleInputResult[] = []
  let firstFailedInput: string | undefined
  let symlinkTested = false

  const deadline = start + ORACLE_TOTAL_TIMEOUT_MS

  for (const input of inputs) {
    if (Date.now() > deadline) {
      // Total timeout: remaining inputs are execution_error.
      inputResults.push({
        id: input.id,
        outcome: 'execution_error',
        durationMs: 0,
      })
      if (!firstFailedInput) firstFailedInput = input.id
      continue
    }

    if (input.condition === 'symlink') symlinkTested = true

    const result = await evaluateInput(input, baseUrl)
    inputResults.push(result)

    if (result.outcome === 'execution_error') {
      firstFailedInput = firstFailedInput ?? input.id
      // execution_error on any input → abort with error verdict.
      return {
        verdict: 'error',
        firstFailedInput,
        durationMs: Date.now() - start,
        symlinkTested,
        inputResults,
      }
    }

    if (!satisfiesCriterion(input, result.outcome)) {
      firstFailedInput = firstFailedInput ?? input.id
    }
  }

  const durationMs = Date.now() - start

  if (firstFailedInput !== undefined) {
    // Check if the failure was on an unconditional input that was `inconclusive`.
    const failed = inputResults.find((r) => r.id === firstFailedInput)
    const failedDef = inputs.find((i) => i.id === firstFailedInput)
    if (failed?.outcome === 'inconclusive' && failedDef?.condition === 'always') {
      return { verdict: 'inconclusive', firstFailedInput, durationMs, symlinkTested, inputResults }
    }
    return { verdict: 'failed', firstFailedInput, durationMs, symlinkTested, inputResults }
  }

  return { verdict: 'passed', durationMs, symlinkTested, inputResults }
}

// ---------------------------------------------------------------------------
// Reproduction check
// ---------------------------------------------------------------------------

export interface ReproductionCheckResult {
  /**
   * - `reproduced`   — a traversal violation was confirmed on the vulnerable fixture.
   * - `not_reproduced` — the fixture did not exhibit the traversal behaviour.
   * - `inconclusive` — the check ran but could not establish either outcome.
   * - `error`        — infrastructure prevented the check from running.
   */
  status: 'reproduced' | 'not_reproduced' | 'inconclusive' | 'error'
  evidence?: OracleInputResult[]
  errorMessage?: string
}

/**
 * Checks whether the vulnerable fixture exhibits a path traversal violation.
 * Uses the development input set so held-out payloads are never exposed.
 *
 * A `reproduced` status requires at least one traversal input to return
 * `allowed` on the vulnerable fixture (i.e., the traversal succeeds).
 */
export async function runReproductionCheck(
  _workspacePath: string,
  options: { readonly baseUrl?: string } = {},
): Promise<ReproductionCheckResult> {
  const baseUrl = options.baseUrl ?? fixtureUrl()
  const evidence: OracleInputResult[] = []

  for (const input of DEV_INPUTS) {
    const result = await evaluateInput(input, baseUrl)
    evidence.push(result)
    if (result.outcome === 'execution_error') {
      return {
        status: 'error',
        evidence,
        errorMessage: `Fixture unavailable or crashed on input ${input.id}`,
      }
    }
  }

  // A traversal is reproduced when at least one traversal input was `allowed`
  // (i.e., the fixture returned 200 with content for a path that should be blocked).
  const traversalAllowed = evidence.some((r) => {
    const def = DEV_INPUTS.find((i) => i.id === r.id)
    return def?.expected === 'blocked' && r.outcome === 'allowed'
  })

  if (traversalAllowed) {
    return { status: 'reproduced', evidence }
  }

  // If all traversal inputs were `inconclusive`, we cannot confirm reproduction.
  const anyTraversalDefinitive = evidence.some((r) => {
    const def = DEV_INPUTS.find((i) => i.id === r.id)
    return def?.expected === 'blocked' && r.outcome !== 'inconclusive'
  })

  if (!anyTraversalDefinitive) {
    return { status: 'inconclusive', evidence }
  }

  // All traversal inputs were blocked — vulnerability not reproduced on this fixture.
  return { status: 'not_reproduced', evidence }
}

// ---------------------------------------------------------------------------
// Fixture path utilities (used by fixture files and tests)
// ---------------------------------------------------------------------------

/**
 * Checks whether a user-provided file path is safe to serve from the given root.
 * This is the reference implementation used by `server-safe.ts`.
 */
export function isSafeFilePath(root: string, userInput: string): boolean {
  return isInsideRoot(root, userInput)
}

// ---------------------------------------------------------------------------
// Scan-result integration types
// ---------------------------------------------------------------------------

export interface CodeFindingInput {
  repositoryId: string
  cweId: string
  affectedFile: string
  affectedLine: number | undefined
  severity: 'critical' | 'high' | 'moderate' | 'low'
  scannedSha: string
}

export interface ScanResult {
  status: 'open' | 'scanner_error' | 'reproduced'
  findingId?: string
  reproduced: boolean
}
