import { redactText } from './recorder.ts'

/** A patch attempt as stored, enough to decide what a resumed heal should be told. */
export interface RecordedPatchAttempt {
  readonly attemptNumber: number
  readonly candidateHash: string | null
  readonly outcome: string
  readonly patch: string | null
  readonly reason: string | null
}

/** A heal that is still producing new diffs may try this many times, including resumes. */
export const HEAL_ATTEMPT_CEILING = 4

export interface CarriedAttempt {
  readonly attemptNumber: number
  readonly patch: string | null
  readonly outcome: string
  readonly reason: string | null
  /** The latest attempt resubmitted a diff that was already rejected. */
  readonly repeatedDiff?: boolean
}

const REPEATED_DIFF =
  /identical to rejected candidate|repeated this diff byte for byte|if it could not be tested, test it again/i

/** True when this text is the notice that a diff was skipped, not the sandbox result itself. */
export function isRepeatedDiffNotice(text: string | null | undefined): boolean {
  return typeof text === 'string' && REPEATED_DIFF.test(text)
}

/**
 * The attempt a resumed heal carries. A run of identical diffs keeps the latest attempt
 * number, so those tries stay spent, and the reason from the pass the sandbox actually ran.
 */
export function carriedPrevious(
  attempts: readonly RecordedPatchAttempt[],
): CarriedAttempt | undefined {
  if (attempts.length === 0) return undefined
  const ordered = [...attempts].sort((a, b) => a.attemptNumber - b.attemptNumber)
  const last = ordered[ordered.length - 1]
  if (last === undefined) return undefined
  const tested = [...ordered].reverse().find((row) => {
    if (row.outcome !== 'failed_validation' || !row.reason?.trim()) return false
    if (last.candidateHash && row.candidateHash && row.candidateHash !== last.candidateHash) {
      return false
    }
    return true
  })
  const sameDiff =
    tested !== undefined &&
    last.outcome === 'generation_error' &&
    tested.candidateHash === last.candidateHash &&
    tested.attemptNumber !== last.attemptNumber
  const repeated = isRepeatedDiffNotice(last.reason) || sameDiff
  if (tested && repeated) {
    return {
      attemptNumber: last.attemptNumber,
      patch: last.patch ?? tested.patch,
      outcome: 'failed_validation',
      reason: tested.reason,
      repeatedDiff: true,
    }
  }
  return {
    attemptNumber: last.attemptNumber,
    patch: last.patch,
    outcome: last.outcome,
    reason: last.reason,
    ...(repeated ? { repeatedDiff: true } : {}),
  }
}

/** What the next repair is told about the attempt it is continuing from. */
export function resumeFailure(previous: {
  readonly attemptNumber: number
  readonly outcome: string
  readonly reason: string | null
}): string {
  const reason = previous.reason?.trim()
  const detail = reason ? ` (${reason})` : ''
  const attempt = String(previous.attemptNumber)
  if (previous.outcome === 'failed_validation') {
    return `An earlier pass of this heal made attempt ${attempt}, and the sandbox rejected that diff${detail}. Do not submit that diff again. Repair what the sandbox reported.`
  }
  if (previous.outcome === 'generation_error') {
    return `An earlier pass of this heal made attempt ${attempt}, which ended as generation_error${detail}. Do not submit that diff again.`
  }
  return `An earlier pass of this heal made attempt ${attempt}, which ended as ${previous.outcome}${detail}. Carry on from it instead of starting over.`
}

/** Drops stacked "this diff was not run" lines so a second repeat does not bury the sandbox result. */
export function withoutRepeatNotices(text: string | null | undefined): string {
  if (!text) return ''
  return text
    .split('\n')
    .filter((line) => !/repeated this diff byte for byte/i.test(line))
    .join('\n')
    .trim()
}

const SANDBOX_REASON_LIMIT = 4_000

/** The sandbox verdict plus a bounded copy of its output, for the next attempt and a later resume. */
export function sandboxFailureReason(verdict: string, output: string): string {
  const head = `sandbox ${verdict}`
  const body = redactText(output).trim()
  if (body.length === 0) return head
  const clipped =
    body.length > SANDBOX_REASON_LIMIT ? `${body.slice(0, SANDBOX_REASON_LIMIT)}…` : body
  return `${head}\n${clipped}`
}
