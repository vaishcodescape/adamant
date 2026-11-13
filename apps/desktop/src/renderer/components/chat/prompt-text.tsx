import { type ReactNode } from 'react'
import { SlashCommandChip } from '@/components/home/composer/slash-command-chip'
import { useSlashCommandsQuery } from '@/hooks/api/use-slash-commands'
import { commandInPrompt } from '@/lib/composer/slash-commands'
import { activeProviderId } from '@/lib/providers/provider-enablement'
import { useComposerStore } from '@/stores/composer/composer-store'
import { useProviderSettingsStore } from '@/stores/providers/provider-settings-store'

/**
 * A prompt as the person wrote it: a skill or command it started with as a chip, then the
 * request. Main expanded the skill into its instructions when it was sent; those stay out of the
 * conversation, and the chip's tooltip says what the skill is. A prompt whose `/name` is not a
 * known skill (a CLI's built-in command, say) shows as typed.
 */
export function PromptText(props: {
  readonly text: string
  /** The folder the prompt ran or will run in, whose skills it may name; null for the user's own. */
  readonly folderPath: string | null
}): ReactNode {
  const chosenProvider = useComposerStore((state) => state.provider)
  const disabledProviderIds = useProviderSettingsStore((state) => state.disabledProviderIds)
  const provider = activeProviderId(chosenProvider, disabledProviderIds)
  const startsWithCommand = props.text.trimStart().startsWith('/')
  const catalog = useSlashCommandsQuery(props.folderPath, provider, startsWithCommand)
  const attached = startsWithCommand ? commandInPrompt(props.text, catalog.data ?? []) : null
  if (attached === null) return props.text
  return (
    <>
      <SlashCommandChip command={attached.command} className="mr-1.5" />
      {attached.rest}
    </>
  )
}
