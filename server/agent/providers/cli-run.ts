import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { type HealEffort, type HealProvider } from '@adamant/contract'
import {
  clearAttachments,
  placeAttachments,
  type TurnAttachments,
} from '../../orchestrator/attachments.ts'
import { redactText } from '../recorder.ts'
import { runCli, type CliMcpServer, type CliNetwork, type CliRunner } from './cli.ts'
import { type CliEvent } from './cli-events.ts'
import {
  cliEnvironment,
  cliInvocation,
  createCliEventReader,
  providerAdapter,
  readCliReply,
} from './registry.ts'
import { classifyProviderError, ProviderUnavailableError } from './limits.ts'
import { recordUsage, type CliUsage } from './usage-ledger.ts'

export interface CliRun {
  readonly provider: HealProvider
  readonly binary: string
  /** The checkout the CLI works in. Its diff against `base` is what it changed. */
  readonly cwd: string
  readonly prompt: string
  readonly base: string
  readonly model?: string | undefined
  readonly effort?: HealEffort | undefined
  readonly env: NodeJS.ProcessEnv
  readonly timeoutMs: number
  /** Stopped sooner when the CLI prints nothing for this long. */
  readonly idleTimeoutMs?: number | undefined
  /** A person is waiting on this turn: it runs at normal priority, not below it. */
  readonly interactive?: boolean | undefined
  readonly signal?: AbortSignal | undefined
  readonly runner?: CliRunner | undefined
  /** Workspace turns let the CLI start sandboxed tools. A heal leaves this unset. */
  readonly commandTools?: boolean
  /** Write files without a shell. See `CliInvocationInput.fileEdits`. */
  readonly fileEdits?: boolean
  /** What a sandboxed turn's tools may reach. A full-access turn leaves this unset. */
  readonly network?: CliNetwork | undefined
  /** The user gave this turn full access: the CLI runs outside its sandbox. */
  readonly fullAccess?: boolean
  /** App tools for this turn. The token is already on `env` under each server's `tokenEnv`. */
  readonly mcpServers?: readonly CliMcpServer[] | undefined
  /** Continue a session this CLI reported, so a follow-up keeps what it already read. */
  readonly resume?: string | undefined
  /**
   * Files the person attached to the prompt. They are copied into `cwd` for the run and taken out
   * before the diff is read. A heal leaves this unset.
   */
  readonly attachments?: TurnAttachments | undefined
  /** Each step, plan update and session id as the CLI reports it. */
  readonly onEvent?: ((event: CliEvent) => void) | undefined
  /**
   * Stage the checkout and return `git diff --cached`. A workspace turn leaves this false so the
   * user's index is not rewritten; the files are already on disk.
   */
  readonly stagePatch?: boolean
  /** Git in `cwd`, with whatever hardening and cancellation the caller wants. */
  readonly git: (args: readonly string[]) => Promise<string>
  /** What a failure this provider's error table does not know becomes. */
  readonly unrecognised: (message: string) => Error
}

export interface CliRunResult {
  readonly text: string
  readonly patch: string
  /** The session to resume for a follow-up, when the CLI reported one. */
  readonly sessionId: string | null
  /** The tokens the run reported spending, when its CLI reports them. */
  readonly usage: CliUsage | null
}

/**
 * One run of a provider's CLI in a checkout, whatever the work is: the same invocation, reply
 * reading, error classification and diff for a heal's repair and for an agent task. The caller
 * brings the checkout, the prompt and what to do with the answer.
 */
