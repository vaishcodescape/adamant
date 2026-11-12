import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import {
  HEAL_PROVIDERS,
  HealEffortSchema,
  HealModelIdSchema,
  type HealModelOption,
  type HealProvider,
  type HealProviderCatalog,
} from '@adamant/contract'
import { cliEnvironment, runCli, type CliRunner } from './providers/cli.ts'
import { type ProviderLimitStore } from './providers/limits.ts'
import { providerReach } from './providers/reach.ts'

const Cache = z.object({
  models: z
    .array(
      z.object({
        slug: HealModelIdSchema,
        display_name: z.string().min(1).max(200),
        visibility: z.string(),
        supported_reasoning_levels: z.array(z.object({ effort: z.string() })).default([]),
      }),
    )
    .max(100),
})

const ALL_EFFORTS: HealModelOption['efforts'] = ['low', 'medium', 'high', 'xhigh']

/** Pinned model ids, which both the Messages API and Claude Code's `--model` take. */
export const CLAUDE_HEAL_MODELS: readonly HealModelOption[] = [
  { id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: ALL_EFFORTS },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', efforts: ALL_EFFORTS },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5', efforts: ALL_EFFORTS },
]
export const DEFAULT_CLAUDE_HEAL_MODEL = 'claude-opus-5-5'

/**
 * Every provider a heal can run on, with its models, how this machine would run it and why it
 * cannot when it cannot. Reads only public model metadata; credentials and CLI configuration
 * never leave the host. `limitedUntil` is a usage limit a worker hit and is waiting out.
 */
export async function readHealCatalog(
  env = process.env,
  options: {
    limits?: ProviderLimitStore
    now?: Date
    runner?: CliRunner
    find?: (provider: HealProvider, env: NodeJS.ProcessEnv) => string | null
  } = {},
): Promise<HealProviderCatalog[]> {
  // Advisory here: a limit that cannot be read must not hide the providers themselves.
  const limited: Map<HealProvider, Date> = options.limits
    ? await options.limits.active(options.now ?? new Date()).catch(() => new Map())
    : new Map()
  return Promise.all(
    HEAL_PROVIDERS.map(async (provider): Promise<HealProviderCatalog> => {
      const reach = providerReach(provider, env, options.find)
      const models =
        provider === 'codex'
          ? await readCodexModels(env)
          : provider === 'claude'
            ? [...CLAUDE_HEAL_MODELS]
            : reach.transport === 'cli' && reach.binary !== null
              ? await readCursorModels(reach.binary, env, options.runner ?? runCli)
              : []
      const until = limited.get(provider)
      return {
        provider,
        available: reach.transport !== null,
        ...(reach.transport === null
          ? { reason: reach.reason }
          : { transport: reach.transport, via: reach.via }),
        ...(until === undefined ? {} : { limitedUntil: until.toISOString() }),
        models,
      }
    }),
  )
}

const CURSOR_MODELS_TTL_MS = 10 * 60_000
// eslint-disable-next-line no-control-regex -- stripping them is the point
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g
const cursorModelCache = new Map<string, { at: number; models: HealModelOption[] }>()

/**
 * `cursor-agent models` prints `id - Display name (current, default)` under "Available models".
 * Cursor offers models from many vendors; effort is part of a model's id there, not a setting.
 */
export function parseCursorModels(output: string): HealModelOption[] {
  const lines = output.replace(ANSI, '').split(/\r?\n/)
  const start = lines.findIndex((line) => line.trim() === 'Available models')
  if (start < 0) return []
  const models: HealModelOption[] = []
  for (const raw of lines.slice(start + 1, start + 200)) {
    const line = raw.trim()
    if (line.length === 0) continue
    if (line.startsWith('Tip:')) break
    const match =
      /^(\S+)(?:\s+-\s+(.+?))?(?:\s+\((?:current|default)(?:,\s*(?:current|default))?\))?$/.exec(
        line,
      )
    const id = HealModelIdSchema.safeParse(match?.[1])
    if (!id.success || id.data === 'default') continue
    models.push({ id: id.data, label: match?.[2]?.trim() || id.data, efforts: [] })
  }
  return models.slice(0, 100)
}

async function readCursorModels(
  binary: string,
  env: NodeJS.ProcessEnv,
  runner: CliRunner,
): Promise<HealModelOption[]> {
  const cached = cursorModelCache.get(binary)
  if (cached && Date.now() - cached.at < CURSOR_MODELS_TTL_MS) return cached.models
  let models: HealModelOption[] = []
  try {
    const outcome = await runner({
      binary,
      args: ['models'],
      cwd: env.HOME ?? process.cwd(),
      env: cliEnvironment('cursor', env),
      stdin: null,
      timeoutMs: 15_000,
    })
    if (outcome.code === 0) models = parseCursorModels(outcome.stdout)
  } catch {
    // The CLI's own default still runs a heal; the list is a convenience.
  }
  cursorModelCache.set(binary, { at: Date.now(), models })
  return models
}

async function readCodexModels(env: NodeJS.ProcessEnv): Promise<HealModelOption[]> {
  const models = new Map<string, HealModelOption>()
  const configured = [env.OPENAI_MODEL, ...(env.ADAMANT_HEAL_MODELS ?? '').split(',')]
  for (const candidate of configured) {
    const id = HealModelIdSchema.safeParse(candidate)
    if (id.success) models.set(id.data, { id: id.data, label: id.data, efforts: ALL_EFFORTS })
  }
  const file = join(env.CODEX_HOME || join(homedir(), '.codex'), 'models_cache.json')
  try {
    if ((await stat(file)).size <= 2_000_000) {
      const cache = Cache.parse(JSON.parse(await readFile(file, 'utf8')))
      for (const model of cache.models) {
        if (model.visibility !== 'list') continue
        const efforts = model.supported_reasoning_levels.flatMap(({ effort }) => {
          const parsed = HealEffortSchema.safeParse(effort)
          return parsed.success ? [parsed.data] : []
        })
        models.set(model.slug, {
          id: model.slug,
          label: model.display_name,
          efforts: [...new Set(efforts)],
        })
      }
    }
  } catch {
    // A missing or stale CLI cache must not prevent using the configured worker default.
  }
  return [...models.values()].slice(0, 100)
}
