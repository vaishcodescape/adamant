import { type AgentHarness } from './contract.ts'
import { DeepAgentsHarness } from './deep-harness.ts'

const BASE_URL = 'https://openrouter.ai/api/v1'
const MODEL_ID = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._:-]*$/i

/** OpenRouter tasks use their own credential and do not enter the Codex fallback route. */
export function openRouterHarness(
  workspaceRoot: string,
  env: NodeJS.ProcessEnv,
): AgentHarness | undefined {
  const apiKey = env.OPENROUTER_API_KEY?.trim()
  const model = env.ADAMANT_OPENROUTER_MODEL?.trim()
  if (!apiKey && !model) return undefined

  let harness: Promise<AgentHarness> | undefined
  return {
    async execute(context) {
      if (!apiKey) throw new Error('Set OPENROUTER_API_KEY to run an OpenRouter task.')
      if (!model || !MODEL_ID.test(model)) {
        throw new Error('Set ADAMANT_OPENROUTER_MODEL to an OpenRouter provider/model ID.')
      }
      context.signal.throwIfAborted()
      harness ??= import('@langchain/openai').then(
        ({ ChatOpenAI }) =>
          new DeepAgentsHarness({
            workspaceRoot,
            model: new ChatOpenAI({
              apiKey,
              model,
              configuration: { baseURL: BASE_URL },
              useResponsesApi: false,
              streamUsage: false,
              maxRetries: 0,
            }),
          }),
      )
      return (await harness).execute(context)
    },
  }
}
