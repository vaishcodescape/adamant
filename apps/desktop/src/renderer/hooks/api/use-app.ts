import { useEffect } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  type ApiHealth,
  type AppInfo,
  type DetectedProvider,
  type HardwareAcceleration,
  type LogTail,
  type ResourceUsage,
} from '@adamant/desktop-contract'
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

/**
 * Mounted once at the root. When the computer wakes, or its screen unlocks, every query is
 * read again: what the window showed was true before the lid closed, and main has just
 * reconnected the activity stream that would otherwise have told it what changed.
 */
export function useSystemWakeRefresh(): void {
  const queryClient = useQueryClient()
  useEffect(() => {
    const bridge = desktopBridge()
    if (!bridge) return
    return bridge.onSystemWake(() => {
      void queryClient.invalidateQueries()
    })
  }, [queryClient])
}

/** Whether the GPU draws the app. A change is saved for the next launch. */
export function useHardwareAccelerationQuery() {
  return useQuery<HardwareAcceleration>({
    queryKey: queryKeys.hardwareAcceleration(),
    queryFn: () => requireBridge().getHardwareAcceleration(),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  })
}

export function useHardwareAccelerationMutation() {
  const queryClient = useQueryClient()
  return useMutation<HardwareAcceleration, Error, boolean>({
    mutationFn: (enabled) => requireBridge().setHardwareAcceleration(enabled),
    onSuccess: (state) => queryClient.setQueryData(queryKeys.hardwareAcceleration(), state),
  })
}
