import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import {
  HealEffortSchema,
  HealModelIdSchema,
  type HealModelOption,
  type HealProviderCatalog,
} from '@adamant/contract'
import { modelEndpoint } from './codex-subscription.ts'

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

/** Heals call the Messages API directly, so these are API model ids, not Claude Code aliases. */
export const CLAUDE_HEAL_MODELS: readonly HealModelOption[] = [
  { id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: ALL_EFFORTS },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', efforts: ALL_EFFORTS },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5', efforts: ALL_EFFORTS },
]
export const DEFAULT_CLAUDE_HEAL_MODEL = 'claude-opus-5-5'

/** Read only public model metadata. Credentials and CLI configuration never leave the host. */
export async function readHealCatalog(env = process.env): Promise<HealProviderCatalog[]> {
  return [await readCodexCatalog(env), readClaudeCatalog(env)]
}

function readClaudeCatalog(env: NodeJS.ProcessEnv): HealProviderCatalog {
  // The Claude Code login is not an API credential; heals need a key in the host environment.
  const available = Boolean(env.ANTHROPIC_API_KEY?.trim())
  return {
    provider: 'claude',
    available,
    ...(available
      ? {}
      : { reason: 'Set ANTHROPIC_API_KEY in the environment Adamant starts from.' }),
    models: [...CLAUDE_HEAL_MODELS],
  }
}

async function readCodexCatalog(env: NodeJS.ProcessEnv): Promise<HealProviderCatalog> {
  let available = true
  try {
    modelEndpoint(undefined, env)
  } catch {
    available = false
  }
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
  return {
    provider: 'codex',
    available,
    ...(available
      ? {}
      : { reason: 'Sign in with the Codex CLI, or set OPENAI_API_KEY, to heal with Codex.' }),
    models: [...models.values()].slice(0, 100),
  }
}
