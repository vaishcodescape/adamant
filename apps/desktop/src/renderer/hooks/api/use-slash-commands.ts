import { useQuery } from '@tanstack/react-query'
import { type ProviderId, type SlashCommand } from '@adamant/desktop-contract'
import { desktopBridge } from '@/lib/api/data-client'
import { queryKeys } from '@/lib/query-keys'

const NONE: SlashCommand[] = []

/**
 * The skills and custom commands `/` can start, for this provider in this folder. Read only while
 * the menu is open; main reads the CLIs' folders and keeps its answer a few seconds, so typing
 * through the menu costs one read. Outside the desktop app there are none.
 */
export function useSlashCommandsQuery(
  folderPath: string | null,
  provider: ProviderId,
  enabled: boolean,
) {
  return useQuery<SlashCommand[]>({
    queryKey: queryKeys.slashCommands(provider, folderPath),
    queryFn: async () =>
      (await desktopBridge()?.listSlashCommands({ folderPath, provider })) ?? NONE,
    enabled,
    staleTime: 10_000,
    retry: false,
  })
}
