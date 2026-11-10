import { useQuery } from '@tanstack/react-query'
import {
  type ApiHealth,
  type AppInfo,
  type DetectedProvider,
  type LogTail,
  type ResourceUsage,
} from '@adamant/shared'
import { desktopBridge } from '@/lib/api/data-client'
import { queryKeys } from '@/lib/query-keys'

function requireBridge() {
  const bridge = desktopBridge()
  if (!bridge) throw new Error('This runs in the desktop app.')
  return bridge
}

export function useAppInfoQuery() {
  return useQuery<AppInfo>({
    queryKey: queryKeys.appInfo(),
    queryFn: () => requireBridge().getAppInfo(),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  })
}

/** GET /health through main, re-asked every 30s so the status bar notices an API going away. */
export function useApiHealthQuery() {
  return useQuery<ApiHealth>({
    queryKey: queryKeys.apiHealth(),
    queryFn: () => requireBridge().checkApiHealth(),
    refetchInterval: 30_000,
    staleTime: 10_000,
    retry: false,
  })
}

/** CPU, memory and process count of the desktop app itself, while the window is visible. */
export function useResourceUsageQuery() {
  return useQuery<ResourceUsage>({
    queryKey: queryKeys.resourceUsage(),
    queryFn: () => requireBridge().getResourceUsage(),
    refetchInterval: 3_000,
    refetchIntervalInBackground: false,
    staleTime: 2_000,
    retry: false,
  })
}

export function useLogTailQuery() {
  return useQuery<LogTail>({
    queryKey: queryKeys.logTail(),
    queryFn: () => requireBridge().getLogTail(),
    staleTime: 0,
    retry: false,
  })
}

/** Which coding-agent CLIs are on this machine. */
export function useDetectedProvidersQuery() {
  return useQuery<DetectedProvider[]>({
    queryKey: queryKeys.detectedProviders(),
    queryFn: () => requireBridge().detectProviders(),
    staleTime: 60_000,
    retry: false,
  })
}
