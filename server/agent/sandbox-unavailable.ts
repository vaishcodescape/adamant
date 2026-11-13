import { z } from 'zod'

/** How long a heal waits before it tries a sandbox that could not run again. */
export const SANDBOX_RETRY_MS = 2 * 60_000

/**
 * A candidate the sandbox could not test. It rides along with the deferred heal, which tests it
 * when it resumes instead of paying the model for a new one.
 */
export const UntestedCandidateSchema = z.object({
  attemptNumber: z.number().int().positive(),
  patch: z.string().min(1),
  diagnosis: z.string().nullable(),
  plan: z.string().nullable(),
})

export type UntestedCandidate = z.infer<typeof UntestedCandidateSchema>

/**
 * The sandbox itself could not run (Docker is not running, say), so no candidate could be tested.
 * That says nothing about the candidate: the heal is queued again for `resumeAt` without spending
 * an attempt, like a provider limit, and carries on once the sandbox is back.
 */
export class SandboxUnavailableError extends Error {
  readonly resumeAt: Date
  /** The candidate that was waiting for the sandbox; absent when no repair had run yet. */
  readonly candidate: UntestedCandidate | undefined
  constructor(message: string, resumeAt: Date, candidate?: UntestedCandidate) {
    super(message)
    this.name = 'SandboxUnavailableError'
    this.resumeAt = resumeAt
    this.candidate = candidate
  }
}
