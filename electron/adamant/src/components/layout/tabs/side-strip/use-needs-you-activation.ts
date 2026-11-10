// Ported from traycer clients/gui-app/src/components/layout/tabs/side-strip/use-needs-you-activation.ts
// (MIT). Traycer activates the prompt's notification, which opens the chat on its pending card;
// a heal that needs the person is opened as its tab.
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
