// Ported from traycer clients/gui-app/src/components/layout/tabs/tab-leading-icon.tsx (MIT)
import { AgentSpinningDots } from '@/components/ui/agent-spinning-dots'
import { NotificationIndicatorIcon } from '@/components/notifications/notification-indicator-icon'
import { type NotificationIndicatorState } from '@/stores/notifications/notification-indicator-state'
import { type HealActivityStatus } from '@/hooks/heals/use-heal-activity'
import { type HeaderTabAppearance, type TabIcon } from '@/stores/tabs/types'
import { cn } from '@/lib/utils'
import { firstGraphemes } from './tab-monogram'

/** Paints custom identity beside the resolved activity and notification state. */
export function TabLeadingIcon(props: {
  readonly icon: TabIcon | null
  readonly identity: HeaderTabAppearance | null
  readonly titleGenerationPending: boolean
  readonly activityStatus: HealActivityStatus
  readonly indicatorState: NotificationIndicatorState
  readonly tabId: string
}) {
  const identity = props.identity
  const iconCharacters = firstGraphemes(identity?.icon ?? '', 2)
  let defaultIcon: React.ReactNode = null
  if (props.titleGenerationPending) {
    defaultIcon = (
      <AgentSpinningDots
        className="size-3.5"
        testId={`header-tab-title-generating-${props.tabId}`}
        variant="dots2"
        tone="muted"
      />
    )
  } else if (props.icon !== null && iconCharacters.length === 0) {
    const Icon = props.icon
    defaultIcon = <Icon className="size-3.5 shrink-0" />
  }
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5">
      <span
        data-slot="tab-status-icon"
        className="inline-flex size-3.5 shrink-0 items-center justify-center"
      >
        <NotificationIndicatorIcon
          state={props.indicatorState}
          running={props.activityStatus === 'idle' ? false : props.activityStatus}
          // A heal's activity is its run status, which the API always answers
          // for, so there is no unserved plane to report here.
          activityCoverage="indeterminate"
          subjectId={props.tabId}
          testIdPrefix="header-tab"
          className="text-muted-foreground"
          style={undefined}
          runningTitle="Heal in progress"
          defaultIcon={defaultIcon}
          agentSurface="gui"
        />
      </span>
      {iconCharacters.length > 0 ? (
        <span
          data-slot="tab-custom-icon"
          className="inline-flex size-5 shrink-0 items-center justify-center overflow-hidden"
        >
          <span
            aria-hidden="true"
            className={cn(
              'whitespace-nowrap leading-none',
              iconCharacters.length === 1 ? 'text-base' : 'text-micro font-medium',
            )}
          >
            {iconCharacters.join('')}
          </span>
        </span>
      ) : null}
    </span>
  )
}
