import { createHash } from 'node:crypto'
import { type BaseChatModel } from '@langchain/core/language_models/chat_models'
import { type ProviderAdapter } from '../adapter.ts'
import {
  OPENROUTER_BASE_URL,
  OPENROUTER_MODEL_ID,
  openRouterModels,
} from '../../../shared/openrouter.ts'

const unavailable = (): never => {
  throw new Error('OpenRouter uses an API key, not a CLI.')
}
const clients = new Map<string, Promise<BaseChatModel>>()

function modelId(model: string | undefined, env: NodeJS.ProcessEnv): string {
  const value = model && model !== 'default' ? model : env.ADAMANT_OPENROUTER_MODEL
  if (!value || !OPENROUTER_MODEL_ID.test(value))
    throw new Error('Choose an OpenRouter model in the model picker.')
  return value
}

export const openrouter: ProviderAdapter = {
  id: 'openrouter',
  cli: {
    loginEnv: [],
    signIn: 'Add an OpenRouter API key in Settings › Providers.',
    invocation: unavailable,
    readReply: unavailable,
    readEvent: () => [],
  },
  cliAccess: {
    via: 'OpenRouter API',
    missing: 'Add an OpenRouter API key in Settings › Providers.',
  },
  models: async ({ env }) =>
    !env.OPENROUTER_API_KEY?.trim()
      ? []
      : openRouterModels(env.OPENROUTER_API_KEY)
          .then((models) => models.slice(0, 100))
          .catch(() => []),
  api: {
    via: (env) => (env.OPENROUTER_API_KEY?.trim() ? 'OPENROUTER_API_KEY' : null),
    endpoint: (explicit, env) => {
      const apiKey = (explicit ?? env.OPENROUTER_API_KEY)?.trim()
      if (!apiKey) throw new Error('Add an OpenRouter API key in Settings › Providers.')
      return { apiKey, baseURL: OPENROUTER_BASE_URL, responses: false }
    },
    modelId,
    async chatModel(options, env) {
      const apiKey = (options.apiKey ?? env.OPENROUTER_API_KEY)?.trim()
      if (!apiKey) throw new Error('Add an OpenRouter API key in Settings › Providers.')
      const model = modelId(options.model, env)
      const identity = createHash('sha256')
        .update(JSON.stringify([apiKey, model, options.effort]))
        .digest('hex')
      const cached = clients.get(identity)
      if (cached) return cached
      const pending = import('@langchain/openai').then(
        ({ ChatOpenAI }) =>
          new ChatOpenAI({
            apiKey,
            model,
            configuration: {
              baseURL: OPENROUTER_BASE_URL,
              defaultHeaders: { 'X-OpenRouter-Title': 'Adamant' },
            },
            useResponsesApi: false,
            streamUsage: false,
            maxRetries: 0,
            timeout: 300000,
            ...(options.effort ? { modelKwargs: { reasoning: { effort: options.effort } } } : {}),
          }),
      )
      clients.set(identity, pending)
      // Keep the cache bounded when accounts or models change repeatedly.
      if (clients.size > 32) {
        const first = clients.keys().next().value
        if (first) clients.delete(first)
      }
      try {
        return await pending
      } catch (error) {
        clients.delete(identity)
        throw error
      }
    },
  },
}
