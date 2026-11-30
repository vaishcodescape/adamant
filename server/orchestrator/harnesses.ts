import { dirname } from 'node:path'
import { HEAL_PROVIDERS, type HealProvider } from '@adamant/contract'
import { findCli } from '../agent/providers/cli.ts'
import { createMemoryLimitStore, ProviderUnavailableError } from '../agent/providers/limits.ts'
import { attachmentStore } from './attachments.ts'
import { CliAgentHarness, RoutedAgentHarness } from './cli-harness.ts'
import { type AgentHarness } from './contract.ts'
import { openRouterHarness } from './openrouter.ts'

/**
 * The harnesses a task may name. On this desktop host a task uses the provider's installed CLI
 * and the login that CLI already has. A model API key is not a substitute: a missing CLI is left
 * unregistered so the task says how to install or sign in, instead of billing a key. OpenRouter
 * is the exception, because it has no CLI.
 */
export function defaultTaskHarnesses(
  workspaceRoot: string,
  env: NodeJS.ProcessEnv = process.env,
  find: (provider: HealProvider, env: NodeJS.ProcessEnv) => string | null = findCli,
): Map<string, AgentHarness> {
  const limits = createMemoryLimitStore()
  const own = new Map<HealProvider, AgentHarness>()
  for (const provider of HEAL_PROVIDERS) {
    if (provider === 'openrouter') continue
    const binary = find(provider, env)
    if (binary === null) continue
    own.set(
      provider,
      new CliAgentHarness(provider, {
        workspaceRoot,
        env,
        binary,
        // The task worktrees and the attachment store sit side by side in the host's directory.
        attachmentStore: attachmentStore(dirname(workspaceRoot)),
      }),
    )
  }

  const harnesses = new Map<string, AgentHarness>()
  const steps = (first: readonly HealProvider[], runners: Map<HealProvider, AgentHarness>) =>
    first.flatMap((provider) => {
      const harness = runners.get(provider)
      return harness === undefined ? [] : [{ provider, harness }]
    })

  const deepSteps = steps(HEAL_PROVIDERS, own)
  // No installed CLI: say so. An API key in the environment is not a desktop subscription.
  const missingCli: AgentHarness = {
    execute() {
      return Promise.reject(
        new ProviderUnavailableError(
          'codex',
          'Install the Codex, Claude, or Cursor CLI and sign in with it. Agent tasks on this machine do not use an API key.',
          { reasonCode: 'not_installed' },
        ),
      )
    },
  }
  harnesses.set(
    'deepagents',
    deepSteps.length === 0 ? missingCli : new RoutedAgentHarness(deepSteps, limits),
  )
  for (const provider of own.keys()) {
    const order = [provider, ...HEAL_PROVIDERS.filter((other) => other !== provider)]
    harnesses.set(provider, new RoutedAgentHarness(steps(order, own), limits))
  }
  harnesses.set('openrouter', openRouterHarness(workspaceRoot, env))
  return harnesses
}
