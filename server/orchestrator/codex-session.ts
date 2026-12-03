import { realpath, stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  HarnessSessionRef,
  HarnessTurnResult,
  SessionSettings,
  type HarnessApproval,
  type HarnessCapabilities,
  type HarnessFileChange,
} from '../../packages/contract/src/workspace-sessions.ts'
import {
  type HarnessSession,
  type HarnessTurnInput,
  type SessionHarness,
} from './session-harness.ts'
import { SessionTextRedactor, redactSessionText } from './session-redactor.ts'
import {
  CodexRpcProcess,
  UnsupportedCodexRequestError,
  type CodexProcessOptions,
} from './codex-rpc.ts'

const Id = z.string().min(1).max(256)
const Prompt = z.string().min(1).max(16_000)
const ThreadResponse = z.object({ thread: z.object({ id: Id }), cwd: z.string() })
const TurnResponse = z.object({ turn: z.object({ id: Id }) })
const TurnNotification = z.object({
  turn: z.object({
    id: Id,
    status: z.enum(['inProgress', 'completed', 'failed', 'interrupted']),
    error: z.object({ message: z.string() }).nullable().optional(),
  }),
})
const Delta = z.object({ turnId: Id, itemId: Id, delta: z.string().max(32_000) })
const Item = z.object({
  turnId: Id,
  item: z.object({
    id: Id,
    type: z.string().max(128),
    text: z.string().optional(),
    command: z.string().optional(),
    aggregatedOutput: z.string().nullable().optional(),
    changes: z
      .array(z.object({ path: z.string().max(4096), diff: z.string() }))
      .max(32)
      .optional(),
  }),
})
const Approval = z.object({
  turnId: Id,
  itemId: Id,
  command: z.string().nullable().optional(),
  reason: z.string().nullable().optional(),
  cwd: z.string().max(4096).nullable().optional(),
  kind: z.string().optional(),
  grantRoot: z.string().nullable().optional(),
  environmentId: z.string().nullable().optional(),
  networkApprovalContext: z.unknown().optional(),
  proposedNetworkPolicyAmendments: z.unknown().optional(),
})

// Codex's hosted GitHub connector attaches structured tool arguments to the approval.
// Read only the target fields so file contents and unrelated form data stay out of the dialog.
const GitHubWrite = z.object({
  threadId: Id,
  turnId: Id,
  serverName: z.literal('codex_apps'),
  mode: z.literal('form'),
  requestedSchema: z.object({
    type: z.literal('object'),
    properties: z.strictObject({}),
    required: z.tuple([]).optional(),
  }),
  _meta: z.object({
    codex_approval_kind: z.literal('mcp_tool_call'),
    source: z.literal('connector'),
    tool_name: z.literal('github.update_file'),
    tool_params: z.object({
      repository_full_name: z
        .string()
        .max(140)
        .regex(/^[a-z\d_.-]+\/[a-z\d_.-]+$/i),
      branch: z
        .string()
        .min(1)
        .max(256)
        .regex(/^[^\s\p{C}]+$/u),
      path: z
        .string()
        .min(1)
        .max(1000)
        .regex(/^[^\p{C}]+$/u),
    }),
  }),
})

/** A command request may only be a command. A file request may omit its kind or name a file change. */
function unexpectedApprovalKind(method: string, kind: string | undefined): boolean {
  if (kind === undefined) return false
  if (method === 'item/commandExecution/requestApproval') return kind !== 'command'
  return kind !== 'file-change' && kind !== 'fileChange' && kind !== 'file_change'
}

const CAPABILITIES: HarnessCapabilities = Object.freeze({
  harness: 'codex',
  nativeResume: true,
  textStreaming: true,
  cancellation: true,
  steering: true,
  approvals: true,
  editableWorkspace: true,
})

type ActiveTurn = {
  input: HarnessTurnInput
  startedAt: number
  nativeTurnId?: string
  outputBytes: number
  text: Map<string, SessionTextRedactor>
  changes: Map<string, HarnessFileChange[]>
  failure?: Error
  resolve: (result: HarnessTurnResult) => void
  reject: (error: Error) => void
}

/** Host-facing native adapter. The DAG proposal harness retains its read-only contract. */
export class CodexSessionHarness implements SessionHarness {
  readonly capabilities = CAPABILITIES
  private options: CodexProcessOptions
  constructor(options: CodexProcessOptions = {}) {
    this.options = options
  }

