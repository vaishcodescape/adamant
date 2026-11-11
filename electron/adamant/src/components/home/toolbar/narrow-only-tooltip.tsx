import { type ReactNode } from 'react'
import { useIsComposerNarrow } from '@/components/home/composer/composer-narrow'
import { TooltipWrapper } from '@/components/ui/tooltip-wrapper'

interface NarrowOnlyTooltipProps {
  readonly label: ReactNode
  readonly children: ReactNode
}

/**
 * Names a chip only once the composer is narrow enough to have dropped its label. While the
 * label is printed on the chip, a tooltip repeating it is noise.
 */
export function NarrowOnlyTooltip(props: NarrowOnlyTooltipProps): ReactNode {
  const isNarrow = useIsComposerNarrow()
  return (
    <TooltipWrapper
      label={isNarrow ? props.label : null}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      {props.children}
    </TooltipWrapper>
  )
}
