import { z } from 'zod'

// A provider ID describes intent; only a registered, tested adapter is executable.
export const NativeHarnessId = z.enum(['codex', 'claude-code', 'cursor', 'deepagents'])
export type NativeHarnessId = z.infer<typeof NativeHarnessId>

export const HarnessSessionRef = z.object({
  harness: NativeHarnessId,
  nativeSessionId: z.string().min(1).max(256),
})
export type HarnessSessionRef = z.infer<typeof HarnessSessionRef>

export const SessionSettings = z.object({
  cwd: z.string().min(1).max(4096),
  model: z.string().min(1).max(200).optional(),
  effort: z.enum(['low', 'medium', 'high']).optional(),
  sandbox: z.enum(['read-only', 'workspace-write']),
  approvals: z.enum(['ask', 'deny']),
})
export type SessionSettings = z.infer<typeof SessionSettings>

/** How the composer asks the agent to work. Mirrored by `AgentMode` in `@adamant/desktop-contract`. */
export const AgentMode = z.enum(['agent', 'plan', 'debug', 'multi-task'])
export type AgentMode = z.infer<typeof AgentMode>

type SandboxMode = SessionSettings['sandbox']

/**
 * What each mode means to a host. Only the sandbox is enforced; the instructions are guidance
 * prepended to the turn, and a model can ignore them. Multi-task's first turn is read-only: it
 * proposes a split, and nothing runs until the user confirms it.
 */
export const AGENT_MODE_POLICIES: Readonly<
  Record<AgentMode, { readonly sandbox: SandboxMode; readonly instructions: string }>
> = {
  agent: {
    sandbox: 'workspace-write',
    instructions: 'Make the requested change directly, then summarise what you changed.',
  },
  plan: {
    sandbox: 'read-only',
    instructions:
      'Do not edit files. Investigate the code, then reply with a step-by-step plan: the files to change, what changes in each and how to verify it. Wait for approval before any edit.',
  },
  debug: {
    sandbox: 'workspace-write',
    instructions:
      'Reproduce the problem first. State hypotheses, add temporary logging to test them, find the root cause from the evidence, fix it, confirm the fix, then remove every temporary log line.',
  },
  'multi-task': {
    sandbox: 'read-only',
    instructions:
      'Do not edit files. Split the request into 2 to 8 independent tasks that can run in parallel without touching the same files. Reply with only JSON: {"tasks":[{"title":"...","prompt":"..."}]}, each prompt complete enough to run on its own.',
  },
}

/** The settings for one turn: its mode, and session settings no wider than the mode allows. */
export const AgentTurnSettings = z
  .object({ mode: AgentMode, session: SessionSettings })
  .superRefine((value, ctx) => {
    if (
      AGENT_MODE_POLICIES[value.mode].sandbox === 'read-only' &&
      value.session.sandbox !== 'read-only'
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['session', 'sandbox'],
        message: `${value.mode} turns are read-only`,
      })
    }
  })
export type AgentTurnSettings = z.infer<typeof AgentTurnSettings>

/** `base` narrowed to the mode's sandbox. A mode can take write access away, never add it. */
export function sessionSettingsForMode(mode: AgentMode, base: SessionSettings): SessionSettings {
  const sandbox = AGENT_MODE_POLICIES[mode].sandbox === 'read-only' ? 'read-only' : base.sandbox
  return { ...base, sandbox }
}

export const TaskSplitProposal = z.object({
  tasks: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(120),
        prompt: z.string().trim().min(1).max(8000),
      }),
    )
    .min(2)
    .max(8),
})
export type TaskSplitProposal = z.infer<typeof TaskSplitProposal>

/**
 * A Multi-task turn's proposed split, read out of its reply: raw JSON, or JSON inside a fence or
 * a sentence. Null for anything that is not a whole valid proposal; a partial split is never
 * offered for confirmation.
 */
export function parseTaskSplitProposal(reply: string): TaskSplitProposal | null {
  const start = reply.indexOf('{')
  const end = reply.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(reply.slice(start, end + 1))
  } catch {
    return null
  }
  const proposal = TaskSplitProposal.safeParse(parsed)
  return proposal.success ? proposal.data : null
}

export interface HarnessCapabilities {
  readonly harness: NativeHarnessId
  readonly nativeResume: boolean
  readonly textStreaming: boolean
  readonly cancellation: boolean
  readonly steering: boolean
  readonly approvals: boolean
  readonly editableWorkspace: boolean
}

export const HarnessFileChange = z.object({
  path: z.string().max(4096),
  diff: z.string().max(32_000),
  truncated: z.boolean(),
})
export type HarnessFileChange = z.infer<typeof HarnessFileChange>

const ApprovalDetails = z.object({
  id: z.string().min(1).max(256),
  description: z.string().max(8000),
  reason: z.string().max(2000).optional(),
  cwd: z.string().max(4096),
  changes: z.array(HarnessFileChange).max(32),
})
export const HarnessApproval = z.discriminatedUnion('kind', [
  ApprovalDetails.extend({
    kind: z.enum(['command', 'file-change']),
    itemId: z.string().min(1).max(256),
  }),
  ApprovalDetails.extend({ kind: z.literal('github-write') }),
])
export type HarnessApproval = z.infer<typeof HarnessApproval>
export type ApprovalDecision = 'allow' | 'deny' | 'cancel'

export const HarnessTurnResult = z.object({
  nativeTurnId: z.string().min(1).max(256),
  status: z.enum(['completed', 'failed', 'interrupted']),
  durationMs: z.number().nonnegative(),
  error: z.string().max(2000).optional(),
})
export type HarnessTurnResult = z.infer<typeof HarnessTurnResult>

export type HarnessEvent =
  | { type: 'turn.started'; nativeTurnId: string }
  | { type: 'text.delta'; nativeTurnId: string; itemId: string; text: string }
  | {
      type: 'item.started' | 'item.completed'
      nativeTurnId: string
      itemId: string
      kind: string
      text: string
      truncated: boolean
      changes?: HarnessFileChange[]
    }
  | { type: 'approval.requested'; nativeTurnId: string; approval: HarnessApproval }
  | { type: 'turn.completed'; result: HarnessTurnResult }
