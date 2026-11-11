import { useCallback, useEffect, type ReactNode } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { type NotificationActivation } from '@adamant/shared'
import { useSession } from '@/hooks/api/use-auth-status'
import { useNotificationActivation, useNotificationShowMutation } from '@/hooks/api/use-notify'
import { useRepositoriesQuery, useRunsQuery } from '@/hooks/api/use-runs'
import { planHealNotifications, type ObservedHeal } from '@/lib/notifications/heal-notifications'
import { healTabIntent, navigateToTabIntent } from '@/lib/tab-navigation'
import { healTitle } from '@/stores/heals/heal-directory-store'
import { useNotificationSettingsStore } from '@/stores/notifications/notification-settings-store'

/**
 * Raises an operating-system notification when a heal comes to need the person or finishes, and
 * opens the heal when one is clicked. Mount once, inside the router, for the signed-in app.
 *
 * It reads the runs query rather than the heal directory: the query is keyed by session and
 * emptied on sign-out, so a list that has an answer is this session's list, never the last
 * one's. What to raise is decided in `planHealNotifications`; this component only gathers what
 * that needs and shows what it returns.
 */
export function HealNotificationWatcher(): ReactNode {
  const session = useSession()
  const runs = useRunsQuery().data
  const repositoriesQuery = useRepositoriesQuery()
  const repositories = repositoriesQuery.data
  // A heal's title names its repository, so the first reading waits for the repository list
  // to answer (or fail) instead of announcing "repository · 3f2a1bc".
  const repositoriesSettled = !repositoriesQuery.isPending
  const show = useNotificationShowMutation().mutate
  const navigate = useNavigate()
  const scope = session.status === 'signed-in' ? `${session.source}:${session.user.id}` : null

  useEffect(() => {
    if (scope === null || runs === undefined || !repositoriesSettled) return
    const names = new Map(
      (repositories ?? []).map((repository) => [repository.id, repository.name]),
    )
    const heals: ObservedHeal[] = runs.map((run) => ({
      runId: run.id,
      status: run.status,
      title: healTitle(names.get(run.repositoryId) ?? null, run.sourceSha),
    }))
    // Read at the moment of the reading, not from a render: the record must already hold what
    // the last pass announced, and focus is whatever it is now.
    const settings = useNotificationSettingsStore.getState()
    const plan = planHealNotifications({
      scope,
      record: settings.record,
      heals,
      switches: settings.switches,
      suppressed: settings.onlyInBackground && document.hasFocus(),
    })
    // Recorded before anything is shown, so a second pass over the same list raises nothing.
    settings.setRecord(plan.record)
    for (const notification of plan.raise) {
      show({ title: notification.title, body: notification.body, runId: notification.runId })
    }
  }, [scope, runs, repositories, repositoriesSettled, show])

  const signedIn = scope !== null
  const onActivated = useCallback(
    (activation: NotificationActivation): void => {
      // Main has already brought the window forward; a notification with no heal ends there.
      if (!signedIn || activation.runId === null) return
      navigateToTabIntent(navigate, healTabIntent(activation.runId), undefined)
    },
    [navigate, signedIn],
  )
  useNotificationActivation(onActivated)

  return null
}
