// Agent and Debug turns in the folder the user opened, through that provider's own CLI.
// Plan and multi-task stay on the repository host. Credentials stay inside the CLI.
import { randomUUID } from 'node:crypto'
import { type HealEffort } from '../../../../packages/contract/src/heal-settings.ts'
import { PublicError } from '../../../../packages/contract/src/errors.ts'
import {
  type AgentApprovalRequest,
  type AgentPromptTurn,
  type AgentStep,
  type ProviderId,
} from '@adamant/desktop-contract'
import {
  AGENT_MODE_POLICIES,
  sessionSettingsForMode,
  type ApprovalDecision,
  type HarnessApproval,
} from '../../../../packages/contract/src/workspace-sessions.ts'
import { CodexSessionHarness } from '../../../../server/orchestrator/codex-session.ts'
import { localGit } from '../../../../server/orchestrator/repository.ts'
import { workspaceEditDecision } from '../../../../server/orchestrator/workspace-edit-policy.ts'
import { checkCodexAuth } from '../../../../server/agent/local-codex.ts'
import { findCli } from '../../../../server/agent/providers/cli.ts'
import { cliEnvironment } from '../../../../server/agent/providers/registry.ts'
import { runProviderCli } from '../../../../server/agent/providers/cli-run.ts'
import { providerAdapter } from '../../../../server/agent/providers/registry.ts'
import { ProviderUnavailableError } from '../../../../server/agent/providers/limits.ts'

type Ask = (request: AgentApprovalRequest, signal?: AbortSignal) => Promise<ApprovalDecision>

/** Declines when the window has not registered a prompt. A missing callback is not permission. */
let askApproval: Ask = async () => 'cancel'

export function setWorkspaceApprovalAsk(ask: Ask): void {
  askApproval = ask
}

const TURN_TIMEOUT_MS = 30 * 60_000
const IDLE_TIMEOUT_MS = 10 * 60_000

function sessionEffort(effort: HealEffort | undefined): 'low' | 'medium' | 'high' | undefined {
  if (effort === 'low' || effort === 'medium' || effort === 'high') return effort
  if (effort === 'xhigh') return 'high'
  return undefined
}

/** Throws when this provider cannot edit the folder. Does not read or copy a credential. */
export async function assertWorkspaceEditor(
  provider: ProviderId,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  if (provider === 'openrouter') {
    throw new PublicError(
      'unavailable',
      'File changes in this folder need the Codex, Claude, or Cursor CLI. Plan can still answer without editing.',
    )
  }
  const binary = findCli(provider, env)
  const signIn = providerAdapter(provider).cli.signIn
  if (!binary) throw new PublicError('unavailable', signIn)
  if (provider === 'codex') {
    const auth = await checkCodexAuth(env)
    if (auth.status !== 'authenticated') {
      throw new PublicError(
        'unavailable',
        'Codex is not signed in. Run `codex login` in a terminal, then try again.',
      )
    }
  }
  return binary
}

async function decide(
  access: 'supervised' | 'auto_accept_edits' | 'full_access',
  folder: string,
  approval: HarnessApproval,
  signal: AbortSignal,
): Promise<ApprovalDecision> {
  const decision =
    approval.kind === 'github-write'
      ? 'ask'
      : workspaceEditDecision({
          access,
          kind: approval.kind,
          folder,
          cwd: approval.cwd,
          command: approval.kind === 'command' ? approval.description : undefined,
          paths: approval.changes.map((change) => change.path),
        })
  if (decision === 'allow') return 'allow'
  if (decision === 'deny') return 'deny'
  return askApproval(
    {
      id: approval.id,
      kind: approval.kind,
      description: approval.description,
      cwd: approval.cwd,
    },
    signal,
  )
}

/**
 * Runs one edit in `folder` and writes the outcome onto `turn`. The caller has already checked
 * the CLI. A decline or a missing approval window fails the turn without touching files.
 */
