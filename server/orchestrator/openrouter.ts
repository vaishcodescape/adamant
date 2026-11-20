import { type AgentHarness } from './contract.ts'
import { DeepAgentsHarness } from './deep-harness.ts'
import { apiAdapter } from '../agent/providers/registry.ts'

/** Explicit OpenRouter tasks never silently spend another provider's credits. */
export function openRouterHarness(workspaceRoot: string, env: NodeJS.ProcessEnv): AgentHarness {
  return {
    async execute(context) {
      context.signal.throwIfAborted()
      // Resolve the account at task start; the chosen model survives queuing and retries.
      const model = await apiAdapter('openrouter').chatModel(
        {
          model: context.task.model ?? undefined,
          effort: context.task.effort ?? undefined,
          instructions: '',
        },
        env,
      )
      return new DeepAgentsHarness({ workspaceRoot, model, provider: 'openrouter' }).execute(
        context,
      )
    },
  }
}
