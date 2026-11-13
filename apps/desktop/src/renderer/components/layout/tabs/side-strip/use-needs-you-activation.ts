import { useCallback } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { healTabIntent, navigateToTabIntent } from '@/lib/tab-navigation'
import { type NeedsYouItem } from '@/stores/notifications/needs-you-items'

/**
 * Opens a heal that is waiting on the person and has no tab in the strip.
 * Nothing is approved or merged here.
 */
export function useNeedsYouActivation(): (item: NeedsYouItem) => void {
  const navigate = useNavigate()
  return useCallback(
    (item: NeedsYouItem) => {
      navigateToTabIntent(navigate, healTabIntent(item.runId), undefined)
    },
    [navigate],
  )
}
