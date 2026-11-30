import { activeProviderId } from '@/lib/providers/provider-enablement'
import { useComposerStore } from '@/stores/composer/composer-store'
import { type QueuedMessage } from '@/stores/composer/message-queue-store'
import { useProviderSettingsStore } from '@/stores/providers/provider-settings-store'

/** The provider, access, and model a normal send would store on a queued prompt. */
export function queuedAgentSelection(): NonNullable<QueuedMessage['selection']> {
  const choices = useComposerStore.getState()
  const provider = activeProviderId(
    choices.provider,
    useProviderSettingsStore.getState().disabledProviderIds,
  )
  const model = choices.models[provider]
  return {
    provider,
    access: choices.access,
    ...(model === 'default' ? {} : { model }),
  }
}
