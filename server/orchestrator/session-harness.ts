import {
  type ApprovalDecision,
  type HarnessApproval,
  type HarnessCapabilities,
  type HarnessEvent,
  type HarnessSessionRef,
  type HarnessTurnResult,
  type SessionSettings,
} from '../../packages/contract/src/workspace-sessions.ts'

export interface HarnessTurnInput {
  readonly prompt: string
  readonly signal: AbortSignal
  /** Awaited in order, so a durable consumer can persist before accepting the next event. */
  readonly onEvent: (event: HarnessEvent) => Promise<void>
  /** Missing approval UI always denies; a callback is never implicit permission. */
  readonly onApproval?: (
    approval: HarnessApproval,
    signal: AbortSignal,
  ) => Promise<ApprovalDecision>
  readonly timeoutMs?: number
}

export interface HarnessSession {
  readonly ref: HarnessSessionRef
  readonly capabilities: HarnessCapabilities
  runTurn(input: HarnessTurnInput): Promise<HarnessTurnResult>
  steer(prompt: string): Promise<void>
  close(): Promise<void>
}

export interface SessionHarness {
  readonly capabilities: HarnessCapabilities
  openSession(
    settings: SessionSettings,
    options?: { resume?: HarnessSessionRef; signal?: AbortSignal },
  ): Promise<HarnessSession>
}
