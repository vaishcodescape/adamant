import { LOCAL_RUNNER_EVENT_TYPES } from '@adamant/contract'
import {
  type PatchAttemptRecord,
  type PrPublicationRecord,
  type RunRecorder,
  type SandboxResultRecord,
  type SandboxVerdict,
  type ToolInvocationRecord,
  redact,
} from './recorder.ts'

export interface LocalRunRecorderOptions {
  readonly runId: string
  readonly onProgress?:
    ((event: { eventType: string; payload: Record<string, unknown> }) => void) | undefined
  readonly syncFn?:
    | ((
        events: readonly { eventType: string; payload: Record<string, unknown> }[],
      ) => Promise<void>)
    | undefined
}

const MAX_BATCH_SIZE = 50

export class LocalRunRecorder implements RunRecorder {
  readonly runId: string
  private readonly onProgress:
    ((event: { eventType: string; payload: Record<string, unknown> }) => void) | undefined
  private readonly syncFn:
    | ((
        events: readonly { eventType: string; payload: Record<string, unknown> }[],
      ) => Promise<void>)
    | undefined

  private readonly audits: { eventType: string; payload: Record<string, unknown> }[] = []
  private readonly tools: ToolInvocationRecord[] = []
  private readonly patches: PatchAttemptRecord[] = []
  private readonly sandboxes: SandboxResultRecord[] = []
  private readonly publications: PrPublicationRecord[] = []

  private syncQueue: { eventType: string; payload: Record<string, unknown> }[] = []

  constructor(options: LocalRunRecorderOptions) {
    this.runId = options.runId
    this.onProgress = options.onProgress
    this.syncFn = options.syncFn
  }

  get bufferedAudits(): readonly { eventType: string; payload: Record<string, unknown> }[] {
    return this.audits
  }

  get bufferedPatches(): readonly PatchAttemptRecord[] {
    return this.patches
  }

  get bufferedSandboxes(): readonly SandboxResultRecord[] {
    return this.sandboxes
  }

  get bufferedTools(): readonly ToolInvocationRecord[] {
    return this.tools
  }

  async audit(eventType: string, payload?: Record<string, unknown>): Promise<void> {
    const redactedPayload = redact(payload ?? {})
    const event = { eventType, payload: redactedPayload }
    this.audits.push(event)

    // Notify local listener (e.g. Electron renderer timeline)
    if (this.onProgress) {
      this.onProgress(event)
    }

    // Only the heal-progress events the server accepts from a local runner are synced; one
    // other type would get the whole batch refused.
    if (LOCAL_RUNNER_EVENT_TYPES.has(eventType)) {
      this.syncQueue.push(event)
    }
  }

  async toolInvocation(record: ToolInvocationRecord): Promise<void> {
    this.tools.push({ ...record, args: redact(record.args) })
  }

  async patchAttempt(record: PatchAttemptRecord): Promise<void> {
    this.patches.push(record)
  }

  async sandboxResult(record: SandboxResultRecord): Promise<void> {
    this.sandboxes.push(record)
  }

  async prPublication(record: PrPublicationRecord): Promise<void> {
    this.publications.push(record)
  }

  async latestSandboxVerdict(): Promise<SandboxVerdict | null> {
    return this.sandboxes.at(-1)?.verdict ?? null
  }

  async publishedPrNumber(): Promise<number | null> {
    return this.publications.at(-1)?.prNumber ?? null
  }

  async publishedHeadSha(): Promise<string | null> {
    return this.publications.at(-1)?.headSha ?? null
  }

  /**
   * Flushes the syncable audit events to the VPS API via the supplied or configured sync function.
   * Batches events in chunks of at most 50.
   */
  async flush(
    customSync?: (
      events: readonly { eventType: string; payload: Record<string, unknown> }[],
    ) => Promise<void>,
  ): Promise<void> {
    const sync = customSync ?? this.syncFn
    if (!sync || this.syncQueue.length === 0) return

    while (this.syncQueue.length > 0) {
      const batch = this.syncQueue.slice(0, MAX_BATCH_SIZE)
      await sync(batch)
      this.syncQueue = this.syncQueue.slice(batch.length)
    }
  }
}
