import { z } from 'zod'

/** How long a heal waits before it tries a sandbox that could not run again. */
export const SANDBOX_RETRY_MS = 2 * 60_000

/**
 * Docker was asked to start and is usually listening well inside this. A missing image or
 * credential helper will not fix itself in the same window, so those keep the long wait.
 */
export const SANDBOX_BOOT_RETRY_MS = 15_000

/** Picks how soon to resume from the reason the sandbox gave. */
export function sandboxResumeDelay(reason: string): number {
  return /docker is not running|docker daemon|connect to the docker/i.test(reason)
    ? SANDBOX_BOOT_RETRY_MS
    : SANDBOX_RETRY_MS
}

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