  async openSession(
    settings: SessionSettings,
    options: { resume?: HarnessSessionRef; signal?: AbortSignal } = {},
  ): Promise<HarnessSession> {
    const parsed = SessionSettings.parse(settings)
    if (!isAbsolute(parsed.cwd) || parsed.cwd.includes('\0'))
      throw new Error('Session requires an absolute workspace directory')
    const resume = options.resume ? HarnessSessionRef.parse(options.resume) : undefined
    if (resume && resume.harness !== 'codex')
      throw new Error('Cannot resume another harness session with Codex')
    options.signal?.throwIfAborted()
    const cwd = await realpath(parsed.cwd)
    if (!(await stat(cwd)).isDirectory()) throw new Error('Session workspace is not a directory')
    options.signal?.throwIfAborted()
    const session = new CodexSession({ ...parsed, cwd }, this.options)
    try {
      await session.open(resume, options.signal)
      return session
    } catch (error) {
      await session.close()
      throw error
    }
  }
}

class CodexSession implements HarnessSession {
  readonly capabilities = CAPABILITIES
  private nativeSessionId: string | undefined
  private rpc: CodexRpcProcess
  private active: ActiveTurn | undefined
  private closed = false
  private completedTurns = new Set<string>()

  private settings: SessionSettings
  private fullAccess: boolean
  constructor(settings: SessionSettings, options: CodexProcessOptions) {
    this.settings = settings
    this.fullAccess = options.fullAccess === true
    this.rpc = new CodexRpcProcess(options, {
      notification: (method, params) => this.notification(method, params),
      request: (method, params) => this.approval(method, params),
      failure: (error) => {
        if (this.active) {
          this.active.failure ??= error
          this.active.reject(this.active.failure)
        }
      },
    })
  }

  private approvalPolicy(): 'on-request' | 'never' {
    return this.settings.approvals === 'ask' ? 'on-request' : 'never'
  }

  private sandboxPolicy(): Record<string, unknown> {
    if (this.settings.sandbox === 'read-only') return { type: 'readOnly', networkAccess: false }
    if (this.fullAccess) return { type: 'dangerFullAccess' }
    return {
      type: 'workspaceWrite',
      writableRoots: [this.settings.cwd],
      networkAccess: false,
      excludeTmpdirEnvVar: true,
      excludeSlashTmp: true,
    }
  }

  get ref(): HarnessSessionRef {
    if (!this.nativeSessionId) throw new Error('Codex session is not initialized')
    return { harness: 'codex', nativeSessionId: this.nativeSessionId }
  }

  async open(resume: HarnessSessionRef | undefined, signal: AbortSignal | undefined) {
    const abort = () => void this.close().catch(() => {})
    signal?.addEventListener('abort', abort, { once: true })
    try {
      signal?.throwIfAborted()
      await this.rpc.initialize()
      signal?.throwIfAborted()
      const common = {
        cwd: this.settings.cwd,
        sandbox: this.settings.sandbox,
        approvalPolicy: this.approvalPolicy(),
        ...(this.settings.model ? { model: this.settings.model } : {}),
      }
      const result = ThreadResponse.parse(
        resume
          ? await this.rpc.request('thread/resume', {
              ...common,
              threadId: resume.nativeSessionId,
              excludeTurns: true,
            })
          : await this.rpc.request('thread/start', { ...common, ephemeral: false }),
      )
      signal?.throwIfAborted()
      if (result.cwd !== this.settings.cwd)
        throw new Error('Codex returned a different workspace directory')
      if (resume && result.thread.id !== resume.nativeSessionId)
        throw new Error('Codex returned a different native session')
      this.nativeSessionId = result.thread.id
    } finally {
      signal?.removeEventListener('abort', abort)
    }
  }

