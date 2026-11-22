import { useCallback, useEffect, useState } from 'react'
import { type AgentTaskRun } from '@adamant/desktop-contract'
import { bridgeMessage, desktopBridge } from '@/lib/api/data-client'
import { activeProviderId } from '@/lib/providers/provider-enablement'
import { useProviderModels } from '@/hooks/api/use-provider-profiles'
import { effectiveEffort, findModel } from '@/lib/providers/model-catalog'
import { useComposerStore } from '@/stores/composer/composer-store'
import { useProviderSettingsStore } from '@/stores/providers/provider-settings-store'

const POLL_MS = 1500
const START_FAILED = 'The tasks could not be started.'

/**
 * The tasks a confirmed plan started for one message: starting them, and following them while
 * they run. The tasks themselves are the plan the agent proposed, which main kept; this only
 * says go.
 */
export function useAgentTasks(folder: string, messageId: string) {
  const access = useComposerStore((state) => state.access)
  const chosenProvider = useComposerStore((state) => state.provider)
  const disabledProviderIds = useProviderSettingsStore((state) => state.disabledProviderIds)
  const provider = activeProviderId(chosenProvider, disabledProviderIds)
  const model = useComposerStore((state) => state.models[provider])
  const effort = useComposerStore((state) => state.effort)
  const modelList = useProviderModels(provider)
  const chosenEffort = effectiveEffort(findModel(modelList.models, model), effort)
  const [run, setRun] = useState<AgentTaskRun | null>(null)
  const [error, setError] = useState<string | null>(null)
  const running = run?.state === 'running'

  useEffect(() => {
    const bridge = desktopBridge()
    if (!running || bridge === null) return
    let cancelled = false
    const timer = window.setInterval(() => {
      void bridge
        .getAgentTasks(folder, messageId)
        .then((next) => {
          if (!cancelled) setRun(next)
        })
        .catch((reason: unknown) => {
          if (!cancelled) setError(bridgeMessage(reason, START_FAILED))
        })
    }, POLL_MS)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [folder, messageId, running])

  /** Runs the plan, leaving out `skip` (and what waits on it), with a final review if asked. */
  const start = useCallback(
    (skip: readonly string[] = [], review = false): void => {
      const bridge = desktopBridge()
      if (bridge === null) return
      setError(null)
      bridge
        .startAgentTasks({
          folderPath: folder,
          messageId,
          provider,
          access,
          ...(model === 'default' ? {} : { model }),
          ...(provider === 'openrouter' && chosenEffort !== null ? { effort: chosenEffort } : {}),
          skip: [...skip],
          review,
        })
        .then(setRun)
        .catch((reason: unknown) => setError(bridgeMessage(reason, START_FAILED)))
    },
    [access, folder, messageId, provider, model, chosenEffort],
  )

  const stop = useCallback((): void => {
    const bridge = desktopBridge()
    if (bridge === null) return
    bridge
      .cancelAgentTasks(folder, messageId)
      .then(setRun)
      .catch((reason: unknown) => setError(bridgeMessage(reason, START_FAILED)))
  }, [folder, messageId])

  return { run, error, running, start, stop }
}
