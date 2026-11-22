import { z } from 'zod'
import { HealModelIdSchema, type HealEffort } from '@adamant/contract'

export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1'
export const OPENROUTER_MODEL_ID = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._:/-]*$/i

const KeyInfo = z.object({
  data: z.object({
    label: z.string().optional(),
    usage: z.number().finite().nonnegative(),
    limit: z.number().finite().nonnegative().nullable(),
    limit_remaining: z.number().finite().nullable(),
  }),
})

const Catalog = z.object({
  data: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        description: z.string().optional(),
        supported_parameters: z.array(z.string()).default([]),
      }),
    )
    .max(10000),
})

async function request(
  path: string,
  key: string | undefined,
  fetcher: typeof fetch,
): Promise<unknown> {
  const response = await fetcher(`${OPENROUTER_BASE_URL}${path}`, {
    headers: key ? { Authorization: `Bearer ${key}` } : {},
    signal: AbortSignal.timeout(15000),
    redirect: 'error',
  })
  if (!response.ok) {
    if (response.status === 401 || response.status === 403)
      throw new Error('OpenRouter did not accept that API key.')
    throw new Error('OpenRouter could not answer. Try again later.')
  }
  const body = await response.text()
  if (body.length > 4 * 1024 * 1024) throw new Error('OpenRouter returned too much data.')
  return JSON.parse(body) as unknown
}

/** Checks credentials without starting a model turn or spending model credits. */
export async function checkOpenRouterKey(key: string, fetcher: typeof fetch = fetch) {
  return KeyInfo.parse(await request('/key', key, fetcher)).data
}

/** Only models that can call the repository tools belong in the agent picker. */
export async function openRouterModels(key?: string, fetcher: typeof fetch = fetch) {
  const catalog = Catalog.parse(await request('/models?supported_parameters=tools', key, fetcher))
  return catalog.data
    .flatMap((model) => {
      if (
        !HealModelIdSchema.safeParse(model.id).success ||
        !OPENROUTER_MODEL_ID.test(model.id) ||
        !model.supported_parameters.includes('tools')
      )
        return []
      const efforts: HealEffort[] = model.supported_parameters.some(
        (parameter) => parameter === 'reasoning' || parameter === 'reasoning_effort',
      )
        ? ['low', 'medium', 'high']
        : []
      return [
        {
          id: model.id,
          label: model.name.slice(0, 200),
          description: model.description?.slice(0, 400) ?? '',
          efforts,
        },
      ]
    })
    .sort((a, b) => a.id.localeCompare(b.id))
}