  async runTurn(input: HarnessTurnInput): Promise<HarnessTurnResult> {
    if (this.closed) throw new Error('Codex session is closed')
    if (this.active) throw new Error('Codex session already has an active turn')
    const prompt = Prompt.parse(input.prompt)
    const timeoutMs = z
      .number()
      .int()
      .min(1)
      .max(3_600_000)
      .parse(input.timeoutMs ?? 300_000)
    input.signal.throwIfAborted()
    const threadId = this.ref.nativeSessionId
    let resolve: ActiveTurn['resolve'] = () => {}
    let reject: ActiveTurn['reject'] = () => {}
    const completion = new Promise<HarnessTurnResult>((yes, no) => {
      resolve = yes
      reject = no
    })
    // A native event can arrive before the turn/start acknowledgment.
    void completion.catch(() => {})
    const active: ActiveTurn = {
      input,
      startedAt: Date.now(),
      outputBytes: 0,
      text: new Map(),
      changes: new Map(),
      resolve,
      reject,
    }
    this.active = active
    let abortDeadline: ReturnType<typeof setTimeout> | undefined
    const abort = () => {
      if (!active.nativeTurnId) {
        // A request in flight has an uncertain outcome. Kill rather than start another turn.
        void this.close().catch(() => {})
        return
      }
      void this.rpc
        .request('turn/interrupt', { threadId, turnId: active.nativeTurnId })
        .catch(() => this.close().catch(() => {}))
      abortDeadline = setTimeout(() => void this.close().catch(() => {}), 1500)
    }
    input.signal.addEventListener('abort', abort, { once: true })
    const deadline = setTimeout(() => {
      active.failure = new Error('Codex turn timed out')
      active.reject(active.failure)
      void this.close().catch(() => {})
    }, timeoutMs)
    try {
      const response = TurnResponse.parse(
        await this.rpc.request('turn/start', {
          threadId,
          input: [{ type: 'text', text: prompt }],
          approvalPolicy: this.approvalPolicy(),
          sandboxPolicy: this.sandboxPolicy(),
          ...(this.settings.effort ? { effort: this.settings.effort } : {}),
        }),
      )
      if (active.nativeTurnId && active.nativeTurnId !== response.turn.id)
        throw new Error('Codex turn identity changed')
      active.nativeTurnId = response.turn.id
      return await completion
    } catch (error) {
      await this.close()
      throw active.failure ?? error
    } finally {
      clearTimeout(deadline)
      clearTimeout(abortDeadline)
      input.signal.removeEventListener('abort', abort)
      this.active = undefined
    }
  }

  async steer(prompt: string) {
    const active = this.active
    if (!active?.nativeTurnId || active.input.signal.aborted || this.closed)
      throw new Error('Codex has no steerable active turn')
    await this.rpc.request('turn/steer', {
      threadId: this.ref.nativeSessionId,
      expectedTurnId: active.nativeTurnId,
      input: [{ type: 'text', text: Prompt.parse(prompt) }],
    })
  }

  private async notification(method: string, params: unknown) {
    const active = this.active
    const scoped = z.object({ threadId: z.string() }).safeParse(params)
    if (!active || !scoped.success || scoped.data.threadId !== this.nativeSessionId) return
    if (method === 'turn/started' || method === 'turn/completed') {
      const { turn } = TurnNotification.parse(params)
      if (this.completedTurns.has(turn.id)) return
      if (active.nativeTurnId && active.nativeTurnId !== turn.id) return
      active.nativeTurnId = turn.id
      if (method === 'turn/started') {
        await active.input.onEvent({ type: 'turn.started', nativeTurnId: turn.id })
      } else {
        if (turn.status === 'inProgress') throw new Error('Codex completed a nonterminal turn')
        await this.flushText(active)
        const result = HarnessTurnResult.parse({
          nativeTurnId: turn.id,
          status: active.input.signal.aborted ? 'interrupted' : turn.status,
          durationMs: Date.now() - active.startedAt,
          ...(turn.error ? { error: redactSessionText(turn.error.message).slice(0, 2000) } : {}),
        })
        await active.input.onEvent({ type: 'turn.completed', result })
        this.completedTurns.add(turn.id)
        if (this.completedTurns.size > 256) {
          const oldest = this.completedTurns.values().next().value
          if (oldest) this.completedTurns.delete(oldest)
        }
        active.resolve(result)
      }
    } else if (method === 'item/agentMessage/delta') {
      const data = Delta.parse(params)
      if (data.turnId !== active.nativeTurnId || active.input.signal.aborted) return
      active.outputBytes += Buffer.byteLength(data.delta)
      if (active.outputBytes > 1024 * 1024) throw new Error('Codex turn output exceeds limit')
      let redactor = active.text.get(data.itemId)
      if (!redactor) {
        if (active.text.size >= 128) throw new Error('Codex message count exceeds limit')
        redactor = new SessionTextRedactor()
        active.text.set(data.itemId, redactor)
      }
      const text = redactor.push(data.delta)
      if (text)
        await active.input.onEvent({
          type: 'text.delta',
          nativeTurnId: data.turnId,
          itemId: data.itemId,
          text,
        })
    } else if (method === 'item/started' || method === 'item/completed') {
      const { item, turnId } = Item.parse(params)
      if (turnId !== active.nativeTurnId || active.input.signal.aborted) return
      if (method === 'item/completed') await this.flushText(active, item.id)
      const text = redactSessionText(item.text ?? item.aggregatedOutput ?? item.command ?? '')
      const changes = item.changes?.map((change) => ({
        path: redactSessionText(change.path),
        diff: redactSessionText(change.diff).slice(0, 32_000),
        truncated: change.diff.length > 32_000,
      }))
      active.outputBytes +=
        Buffer.byteLength(text) +
        (changes?.reduce((sum, change) => sum + Buffer.byteLength(change.diff), 0) ?? 0)
      if (active.outputBytes > 1024 * 1024) throw new Error('Codex turn output exceeds limit')
      if (changes) {
        if (active.changes.size >= 128) throw new Error('Codex file-change count exceeds limit')
        active.changes.set(item.id, changes)
      }
      await active.input.onEvent({
        type: method === 'item/started' ? 'item.started' : 'item.completed',
        nativeTurnId: turnId,
        itemId: item.id,
        kind: item.type,
        text: text.slice(0, 32_000),
        truncated: text.length > 32_000,
        ...(changes ? { changes } : {}),
      })
    }
  }