export async function runWorkspaceEdit(input: {
  folder: string
  prompt: string
  mode: 'agent' | 'debug'
  access: 'supervised' | 'auto_accept_edits' | 'full_access'
  provider: Exclude<ProviderId, 'openrouter'>
  binary: string
  model?: string | undefined
  effort?: HealEffort | undefined
  signal: AbortSignal
  turn: AgentPromptTurn
}): Promise<void> {
  const { folder, access, provider, signal, turn } = input
  const policy = AGENT_MODE_POLICIES[input.mode].instructions
  const publication =
    access === 'full_access'
      ? 'You may run commands in this folder. Do not git push, open a pull request, or merge.'
      : ''
  const prompt = [policy, publication, input.prompt].filter((part) => part.length > 0).join('\n\n')
  const note = (label: string, kind: string, detail: string | null, outcome: 'ok' | 'error') => {
    const step: AgentStep = { id: turn.steps.length + 1, label, kind, detail, outcome }
    turn.steps = [...turn.steps, step]
  }
  try {
    if (provider !== 'codex' && access === 'supervised') {
      const allowed = await askApproval({
        id: randomUUID(),
        kind: 'turn',
        description: 'Allow this turn to create and update files in this folder?',
        cwd: folder,
      })
      if (allowed !== 'allow') throw new Error('File changes were declined.')
    }
    if (provider === 'codex') {
      const effort = sessionEffort(input.effort)
      const full = access === 'full_access'
      const settings = sessionSettingsForMode(input.mode, {
        cwd: folder,
        sandbox: 'workspace-write',
        approvals: 'ask',
        ...(input.model ? { model: input.model } : {}),
        ...(effort ? { effort } : {}),
      })
      const env = cliEnvironment('codex', process.env, full)
      if (process.env.CODEX_HOME) env.CODEX_HOME = process.env.CODEX_HOME
      const harness = new CodexSessionHarness({ executable: input.binary, env, fullAccess: full })
      const limits = new AbortController()
      const stop = () => limits.abort()
      signal.addEventListener('abort', stop)
      const turnTimer = setTimeout(stop, TURN_TIMEOUT_MS)
      let idleTimer = setTimeout(stop, IDLE_TIMEOUT_MS)
      const bumpIdle = () => {
        clearTimeout(idleTimer)
        idleTimer = setTimeout(stop, IDLE_TIMEOUT_MS)
      }
      const session = await harness
        .openSession(settings, { signal: limits.signal })
        .catch((error: unknown) => {
          clearTimeout(turnTimer)
          clearTimeout(idleTimer)
          signal.removeEventListener('abort', stop)
          throw error
        })
      let text = ''
      try {
        const result = await session.runTurn({
          prompt,
          signal: limits.signal,
          timeoutMs: TURN_TIMEOUT_MS,
          onEvent: async (event) => {
            bumpIdle()
            if (event.type === 'text.delta') text += event.text
            if (event.type === 'item.completed') {
              note(event.kind, event.kind, event.text || null, event.truncated ? 'error' : 'ok')
            }
          },
          onApproval: (approval, turnSignal) => decide(access, folder, approval, turnSignal),
        })
        if (signal.aborted || limits.signal.aborted || result.status === 'interrupted') {
          turn.state = 'cancelled'
          return
        }
        if (result.status === 'failed') {
          turn.state = 'failed'
          turn.error = result.error ?? 'Codex could not finish the turn.'
          return
        }
        turn.state = 'succeeded'
        turn.summary = text.trim() || 'Updated files in this folder.'
        turn.patch = null
      } finally {
        clearTimeout(turnTimer)
        clearTimeout(idleTimer)
        signal.removeEventListener('abort', stop)
        await session.close()
      }
      return
    }
    const result = await runProviderCli({
      provider,
      binary: input.binary,
      cwd: folder,
      prompt,
      base: 'HEAD',
      model: input.model,
      effort: input.effort,
      env: cliEnvironment(provider, process.env, access === 'full_access'),
      timeoutMs: TURN_TIMEOUT_MS,
      idleTimeoutMs: IDLE_TIMEOUT_MS,
      interactive: true,
      signal,
      fileEdits: access !== 'full_access',
      fullAccess: access === 'full_access',
      stagePatch: false,
      onEvent: (event) => {
        if (event.kind === 'step')
          note(event.name, event.name, event.detail, event.ok ? 'ok' : 'error')
      },
      git: (args) => localGit(folder, args, signal),
      unrecognised: (message) => new Error(message),
    })
    if (signal.aborted) {
      turn.state = 'cancelled'
      return
    }
    turn.state = 'succeeded'
    turn.summary = result.text.trim() || 'Updated files in this folder.'
    turn.patch = null
  } catch (error) {
    if (signal.aborted) {
      turn.state = 'cancelled'
      return
    }
    const unavailable = error instanceof ProviderUnavailableError ? error.message : null
    turn.state = 'failed'
    turn.error = unavailable ?? (error instanceof Error ? error.message : 'The turn failed.')
  }
}
