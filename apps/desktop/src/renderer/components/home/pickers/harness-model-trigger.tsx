import { type ButtonHTMLAttributes, type ReactNode, type Ref } from 'react'
import { ChevronDown } from 'lucide-react'
import { type ProviderId } from '@adamant/desktop-contract'
import { ReasoningBarsGlyph } from '@/components/home/pickers/reasoning-bars-glyph'
import { ToolbarPillButton } from '@/components/home/toolbar/toolbar-buttons'
import { ProviderIcon } from '@/components/providers/provider-icon'
import { cn } from '@/lib/utils'

/** Where the effort sits on the provider's ladder, for the bars glyph. */
export interface EffortStep {
  readonly label: string
  /** 0-based position of the level. */
  readonly index: number
  readonly count: number
}

interface HarnessModelTriggerProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'children'
> {
  readonly providerId: ProviderId
  /** The chip's text: the chosen model. */
  readonly label: string
  /** The whole selection in words, for assistive tech and the narrow-composer tooltip. */
  readonly summary: string
  /** `null` for a provider with no effort setting, which draws no glyph. */
  readonly effort: EffortStep | null
  /** The selected provider's CLI was looked for and not found: its mark is dimmed. */
  readonly unavailable: boolean
  readonly ref?: Ref<HTMLButtonElement>
}

export function HarnessModelTrigger(props: HarnessModelTriggerProps): ReactNode {
  const { providerId, label, summary, effort, unavailable, className, ...rest } = props
  // Applied to the label, the effort and the chevron together: the pill either shows its
  // content or shrinks to the provider mark.
  const narrowHidden = '@max-lg:hidden'

  return (
    <ToolbarPillButton
      aria-label={summary}
      // The narrow collapse is a SQUARE of the chip's own height, so the provider mark sits in
      // the same box the other collapsed chips do.
      className={cn(
        'max-w-[min(50cqw,18rem)] min-w-0 justify-start',
        '@max-lg:size-7 @max-lg:justify-center @max-lg:px-0',
        className,
      )}
      {...rest}
    >
      <ProviderIcon providerId={providerId} className={cn('size-4', unavailable && 'opacity-50')} />
      <span className={cn('min-w-0 truncate whitespace-nowrap', narrowHidden)}>{label}</span>
      {effort === null ? null : (
        <>
          <span
            aria-hidden="true"
            className={cn('shrink-0 text-muted-foreground/70', narrowHidden)}
          >
            ·
          </span>
          <ReasoningBarsGlyph
            count={effort.count}
            filled={effort.index + 1}
            label={`Effort: ${effort.label} (${effort.index + 1} of ${effort.count})`}
            className={narrowHidden}
          />
        </>
      )}
      <ChevronDown className={cn('size-3.5 shrink-0 text-muted-foreground', narrowHidden)} />
    </ToolbarPillButton>
  )
}
