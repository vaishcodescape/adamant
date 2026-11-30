import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execute = promisify(execFile)

const cached = new Map<string, readonly string[]>()

/** Names of `filter=` drivers declared in attributes or git config. */
export function filterNamesIn(text: string): string[] {
  const names = new Set<string>()
  for (const match of text.matchAll(/(?:^|[\s])filter=([A-Za-z0-9_.-]+)/g)) {
    if (match[1]) names.add(match[1])
  }
  for (const match of text.matchAll(/^filter\.([A-Za-z0-9_.-]+)\./gm)) {
    if (match[1]) names.add(match[1])
  }
  return [...names].sort()
}

/** `-c` overrides that turn every named filter into a no-op, including a required one. */
export function filterConfigArgs(names: readonly string[]): string[] {
  const args: string[] = []
  for (const name of names) {
    args.push(
      '-c',
      `filter.${name}.smudge=`,
      '-c',
      `filter.${name}.clean=`,
      '-c',
      `filter.${name}.process=`,
      '-c',
      `filter.${name}.required=false`,
    )
  }
  return args
}

function aborted(): Error {
  const error = new Error('The run was aborted')
  error.name = 'AbortError'
  return error
}

function isAbort(error: unknown, signal?: AbortSignal): boolean {
  return signal?.aborted === true || (error instanceof Error && error.name === 'AbortError')
}

/**
 * Checkout and diff must not run repository filter programs. The names come from the commit's
 * attributes and from git config, then each driver is forced empty for this command.
 */
export async function disabledFilterArgs(
  cwd: string,
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<readonly string[]> {
  const known = cached.get(cwd)
  if (known) return known
  if (signal?.aborted) throw aborted()
  const pieces: string[] = []
  const probe = async (args: readonly string[]): Promise<void> => {
    try {
      const { stdout } = await execute(
        'git',
        ['-c', 'core.hooksPath=', '-c', 'core.fsmonitor=false', ...args],
        {
          cwd,
          env,
          timeout: 30_000,
          maxBuffer: 1024 * 1024,
          ...(signal ? { signal } : {}),
        },
      )
      pieces.push(stdout)
    } catch (error) {
      if (isAbort(error, signal)) throw error
    }
  }
  await probe(['config', '--get-regexp', '^filter\\.'])
  await probe([
    'grep',
    '-I',
    '-h',
    '-e',
    'filter=',
    'HEAD',
    '--',
    '*.gitattributes',
    '.gitattributes',
  ])
  const args = filterConfigArgs(filterNamesIn(pieces.join('\n')))
  cached.set(cwd, args)
  return args
}
