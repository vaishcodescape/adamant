import { dirname } from 'node:path'
import { HEAL_PROVIDERS, type HealProvider } from '@adamant/contract'
import { findCli } from '../agent/providers/cli.ts'
import { createMemoryLimitStore } from '../agent/providers/limits.ts'
import { providerReach } from '../agent/providers/reach.ts'
import { attachmentStore } from './attachments.ts'
import { CliAgentHarness, RoutedAgentHarness } from './cli-harness.ts'
import { type AgentHarness } from './contract.ts'
import { DeepAgentsHarness } from './deep-harness.ts'
import { openRouterHarness } from './openrouter.ts'

/**
 * The harnesses a task may name. `deepagents` (the default) runs the host's own agent loop on the
 * first provider with a model API key here, then the providers' CLIs. `codex`, `claude` and
 * `cursor` run that provider's CLI on its own login (or, without the CLI, its model API), and
 * move on to the others when it is limited or cannot run. A provider that cannot run here at all
 * is not registered, so a task naming it fails with that rather than quietly running elsewhere.
 */
export function defaultTaskHarnesses(
  workspaceRoot: string,
  env: NodeJS.ProcessEnv = process.env,
  find: (provider: HealProvider, env: NodeJS.ProcessEnv) => string | null = findCli,
): Map<string, AgentHarness> {
  const limits = createMemoryLimitStore()
  const viaApi = new Map<HealProvider, AgentHarness>()
  const own = new Map<HealProvider, AgentHarness>()
  for (const provider of HEAL_PROVIDERS) {
    if (providerReach(provider, env, find).transport === 'api') {
      viaApi.set(provider, new DeepAgentsHarness({ workspaceRoot, provider }))
    }
    const binary = find(provider, env)
    const runner =
      binary === null
        ? viaApi.get(provider)
        : new CliAgentHarness(provider, {
            workspaceRoot,
            env,
            binary,
            // The task worktrees and the attachment store sit side by side in the host's directory.
            attachmentStore: attachmentStore(dirname(workspaceRoot)),
          })
    if (runner !== undefined) own.set(provider, runner)
  }

  const harnesses = new Map<string, AgentHarness>()
  const steps = (first: readonly HealProvider[], runners: Map<HealProvider, AgentHarness>) =>
    first.flatMap((provider) => {
      const harness = runners.get(provider)
      return harness === undefined ? [] : [{ provider, harness }]
    })

  const deepSteps = [
    ...steps(HEAL_PROVIDERS, viaApi),
    ...steps(
      HEAL_PROVIDERS.filter((provider) => !viaApi.has(provider)),
      own,
    ),
  ]
  // With nothing runnable the plain harness stays, so a task says which credential is missing.
  harnesses.set(
    'deepagents',
    deepSteps.length === 0
      ? new DeepAgentsHarness({ workspaceRoot })
      : new RoutedAgentHarness(deepSteps, limits),
  )
  for (const provider of own.keys()) {
    const order = [provider, ...HEAL_PROVIDERS.filter((other) => other !== provider)]
    harnesses.set(provider, new RoutedAgentHarness(steps(order, own), limits))
  }
  const openRouter = openRouterHarness(workspaceRoot, env)
  if (openRouter) harnesses.set('openrouter', openRouter)
  return harnesses
}
