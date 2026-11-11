import { type ReactNode } from 'react'
import {
  ADAMANT_MARK_BLADES,
  ADAMANT_MARK_SMALL_BLADES,
  ADAMANT_MARK_SMALL_VIEWBOX,
  ADAMANT_MARK_VIEWBOX,
} from '@/lib/brand/adamant-mark'
import { cn } from '@/lib/utils'

/**
 * Adamant's mark: six blades, three a side. It is one flat colour, the text colour of wherever
 * it sits: white on the dark brand ground, the foreground or the
 * primary in the app. The glow of the concept drawing is not part of the mark, here or in the
 * app icon: a halo fills the gaps between the blades, which are what make it read.
 *
 * The box is the mark's own (240 by 185), so a square `size-*` class letterboxes it. Use
 * `optical="small"` at 24px and under: the same blades with the gaps opened, which is what keeps
 * three of them countable at that size.
 *
 * Each blade is its own `<path>`, in order from the outer left to the outer right, because the
 * sign-in page moves them one at a time (`styles/auth-arrival.css`).
 */
export function AdamantMark(props: {
  readonly className: string | undefined
  readonly optical?: 'standard' | 'small'
}): ReactNode {
  const small = props.optical === 'small'
  return (
    <svg
      viewBox={small ? ADAMANT_MARK_SMALL_VIEWBOX : ADAMANT_MARK_VIEWBOX}
      fill="currentColor"
      aria-hidden
      focusable="false"
      className={cn('size-5', props.className)}
    >
      {(small ? ADAMANT_MARK_SMALL_BLADES : ADAMANT_MARK_BLADES).map((blade) => (
        <path key={blade} d={blade} />
      ))}
    </svg>
  )
}

/**
 * The lockup: the mark and the name, set lowercase in the app's
 * heading face, semibold and tight, in one colour with the mark. The mark stands from the
 * baseline to the top of the d (0.7em in Figtree), which is the proportion of the logo files in
 * `docs/brand`. Size it with a text size; the mark follows.
 */
export function AdamantLockup(props: {
  readonly className: string | undefined
  /** Pass `small` when the text is under about 28px, so the mark keeps its gaps. */
  readonly optical: 'standard' | 'small'
}): ReactNode {
  return (
    <span
      data-testid="adamant-lockup"
      className={cn(
        'inline-flex items-baseline gap-[0.3em] font-heading leading-none font-semibold tracking-tight lowercase',
        props.className,
      )}
    >
      <AdamantMark className="h-[0.7em] w-auto shrink-0" optical={props.optical} />
      <span>adamant</span>
    </span>
  )
}
