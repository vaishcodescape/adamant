import { z } from 'zod'

// ---------------------------------------------------------------------------
// CWE identification
// ---------------------------------------------------------------------------

export const CweIdSchema = z.string().regex(/^CWE-\d+$/)
export type CweId = z.infer<typeof CweIdSchema>

// ---------------------------------------------------------------------------
// Code vulnerability repair (M3-2)
// ---------------------------------------------------------------------------

/**
 * Attached to a HealRun when the run is repairing a source-code vulnerability
 * found by the CWE-22 scanner rather than an OSV dependency advisory.
 *
 * `advisoryId` uses the synthetic key `CWE-22:<repo-relative-file>:<line>`.
 * This keeps the `advisory_id NOT NULL` invariant while distinguishing code
 * findings from OSV findings.
 */
export const CodeVulnerabilityRepairSchema = z
  .object({
    findingId: z.string().min(1),
    cweId: CweIdSchema,
    advisoryId: z.string().min(1),
    affectedFile: z.string().min(1),
    affectedLine: z.number().int().positive().optional(),
    severity: z.enum(['critical', 'high', 'moderate', 'low']),
    targetBranch: z.string().min(1).max(255),
    targetSha: z.string().regex(/^[a-f0-9]{40}$/i),
  })
  .strict()

export type CodeVulnerabilityRepair = z.infer<typeof CodeVulnerabilityRepairSchema>

// ---------------------------------------------------------------------------
// Oracle result (returned by runTraversalOracle)
// ---------------------------------------------------------------------------

/**
 * Outcome for a single held-out input.
 * - `allowed`  — HTTP 200 with file content; a normal input behaved correctly.
 * - `blocked`  — 4xx response with no leaked content; traversal was blocked.
 * - `inconclusive` — per-request timeout, HTTP 500 with empty body,
 *                    or platform-conditional path.
 * - `execution_error` — Docker unavailable, container OOM, fixture startup failure.
 */
export const OracleInputOutcomeSchema = z.enum([
  'allowed',
  'blocked',
  'inconclusive',
  'execution_error',
])
export type OracleInputOutcome = z.infer<typeof OracleInputOutcomeSchema>

export const OracleInputResultSchema = z
  .object({
    id: z.string().min(1),
    outcome: OracleInputOutcomeSchema,
    /** HTTP status code returned by the fixture, when available. */
    statusCode: z.number().int().optional(),
    durationMs: z.number().int().nonnegative(),
  })
  .strict()
export type OracleInputResult = z.infer<typeof OracleInputResultSchema>

/**
 * Overall oracle verdict:
 * - `passed`      — all required inputs matched expected outcomes; repair is validated.
 * - `failed`      — at least one required input produced the wrong outcome.
 * - `inconclusive` — oracle ran but could not reach a definitive verdict
 *                    (unconditional input was `inconclusive`).
 * - `error`       — infrastructure failure prevented the oracle from running.
 */
export const OracleVerdictSchema = z.enum(['passed', 'failed', 'inconclusive', 'error'])
export type OracleVerdict = z.infer<typeof OracleVerdictSchema>

export const OracleResultSchema = z
  .object({
    verdict: OracleVerdictSchema,
    /** First input whose outcome did not match the expectation, when verdict is `failed`. */
    firstFailedInput: z.string().optional(),
    /** Total wall-clock time for the oracle run, in milliseconds. */
    durationMs: z.number().int().nonnegative(),
    /** Whether the symlink escape test was attempted (not just skipped). */
    symlinkTested: z.boolean(),
    /** Per-input results, in evaluation order. */
    inputResults: z.array(OracleInputResultSchema),
  })
  .strict()
export type OracleResult = z.infer<typeof OracleResultSchema>