  private async flushText(active: ActiveTurn, itemId?: string) {
    for (const [id, redactor] of active.text) {
      if (itemId !== undefined && itemId !== id) continue
      const text = redactor.push('', true)
      if (text && !active.input.signal.aborted && active.nativeTurnId)
        await active.input.onEvent({
          type: 'text.delta',
          nativeTurnId: active.nativeTurnId,
          itemId: id,
          text,
        })
      active.text.delete(id)
    }
  }

  private async approval(method: string, params: unknown): Promise<unknown> {
    if (method === 'mcpServer/elicitation/request') return this.githubWriteApproval(params)
    if (
      method !== 'item/commandExecution/requestApproval' &&
      method !== 'item/fileChange/requestApproval'
    )
      throw new UnsupportedCodexRequestError('Unsupported Codex request')
    const scope = z.object({ threadId: z.string() }).parse(params)
    const data = Approval.parse(params)
    const active = this.active
    if (
      !active ||
      scope.threadId !== this.nativeSessionId ||
      data.turnId !== active.nativeTurnId ||
      active.input.signal.aborted ||
      this.settings.approvals !== 'ask' ||
      unexpectedApprovalKind(method, data.kind) ||
      data.grantRoot != null ||
      data.environmentId != null ||
      data.networkApprovalContext != null ||
      data.proposedNetworkPolicyAmendments != null
    )
      return { decision: 'decline' }
    if (
      method === 'item/commandExecution/requestApproval' &&
      (!data.command?.trim() || data.command.length > 8000)
    )
      return { decision: 'decline' }
    const changes = active.changes.get(data.itemId) ?? []
    if (
      method === 'item/fileChange/requestApproval' &&
      (!changes.length || changes.some((change) => change.truncated))
    )
      return { decision: 'decline' }
    const approval: HarnessApproval = {
      id: randomUUID(),
      kind: method === 'item/commandExecution/requestApproval' ? 'command' : 'file-change',
      itemId: data.itemId,
      cwd: redactSessionText(data.cwd ?? this.settings.cwd),
      changes,
      description: redactSessionText(data.command ?? 'Allow the requested file changes').slice(
        0,
        8000,
      ),
      ...(data.reason ? { reason: redactSessionText(data.reason).slice(0, 2000) } : {}),
    }
    await active.input.onEvent({
      type: 'approval.requested',
      nativeTurnId: data.turnId,
      approval,
    })
    const decision = await active.input.onApproval?.(approval, active.input.signal)
    return {
      decision: decision === 'allow' && !active.input.signal.aborted ? 'accept' : 'decline',
    }
  }

  private async githubWriteApproval(params: unknown) {
    const request = GitHubWrite.safeParse(params)
    const active = this.active
    if (
      !request.success ||
      !active ||
      !active.input.onApproval ||
      active.input.signal.aborted ||
      this.settings.approvals !== 'ask' ||
      request.data.threadId !== this.nativeSessionId ||
      request.data.turnId !== active.nativeTurnId
    ) {
      return { action: 'cancel', content: null, _meta: null }
    }
    const { repository_full_name: repository, branch, path } = request.data._meta.tool_params
    const approval: HarnessApproval = {
      id: randomUUID(),
      kind: 'github-write',
      cwd: redactSessionText(this.settings.cwd),
      description: redactSessionText(`Repository: ${repository}\nBranch: ${branch}\nFile: ${path}`),
      changes: [],
    }
    await active.input.onEvent({
      type: 'approval.requested',
      nativeTurnId: request.data.turnId,
      approval,
    })
    const decision = await active.input.onApproval(approval, active.input.signal)
    const action =
      decision === 'cancel' || active.input.signal.aborted || this.closed || this.active !== active
        ? 'cancel'
        : decision === 'allow'
          ? 'accept'
          : 'decline'
    return { action, content: action === 'accept' ? {} : null, _meta: null }
  }

  async close() {
    this.closed = true
    await this.rpc.close()
  }
}