export async function runProviderCli(run: CliRun): Promise<CliRunResult> {
  const { provider, cwd } = run
  const { requiredEnv, signIn } = providerAdapter(provider).cli
  // Checked per run: the desktop app hands the key to a host that is already running.
  if (requiredEnv !== undefined && !run.env[requiredEnv]) {
    throw new ProviderUnavailableError(provider, signIn)
  }
  const files = (
    providerAdapter(provider).cli.checkoutFiles?.({
      commandTools: run.commandTools === true,
      ...(run.fullAccess === true ? { fullAccess: true } : {}),
      ...(run.mcpServers === undefined ? {} : { mcpServers: run.mcpServers }),
    }) ?? []
  ).map((file) => ({
    path: join(cwd, file.path),
    content: file.content,
  }))
  // A workspace turn runs in the user's folder, so a permissions file it replaces is put back.
  const previous = await Promise.all(
    files.map(async (file) => ({
      path: file.path,
      content: await readFile(file.path, 'utf8').catch(() => null),
    })),
  )
  const restoreCheckoutFiles = async () => {
    for (const file of previous) {
      if (file.content === null) await rm(file.path, { force: true })
      else await writeFile(file.path, file.content)
    }
  }
  for (const file of files) {
    await mkdir(dirname(file.path), { recursive: true })
    await writeFile(file.path, file.content)
  }
  const attached = run.attachments === undefined ? 0 : await placeAttachments(run.attachments, cwd)
  const scratch = await mkdtemp(join(tmpdir(), 'adamant-cli-'))
  const lastMessageFile = join(scratch, 'last-message.txt')
  let sessionId: string | null = null
  let usage: CliUsage | null = null
  const readUsage = providerAdapter(provider).cli.readUsage
  const read = createCliEventReader(provider, cwd)
  const onLine = (line: string): void => {
    if (readUsage !== undefined && line.includes('"usage"')) {
      try {
        const event: unknown = JSON.parse(line)
        if (typeof event === 'object' && event !== null && !Array.isArray(event))
          usage = readUsage(event as Record<string, unknown>) ?? usage
      } catch {
        // Not an event line; the reader below skips it too.
      }
    }
    for (const event of read(line)) {
      if (event.kind === 'session') sessionId = event.id
      run.onEvent?.(event)
    }
  }
  try {
    const invocation = cliInvocation(provider, {
      prompt: run.prompt,
      model: run.model,
      effort: run.effort,
      lastMessageFile,
      ...(run.commandTools ? { commandTools: true, network: run.network } : {}),
      ...(run.fileEdits === true ? { fileEdits: true } : {}),
      ...(run.fullAccess === true ? { fullAccess: true } : {}),
      ...(run.mcpServers === undefined ? {} : { mcpServers: run.mcpServers }),
      ...(run.resume === undefined ? {} : { resume: run.resume }),
    })
    const outcome = await (run.runner ?? runCli)({
      binary: run.binary,
      args: invocation.args,
      cwd,
      env: cliEnvironment(provider, run.env, run.fullAccess === true),
      stdin: invocation.stdin,
      ...(run.signal ? { signal: run.signal } : {}),
      timeoutMs: run.timeoutMs,
      ...(run.idleTimeoutMs === undefined ? {} : { idleTimeoutMs: run.idleTimeoutMs }),
      ...(run.interactive === true ? { foreground: true } : {}),
      onLine,
    })
    await restoreCheckoutFiles()
    if (attached > 0) await clearAttachments(cwd)
    const reply = readCliReply(
      provider,
      outcome,
      await readFile(lastMessageFile, 'utf8').catch(() => null),
    )
    if (reply.error !== null) {
      const known = classifyProviderError(provider, new Error(reply.error))
      // A missing login is something only the person can fix; say how, in their terms.
      if (known instanceof ProviderUnavailableError)
        throw new ProviderUnavailableError(
          provider,
          `${known.message} ${providerAdapter(provider).cli.signIn}`,
          { reasonCode: known.reasonCode, cause: known },
        )
      throw known ?? run.unrecognised(reply.error)
    }
    const patch =
      run.stagePatch === false
        ? ''
        : await (async () => {
            await run.git(['add', '-A'])
            return run.git(['diff', '--cached', '--no-color', '--no-ext-diff', run.base])
          })()
    // Set from the line callback, which the compiler cannot see run.
    return { text: reply.text, patch, sessionId, usage: usage as CliUsage | null }
  } finally {
    // A failed run still spent what it reported.
    // Set from the line callback, which the compiler cannot see run.
    const spent = usage as CliUsage | null
    if (spent !== null)
      await recordUsage(run.env, { at: Date.now(), provider, model: run.model || 'auto', ...spent })
    // Also on an abort, which never reaches the removal above.
    await restoreCheckoutFiles()
    if (attached > 0) await clearAttachments(cwd)
    await rm(scratch, { recursive: true, force: true })
  }
}

/** A failure the provider's own error table does not know, said with the output redacted. */
export function redacted(message: string, max: number): string {
  return redactText(message).slice(0, max)
}
