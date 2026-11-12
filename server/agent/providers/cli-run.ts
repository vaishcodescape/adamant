import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { type HealEffort, type HealProvider } from '@adamant/contract'
import { redactText } from '../recorder.ts'
import {
  CLI_ADAPTERS,
  cliEnvironment,
  cliInvocation,
  readCliReply,
  runCli,
  type CliRunner,
} from './cli.ts'
import { classifyProviderError } from './limits.ts'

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
  readonly signal?: AbortSignal | undefined
  readonly runner?: CliRunner | undefined
  /** Git in `cwd`, with whatever hardening and cancellation the caller wants. */
  readonly git: (args: readonly string[]) => Promise<string>
  /** What a failure this provider's error table does not know becomes. */
  readonly unrecognised: (message: string) => Error
}

/**
 * One run of a provider's CLI in a checkout, whatever the work is: the same invocation, reply
 * reading, error classification and diff for a heal's repair and for an agent task. The caller
 * brings the checkout, the prompt and what to do with the answer.
 */
export async function runProviderCli(run: CliRun): Promise<{ text: string; patch: string }> {
  const { provider, cwd } = run
  const files = (CLI_ADAPTERS[provider].checkoutFiles ?? []).map((file) => ({
    path: join(cwd, file.path),
    content: file.content,
  }))
  for (const file of files) {
    await mkdir(dirname(file.path), { recursive: true })
    await writeFile(file.path, file.content)
  }
  const scratch = await mkdtemp(join(tmpdir(), 'adamant-cli-'))
  const lastMessageFile = join(scratch, 'last-message.txt')
  try {
    const invocation = cliInvocation(provider, {
      prompt: run.prompt,
      model: run.model,
      effort: run.effort,
      lastMessageFile,
    })
    const outcome = await (run.runner ?? runCli)({
      binary: run.binary,
      args: invocation.args,
      cwd,
      env: cliEnvironment(provider, run.env),
      stdin: invocation.stdin,
      ...(run.signal ? { signal: run.signal } : {}),
      timeoutMs: run.timeoutMs,
    })
    const reply = readCliReply(
      provider,
      outcome,
      await readFile(lastMessageFile, 'utf8').catch(() => null),
    )
    if (reply.error !== null) {
      throw classifyProviderError(provider, new Error(reply.error)) ?? run.unrecognised(reply.error)
    }
    for (const file of files) await rm(file.path, { force: true })
    await run.git(['add', '-A'])
    const patch = await run.git(['diff', '--cached', '--no-color', '--no-ext-diff', run.base])
    return { text: reply.text, patch }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

/** A failure the provider's own error table does not know, said with the output redacted. */
export function redacted(message: string, max: number): string {
  return redactText(message).slice(0, max)
}
