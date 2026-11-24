import { QueryClient } from '@tanstack/react-query'

const NO_ANSWER = /can't reach its server|took too long|busy or down/i

function serverDidNotAnswer(error: unknown): boolean {
  return error instanceof Error && NO_ANSWER.test(error.message)
}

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
        // One retry for a hiccup, but never against a server that did not answer: a retry would
        // wait out the same timeout again, and every window's queries would do it together.
        retry: (failures, error) => failures < 1 && !serverDidNotAnswer(error),
      },
    },
  })
}

export const queryClient = createAppQueryClient()
