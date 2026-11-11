import { QueryClient } from '@tanstack/react-query'

/**
 * One client for the window. Every answer comes from main over IPC, so there is no network
 * state to react to: nothing refetches on focus or reconnect, and the activity stream is what
 * marks run data stale (`useActivitySubscription`).
 */
export function createAppQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 15_000,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
        retry: 1,
      },
    },
  })
}

export const queryClient = createAppQueryClient()
