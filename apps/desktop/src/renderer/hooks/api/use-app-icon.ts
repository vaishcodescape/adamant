import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { DEFAULT_APP_ICON, type AppIconId } from '@adamant/desktop-contract'
import { desktopBridge } from '@/lib/api/data-client'

const appIconKey = ['app', 'icon'] as const

/** Which app icon is in use. Outside the desktop app there is no Dock to change: the default. */
export function useAppIconQuery() {
  return useQuery<AppIconId>({
    queryKey: appIconKey,
    queryFn: () => desktopBridge()?.getAppIcon() ?? DEFAULT_APP_ICON,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  })
}

export function useAppIconSetMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationKey: ['mutation', 'app', 'set-icon'] as const,
    mutationFn: (id: AppIconId) => {
      const bridge = desktopBridge()
      if (bridge === null) throw new Error('The app icon can be changed in the desktop app.')
      return bridge.setAppIcon(id)
    },
    onSuccess: (id) => queryClient.setQueryData(appIconKey, id),
  })
}
