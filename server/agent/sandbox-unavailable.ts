/** How long a heal waits before it tries a sandbox that could not run again. */
export const SANDBOX_RETRY_MS = 2 * 60_000

/**
 * The sandbox itself could not run (Docker is not running, say), so no candidate could be tested.
 * That says nothing about the candidate: the heal is queued again for `resumeAt` without spending
 * an attempt, like a provider limit, and carries on once the sandbox is back.
 */
export class SandboxUnavailableError extends Error {
  readonly resumeAt: Date
  constructor(message: string, resumeAt: Date) {
    super(message)
    this.name = 'SandboxUnavailableError'
    this.resumeAt = resumeAt
  }
}
