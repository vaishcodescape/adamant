import {
  HarnessSessionRef,
  NativeHarnessId,
  SessionSettings,
  type HarnessCapabilities,
} from '../../packages/contract/src/workspace-sessions.ts'

import { type HarnessSession, type SessionHarness } from './session-harness.ts'

/** Only implemented adapters are registered; a known provider ID alone grants no capability. */
export class SessionHarnessRegistry {
  private harnesses: ReadonlyMap<NativeHarnessId, SessionHarness>

  constructor(harnesses: readonly SessionHarness[]) {
    const entries = new Map<NativeHarnessId, SessionHarness>()
    for (const harness of harnesses) {
      const id = NativeHarnessId.parse(harness.capabilities.harness)
      if (entries.has(id)) throw new Error(`Duplicate session harness: ${id}`)
      entries.set(id, harness)
    }
    this.harnesses = entries
  }

  capabilities(): HarnessCapabilities[] {
    return [...this.harnesses.values()].map(({ capabilities }) => ({ ...capabilities }))
  }

  async openSession(
    harnessId: NativeHarnessId,
    settings: SessionSettings,
    options: { resume?: HarnessSessionRef; signal?: AbortSignal } = {},
  ): Promise<HarnessSession> {
    const id = NativeHarnessId.parse(harnessId)
    const harness = this.harnesses.get(id)
    if (!harness) throw new Error(`Session harness is not available: ${id}`)
    const resume = options.resume ? HarnessSessionRef.parse(options.resume) : undefined
    if (resume && resume.harness !== id) throw new Error('Session belongs to another harness')
    if (resume && !harness.capabilities.nativeResume)
      throw new Error(`Session harness does not support native resume: ${id}`)
    const parsed = SessionSettings.parse(settings)
    if (parsed.sandbox === 'workspace-write' && !harness.capabilities.editableWorkspace)
      throw new Error(`Session harness does not support workspace edits: ${id}`)
    if (parsed.approvals === 'ask' && !harness.capabilities.approvals)
      throw new Error(`Session harness does not support approvals: ${id}`)
    options.signal?.throwIfAborted()
    return harness.openSession(parsed, options)
  }
}
